import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

// Events with past dates (ADR 0049) and bilingual content (ADR 0050), through the real dashboard,
// database and synthetic Auth: field-by-field messages instead of one generic error; a past event
// in English and Arabic created as a draft, published under Past Events with registration closed;
// a participant added afterwards and recorded as attended. Synthetic data only.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const DAY = 86_400_000;
/** Set to a folder to keep screenshots of the screens. */
const SHOTS = process.env.PAST_EVENTS_SCREENSHOTS;

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  prepare: false,
  max: 2,
});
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
async function adminLogin(page: Page, email: string) {
  await open(page, `${CORE}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
}
/** The date input's value: Asia/Muscat wall-clock time. */
const muscatInput = (date: Date) =>
  new Date(date.getTime() + 4 * 3_600_000).toISOString().slice(0, 16);
const shot = async (page: Page, name: string) => {
  if (SHOTS)
    await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

test.afterAll(async () => {
  await sql.end();
});

test("records a past event in English and Arabic, publishes it under Past Events and adds a participant", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const tag = randomBytes(3).toString("hex");
  const titleEn = `Synthetic past workshop ${tag}`;
  const titleAr = `ورشة تجريبية سابقة ${tag}`;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await adminLogin(page, "event-manager@example.test");
    await open(page, `${CORE}/admin/events/new`);

    // 1. Each problem is named under its field, with a summary; nothing is saved.
    await page.getByLabel("Location", { exact: true }).fill("Synthetic Hall");
    await page.getByRole("switch", { name: "Limit capacity" }).click();
    await page.locator("#event-capacity").fill("0");
    await page
      .getByRole("button", { name: "Create draft", exact: true })
      .click();
    await expect(page.getByText("Correct these 3 fields")).toBeVisible();
    await expect(
      page.getByText(/Enter the title in English, Arabic or both/).first()
    ).toBeVisible();
    await expect(
      page.getByText("Choose the date and time the event starts.").first()
    ).toBeVisible();
    await expect(
      page
        .getByText("Enter the capacity as a whole number of 1 or more.")
        .first()
    ).toBeVisible();
    await expect(page.getByText(/Use a future date/i)).toHaveCount(0);
    await expect(page.locator("#event-title-en")).toBeFocused();
    await shot(page, "1-field-messages");
    expect(
      await sql`SELECT id FROM public.events WHERE title_ar = ${titleAr}`
    ).toHaveLength(0);

    // 2. Both languages (Arabic typed right to left, in its own tab; ADR 0053) and a date 74 days
    // ago. Switching tabs keeps what was typed.
    await page.getByLabel("English Title", { exact: true }).fill(titleEn);
    // A title answers the "at least one title" message at once.
    await expect(
      page.getByText(/Enter the title in English, Arabic or both/)
    ).toHaveCount(0);
    await page
      .getByLabel("English Description", { exact: true })
      .fill("Students built line-following robots.\nTeams of three.");
    await page.getByRole("radio", { name: /العربية/ }).click();
    const titleArInput = page.getByLabel("Arabic Title — عنوان الفعالية");
    await expect(titleArInput).toHaveAttribute("dir", "rtl");
    await titleArInput.fill(titleAr);
    await page
      .getByLabel("Arabic Description — وصف الفعالية")
      .fill("بنى الطلاب روبوتات تتبع الخط.");
    await page.getByRole("radio", { name: /English/ }).click();
    await expect(page.locator("#event-title-en")).toHaveValue(titleEn);
    await page
      .locator("#event-date")
      .fill(muscatInput(new Date(Date.now() - 74 * DAY)));
    await page.locator("#event-capacity").fill("30");
    await expect(page.getByText("This date has passed")).toBeVisible();
    // Corrected fields are no longer marked invalid.
    for (const id of [
      "#event-title-en",
      "#event-title-ar",
      "#event-date",
      "#event-capacity",
    ])
      await expect(page.locator(id)).not.toHaveAttribute(
        "aria-invalid",
        "true"
      );
    await shot(page, "2-bilingual-past");
    await page
      .getByRole("button", { name: "Create draft", exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/events\/[0-9a-f-]{36}$/);
    const id = new URL(page.url()).pathname.split("/").at(-1)!;
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(titleEn);
    await expect(page.locator("#event-title-ar")).toHaveValue(titleAr);
    const [saved] =
      await sql`SELECT title, title_en, title_ar, description_ar, status, event_date < now() AS past
        FROM public.events WHERE id = ${id}`;
    expect(saved).toMatchObject({
      title: titleEn,
      title_en: titleEn,
      title_ar: titleAr,
      description_ar: "بنى الطلاب روبوتات تتبع الخط.",
      status: "draft",
      past: true,
    });

    // 3. A past draft is still a draft, and can be published: it is then "Past".
    await page.getByRole("tab", { name: "Lifecycle", exact: true }).click();
    await expect(
      page.getByText(/Publishing lists it under Past Events/)
    ).toBeVisible();
    await shot(page, "3-publish-past");
    await page
      .getByRole("button", { name: "Publish event", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Mark registration full", exact: true })
    ).toBeDisabled();
    await expect(
      page.getByText(
        "Registration closed when the event started; there is nothing to hold."
      )
    ).toBeVisible();

    // 4. Public registration is closed; the organizer adds who took part, as attended.
    await open(page, `${CORE}/admin/events/${id}/registrations`);
    await page.getByRole("button", { name: "Add participant" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a participant" });
    await dialog.getByLabel("Full name").fill("Synthetic Past Attendee");
    await dialog.getByLabel("Email").fill(`past.${tag}@example.test`);
    await expect(dialog.getByLabel("Attended")).toBeChecked();
    await dialog.getByRole("button", { name: "Add participant" }).click();
    await expect(page.getByText("Participant added")).toBeVisible();
    // The same email again is refused under the email field.
    await dialog.getByLabel("Full name").fill("Synthetic Past Attendee");
    await dialog.getByLabel("Email").fill(`past.${tag}@example.test`);
    await dialog.getByRole("button", { name: "Add participant" }).click();
    await expect(
      dialog.getByText(/already has a registration for this event/)
    ).toBeVisible();
    await shot(page, "4-add-participant");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("Synthetic Past Attendee")).toBeVisible();
    const [registration] =
      await sql`SELECT status, attended, checkin_method FROM public.registrations WHERE event_id = ${id}`;
    expect(registration).toEqual({
      status: "confirmed",
      attended: true,
      checkin_method: "manual",
    });
    expect(
      await sql`SELECT id FROM private.email_campaigns WHERE event_id = ${id}`
    ).toHaveLength(0);

    // 5. Core's public page lists it under Past Events.
    await open(page, `${CORE}/?period=past`);
    await expect(page.getByText(titleEn)).toBeVisible();
    await shot(page, "5-public-past");

    // 6. The website shows it under Past events, in the visitor's language (its Core cache lasts
    // at most 30 seconds), with registration closed.
    const visitor = await browser.newContext();
    try {
      await visitor.addCookies([{ name: "es-locale", value: "en", url: WEB }]);
      const site = await visitor.newPage();
      await expect
        .poll(
          async () => {
            await open(site, `${WEB}/events/${id}`);
            return site
              .getByRole("heading", { level: 1, name: titleEn })
              .count();
          },
          { timeout: 90_000, intervals: [5_000] }
        )
        .toBe(1);
      await expect(
        site.getByText("Students built line-following robots.").first()
      ).toBeVisible();
      await expect(site.getByRole("button", { name: /^Register/ })).toHaveCount(
        0
      );
      await shot(site, "6-website-en");
      await visitor.addCookies([{ name: "es-locale", value: "ar", url: WEB }]);
      await open(site, `${WEB}/events/${id}`);
      await expect(site.getByRole("heading", { level: 1 })).toHaveText(titleAr);
      await expect(
        site.getByText("بنى الطلاب روبوتات تتبع الخط.").first()
      ).toBeVisible();
      await expect(site).toHaveTitle(new RegExp(titleAr));
      await shot(site, "7-website-ar");
      await open(site, `${WEB}/events?when=past`);
      await expect(site.getByText(titleAr).first()).toBeVisible();
      await shot(site, "8-website-past-ar");

      // 7. ADR 0051: the event has a registration and an attendance record. Moving it to next week
      // with an end time is confirmed, not blocked; everything is kept and registration stays
      // closed; the website shows the new time with registration closed.
      await open(page, `${CORE}/admin/events/${id}`);
      const nextWeek = new Date(Date.now() + 7 * DAY);
      nextWeek.setUTCSeconds(0, 0);
      const ends = new Date(nextWeek.getTime() + 2 * 3_600_000);
      await page.locator("#event-date").fill(muscatInput(nextWeek));
      await page.locator("#event-ends").fill(muscatInput(ends));
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      const warning = page.getByRole("dialog", {
        name: "Save the new schedule?",
      });
      await expect(warning).toBeVisible();
      await expect(
        warning.getByText(
          /1 confirmed and waitlisted registration, 1 attendance record and 0 certificates/
        )
      ).toBeVisible();
      await expect(
        warning.getByText("Registration stays closed")
      ).toBeVisible();
      await shot(page, "9-schedule-warning");
      await warning
        .getByRole("button", { name: "Save without emailing", exact: true })
        .click();
      // Where registration stands, beside the method (ADR 0053).
      const state = page
        .getByText("On the website now:")
        .locator("xpath=../..");
      await expect(state).toContainText("Closed");
      await expect(state).toContainText(/choose a later closing date/);
      // The status follows the new date: no longer past.
      await expect(page.getByText(/The event has taken place/)).toHaveCount(0);
      await shot(page, "10-registration-closed");
      const [after] =
        await sql`SELECT e.event_date, e.ends_at, f.closes_at, r.attended
          FROM public.events e JOIN private.registration_forms f ON f.event_id = e.id
          JOIN public.registrations r ON r.event_id = e.id WHERE e.id = ${id}`;
      expect(after.event_date).toEqual(nextWeek);
      expect(after.ends_at).toEqual(ends);
      expect(after.closes_at).not.toBeNull();
      expect(after.attended).toBe(true);
      const [moved] =
        await sql`SELECT changes FROM private.uc02_audit WHERE event_id = ${id}
          AND action = 'event.rescheduled' ORDER BY occurred_at DESC LIMIT 1`;
      expect(moved.changes).toMatchObject({
        wasPast: true,
        nowPast: false,
        registrationKeptClosed: true,
      });
      await visitor.addCookies([{ name: "es-locale", value: "en", url: WEB }]);
      await expect
        .poll(
          async () => {
            await open(site, `${WEB}/events/${id}`);
            return site.getByText("Registration closed").count();
          },
          { timeout: 90_000, intervals: [5_000] }
        )
        .toBeGreaterThan(0);
      await expect(site.getByText("Event completed")).toHaveCount(0);
      await shot(site, "11-website-moved");
    } finally {
      await visitor.close();
    }
  } finally {
    await context.close();
  }
});
