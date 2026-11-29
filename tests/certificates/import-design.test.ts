import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  MAX_IMPORT_ROWS,
  parseCsv,
  parseXlsx,
  readRecipientFile,
  recipientsFrom,
} from "../../lib/certificates/import";
import {
  SAMPLE_VALUES,
  fieldValues,
  fillTokens,
  missingFields,
  parseDesign,
  starterDesign,
  unknownTokens,
  usedFields,
  verificationUrl,
} from "../../lib/certificates/design";
import { certificateEmail } from "../../lib/certificates/process";
import { workbook } from "../../lib/event-management/xlsx";

const ROLES = ["attendee", "organizer", "volunteer"] as const;

/** A stored (uncompressed) ZIP, as some spreadsheet tools write, to exercise the other reader path. */
function storedZip(files: [string, string][]) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(n.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(header, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

describe("recipient import", () => {
  it("reads RFC 4180 CSV with quotes, CRLF, a BOM and the separator in use", () => {
    expect(
      parseCsv(
        '﻿name,email\r\n"Al-Harthy, Amal","a@x.om"\r\n"Say ""hi""",b@x.om\n'
      )
    ).toEqual([
      ["name", "email"],
      ["Al-Harthy, Amal", "a@x.om"],
      ['Say "hi"', "b@x.om"],
    ]);
    expect(parseCsv("name;email\nAmal;a@x.om")).toEqual([
      ["name", "email"],
      ["Amal", "a@x.om"],
    ]);
    expect(parseCsv("name\temail\nAmal\ta@x.om")[1]).toEqual([
      "Amal",
      "a@x.om",
    ]);
    expect(parseCsv('"line\nbreak",a@x.om')[0][0]).toBe("line\nbreak");
  });

  it("validates names, emails, roles and duplicates with English or Arabic headers", () => {
    const result = recipientsFrom(
      [
        ["Email", "Full name", "Role"],
        ["A@X.OM", "  Amal   Al-Harthy ", "Organizer"],
        ["", "No Email", ""],
        ["c@x.om", "", ""],
        ["a@x.om", "Again", ""],
        ["d@x.om", "Dana", "chef"],
        ["", "", ""],
        ["e@x.om", "x".repeat(201), ""],
        ["f@x.om", "Fahad", ""],
      ],
      ROLES
    );
    expect(result.recipients).toEqual([
      { line: 2, name: "Amal Al-Harthy", email: "a@x.om", role: "organizer" },
      { line: 9, name: "Fahad", email: "f@x.om", role: null },
    ]);
    expect(result.problems.map((p) => [p.line, p.reason])).toEqual([
      [3, "INVALID_EMAIL"],
      [4, "MISSING_NAME"],
      [5, "DUPLICATE"],
      [6, "INVALID_ROLE"],
      [8, "NAME_TOO_LONG"],
    ]);
    expect(result.total).toBe(7);
    const arabic = recipientsFrom(
      [
        ["الاسم", "البريد الإلكتروني"],
        ["أمل الحارثية", "amal@x.om"],
      ],
      ROLES
    );
    expect(arabic.recipients[0]).toMatchObject({
      name: "أمل الحارثية",
      email: "amal@x.om",
    });
    const headerless = recipientsFrom([["Amal", "amal@x.om"]], ROLES);
    expect(headerless.recipients[0]).toMatchObject({ line: 1, name: "Amal" });
  });

  it("stops at the row limit and says so", () => {
    const rows = [
      ["name", "email"],
      ...Array.from({ length: MAX_IMPORT_ROWS + 5 }, (_, i) => [
        `P${i}`,
        `p${i}@x.om`,
      ]),
    ];
    const result = recipientsFrom(rows, ROLES);
    expect(result.truncated).toBe(true);
    expect(result.recipients).toHaveLength(MAX_IMPORT_ROWS);
  });

  it("reads the platform's own Excel export (deflate, inline strings), including Arabic", () => {
    const bytes = workbook("Recipients", [
      ["Name", "Email", "Role"],
      ["أمل الحارثية", "amal@x.om", "volunteer"],
      ["Tom & <Jerry>", "tom@x.om", ""],
    ]);
    expect(parseXlsx(bytes)).toEqual([
      ["Name", "Email", "Role"],
      ["أمل الحارثية", "amal@x.om", "volunteer"],
      ["Tom & <Jerry>", "tom@x.om", ""],
    ]);
  });

  it("reads an Excel-style workbook with shared strings, rich text, gaps and numbers", () => {
    const bytes = storedZip([
      ["[Content_Types].xml", "<Types/>"],
      [
        "xl/workbook.xml",
        '<workbook xmlns:r="r"><sheets><sheet name="List" sheetId="1" r:id="rId7"/></sheets></workbook>',
      ],
      [
        "xl/_rels/workbook.xml.rels",
        '<Relationships><Relationship Id="rId7" Type="worksheet" Target="worksheets/list.xml"/></Relationships>',
      ],
      [
        "xl/sharedStrings.xml",
        '<sst><si><t>Name</t></si><si><t>Email</t></si><si><r><t>Am</t></r><r><t xml:space="preserve">al</t></r></si><si><t>a@x.om</t></si></sst>',
      ],
      [
        "xl/worksheets/list.xml",
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"/><c r="C2" t="s"><v>3</v></c><c r="D2"><v>42</v></c></row></sheetData></worksheet>',
      ],
    ]);
    const rows = parseXlsx(bytes);
    expect(rows).toEqual([
      ["Name", "", "Email"],
      ["Amal", "", "a@x.om", "42"],
    ]);
    expect(recipientsFrom(rows, ROLES).recipients).toEqual([
      { line: 2, name: "Amal", email: "a@x.om", role: null },
    ]);
  });

  it("refuses files that are too large or not a list", async () => {
    await expect(
      readRecipientFile(new File([], "empty.csv"), ROLES)
    ).rejects.toThrow("TOO_LARGE");
    await expect(
      readRecipientFile(
        new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.csv"),
        ROLES
      )
    ).rejects.toThrow("TOO_LARGE");
    await expect(
      readRecipientFile(
        new File(["%PDF-1.7"], "list.pdf", { type: "application/pdf" }),
        ROLES
      )
    ).rejects.toThrow("UNSUPPORTED");
    await expect(
      readRecipientFile(
        new File([Buffer.from("PK\u0003\u0004 broken")], "list.xlsx"),
        ROLES
      )
    ).rejects.toThrow();
    const csv = await readRecipientFile(
      new File(["name,email\nAmal,a@x.om"], "list.csv", { type: "text/csv" }),
      ROLES
    );
    expect(csv.recipients).toHaveLength(1);
    const xlsx = await readRecipientFile(
      new File(
        [
          new Uint8Array(
            workbook("S", [
              ["name", "email"],
              ["Amal", "a@x.om"],
            ])
          ),
        ],
        "list.xlsx"
      ),
      ROLES
    );
    expect(xlsx.recipients[0].email).toBe("a@x.om");
  });
});

describe("certificate designs", () => {
  it("keeps every starter unchanged through validation", () => {
    for (const kind of ["blank", "classic", "modern", "bilingual"] as const)
      for (const orientation of ["landscape", "portrait"] as const) {
        const design = starterDesign(kind, orientation);
        expect(parseDesign(JSON.parse(JSON.stringify(design)))).toEqual(design);
      }
  });

  it("rejects what is not a design and cleans what is", () => {
    expect(parseDesign(null)).toBeNull();
    expect(parseDesign({ version: 2, elements: [] })).toBeNull();
    const design = parseDesign({
      version: 1,
      page: { orientation: "portrait" },
      background: {
        color: "red",
        gradient: { from: "#000000", to: "nope" },
        imageKey: "../../etc/passwd",
        imageFit: "tile",
      },
      elements: [
        { type: "script", id: "x" },
        {
          type: "text",
          id: "a",
          text: "Hi\u0000 {{recipientName}}",
          fontSize: 9999,
          fill: "#ABCDEF",
          fontFamily: "Comic Sans",
        },
        { type: "text", id: "a", text: "dup id", opacity: -3 },
        { type: "image", src: "https://evil.example/logo.png" },
        { type: "image", id: "logo", src: "engineering-society" },
        { type: "polygon", points: [0, 0, 1] },
        { type: "qr", size: 2 },
      ],
    })!;
    expect(design.page.orientation).toBe("portrait");
    expect(design.background).toEqual({
      color: "#ffffff",
      gradient: null,
      imageKey: null,
      imageFit: "cover",
    });
    expect(design.elements.map((e) => [e.type, e.id])).toEqual([
      ["text", "a"],
      ["text", "a-1"],
      ["image", "logo"],
      ["qr", "el-6"],
    ]);
    const [text, dup] = design.elements as Extract<
      (typeof design.elements)[number],
      { type: "text" }
    >[];
    expect(text).toMatchObject({
      text: "Hi {{recipientName}}",
      fontSize: 300,
      fill: "#abcdef",
      fontFamily: "Inter",
    });
    expect(dup.opacity).toBe(0);
    expect(design.elements[3]).toMatchObject({ size: 24 });
    expect(
      parseDesign({
        version: 1,
        background: {
          imageKey:
            "certificate-backgrounds/12345678-1234-4234-8234-123456789abc.png",
        },
      })!.background.imageKey
    ).toBe("certificate-backgrounds/12345678-1234-4234-8234-123456789abc.png");
  });

  it("finds the fields a design uses and the ones a certificate would leave empty", () => {
    const design = parseDesign({
      version: 1,
      elements: [
        { type: "text", text: "{{ recipientName }} — {{activityName}}" },
        { type: "text", text: "{{customText}} {{recipientName}} {{bogus}}" },
        { type: "text", text: "{{signatoryName}}", hidden: true },
      ],
    })!;
    expect(usedFields(design)).toEqual([
      "recipientName",
      "activityName",
      "customText",
    ]);
    expect(unknownTokens(design)).toEqual(["bogus"]);
    expect(
      missingFields(design, {
        recipientName: "Amal",
        activityName: "  ",
        customText: "x",
      })
    ).toEqual(["activityName"]);
    expect(
      fillTokens("{{recipientName}} / {{ bogus }} / {{customText}}", {
        recipientName: "Amal",
      })
    ).toBe("Amal / {{ bogus }} / ");
  });

  it("formats frozen fields for both languages and ignores anything that is not text", () => {
    const values = fieldValues(
      {
        recipientName: "Amal",
        activityDate: "2026-11-24",
        issueDate: "not-a-date",
        role: "organizer",
        customText: 7,
      },
      "ES-26-0142-K7QDX"
    );
    expect(values).toMatchObject({
      recipientName: "Amal",
      activityDate: "24 November 2026",
      issueDate: "",
      role: "Organizer",
      customText: "",
      certificateNumber: "ES-26-0142-K7QDX",
    });
    expect(values.activityDateAr).toMatch(/^[٠-٩]+ نوفمبر [٠-٩]+$/);
    expect(fieldValues({ role: "pirate" }, "N").role).toBe("");
    expect(SAMPLE_VALUES.certificateNumber).toBe("ES-26-0142-K7QDX");
    expect(verificationUrl("https://essqu.com/", "ES-26-0142-K7QDX")).toBe(
      "https://essqu.com/certificates/verify/ES-26-0142-K7QDX"
    );
  });
});

describe("certificate email", () => {
  const base = {
    name: "Amal <b>",
    title: "Certificate of Attendance",
    activityName: "Solar Day",
    committee: "Technical Committee",
    number: "ES-26-0001-ABCDE",
  };

  it("sends members to their profile and escapes every value in the HTML", () => {
    const mail = certificateEmail(
      { ...base, external: false },
      "https://essqu.com/certificates",
      30
    );
    expect(mail.subject).toBe(
      "Your certificate: Certificate of Attendance — Solar Day | شهادتك من الجمعية الهندسية"
    );
    expect(mail.text).toContain(
      "It is in your profile, under Certificates: https://essqu.com/certificates"
    );
    expect(mail.text).not.toContain("days");
    expect(mail.html).toContain("Amal &lt;b&gt;");
    expect(mail.html).not.toContain("Amal <b>");
    expect(mail.html).toContain('<a href="https://essqu.com/certificates">');
    expect(mail.html).toContain('lang="ar" dir="rtl"');
  });

  it("gives external recipients a time-limited download link and the public check", () => {
    const link = "https://essqu.com/certificates/download#token=abc";
    const mail = certificateEmail(
      { ...base, activityName: null, external: true },
      link,
      14
    );
    expect(mail.subject).toBe(
      "Your certificate: Certificate of Attendance | شهادتك من الجمعية الهندسية"
    );
    expect(mail.text).toContain(`this link works for 14 days): ${link}`);
    expect(mail.text).toContain("/certificates/verify/ES-26-0001-ABCDE");
    expect(mail.text).toContain("صالح لمدة 14 يومًا");
  });
});
