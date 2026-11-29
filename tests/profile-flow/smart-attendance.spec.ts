import { inflateRawSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import jsQR from "jsqr";
import postgres from "postgres";
import sharp from "sharp";

// Smart QR attendance (Development Cycle 3.1, ADR 0032) through both real apps, the real database
// and the synthetic Auth service: an organizer sets open attendance and opens check-in; a member
// who never registered scans the live QR while signed out, signs in, returns and checks in as a
// walk-in; a registered member shows their pass from the profile and the organizer scans it; the
// statistics, filters, both exports and the history follow; pause, resume and close behave.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const MANAGER = "91000000-0000-4000-8000-000000000001";
const WALKER = "91000000-0000-4000-8000-000000000002"; // event-member, not registered
const HOLDER = "91000000-0000-4000-8000-000000000004"; // waitlist-member, registered here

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
async function decode(dataUrl: string) {
  const raw = await sharp(Buffer.from(dataUrl.split(",")[1], "base64"))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height)
    ?.data;
}
/** The worksheet of an .xlsx, read from the ZIP's central directory. */
function sheetOf(file: Buffer) {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = file.readUInt32LE(end + 16);
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    const size = file.readUInt32LE(at + 20);
    const length = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    const name = file.subarray(at + 46, at + 46 + length).toString("utf8");
    if (name === "xl/worksheets/sheet1.xml") {
      const start = local + 30 + file.readUInt16LE(local + 26);
      return inflateRawSync(file.subarray(start, start + size)).toString(
        "utf8"
      );
    }
    at += 46 + length;
  }
  return "";
}
const stat = (page: Page, name: string) =>
  page
    .locator("div.rounded-lg.border.p-4")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator("p.text-2xl");

test("open attendance: walk-in by event QR after sign-in, pass scan, live figures, exports, history, pause/resume", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  const [{ started }] = await db`SELECT clock_timestamp() AS started`;
  let event = "";
  try {
    const [{ id: media }] =
      await db`SELECT id FROM public.committees WHERE slug = 'media'`;
    [{ id: event }] = await db`INSERT INTO public.events
      (title, description, event_date, committee_id, status, location)
      VALUES ('Smart attendance rehearsal', 'Synthetic event for the attendance flow.',
        now() + interval '3 hours', ${media}, 'published', 'Hall A') RETURNING id`;
    const [{ result: seat }] =
      await db`SELECT private.register_event_member(${HOLDER}::uuid, ${event}::uuid, 'register', NULL) AS result`;
    expect(seat.code).toBe("SUCCESS");

    // The organizer: open attendance, then open check-in now.
    const organizerContext = await browser.newContext({
      acceptDownloads: true,
    });
    contexts.push(organizerContext);
    const organizer = await organizerContext.newPage();
    await open(organizer, `${CORE}/admin/login`);
    await signIn(organizer, "event-manager@example.test");
    await organizer.waitForURL((u) => !u.pathname.startsWith("/admin/login"));
    await open(organizer, `${CORE}/admin/events/${event}/attendance`);
    await expect(
      organizer.getByText("Check-in closed", { exact: true })
    ).toBeVisible();
    await organizer.getByRole("radio", { name: /Open attendance/ }).check();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT mode FROM private.event_checkin_sessions WHERE event_id=${event}`
          )[0]?.mode
      )
      .toBe("open");
    await organizer
      .getByRole("button", { name: "Open check-in", exact: true })
      .click();
    await expect(organizer.getByText(/^Check-in open until/)).toBeVisible();
    const scan = await decode(
      (await organizer.getByAltText(/Attendance QR for/).getAttribute("src"))!
    );
    expect(scan).toMatch(
      new RegExp(`^${WEB}/events/${event}/attendance#checkin=[a-f0-9]{64}$`)
    );

    // A member who never registered scans while signed out: sign-in, then back to check-in.
    const walkerContext = await browser.newContext();
    contexts.push(walkerContext);
    const walker = await walkerContext.newPage();
    await open(walker, scan!);
    await expect(walker).toHaveURL(/\/login\?next=/);
    expect(walker.url()).not.toContain("checkin");
    await signIn(walker, "event-member@example.test");
    await expect(walker).toHaveURL(`${WEB}/events/${event}/attendance`);
    await expect(
      walker.getByText(/^Open attendance: any signed-in/)
    ).toBeVisible();
    await walker
      .getByRole("button", { name: "Confirm Attendance", exact: true })
      .click();
    await expect(
      walker.getByText("Your attendance has been recorded as a walk-in.", {
        exact: true,
      })
    ).toBeVisible();
    const [walked] =
      await db`SELECT walk_in, attended, checkin_method, status FROM public.registrations
        WHERE event_id=${event} AND member_id=${WALKER}`;
    expect(walked).toEqual({
      walk_in: true,
      attended: true,
      checkin_method: "qr",
      status: "confirmed",
    });
    await walker.reload();
    await expect(
      walker.getByText("Your attendance was already recorded.", { exact: true })
    ).toBeVisible();

    // A registered member shows the pass from their profile; the organizer scans it.
    const holderContext = await browser.newContext();
    contexts.push(holderContext);
    const holder = await holderContext.newPage();
    await open(holder, `${WEB}/login?next=${encodeURIComponent("/profile")}`);
    await signIn(holder, "waitlist-member@example.test");
    await expect(holder).toHaveURL(`${WEB}/profile`);
    await holder
      .getByRole("button", { name: "Show my check-in pass", exact: true })
      .click();
    const passImage = holder.getByAltText("Check-in pass QR code", {
      exact: true,
    });
    await expect(passImage).toBeVisible();
    await expect(
      holder.getByText("Synthetic Waitlist Member", { exact: true }).last()
    ).toBeVisible();
    const token = await decode((await passImage.getAttribute("src"))!);
    expect(token).toMatch(new RegExp(`^ESSQU-P1\\.${HOLDER}\\.[0-9a-f]{32}$`));
    // A handheld scanner types the pass and presses Enter.
    await organizer
      .getByLabel("Member pass code", { exact: true })
      .fill(token!);
    await organizer
      .getByLabel("Member pass code", { exact: true })
      .press("Enter");
    await expect(
      organizer.getByText("Synthetic Waitlist Member checked in.", {
        exact: true,
      })
    ).toBeVisible();
    await organizer
      .getByLabel("Member pass code", { exact: true })
      .fill(`  ${token}  `);
    await organizer
      .getByRole("button", { name: "Check in pass", exact: true })
      .click();
    await expect(
      organizer.getByText("Synthetic Waitlist Member was already checked in.", {
        exact: true,
      })
    ).toBeVisible();
    await organizer
      .getByLabel("Member pass code", { exact: true })
      .fill(`ESSQU-P1.${HOLDER}.${"0".repeat(32)}`);
    await organizer
      .getByLabel("Member pass code", { exact: true })
      .press("Enter");
    await expect(
      organizer.getByText("This is not a valid member pass.", { exact: true })
    ).toBeVisible();
    const [scanned] =
      await db`SELECT attended, checkin_method, walk_in FROM public.registrations
        WHERE event_id=${event} AND member_id=${HOLDER}`;
    expect(scanned).toEqual({
      attended: true,
      checkin_method: "pass",
      walk_in: false,
    });
    const [{ actor }] =
      await db`SELECT actor_user_id AS actor FROM private.uc02_audit
        WHERE event_id=${event} AND action='attendance.pass_scanned'`;
    expect(actor).toBe(MANAGER);

    // Live figures (refreshed every few seconds while check-in is live), filters and the table.
    await expect(stat(organizer, "Registered")).toHaveText("1", {
      timeout: 20_000,
    });
    await expect(stat(organizer, "Attended")).toHaveText("2");
    await expect(stat(organizer, "Absent")).toHaveText("0");
    await expect(stat(organizer, "Walk-ins")).toHaveText("1");
    await expect(
      organizer.getByText(
        /100% of registered members attended · Event QR 1 · Member pass 1 · Manual 0/
      )
    ).toBeVisible();
    await organizer
      .getByLabel("Status", { exact: true })
      .selectOption("walk_in");
    await organizer
      .getByRole("button", { name: "Refresh", exact: true })
      .click();
    const walkRow = organizer
      .getByRole("row")
      .filter({ hasText: "event-member@example.test" });
    await expect(walkRow).toContainText("Walk-in");
    await expect(walkRow).toContainText("Attended · QR");
    await expect(
      organizer
        .getByRole("row")
        .filter({ hasText: "waitlist-member@example.test" })
    ).toHaveCount(0);
    await organizer.getByLabel("Status", { exact: true }).selectOption("all");
    await organizer
      .getByRole("button", { name: "Refresh", exact: true })
      .click();
    await expect(
      organizer
        .getByRole("row")
        .filter({ hasText: "waitlist-member@example.test" })
    ).toContainText("Attended · pass");

    // Both exports.
    const excel = organizer.waitForEvent("download");
    await organizer
      .getByRole("button", { name: "Export attendance Excel", exact: true })
      .click();
    const workbook = await excel;
    expect(workbook.suggestedFilename()).toBe(`attendance-${event}.xlsx`);
    const sheet = sheetOf(await readFile((await workbook.path())!));
    expect(sheet).toContain("Synthetic Member");
    expect(sheet).toContain("Walk-in");
    expect(sheet).toContain("Member pass");
    const csvDownload = organizer.waitForEvent("download");
    await organizer
      .getByRole("button", { name: "Export attendance CSV", exact: true })
      .click();
    const csv = await readFile((await (await csvDownload).path())!, "utf8");
    expect(csv).toContain('"walk-in"');
    expect(csv).toContain('"pass"');
    const formats = (
      await db`SELECT changes->>'format' AS format FROM private.uc02_audit
        WHERE event_id=${event} AND action='attendance.exported' ORDER BY occurred_at`
    ).map((r) => r.format);
    expect(formats).toEqual(["xlsx", "csv"]);

    // The history names what happened, newest first.
    const history = organizer.getByRole("region", {
      name: "Attendance history",
    });
    await expect(
      history.getByText(
        "Checked in by scanning the member pass · Synthetic Waitlist Member",
        { exact: true }
      )
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      history.getByText("Walk-in · Event QR · Synthetic Member", {
        exact: true,
      })
    ).toBeVisible();
    await expect(
      history.getByText("Set attendance to Open attendance", { exact: true })
    ).toBeVisible();

    // Pause stops scanning; resume and close.
    await organizer
      .getByRole("button", { name: "Pause check-in", exact: true })
      .click();
    await expect(
      organizer.getByText(/^Check-in paused · closes/)
    ).toBeVisible();
    await expect(
      organizer.getByLabel("Member pass code", { exact: true })
    ).toBeDisabled();
    const [{ result: refused }] =
      await db`SELECT private.confirm_member_attendance(${HOLDER}::uuid, ${event}::uuid, ${"a".repeat(64)}) AS result`;
    expect(refused.code).toBe("SUCCESS"); // already attended: a read, not a write
    await organizer
      .getByRole("button", { name: "Resume check-in", exact: true })
      .click();
    await expect(organizer.getByText(/^Check-in open until/)).toBeVisible();
    await organizer
      .getByRole("button", { name: "Close check-in", exact: true })
      .click();
    await expect(
      organizer.getByText("Check-in closed", { exact: true })
    ).toBeVisible();
    const operations = (
      await db`SELECT changes->>'operation' AS op FROM private.uc02_audit
        WHERE event_id=${event} AND action='attendance.session_changed' ORDER BY occurred_at`
    ).map((r) => r.op);
    expect(operations).toEqual(["open", "pause", "resume", "close"]);

    // Arabic, at phone width, without horizontal scrolling.
    await walkerContext.addCookies([
      { name: "es-locale", value: "ar", url: WEB },
    ]);
    await walker.setViewportSize({ width: 375, height: 850 });
    await open(walker, `${WEB}/events/${event}/attendance`);
    await expect(walker.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(
      walker.getByText("تم تسجيل حضورك سابقًا.", { exact: true })
    ).toBeVisible();
    expect(
      await walker.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1
      )
    ).toBe(true);
  } finally {
    for (const context of contexts) await context.close();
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
