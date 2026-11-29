import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ execute: vi.fn(), after: vi.fn() }));
vi.mock("@/db", () => ({ db: { execute: state.execute } }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: state.after,
}));

import {
  changeNoticeEmail,
  dispatchChangeNotices,
  eventPageUrl,
  scheduleChangeNotices,
  type ChangeNotice,
} from "../lib/event-management/change-notices";
import { TestTransport, type EmailConfiguration } from "../lib/email/transport";

// Notices of a new event date (ADR 0035, migration 0044): the message, and the worker that sends
// them through the Email Centre's transport. The database side is tested in
// tests/db/reschedule-and-email-permissions.test.ts.

const dialect = new PgDialect();
/** The routine called and its parameters, from the Drizzle query Core sent. */
const sent = () =>
  state.execute.mock.calls.map(([query]) => {
    const { sql, params } = dialect.sqlToQuery(query);
    return { routine: /private\.(\w+)/.exec(sql)?.[1], params };
  });

const notice = (
  id: string,
  email: string,
  extra: Partial<ChangeNotice> = {}
) => ({
  id,
  eventId: "99999999-9999-4999-8999-999999999999",
  email,
  name: "Sara",
  title: "Robotics Workshop",
  location: "Block 6",
  previousDate: "2026-12-10T14:00:00.000Z",
  newDate: "2026-12-17T15:30:00.000Z",
  attempt: 1,
  ...extra,
});

describe("the date change notice", () => {
  it("states both dates in Muscat time, in English and Arabic, with the event link", () => {
    const message = changeNoticeEmail(
      notice("11111111-1111-4111-8111-111111111111", "a@example.org"),
      "https://essqu.example/events/99999999-9999-4999-8999-999999999999"
    );
    expect(message.subject).toContain("New date: Robotics Workshop");
    expect(message.subject).toContain("موعد جديد");
    // 14:00Z is 18:00 in Muscat; 15:30Z is 19:30.
    expect(message.text).toMatch(
      /New date: Thursday, 17 December 2026 at 19:30/
    );
    expect(message.text).toMatch(
      /Previously: Thursday, 10 December 2026 at 18:00/
    );
    expect(message.text).toContain("Location: Block 6");
    expect(message.text).toContain("Your registration is kept");
    expect(message.text).toContain("الموعد الجديد");
    expect(message.html).toContain(
      '<a href="https://essqu.example/events/99999999-9999-4999-8999-999999999999">'
    );
    expect(message.html).toContain('dir="rtl"');
  });

  it("escapes names and titles, and leaves out a missing location", () => {
    const message = changeNoticeEmail(
      notice("11111111-1111-4111-8111-111111111111", "a@example.org", {
        name: "<b>Sara</b>",
        title: `<script>alert(1)</script>`,
        location: null,
      }),
      "https://essqu.example/events/x"
    );
    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
    expect(message.html).not.toContain("<b>Sara</b>");
    expect(message.text).not.toContain("Location:");
  });

  it("links to the public website's event page", () => {
    vi.stubEnv("PUBLIC_WEBSITE_ORIGIN", "https://essqu.example");
    expect(eventPageUrl("abc")).toBe("https://essqu.example/events/abc");
    vi.unstubAllEnvs();
  });
});

describe("the notice worker", () => {
  let transport: TestTransport;
  let config: EmailConfiguration;
  beforeEach(() => {
    transport = new TestTransport();
    config = {
      sending: true,
      transport,
      from: "Society <office@example.org>",
      unsubscribeSecret: "s".repeat(40),
    };
    state.execute.mockReset();
    state.after.mockReset();
  });

  it("claims nothing while sending is turned off", async () => {
    const result = await dispatchChangeNotices({
      config: { sending: false, reason: "off", missing: ["EMAIL_TRANSPORT"] },
    });
    expect(result).toEqual({
      enabled: false,
      claimed: 0,
      sent: 0,
      retrying: 0,
      failed: 0,
    });
    expect(state.execute).not.toHaveBeenCalled();
  });

  it("sends each notice once, keyed by its id, and records every outcome", async () => {
    state.execute
      .mockResolvedValueOnce([
        {
          result: {
            code: "SUCCESS",
            notices: [
              notice("11111111-1111-4111-8111-111111111111", "ok@example.org"),
              notice(
                "22222222-2222-4222-8222-222222222222",
                "fail-temporary@example.org"
              ),
              notice(
                "33333333-3333-4333-8333-333333333333",
                "invalid@example.org"
              ),
            ],
          },
        },
      ])
      .mockResolvedValue([{ result: { code: "SUCCESS" } }]);
    const result = await dispatchChangeNotices({ config });
    expect(result).toEqual({
      enabled: true,
      claimed: 3,
      sent: 1,
      retrying: 1,
      failed: 1,
    });
    expect(transport.sent.map((m) => [m.to, m.idempotencyKey])).toEqual([
      ["ok@example.org", "event-change-11111111-1111-4111-8111-111111111111"],
    ]);
    const calls = sent();
    expect(calls[0]).toEqual({
      routine: "event_change_notice_claim",
      params: [25, 120],
    });
    expect(calls.slice(1)).toEqual([
      {
        routine: "event_change_notice_complete",
        params: ["11111111-1111-4111-8111-111111111111", "sent", null],
      },
      {
        routine: "event_change_notice_complete",
        params: [
          "22222222-2222-4222-8222-222222222222",
          "retry",
          "Simulated temporary failure",
        ],
      },
      {
        routine: "event_change_notice_complete",
        params: [
          "33333333-3333-4333-8333-333333333333",
          "failed",
          "Simulated rejected address",
        ],
      },
    ]);
  });

  it("treats an unreachable provider as temporary", async () => {
    state.execute
      .mockResolvedValueOnce([
        {
          result: {
            code: "SUCCESS",
            notices: [
              notice("11111111-1111-4111-8111-111111111111", "ok@example.org"),
            ],
          },
        },
      ])
      .mockResolvedValue([{ result: { code: "SUCCESS" } }]);
    const broken: EmailConfiguration = {
      ...config,
      sending: true,
      transport: {
        name: "broken",
        send: () => Promise.reject(new Error("network")),
      },
      from: "x@example.org",
      unsubscribeSecret: "s".repeat(40),
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchChangeNotices({ config: broken });
    errors.mockRestore();
    expect(result).toMatchObject({ claimed: 1, retrying: 1, sent: 0 });
    expect(sent()[1]).toEqual({
      routine: "event_change_notice_complete",
      params: [
        "11111111-1111-4111-8111-111111111111",
        "retry",
        "The provider could not be reached.",
      ],
    });
  });

  it("schedules after the response and never throws when it cannot", () => {
    scheduleChangeNotices();
    expect(state.after).toHaveBeenCalledTimes(1);
    state.after.mockImplementation(() => {
      throw new Error("outside a request");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => scheduleChangeNotices()).not.toThrow();
    errors.mockRestore();
  });
});
