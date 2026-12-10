import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import {
  expect,
  test,
  type BrowserContext,
  type Download,
  type Locator,
  type Page,
} from "@playwright/test";
import jsQR from "jsqr";
import postgres from "postgres";
import sharp from "sharp";

// Certificate management (ADR 0033) through both real apps, the real database and the synthetic Auth
// and Storage services. Board Administration designs a Society template in the studio (drag and
// drop, fields, undo and redo, a background image, save, reload, publish, load a version) and issues
// to one person and to an Excel list; a committee manager, with only their committee's certificate
// permissions, turns on automatic attendance certificates and the member who checks in with the
// event QR finds the certificate on their profile and in the Certificates Center; an external
// recipient downloads theirs with the emailed link; anyone verifies by number or QR; a reissue and a
// revocation show on public verification; the history records it all. With EVENT_FLOW_EMAIL=test
// the emails go through the recording test adapter; without it, email stays off and the link is
// made directly. Every person is synthetic.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006";
const MEMBER = "91000000-0000-4000-8000-000000000002"; // event-member@example.test
const HOLDER = "91000000-0000-4000-8000-000000000004"; // waitlist-member@example.test
const OUTBOX = join(tmpdir(), "essqu-event-flow-email.jsonl");
const SENDING = process.env.EVENT_FLOW_EMAIL === "test";
const NUMBER = /^ES-\d{2}-\d{4}-[A-HJ-NP-Z2-9]{5}$/;
const TEMPLATE = "Synthetic workshop certificate";

async function signIn(page: Page, email: string) {
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
/** `next dev` may reload a page while compiling it; retry an aborted navigation once. */
async function open(page: Page, url: string) {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    await page.goto(url);
  }
}
/**
 * Follows a link. Under `next dev` the first visit to a route compiles it and can drop that
 * navigation, so the link's own address is opened if the click did not arrive.
 */
async function follow(page: Page, link: Locator) {
  const target = new URL((await link.getAttribute("href"))!, page.url()).href;
  await link.click();
  await page
    .waitForURL(target, { timeout: 45_000 })
    .catch(() => open(page, target));
  await expect(page).toHaveURL(target);
}
async function adminLogin(page: Page, email: string) {
  await open(page, `${CORE}/admin/login`);
  await signIn(page, email);
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
}
async function pdfOf(download: Download) {
  return readFile((await download.path())!);
}
/** A QR code in an image; `corner` reads only the bottom-right quarter, where the starters put it. */
async function decodeQr(image: Buffer, corner = false) {
  let pipeline = sharp(image);
  if (corner) {
    const { width = 0, height = 0 } = await sharp(image).metadata();
    pipeline = sharp(image).extract({
      left: Math.floor(width * 0.75),
      top: Math.floor(height * 0.65),
      width: Math.floor(width * 0.25),
      height: Math.ceil(height * 0.35),
    });
  }
  const raw = await pipeline
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height)
    ?.data;
}
/** A one-sheet .xlsx as a spreadsheet program writes it (deflated parts, inline strings). */
function workbook(rows: string[][]) {
  const xml = (s: string) =>
    s.replace(
      /[<>&"]/g,
      (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!
    );
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
    .map(
      (r, i) =>
        `<row r="${i + 1}">${r.map((v, j) => `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${xml(v)}</t></is></c>`).join("")}</row>`
    )
    .join("")}</sheetData></worksheet>`;
  const files: [string, string][] = [
    [
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    ],
    [
      "xl/workbook.xml",
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Recipients" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ],
    [
      "xl/_rels/workbook.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ],
    ["xl/worksheets/sheet1.xml", sheet],
  ];
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name);
    const data = Buffer.from(text);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(packed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(n.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    central.push(header, n);
    offset += 30 + n.length + packed.length;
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
/** The certificate details an individual or list issue asks for (signatory defaults come from Settings). */
async function fillDetails(page: Page) {
  await page.locator("#v-activityName").fill("Synthetic Engineering Talk");
  await page.locator("#v-activityDate").fill("2026-11-24");
  await page.locator("#v-customText").fill("for an outstanding contribution");
}
const outbox = () =>
  existsSync(OUTBOX)
    ? readFileSync(OUTBOX, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              to: string;
              subject: string;
              text: string;
              html: string;
            }
        )
    : [];

test("certificates: studio, issuing four ways, automatic attendance certificates, the member library, links, verification, reissue and revocation", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  if (SENDING && existsSync(OUTBOX)) rmSync(OUTBOX);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  const newPage = async (options = {}) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    return context.newPage();
  };
  const [{ started }] = await db`SELECT clock_timestamp() AS started`;
  let event = "";
  try {
    // 1. Board Administration finds Certificates in the dashboard, with every section.
    const board = await newPage({
      acceptDownloads: true,
      viewport: { width: 1600, height: 1000 },
    });
    await adminLogin(board, "board-admin@example.test");
    const navLink = board.locator('a[href="/admin/certificates"]').first();
    await expect(navLink).toHaveText(/Certificates/);
    await follow(board, navLink);
    await expect(board).toHaveURL(`${CORE}/admin/certificates`);
    const tabs = board.getByRole("navigation", { name: "Certificates" });
    for (const name of [
      "Overview",
      "Template Studio",
      "Issue certificates",
      "Issued certificates",
      "Settings",
      "History",
    ])
      await expect(tabs.getByRole("link", { name, exact: true })).toBeVisible();

    // 2. Settings: the default signatory, and how email delivery stands.
    await follow(
      board,
      tabs.getByRole("link", { name: "Settings", exact: true })
    );
    await expect(
      board.getByText(
        SENDING ? /^Email delivery: on\./ : /^Email delivery: off \(/
      )
    ).toBeVisible();
    await board.locator("#s-sname").fill("Synthetic President");
    await board.locator("#s-stitle").fill("President, Engineering Society");
    await board
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect(
      board.getByText("Settings saved.", { exact: true })
    ).toBeVisible();

    // 3. A Society template from the classic starter.
    await follow(
      board,
      tabs.getByRole("link", { name: "Template Studio", exact: true })
    );
    await board
      .getByRole("button", { name: "New template", exact: true })
      .click();
    await board.locator("#new-name").fill(TEMPLATE);
    await expect(board.locator("#new-owner")).toHaveValue("");
    await board.locator("#new-starter").selectOption("classic");
    await board
      .getByRole("button", { name: "Create and open the studio", exact: true })
      .click();
    await board.waitForURL(/\/admin\/certificates\/templates\/[0-9a-f-]{36}$/);
    const template = new URL(board.url()).pathname.split("/").pop()!;
    const canvas = board
      .getByTestId("studio-viewport")
      .locator(".konvajs-content")
      .first();
    await expect(canvas).toBeVisible();
    const draft = async () =>
      (
        await db`SELECT draft, status, published_version, revision
          FROM private.certificate_templates WHERE id = ${template}`
      )[0];

    // Drag a decoration onto the top-left of the page: it lands where it was dropped.
    await board
      .getByRole("region", { name: "Decorations", exact: true })
      .getByRole("button", { name: "Add Sparkle", exact: true })
      .dragTo(canvas, { targetPosition: { x: 40, y: 40 } });
    await expect(
      board.getByRole("heading", { name: "Selected element", exact: true })
    ).toBeVisible();
    await expect(board.locator("#el-name")).toHaveValue("Sparkle");
    expect(Number(await board.locator("#el-x").inputValue())).toBeLessThan(250);
    expect(Number(await board.locator("#el-y").inputValue())).toBeLessThan(250);

    // A paragraph with a field; an unknown field is flagged; undo and redo step once each.
    await board
      .getByRole("region", { name: "Text", exact: true })
      .getByRole("button", { name: "Add Paragraph", exact: true })
      .click();
    const text = board.locator("#el-text");
    await text.fill("Recognized {{bogus}}");
    const unknown = board.getByText(
      /^Unknown fields will print as written: \{\{bogus\}\}/
    );
    await expect(unknown).toBeVisible();
    await board.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(unknown).toBeHidden();
    await expect(text).not.toHaveValue("Recognized {{bogus}}");
    await board.getByRole("button", { name: "Redo", exact: true }).click();
    await expect(text).toHaveValue("Recognized {{bogus}}");
    await text.fill("Recognized {{customText}}");
    await expect(unknown).toBeHidden();
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board.getByText("Draft saved.", { exact: true })
    ).toBeVisible();
    await expect(
      board.getByRole("button", { name: "Saved", exact: true })
    ).toBeDisabled();
    const saved = (await draft()).draft as {
      elements: { type: string; name?: string; text?: string; x: number }[];
    };
    expect(saved.elements.some((e) => e.name === "Sparkle" && e.x < 250)).toBe(
      true
    );
    expect(
      saved.elements.some((e) => e.text === "Recognized {{customText}}")
    ).toBe(true);

    // Reload: the layout is still there.
    await board.reload();
    await expect(canvas).toBeVisible();
    await board.getByRole("tab", { name: "Layers", exact: true }).click();
    const layers = board.getByRole("list", { name: "Layers, top first" });
    await expect(layers).toContainText("Recognized {{customText}}");
    await expect(layers).toContainText("Sparkle");

    // A background image from the shared media library (ADR 0043): uploaded in the picker (to the
    // harness's local test storage), chosen, inserted and served to the studio.
    const png = await sharp({
      create: {
        width: 1684,
        height: 1190,
        channels: 3,
        background: "#f4efe1",
      },
    })
      .png()
      .toBuffer();
    await board
      .getByRole("button", { name: "Choose a background image", exact: true })
      .click();
    const picker = board.getByRole("dialog", {
      name: "Choose a background image",
    });
    await picker
      .getByLabel("Upload an image to the library", { exact: true })
      .setInputFiles({
        name: "background.png",
        mimeType: "image/png",
        buffer: png,
      });
    await expect(
      picker.getByRole("button", { name: /^background/, pressed: true })
    ).toBeVisible({ timeout: 30_000 });
    await picker.getByRole("button", { name: "Insert", exact: true }).click();
    await expect(
      board.getByLabel("Background fit", { exact: true })
    ).toBeVisible();
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board.getByText("Draft saved.", { exact: true })
    ).toBeVisible();
    const background = (
      (await draft()).draft as {
        background: { imageKey: string | null; imageAsset: { url: string } };
      }
    ).background;
    expect(background.imageKey).toBeNull();
    // Core serves library files itself since 0054 (ADR 0045).
    expect(background.imageAsset.url).toMatch(
      /^\/admin\/media\/[0-9a-f-]{36}\/original$/
    );
    const served = await board.request.get(
      `${CORE}${background.imageAsset.url}`
    );
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/png");

    // The PDF preview opens in a new tab; the endpoint returns a PDF.
    const tab = board.context().waitForEvent("page");
    await board
      .getByRole("button", { name: "Preview PDF", exact: true })
      .click();
    expect((await tab).url()).toMatch(/^blob:/);
    const preview = await board.evaluate(
      async (design) => {
        const response = await fetch("/admin/certificates/templates/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ design }),
        });
        return {
          status: response.status,
          type: response.headers.get("content-type"),
          head: new TextDecoder().decode(
            (await response.arrayBuffer()).slice(0, 5)
          ),
        };
      },
      (await draft()).draft
    );
    expect(preview).toEqual({
      status: 200,
      type: "application/pdf",
      head: "%PDF-",
    });

    // Publish version 1.
    await board.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(
      board.getByText(/^Published: new certificates use this version/)
    ).toBeVisible();
    await expect(board.getByText(/^Published as version 1\./)).toBeVisible();
    expect(await draft()).toMatchObject({
      status: "published",
      published_version: 1,
    });

    // Change the draft, save, then load version 1 back: the studio shows it and keeps saving.
    await board.getByRole("tab", { name: "Elements", exact: true }).click();
    await board
      .getByRole("region", { name: "Decorations", exact: true })
      .getByRole("button", { name: "Add Ribbon", exact: true })
      .click();
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board.getByText("Draft saved.", { exact: true })
    ).toBeVisible();
    await board.getByRole("button", { name: "Load", exact: true }).click();
    await expect(
      board.getByText("Version 1 loaded into the draft.", { exact: true })
    ).toBeVisible();
    const [{ design: version1 }] =
      await db`SELECT design FROM private.certificate_template_versions WHERE template_id = ${template} AND version = 1`;
    expect((await draft()).draft).toEqual(version1);
    await expect(
      board.getByRole("button", { name: "Saved", exact: true })
    ).toBeVisible();
    await board.getByRole("tab", { name: "Layers", exact: true }).click();
    await expect(layers).not.toContainText("Ribbon");
    await board.locator("#tpl-description").fill("For talks and workshops");
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board.getByText("Draft saved.", { exact: true })
    ).toBeVisible();

    // The library shows a rendered thumbnail.
    await open(board, `${CORE}/admin/certificates/templates`);
    const thumbnail = board.getByAltText(`Preview of ${TEMPLATE}`, {
      exact: true,
    });
    await expect(thumbnail).toBeVisible();
    await expect
      .poll(() =>
        thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBeGreaterThan(100);

    // 4. Members, chosen with the Email Centre's filters (combined, with a search), then every match
    // added; and someone outside the Society.
    await db`UPDATE public.members SET category = 'university_student', major = 'electrical' WHERE id = ${HOLDER}`;
    await db`UPDATE public.members SET category = 'university_student', major = 'mechanical' WHERE id = ${MEMBER}`;
    await open(board, `${CORE}/admin/certificates/issue?method=individual`);
    await expect(
      board.getByRole("tab", { name: "Members", exact: true })
    ).toHaveAttribute("aria-selected", "true");
    await board.locator("#issue-person-role").selectOption("speaker");
    const matches = board.getByRole("region", { name: "Matching members" });
    // ADR 0037: the list loads at once with no search text, and never shows the event form's message.
    await expect(matches.getByRole("status")).toHaveText(
      /^\d+ members? match(es)?$/
    );
    await expect(board.getByText(/future date|valid capacity/)).toHaveCount(0);
    // A search alone…
    await board.locator("#issue-member-search").fill("Synthetic");
    await expect(matches).toContainText("Synthetic Waitlist Member");
    await expect(matches).toContainText("event-member@example.test");
    // …and the filters alone, open from the start, with the search empty.
    await board.locator("#issue-member-search").fill("");
    await board
      .getByRole("button", { name: "University Student", exact: true })
      .click();
    await board
      .getByRole("button", { name: "Electrical", exact: true })
      .click();
    await expect(
      board.locator("summary", { hasText: "Filters" })
    ).toContainText("Filters (2 in use)");
    await expect(matches).toContainText("Synthetic Waitlist Member");
    await expect(matches).not.toContainText("event-member@example.test");
    await board.locator("#issue-member-search").fill("Waitlist");
    await expect(matches.getByRole("status")).toHaveText("1 member matches");
    await board
      .getByRole("button", { name: "Add all 1 member", exact: true })
      .click();
    await expect(
      board.getByLabel("Include Synthetic Waitlist Member", { exact: true })
    ).toBeChecked();
    await expect(
      matches.getByRole("button", { name: "Add Synthetic Waitlist Member" })
    ).toHaveText("Added");
    await board
      .getByLabel("External recipient name", { exact: true })
      .fill("Synthetic Guest Speaker");
    await board
      .getByLabel("External recipient email", { exact: true })
      .fill("guest-speaker@example.test");
    await board
      .getByLabel("External recipient email", { exact: true })
      .press("Enter");
    await expect(
      board.getByLabel("Include Synthetic Guest Speaker", { exact: true })
    ).toBeChecked();
    await board
      .locator("#issue-template")
      .selectOption({ label: `${TEMPLATE} (v1) · Society` });
    await board.locator("#issue-title").fill("Certificate of Appreciation");
    await board
      .getByRole("radio", { name: "Profile and email", exact: true })
      .check();
    // The template prints fields nobody has filled in yet.
    const empty = board.getByText(
      /^The template prints these fields, but they would be empty:/
    );
    await expect(empty).toContainText("Custom text");
    await fillDetails(board);
    await expect(empty).toBeHidden();
    await board.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(
      board.getByAltText("Preview of Synthetic Waitlist Member", {
        exact: true,
      })
    ).toBeVisible();
    await board
      .getByRole("button", { name: "Issue 2 certificates", exact: true })
      .click();
    await expect(
      board.getByText("2 certificates created.", { exact: true })
    ).toBeVisible();
    await expect(board.getByText(/^Issued 2 of 2/)).toBeVisible({
      timeout: 60_000,
    });
    const individual =
      await db`SELECT c.id, c.number, c.member_id, c.recipient_email, c.status,
        c.email_status, c.role, c.fields
      FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
      WHERE b.kind = 'individual' AND b.created_by = ${BOARD} ORDER BY c.recipient_name`;
    expect(individual).toHaveLength(2);
    const [guest, holder] = individual;
    expect(guest).toMatchObject({
      member_id: null,
      recipient_email: "guest-speaker@example.test",
      status: "issued",
      role: "speaker",
    });
    expect(holder).toMatchObject({ member_id: HOLDER, status: "issued" });
    for (const c of individual) {
      expect(c.number).toMatch(NUMBER);
      expect(c.fields).toMatchObject({
        certificateTitle: "Certificate of Appreciation",
        activityName: "Synthetic Engineering Talk",
        customText: "for an outstanding contribution",
        signatoryName: "Synthetic President",
      });
    }

    // 5. The external recipient's link: emailed when sending is on, made directly otherwise.
    let token: string;
    if (SENDING) {
      await expect
        .poll(
          async () =>
            (
              await db`SELECT email_status FROM private.issued_certificates WHERE id = ${guest.id}`
            )[0].email_status,
          { timeout: 60_000 }
        )
        .toBe("sent");
      const mail = outbox().find((m) => m.to === "guest-speaker@example.test")!;
      expect(mail.subject).toContain("Certificate of Appreciation");
      expect(mail.text).toContain(guest.number);
      expect(mail.html).toContain('dir="rtl"');
      token = /\/certificates\/download#token=([0-9a-f]{64})/.exec(
        mail.text
      )![1];
      expect(
        outbox().some((m) => m.to === "waitlist-member@example.test")
      ).toBe(true);
    } else {
      // Email stays off: the certificates are issued and their emails wait.
      expect(individual.map((c) => c.email_status)).toEqual([
        "queued",
        "queued",
      ]);
      token = randomBytes(32).toString("hex");
      const [{ result }] =
        await db`SELECT private.cert_link_create(${guest.id}::uuid, ${createHash("sha256").update(token).digest("hex")}) AS result`;
      expect(result.code).toBe("SUCCESS");
    }
    const outsider = await newPage({ acceptDownloads: true });
    await open(outsider, `${WEB}/certificates/download#token=${token}`);
    await expect(
      outsider.getByRole("heading", { name: "Your certificate", exact: true })
    ).toBeVisible();
    await expect(
      outsider.getByText(guest.number, { exact: true })
    ).toBeVisible();
    const linkDownload = outsider.waitForEvent("download");
    await outsider
      .getByRole("button", { name: "Download PDF", exact: true })
      .click();
    const linked = await linkDownload;
    expect(linked.suggestedFilename()).toBe(`certificate-${guest.number}.pdf`);
    expect((await pdfOf(linked)).subarray(0, 5).toString()).toBe("%PDF-");
    await open(
      outsider,
      `${WEB}/certificates/download#token=${"0".repeat(64)}`
    );
    await expect(outsider.getByText(/^This link is not valid\./)).toBeVisible();

    // 6. A list from Excel: validated, duplicates and bad rows reported, the rest issued.
    await open(board, `${CORE}/admin/certificates/issue?method=bulk`);
    await expect(
      board.getByRole("tab", { name: "A list of people", exact: true })
    ).toHaveAttribute("aria-selected", "true");
    await board.locator("#issue-import").setInputFiles({
      name: "recipients.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: workbook([
        ["Name", "Email", "Role"],
        ["Synthetic Member", "event-member@example.test", "volunteer"],
        ["Synthetic List Guest", "list-guest@example.test", ""],
        ["Synthetic Member Again", "EVENT-MEMBER@example.test", ""],
        ["Nobody", "not-an-email", ""],
      ]),
    });
    const report = board.getByText(/^4 rows read; 2 cannot be used\./);
    await expect(report).toBeVisible();
    await expect(report).toContainText(
      "Line 4: duplicate email in the list (event-member@example.test)"
    );
    await expect(report).toContainText("Line 5: invalid email (not-an-email)");
    await expect(
      board.getByLabel("Include Synthetic Member", { exact: true })
    ).toBeChecked();
    await expect(
      board.getByLabel("Role of Synthetic Member", { exact: true })
    ).toHaveValue("volunteer");
    await board
      .locator("#issue-template")
      .selectOption({ label: `${TEMPLATE} (v1) · Society` });
    await board.locator("#issue-title").fill("Certificate of Participation");
    await fillDetails(board);
    await board
      .getByRole("button", { name: "Issue 2 certificates", exact: true })
      .click();
    await expect(board.getByText(/^Issued 2 of 2/)).toBeVisible({
      timeout: 60_000,
    });
    const bulk =
      await db`SELECT c.number, c.recipient_email, c.role, c.status, c.delivery
      FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
      WHERE b.kind = 'bulk' AND b.created_by = ${BOARD} ORDER BY c.recipient_email`;
    expect(bulk).toEqual([
      expect.objectContaining({
        recipient_email: "event-member@example.test",
        role: "volunteer",
        status: "issued",
        delivery: "profile",
      }),
      expect.objectContaining({
        recipient_email: "list-guest@example.test",
        status: "issued",
      }),
    ]);

    // 7. A committee manager: their committee's certificate permissions only.
    const [{ id: media }] =
      await db`SELECT id FROM public.committees WHERE slug = 'media'`;
    [{ id: event }] = await db`INSERT INTO public.events
      (title, description, event_date, committee_id, status, location)
      VALUES ('Synthetic certificate workshop', 'Synthetic event for the certificate flow.',
        now() + interval '3 hours', ${media}, 'published', 'Hall B') RETURNING id`;
    const [{ result: seat }] =
      await db`SELECT private.register_event_member(${MEMBER}::uuid, ${event}::uuid, 'register', NULL) AS result`;
    expect(seat.code).toBe("SUCCESS");
    const manager = await newPage();
    await adminLogin(manager, "event-manager@example.test");
    await open(manager, `${CORE}/admin/certificates/templates`);
    await expect(
      manager.getByRole("link", { name: TEMPLATE, exact: true })
    ).toBeVisible();
    await expect(
      manager.getByRole("button", { name: "New template", exact: true })
    ).toHaveCount(0);
    await follow(
      manager,
      manager.getByRole("link", { name: TEMPLATE, exact: true })
    );
    await expect(
      manager.getByTestId("studio-viewport").locator(".konvajs-content")
    ).toBeVisible();
    await expect(
      manager.getByRole("button", { name: "Add Sparkle", exact: true })
    ).toBeDisabled();
    await expect(
      manager.getByRole("button", { name: /^Save draft$|^Saved$/ })
    ).toHaveCount(0);
    await open(manager, `${CORE}/admin/certificates/issue?event=${event}`);
    await manager.waitForLoadState("networkidle");
    await expect(
      manager.getByRole("tab", { name: "Event participants", exact: true })
    ).toBeVisible();
    await expect(
      manager.getByRole("tab", { name: "One person", exact: true })
    ).toHaveCount(0);
    // Automatic attendance certificates for the manager's event.
    const automation = manager.getByRole("region", {
      name: "Automatic attendance certificates",
    });
    await expect(automation.locator("#auto-event")).toHaveValue(event);
    await automation.locator("#auto-template").selectOption(template);
    await automation.locator("#auto-title").fill("Certificate of Attendance");
    await automation
      .getByLabel("Issue attendance certificates automatically for this event")
      .check();
    await automation
      .getByRole("button", { name: "Save automation", exact: true })
      .click();
    await expect(
      automation.getByText(
        "Saved: attendance now issues certificates automatically.",
        { exact: true }
      )
    ).toBeVisible();
    const [settings] =
      await db`SELECT enabled, template_id, delivery FROM private.certificate_event_settings WHERE event_id = ${event}`;
    expect(settings).toEqual({
      enabled: true,
      template_id: template,
      delivery: "profile",
    });

    // 8. The member checks in with the event QR; the certificate follows on its own.
    await open(manager, `${CORE}/admin/events/${event}/attendance`);
    await manager
      .getByRole("button", { name: "Open check-in", exact: true })
      .click();
    await expect(manager.getByText(/^Check-in open until/)).toBeVisible();
    const qr = (await manager
      .getByAltText(/Attendance QR for/)
      .getAttribute("src"))!;
    const scan = await decodeQr(Buffer.from(qr.split(",")[1], "base64"));
    expect(scan).toMatch(
      new RegExp(`^${WEB}/events/${event}/attendance#checkin=[a-f0-9]{64}$`)
    );
    const member = await newPage({ acceptDownloads: true });
    // `next dev` compiles this route on its first request, longer than the website waits for Core.
    await fetch(`${CORE}/v1/events/${event}`);
    await fetch(`${CORE}/v1/me/events/${event}/attendance`);
    await open(member, scan!);
    await expect(member).toHaveURL(/\/login\?next=/);
    await signIn(member, "event-member@example.test");
    await expect(member).toHaveURL(`${WEB}/events/${event}/attendance`);
    await member
      .getByRole("button", { name: "Confirm Attendance", exact: true })
      .click();
    await expect(
      member.getByText("Your attendance has been recorded.", { exact: true })
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT c.status, c.role, b.kind FROM private.issued_certificates c
              JOIN private.certificate_batches b ON b.id = c.batch_id
              WHERE c.event_id = ${event} AND c.member_id = ${MEMBER}`
          )[0],
        { timeout: 60_000 }
      )
      .toEqual({ status: "issued", role: "attendee", kind: "automatic" });
    const [attendance] =
      await db`SELECT number, fields FROM private.issued_certificates WHERE event_id = ${event} AND member_id = ${MEMBER}`;
    expect(attendance.fields).toMatchObject({
      certificateTitle: "Certificate of Attendance",
      activityName: "Synthetic certificate workshop",
    });

    // 9. The member's profile and Certificates Center, including the list certificate sent to
    // their sign-in email before it was linked to them.
    await open(member, `${WEB}/profile`);
    const card = member.locator("#certificates");
    await expect(
      card.getByRole("heading", { name: "Certificates", exact: true })
    ).toBeVisible();
    await expect(card).toContainText("Certificate of Attendance");
    await expect(card).toContainText(attendance.number);
    await follow(
      member,
      card.getByRole("link", { name: "All certificates", exact: true })
    );
    await expect(member).toHaveURL(`${WEB}/certificates`);
    const records = member.locator("article");
    await expect(records).toHaveCount(2);
    await expect(
      member.getByText("Certificate of Participation")
    ).toBeVisible();
    const [{ member_id: linkedTo }] =
      await db`SELECT member_id FROM private.issued_certificates WHERE number = ${bulk[0].number}`;
    expect(linkedTo).toBe(MEMBER);
    await member
      .getByLabel("Search certificates", { exact: true })
      .fill(attendance.number);
    await expect(records).toHaveCount(1);
    const ownDownload = member.waitForEvent("download");
    await records
      .first()
      .getByRole("button", { name: "Download PDF", exact: true })
      .click();
    const own = await ownDownload;
    expect(own.suggestedFilename()).toBe(
      `certificate-${attendance.number}.pdf`
    );
    expect((await pdfOf(own)).subarray(0, 5).toString()).toBe("%PDF-");

    // 10. Public verification by the QR printed on the certificate, and by number.
    await open(board, `${CORE}/admin/certificates/issued?q=${holder.number}`);
    await follow(
      board,
      board.getByRole("link", { name: holder.number, exact: true })
    );
    await expect(
      board.getByRole("heading", { name: holder.number, exact: true })
    ).toBeVisible();
    const image = await board.request.get(
      `${CORE}/admin/certificates/issued/${holder.id}/pdf?format=png`
    );
    expect(image.status()).toBe(200);
    expect(await decodeQr(await image.body(), true)).toBe(
      `${WEB}/certificates/verify/${holder.number}`
    );
    const anyone = await newPage();
    await open(anyone, `${WEB}/certificates/verify/${holder.number}`);
    await expect(anyone.getByText("Certificate found")).toBeVisible();
    await expect(anyone.getByText("Valid", { exact: true })).toBeVisible();
    await expect(
      anyone.getByText("Synthetic Waitlist Member", { exact: true })
    ).toBeVisible();
    expect(await anyone.content()).not.toContain(
      "waitlist-member@example.test"
    );
    await anyone
      .getByLabel("Certificate number", { exact: true })
      .fill("ES-26-9999-ZZZZZ");
    await anyone.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(
      anyone.getByText("No certificate matches this number", { exact: true })
    ).toBeVisible();

    // 11. Reissue with a reason: a new number, the old one shows as replaced.
    await board.locator("#c-reason").fill("Name spelling corrected");
    await board.getByRole("button", { name: "Reissue", exact: true }).click();
    await board.waitForURL(
      (url) =>
        /\/admin\/certificates\/issued\/[0-9a-f-]{36}$/.test(url.pathname) &&
        !url.pathname.endsWith(holder.id)
    );
    const [replacement] =
      await db`SELECT n.id, n.number, n.status, o.status AS old_status
        FROM private.issued_certificates o JOIN private.issued_certificates n ON n.id = o.replaced_by_id
        WHERE o.id = ${holder.id}`;
    expect(replacement).toMatchObject({ old_status: "revoked" });
    await expect
      .poll(
        async () =>
          (
            await db`SELECT status FROM private.issued_certificates WHERE id = ${replacement.id}`
          )[0].status,
        { timeout: 30_000 }
      )
      .toBe("issued");
    await expect(
      board.getByRole("heading", { name: replacement.number, exact: true })
    ).toBeVisible();
    await open(anyone, `${WEB}/certificates/verify/${holder.number}`);
    await expect(anyone.getByText("Replaced", { exact: true })).toBeVisible();
    await follow(
      anyone,
      anyone.getByRole("link", { name: "Open the replacement" })
    );
    await expect(anyone).toHaveURL(
      `${WEB}/certificates/verify/${replacement.number}`
    );
    await expect(anyone.getByText("Valid", { exact: true })).toBeVisible();

    // 12. Revoke the replacement: verification says so.
    await board.reload();
    await board.locator("#c-reason").fill("Issued in error");
    board.once("dialog", (dialog) => void dialog.accept());
    await board.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(board.getByText("Revoked.", { exact: true })).toBeVisible();
    await open(anyone, `${WEB}/certificates/verify/${replacement.number}`);
    await expect(anyone.getByText("Revoked", { exact: true })).toBeVisible();
    await expect(
      anyone.getByText(
        "This certificate has been withdrawn and is no longer valid.",
        { exact: true }
      )
    ).toBeVisible();

    // 13. The history names everything, with who did it.
    await open(board, `${CORE}/admin/certificates/history`);
    for (const line of [
      `Published “${TEMPLATE}” as version 1`,
      `Reissued ${holder.number} as ${replacement.number}: Name spelling corrected`,
      `Revoked certificate ${replacement.number}: Issued in error`,
      `Certificate ${attendance.number} issued to Synthetic Member after attendance`,
    ])
      await expect(board.getByText(line, { exact: true })).toBeVisible();

    // 14. Arabic, at phone width, without horizontal scrolling.
    await member
      .context()
      .addCookies([{ name: "es-locale", value: "ar", url: WEB }]);
    await member.setViewportSize({ width: 375, height: 850 });
    await open(member, `${WEB}/certificates`);
    await expect(member.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(
      member.getByRole("heading", { name: "شهاداتي", exact: true })
    ).toBeVisible();
    await expect(member.locator("article")).toHaveCount(2);
    expect(
      await member.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1
      )
    ).toBe(true);
  } finally {
    for (const context of contexts) await context.close();
    await db`UPDATE public.members SET category = NULL, major = NULL WHERE id IN (${HOLDER}, ${MEMBER})`.catch(
      () => undefined
    );
    // Leave the shared database as the other specs expect it.
    if (event)
      await db`UPDATE public.events SET archived_at = now() WHERE id = ${event}`.catch(
        () => undefined
      );
    await db`DELETE FROM private.member_registration_attempts WHERE created_at >= ${started}`.catch(
      () => undefined
    );
    await db.end();
  }
});
