import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  execute: vi.fn(),
  claim: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("@/db", () => ({ db: { execute: state.execute } }));
vi.mock("../lib/email/server", () => ({
  claimDeliveries: state.claim,
  completeDelivery: state.complete,
}));

import { fieldsUsed, renderDesign, SAMPLE_VALUES } from "../lib/email/design";
import { campaignValues } from "../lib/email/render";
import { deliveryKey, dispatchEmailBatch } from "../lib/email/dispatch";
import type { EmailTransport, OutgoingEmail } from "../lib/email/transport";
import {
  defaultTemplateIds,
  EVENT_TEMPLATES,
} from "../lib/event-comms/defaults";
import {
  EVENT_COMM_KINDS,
  eventFieldsFor,
  KIND_INFO,
  offsetLabel,
} from "../lib/event-comms/kinds";

// Event communications (ADR 0042): the kinds and default templates agree with migrations 0052 and
// 0058 (the review kinds, ADR 0047), the event fields are filled from real values, and the
// dispatcher sends event emails as service messages with a new idempotency key per retry round.

const migration = [
  "0052_event_communications.sql",
  "0058_registration_form_engines.sql",
]
  .map((file) =>
    readFileSync(path.resolve(__dirname, "../db/migrations", file), "utf8")
  )
  .join("\n");
/** The latest definition of a routine, as the later migration redefines it. */
const latest = (pattern: RegExp) =>
  [...migration.matchAll(new RegExp(pattern, "g"))].at(-1)!;

describe("event communication kinds and defaults", () => {
  it("lists the same kinds, default recipients and template ids as the migration", () => {
    const kinds = latest(
      /private\.event_comm_kinds\(\) RETURNS text\[\][\s\S]*?ARRAY\[([^\]]+)\]/
    )[1];
    expect(kinds.match(/'([a-z_]+)'/g)!.map((k) => k.slice(1, -1))).toEqual([
      ...EVENT_COMM_KINDS,
    ]);
    const recipients = latest(
      /FUNCTION private\.event_comm_default_recipients[\s\S]*?\$\$;/
    )[0];
    const sqlDefault = (kind: string) => {
      for (const m of recipients.matchAll(
        /WHEN p_kind (?:IN \(([^)]+)\)|= '([a-z_]+)') THEN '([a-z]+)'/g
      )) {
        const list = m[1] ? m[1].match(/[a-z_]+/g)! : [m[2]];
        if (list.includes(kind)) return m[3];
      }
      return /ELSE '([a-z]+)'/.exec(recipients)![1];
    };
    for (const kind of EVENT_COMM_KINDS)
      expect(sqlDefault(kind)).toBe(KIND_INFO[kind].recipients);
    expect(defaultTemplateIds("date_changed")).toEqual({
      templateId: "0e000000-0000-4000-8000-000000000101",
      versionId: "0e000000-0000-4000-8000-000000000201",
    });
    expect(defaultTemplateIds("post_event").templateId).toBe(
      "0e000000-0000-4000-8000-000000000112"
    );
    expect(defaultTemplateIds("rejected").versionId).toBe(
      "0e000000-0000-4000-8000-000000000215"
    );
  });

  it("seeds exactly the designs, names and subjects of EVENT_TEMPLATES", () => {
    const rows = [
      ...migration.matchAll(
        /\('(0e000000-0000-4000-8000-0000000001\d\d)', '((?:[^']|'')*)', 'event',\s*'(?:[^']|'')*',\s*'((?:[^']|'')*)', '((?:[^']|'')*)',\s*'((?:[^']|'')*)'::jsonb\)/g
      ),
    ];
    expect(rows).toHaveLength(EVENT_COMM_KINDS.length);
    const un = (s: string) => s.replace(/''/g, "'");
    EVENT_COMM_KINDS.forEach((kind, i) => {
      const [, id, name, subjectEn, subjectAr, design] = rows[i];
      const t = EVENT_TEMPLATES[kind];
      expect(id).toBe(defaultTemplateIds(kind).templateId);
      expect({
        name: un(name),
        subjectEn: un(subjectEn),
        subjectAr: un(subjectAr),
        design: JSON.parse(un(design)),
      }).toEqual(JSON.parse(JSON.stringify(t)));
    });
  });

  it("uses only fields each kind can fill, in both languages", () => {
    for (const kind of EVENT_COMM_KINDS) {
      const t = EVENT_TEMPLATES[kind];
      const used = fieldsUsed(t.design, [t.subjectEn, t.subjectAr]);
      expect(
        used.filter((f) => !(eventFieldsFor(kind) as string[]).includes(f))
      ).toEqual([]);
    }
    // Without a recorded change, the previous values are not available.
    expect(
      eventFieldsFor("date_changed", { date: false, location: false })
    ).not.toContain("previousEventDate");
    expect(eventFieldsFor("reminder")).not.toContain("previousEventDate");
    expect(eventFieldsFor("location_changed")).toContain(
      "previousEventLocation"
    );
  });

  it("renders a default template in both languages and leaves out an empty custom message", () => {
    const values = { ...SAMPLE_VALUES, customText: "" };
    const { html, text, subject } = renderDesign(
      EVENT_TEMPLATES.date_changed.design,
      {
        language: "both",
        subject: EVENT_TEMPLATES.date_changed.subjectEn,
        values,
        valuesAr: values,
        assetOrigin: null,
        unsubscribeUrl: null,
      }
    );
    expect(subject).toBe("New date for Engineering Gathering");
    expect(html).toContain("5 March 2027");
    expect(html).toContain('dir="rtl"');
    expect(html).not.toContain("{{");
    expect(html).not.toContain("Unsubscribe");
    expect(text).not.toContain("{{customText}}");
    // An empty paragraph adds no row.
    expect(html).not.toMatch(/padding:0 0 16px[^>]*><\/td>/);
  });

  it("names reminder offsets in words", () => {
    expect(offsetLabel(10080)).toBe("7 days before");
    expect(offsetLabel(1440)).toBe("1 day before");
    expect(offsetLabel(120)).toBe("2 hours before");
    expect(offsetLabel(-1440)).toBe("1 day after the start");
    expect(offsetLabel(45)).toBe("45 minutes before");
  });
});

describe("event email values", () => {
  it("fills the event's time, location, registration status and previous values, per language", () => {
    const values = campaignValues({
      email: "guest@example.test",
      name: "Guest Attendee",
      language: "both",
      subjectEn: null,
      subjectAr: null,
      bodyEn: null,
      bodyAr: null,
      context: {
        eventId: "11111111-1111-4111-8111-111111111111",
        eventName: "Workshop",
        eventDate: "2027-03-12T14:00:00Z",
        eventLocation: "Hall 2",
        committeeName: "Media Committee",
        committeeNameAr: "اللجنة الإعلامية",
        registrationStatus: "waitlisted",
        previousEventDate: "2027-03-05T12:00:00Z",
        previousEventLocation: "Main Auditorium",
      },
    });
    expect(values.en).toMatchObject({
      eventDate: "12 March 2027",
      eventTime: "6:00 pm",
      eventLocation: "Hall 2",
      registrationStatus: "On the waitlist",
      previousEventDate: "5 March 2027",
      previousEventTime: "4:00 pm",
      previousEventLocation: "Main Auditorium",
      committeeName: "Media Committee",
    });
    expect(values.ar).toMatchObject({
      registrationStatus: "في قائمة الانتظار",
      committeeName: "اللجنة الإعلامية",
      eventLocation: "Hall 2",
    });
    expect(values.ar.eventTime).toBeTruthy();
    expect(values.en.eventLink).toMatch(
      /\/events\/11111111-1111-4111-8111-111111111111$/
    );
  });

  it("names the event in each part's language, falling back to the other (ADR 0050)", () => {
    const delivery = (context: Record<string, unknown>) =>
      campaignValues({
        email: "guest@example.test",
        name: "Guest Attendee",
        language: "both",
        subjectEn: null,
        subjectAr: null,
        bodyEn: null,
        bodyAr: null,
        context,
      });
    const both = delivery({
      eventName: "Robotics Night",
      eventNameEn: "Robotics Night",
      eventNameAr: "ليلة الروبوتات",
    });
    expect(both.en.eventName).toBe("Robotics Night");
    expect(both.ar.eventName).toBe("ليلة الروبوتات");
    const arabicOnly = delivery({
      eventName: "ورشة",
      eventNameEn: null,
      eventNameAr: "ورشة",
    });
    expect(arabicOnly.en.eventName).toBe("ورشة");
    // A delivery claimed before 0061 has the display name only.
    expect(delivery({ eventName: "Workshop" }).ar.eventName).toBe("Workshop");
  });
});

describe("dispatching event emails", () => {
  class Recording implements EmailTransport {
    readonly name = "recording";
    readonly sent: OutgoingEmail[] = [];
    async send(email: OutgoingEmail) {
      this.sent.push(email);
      return {
        kind: "accepted" as const,
        providerMessageId: `re-${email.to}`,
      };
    }
  }
  beforeEach(() => {
    state.execute
      .mockReset()
      .mockResolvedValue([{ result: { code: "SUCCESS" } }]);
    state.claim.mockReset();
    state.complete.mockReset().mockResolvedValue({ code: "SUCCESS" });
  });

  it("keys a retried delivery by its round", () => {
    expect(deliveryKey({ id: "d1" })).toBe("d1");
    expect(deliveryKey({ id: "d1", round: 0 })).toBe("d1");
    expect(deliveryKey({ id: "d1", round: 2 })).toBe("d1:r2");
  });

  it("sends event emails without an unsubscribe link and campaigns with one", async () => {
    const base = {
      campaignId: "c",
      name: "Guest",
      attempt: 1,
      language: "en" as const,
      subjectEn: "Update",
      subjectAr: null,
      bodyEn: "Hello",
      bodyAr: null,
    };
    state.claim.mockResolvedValue({
      code: "SUCCESS",
      deliveries: [
        {
          ...base,
          id: "e1",
          email: "guest@example.test",
          eventKind: "reminder",
          round: 1,
        },
        { ...base, id: "m1", email: "member@example.test" },
      ],
    });
    vi.stubEnv("APP_ORIGIN", "https://core.example.test");
    const transport = new Recording();
    const result = await dispatchEmailBatch({
      config: {
        sending: true,
        transport,
        from: "Engineering Society <society@example.test>",
        unsubscribeSecret: "s".repeat(40),
        limits: null,
        allowedRecipients: null,
      },
    });
    expect(result).toMatchObject({ claimed: 2, accepted: 2 });
    const [event, campaign] = transport.sent;
    expect(event).toMatchObject({
      to: "guest@example.test",
      idempotencyKey: "e1:r1",
      headers: {},
    });
    expect(event.text).not.toMatch(/unsubscribe/i);
    expect(campaign.idempotencyKey).toBe("m1");
    expect(campaign.headers["List-Unsubscribe"]).toContain(
      "<https://core.example.test/v1/email/unsubscribe?token="
    );
    vi.unstubAllEnvs();
    expect(state.complete).toHaveBeenCalledWith(
      "e1",
      "accepted",
      "re-guest@example.test",
      null,
      false
    );
  });
});
