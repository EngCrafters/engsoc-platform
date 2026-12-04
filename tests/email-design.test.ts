import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ db: { execute: vi.fn() } }));

import {
  CERTIFICATE_DESIGN,
  SAMPLE_VALUES,
  blankDesign,
  designProblems,
  fieldsUsed,
  missingFields,
  parseDesign,
  renderDesign,
  unknownFields,
  validLink,
  type Design,
} from "../lib/email/design";
import { campaignValues } from "../lib/email/render";
import {
  certificateFieldsAvailable,
  certificateValues,
} from "../lib/email/certificate-email";

// The Template Studio's document and renderer (ADR 0041). Pure: no database, no network.

const design = (blocks: unknown[], extra: Record<string, unknown> = {}) =>
  parseDesign({
    version: 1,
    theme: {},
    sections: [{ id: "body", role: "body", blocks }],
    ...extra,
  })!;
const render = (
  d: Design,
  values = {},
  language: "en" | "ar" | "both" = "en"
) =>
  renderDesign(d, {
    language,
    subject: "Hello {{recipientName}}",
    values: { recipientName: "Sara", ...values },
    assetOrigin: "https://core.example",
    unsubscribeUrl: "https://core.example/u",
  });

describe("parsing a design", () => {
  it("keeps known blocks, cleans values and drops what it cannot trust", () => {
    const d = design([
      {
        id: "h",
        type: "heading",
        text: { en: "Title", ar: "عنوان" },
        level: 9,
        color: "red",
        size: 400,
      },
      {
        id: "b",
        type: "button",
        label: { en: "Go", ar: "اذهب" },
        url: "javascript:alert(1)",
      },
      {
        id: "i",
        type: "image",
        src: { kind: "logo", logo: "not-a-logo" },
        alt: { en: "", ar: "" },
      },
      { id: "x", type: "script", text: "<script>" },
      { id: "bad id!", type: "text", text: { en: "lost", ar: "" } },
      { id: "t", type: "text", text: { en: "ok\u0007", ar: "" } },
    ]);
    const blocks = "blocks" in d.sections[0] ? d.sections[0].blocks : [];
    expect(blocks.map((b) => b.type)).toEqual(["heading", "button", "text"]);
    expect(blocks[0]).toMatchObject({ level: 1, color: undefined, size: 40 });
    // An unsafe link is cleared, so publishing reports the button.
    expect(blocks[1]).toMatchObject({ url: "" });
    expect(designProblems(d)[0]).toMatch(/Every button needs a link/);
    expect(blocks[2]).toMatchObject({ text: { en: "ok", ar: "" } });
    expect(parseDesign({ version: 2, sections: [] })).toBeNull();
    expect(parseDesign("nope")).toBeNull();
  });

  it("accepts https, mailto and link fields only", () => {
    expect(validLink("https://essqu.com/events")).toBe(true);
    expect(validLink("mailto:society@example.org")).toBe(true);
    expect(validLink("{{certificateLink}}")).toBe(true);
    expect(validLink("{{recipientName}}")).toBe(false);
    expect(validLink("http://plain.example")).toBe(false);
    expect(validLink("javascript:alert(1)")).toBe(false);
  });

  it("finds the fields a design uses, and the ones a context cannot supply", () => {
    const d = design([
      {
        id: "t",
        type: "text",
        text: { en: "Dear {{name}}, see {{eventName}}", ar: "{{customText}}" },
      },
      {
        id: "b",
        type: "button",
        label: { en: "Open", ar: "افتح" },
        url: "{{certificateLink}}",
      },
      { id: "u", type: "text", text: { en: "{{nonsense}}", ar: "" } },
    ]);
    const fields = fieldsUsed(d, ["About {{teamName}}"]);
    expect(fields).toEqual([
      "certificateLink",
      "customText",
      "eventName",
      "nonsense",
      "recipientName",
      "teamName",
    ]);
    expect(unknownFields(fields)).toEqual(["nonsense"]);
    expect(missingFields(fields, ["recipientName", "customText"])).toEqual([
      "certificateLink",
      "eventName",
      "nonsense",
      "teamName",
    ]);
  });
});

describe("rendering", () => {
  it("escapes every value and field, and keeps only safe markup", () => {
    const d = design([
      {
        id: "t",
        type: "text",
        text: {
          en: "<b>raw</b> **bold** [site](https://x.example?a=1&b=2) {{customText}}",
          ar: "",
        },
      },
    ]);
    const { html, text, subject } = render(d, {
      customText: "<img src=x onerror=alert(1)>",
    });
    expect(html).not.toContain("<b>raw</b>");
    expect(html).toContain("&lt;b&gt;raw&lt;/b&gt;");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('href="https://x.example/?a=1&amp;b=2"');
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(subject).toBe("Hello Sara");
    expect(text).toContain("site (https://x.example/?a=1&b=2)");
  });

  it("writes Arabic right to left, and with both languages puts the body in English, then Arabic", () => {
    const d = parseDesign({
      version: 1,
      theme: {},
      sections: [
        {
          id: "h",
          role: "header",
          blocks: [
            {
              id: "l",
              type: "text",
              text: { en: "HEADER-EN", ar: "HEADER-AR" },
            },
          ],
        },
        {
          id: "b",
          role: "body",
          blocks: [
            { id: "t", type: "text", text: { en: "BODY-EN", ar: "BODY-AR" } },
          ],
        },
      ],
    })!;
    const { html } = render(d, {}, "both");
    expect(html.indexOf("BODY-EN")).toBeLessThan(html.indexOf("BODY-AR"));
    expect(html.indexOf("HEADER-AR")).toBeLessThan(html.indexOf("BODY-EN"));
    expect(html).toMatch(/dir="rtl"[^>]*>BODY-AR/);
    expect(render(d, {}, "ar").html).toContain('<html lang="ar" dir="rtl">');
  });

  it("serves logos and uploads from Core, and leaves images out when the origin is unknown", () => {
    const d = design([
      {
        id: "a",
        type: "image",
        src: { kind: "logo", logo: "engineering-society" },
        alt: { en: "ES", ar: "" },
        width: 50,
      },
      {
        id: "b",
        type: "image",
        src: { kind: "upload", id: "11111111-1111-4111-8111-111111111111" },
        alt: { en: "Photo", ar: "" },
      },
    ]);
    const { html } = render(d);
    expect(html).toContain(
      'src="https://core.example/certificates/logos/engineering-society.png"'
    );
    expect(html).toContain(
      'src="https://core.example/v1/email/images/11111111-1111-4111-8111-111111111111"'
    );
    expect(html).toContain('width="276"');
    const none = renderDesign(d, {
      language: "en",
      subject: "S",
      values: {},
      assetOrigin: null,
      unsubscribeUrl: null,
    });
    expect(none.html).not.toContain("<img");
  });

  it("renders link fields in buttons, and drops a button whose link is empty", () => {
    const d = design([
      {
        id: "b",
        type: "button",
        label: { en: "View", ar: "" },
        url: "{{certificateLink}}",
      },
    ]);
    expect(
      render(d, { certificateLink: "https://site.example/c" }).html
    ).toContain('href="https://site.example/c"');
    expect(
      render(d, { certificateLink: "javascript:alert(1)" }).html
    ).not.toContain("javascript:");
    expect(render(d).html).not.toContain(">View<");
  });

  it("keeps the unsubscribe link and the Society's footer", () => {
    const { html, text } = render(blankDesign());
    expect(html).toContain('href="https://core.example/u"');
    expect(text).toContain("Unsubscribe");
    expect(html).toContain("Engineering Society, Sultan Qaboos University");
  });
});

describe("values", () => {
  it("gives a campaign its recipient, custom text and resolved committee, team and event", () => {
    const v = campaignValues({
      email: "m@example.org",
      name: "Sara",
      language: "both",
      subjectEn: null,
      subjectAr: null,
      bodyEn: null,
      bodyAr: null,
      customTextEn: "See you there",
      customTextAr: "نراكم هناك",
      context: {
        committeeName: "Media Committee",
        committeeNameAr: "اللجنة الإعلامية",
        eventId: "22222222-2222-4222-8222-222222222222",
        eventName: "Gathering",
        eventDate: "2027-03-12T10:00:00Z",
      },
    });
    expect(v.en).toMatchObject({
      recipientName: "Sara",
      customText: "See you there",
      committeeName: "Media Committee",
      eventDate: "12 March 2027",
    });
    expect(v.ar).toMatchObject({
      customText: "نراكم هناك",
      committeeName: "اللجنة الإعلامية",
    });
    expect(v.en.eventLink).toMatch(
      /\/events\/22222222-2222-4222-8222-222222222222$/
    );
  });

  it("gives a certificate email its own fields, and says which a batch kind can supply", () => {
    const v = certificateValues(
      {
        name: "Sara",
        email: "s@example.org",
        number: "ES-27-0001-AAAAA",
        title: "Certificate of Attendance",
        activityName: "Solar Day",
        committee: "Media Committee",
        fields: {
          certificateType: "Attendance",
          certificateTypeAr: "حضور",
          activityDate: "12 March 2027",
        },
        issuedAt: "2027-03-14T08:00:00Z",
        batchKind: "event",
      },
      "https://site.example/certificates"
    );
    expect(v.en).toMatchObject({
      eventName: "Solar Day",
      eventDate: "12 March 2027",
      projectName: null,
      certificateType: "Attendance",
      issueDate: "14 March 2027",
    });
    expect(v.ar.certificateType).toBe("حضور");
    expect(v.en.verificationLink).toMatch(/ES-27-0001-AAAAA/);
    expect(certificateFieldsAvailable("project")).toContain("projectName");
    expect(certificateFieldsAvailable("individual")).not.toContain("eventName");
  });
});

describe("the default certificate template", () => {
  it("is seeded by migration 0051 exactly as the code defines it, and uses only certificate fields", () => {
    const sql = readFileSync(
      "db/migrations/0051_email_template_studio.sql",
      "utf8"
    );
    const match = /'(\{"version":1,"theme":.*?\})'::jsonb/.exec(sql);
    expect(match).not.toBeNull();
    expect(parseDesign(JSON.parse(match![1]))).toEqual(
      parseDesign(CERTIFICATE_DESIGN)
    );
    const fields = fieldsUsed(CERTIFICATE_DESIGN, [
      "Your certificate: {{certificateTitle}}",
    ]);
    expect(
      missingFields(fields, certificateFieldsAvailable("individual") as never)
    ).toEqual([]);
    expect(sql).toContain(
      `ARRAY['certificateLink', 'certificateNumber', 'certificateTitle', 'committeeName', 'issueDate', 'recipientName',\n    'verificationLink']`
    );
    expect(render(CERTIFICATE_DESIGN, SAMPLE_VALUES, "both").html).toContain(
      "ES-27-0142-K7QDX"
    );
  });
});
