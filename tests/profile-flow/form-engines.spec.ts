import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import jsQR from "jsqr";
import postgres from "postgres";
import sharp from "sharp";

// Attendance, communications and certificates on a registration form without an event (ADR 0047),
// through both real apps, the real database and the synthetic Auth and storage services: a committee
// manager gives a standalone form its activity and attendance, turns on the acceptance email and
// certificates on attendance; a member registers on the website, is accepted, checks in with the live
// QR and finds the registration on their profile; another committee sees none of it. With
// EVENT_FLOW_EMAIL=test the email goes through the recording adapter. Synthetic data only.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const MANAGER = "91000000-0000-4000-8000-000000000001"; // event-manager, Media committee
const MEMBER = "91000000-0000-4000-8000-000000000002"; // event-member
const OTHER = "91000000-0000-4000-8000-000000000003"; // other-manager, Finance committee
const BOARD = "91000000-0000-4000-8000-000000000006";
const OUTBOX = join(tmpdir(), "essqu-event-flow-email.jsonl");
const SENDING = process.env.EVENT_FLOW_EMAIL === "test";
/** Set to a folder to keep screenshots of the new screens. */
const SHOTS = process.env.FORM_ENGINES_SCREENSHOTS;

const db = postgres(process.env.TEST_DATABASE_URL!, { prepare: false, max: 2 });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;
async function call(fn: string, ...values: unknown[]): Promise<R> {
  const rows = await db.unsafe(
    `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
    values as never[]
  );
  return rows[0].result as R;
}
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
  await page.waitForLoadState("networkidle");
}
const shot = async (page: Page, name: string) => {
  if (SHOTS)
    await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

// Compile the Core routes the website reads before the browser needs them (`next dev`).
test.beforeAll(async () => {
  test.setTimeout(300_000);
  // The recording adapter appends: count only this run's emails.
  if (SENDING && existsSync(OUTBOX)) rmSync(OUTBOX);
  const none = "00000000-0000-4000-8000-000000000000";
  for (const [method, path] of [
    ["GET", `/v1/forms/${none}`],
    ["GET", "/v1/me/forms"],
    ["GET", `/v1/me/forms/${none}/attendance`],
    ["GET", `/v1/me/forms/${none}/registration`],
    ["POST", `/v1/me/forms/${none}/registrations`],
    ["GET", "/v1/me/events"],
    ["GET", "/v1/me/profile"],
  ])
    await fetch(`${CORE}${path}`, {
      method,
      signal: AbortSignal.timeout(180_000),
    }).catch(() => undefined);
});
test.afterAll(async () => {
  await db.end();
});

test("a standalone form takes attendance, emails its acceptance and issues a certificate", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const contexts: BrowserContext[] = [];
  try {
    const [{ committee_id: media }] =
      await db`SELECT committee_id FROM public.administrative_access WHERE user_id = ${MANAGER} AND revoked_at IS NULL`;
    const template = await call(
      "cert_template_create",
      BOARD,
      "Synthetic programme certificate",
      "participation",
      null,
      null,
      {
        version: 1,
        page: { size: "A4", orientation: "landscape" },
        background: {
          color: "#ffffff",
          gradient: null,
          imageKey: null,
          imageFit: "cover",
        },
        elements: [
          {
            id: "t1",
            type: "text",
            x: 40,
            y: 40,
            width: 400,
            text: "{{recipientName}} {{activityName}}",
            fontFamily: "Inter",
            fontSize: 24,
            bold: false,
            underline: false,
            fill: "#111111",
            align: "center",
            lineHeight: 1.2,
            letterSpacing: 0,
            direction: "ltr",
            rotation: 0,
            opacity: 1,
          },
        ],
      }
    );
    expect(template.code).toBe("SUCCESS");
    expect(
      (await call("cert_template_publish", BOARD, template.id, 1)).code
    ).toBe("SUCCESS");
    const created = await call("form_create", MANAGER, {
      committeeId: media,
      titleEn: "Synthetic training programme",
    });
    const saved = await call("form_save", MANAGER, created.id, 1, {
      draft: { items: [] },
      acceptance: "manual",
      phoneMode: "hidden",
    });
    expect(
      (
        await call(
          "form_publish",
          MANAGER,
          created.id,
          saved.form.revision as number
        )
      ).code
    ).toBe("SUCCESS");
    const form = created.id as string;
    const admin = `${CORE}/admin/forms/${form}`;

    // The organizer: attendance is off and says how to turn it on.
    const organizerContext = await browser.newContext();
    contexts.push(organizerContext);
    const organizer = await organizerContext.newPage();
    organizer.on("dialog", (dialog) => void dialog.accept());
    await open(organizer, `${CORE}/admin/login`);
    await signIn(organizer, "event-manager@example.test");
    await organizer.waitForURL((u) => !u.pathname.startsWith("/admin/login"));
    await open(organizer, `${admin}/attendance`);
    const sections = organizer.getByRole("navigation", {
      name: "Form sections",
    });
    for (const tab of [
      "Responses",
      "Attendance",
      "Communications",
      "Certificates",
      "Settings",
    ])
      await expect(
        sections.getByRole("link", { name: tab, exact: true })
      ).toBeVisible();
    await expect(
      organizer.getByText("This form does not take attendance")
    ).toBeVisible();
    await shot(organizer, "1-attendance-off");
    await open(organizer, `${admin}/settings`);
    await organizer.getByLabel("Starts (optional)").fill("2031-03-10T17:00");
    await organizer.getByLabel("Location (optional)").fill("Synthetic lab 3");
    await organizer.getByRole("switch", { name: /Take attendance/ }).click();
    await shot(organizer, "2-settings");
    await organizer
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect(organizer.getByText("Settings saved.")).toBeVisible();

    // The acceptance email is off until turned on; a form offers no event-only emails.
    await open(organizer, `${admin}/communications`);
    await expect(
      organizer.getByRole("heading", { name: "Emails for this form" })
    ).toBeVisible();
    await expect(organizer.getByText("Event cancelled")).toHaveCount(0);
    const accepted = organizer
      .getByRole("listitem")
      .filter({ hasText: "Registration accepted" });
    await expect(accepted.getByText("Off", { exact: true })).toBeVisible();
    await accepted.getByRole("button", { name: "Settings" }).click();
    await organizer.getByRole("switch", { name: "Send automatically" }).click();
    await organizer.getByRole("button", { name: "Save settings" }).click();
    await expect(accepted.getByText("On", { exact: true })).toBeVisible();
    await shot(organizer, "3-communications");

    // Certificates are off, then issued on attendance.
    await open(organizer, `${admin}/certificates`);
    await expect(
      organizer.getByText("Certificates are off for this form")
    ).toBeVisible();
    await organizer.getByRole("radio", { name: /On attendance/ }).check();
    await organizer
      .getByLabel("Template", { exact: true })
      .selectOption(template.id as string);
    await organizer.getByRole("button", { name: "Save rule" }).click();
    await expect(
      organizer.getByRole("heading", { name: "Issue certificates" })
    ).toBeVisible();

    // The member registers on the website, where the form shows its activity.
    const memberContext = await browser.newContext();
    contexts.push(memberContext);
    const member = await memberContext.newPage();
    await open(
      member,
      `${WEB}/login?next=${encodeURIComponent(`/forms/${form}`)}`
    );
    await signIn(member, "event-member@example.test");
    await expect(member).toHaveURL(`${WEB}/forms/${form}`);
    await expect(member.getByText("Synthetic lab 3")).toBeVisible();
    await expect(
      member.getByRole("link", { name: "Confirm attendance" })
    ).toBeVisible();
    await member.getByRole("button", { name: "Submit registration" }).click();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT status FROM public.registrations WHERE form_id = ${form} AND member_id = ${MEMBER}`
          )[0]?.status
      )
      .toBe("pending");
    await shot(member, "4-website-form");

    // Before the review, check-in says so.
    await open(member, `${WEB}/forms/${form}/attendance`);
    await expect(
      member.getByText(/haven’t accepted your registration yet/)
    ).toBeVisible();

    // Accepting queues the email in the same transaction.
    await open(organizer, `${admin}/responses`);
    await organizer
      .getByRole("checkbox", { name: "Select Synthetic Member" })
      .check();
    await organizer
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await expect(organizer.getByText("1 accepted.")).toBeVisible();
    const [delivery] =
      await db`SELECT c.event_kind, c.origin, d.email FROM private.email_campaigns c
        JOIN private.email_deliveries d ON d.campaign_id = c.id WHERE c.form_id = ${form}`;
    expect(delivery).toEqual({
      event_kind: "accepted",
      origin: "automatic",
      email: "event-member@example.test",
    });
    // (The harness website is http, and emails link to https only: the button is unit tested.)
    if (SENDING)
      await expect
        .poll(
          () =>
            existsSync(OUTBOX)
              ? readFileSync(OUTBOX, "utf8")
                  .split("\n")
                  .filter(
                    (line) =>
                      line.includes("event-member@example.test") &&
                      line.includes("accepted: Synthetic training programme")
                  ).length
              : 0,
          { timeout: 60_000 }
        )
        .toBe(1);

    // The live QR leads to the form's own check-in page.
    await open(organizer, `${admin}/attendance`);
    await organizer
      .getByRole("button", { name: "Open check-in", exact: true })
      .click();
    const image = organizer.getByAltText(/Attendance QR for/).first();
    const scan = async () => {
      const src = (await image.getAttribute("src")) ?? "";
      const raw = await sharp(Buffer.from(src.split(",")[1] ?? "", "base64"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return (
        jsQR(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height)
          ?.data ?? ""
      );
    };
    await expect
      .poll(scan)
      .toMatch(
        new RegExp(`^${WEB}/forms/${form}/attendance#checkin=[0-9a-f]{64}$`)
      );
    await shot(organizer, "5-attendance-live");
    await open(member, "about:blank");
    await open(member, await scan());
    await expect(member).toHaveURL(`${WEB}/forms/${form}/attendance`);
    await shot(member, "6-website-checkin");
    await member
      .getByRole("button", { name: "Confirm Attendance", exact: true })
      .click();
    await expect(
      member.getByText("Your attendance has been recorded.", { exact: true })
    ).toBeVisible();

    // The certificate follows, under the form's own key.
    await expect
      .poll(
        async () =>
          (
            await db`SELECT status, dedupe_key, event_id FROM private.issued_certificates WHERE form_id = ${form}`
          )[0],
        { timeout: 90_000 }
      )
      .toEqual({
        status: "issued",
        dedupe_key: `form:${form}:attendee:${MEMBER}`,
        event_id: null,
      });
    const [{ number }] =
      await db`SELECT number FROM private.issued_certificates WHERE form_id = ${form}`;
    await open(organizer, `${admin}/certificates`);
    await expect(
      organizer.getByRole("link", { name: number as string })
    ).toBeVisible();
    await shot(organizer, "7-certificates");

    // Marking completion, then the member's profile.
    await open(organizer, `${admin}/responses`);
    await organizer
      .getByRole("checkbox", { name: "Select Synthetic Member" })
      .check();
    await organizer.getByRole("button", { name: "Mark completed" }).click();
    await expect(organizer.getByText("1 marked completed.")).toBeVisible();
    await expect(
      organizer.getByText("Completed", { exact: true })
    ).toBeVisible();
    await shot(organizer, "8-responses");
    await open(member, `${WEB}/profile#registrations`);
    const own = member.locator("#registrations");
    await expect(
      own.getByRole("link", { name: /Synthetic training programme/ })
    ).toBeVisible();
    await expect(own.getByText("Completed", { exact: true })).toBeVisible();
    await shot(member, "9-website-profile");

    // Another committee's manager reaches none of it.
    for (const [fn, ...args] of [
      ["form_attendance_session", "read", null, null, null, null],
      ["form_comm_overview"],
      ["cert_form_overview"],
    ] as [string, ...unknown[]][])
      expect((await call(fn, OTHER, form, ...args)).code).toBe("NOT_FOUND");
  } finally {
    for (const context of contexts) await context.close();
  }
});
