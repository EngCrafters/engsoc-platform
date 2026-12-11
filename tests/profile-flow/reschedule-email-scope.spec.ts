import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";

// Migrations 0044 and 0052 (ADR 0035, ADR 0042) through both real apps, the real database and the
// synthetic Auth service: an organizer moves an event that has registrations, chooses to email the
// participants after previewing who receives it, they are told once, and the
// website shows the new date; then a committee's Chief and Assistant Chief use the Email Centre for
// their committee only, while a society-wide viewer reads without changing anything. With
// EVENT_FLOW_EMAIL=test messages go to the recording test adapter; otherwise sending stays off.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006";
const CHIEF = "91000000-0000-4000-8000-000000000004"; // waitlist-member
const ASSISTANT = "91000000-0000-4000-8000-000000000002"; // event-member
const OUTBOX = join(tmpdir(), "essqu-event-flow-email.jsonl");
const SENDING = process.env.EVENT_FLOW_EMAIL === "test";

async function adminLogin(page: Page, email: string) {
  await page.goto(`${CORE}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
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
const outbox = () =>
  existsSync(OUTBOX)
    ? readFileSync(OUTBOX, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
/** The datetime-local value of a date in Muscat time. */
const muscatInput = (date: Date) =>
  new Date(date.getTime() + 4 * 3_600_000).toISOString().slice(0, 16);

test("an organizer moves an event with registrations; participants are told once and the website shows the new date", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  if (SENDING && existsSync(OUTBOX)) rmSync(OUTBOX);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  let event: string | null = null;
  try {
    const [{ id: media }] =
      await db`SELECT id FROM public.committees WHERE slug = 'media'`;
    const original = new Date(Date.now() + 10 * 86_400_000);
    original.setUTCSeconds(0, 0);
    [{ id: event }] = await db`INSERT INTO public.events
      (title, description, event_date, committee_id, status, location)
      VALUES ('Synthetic Rescheduled Workshop', 'A complete synthetic description.', ${original}, ${media}, 'published', 'Block 6')
      RETURNING id`;
    const [{ result: member }] =
      await db`SELECT private.register_event_member(${CHIEF}::uuid, ${event}::uuid, 'register', NULL) AS result`;
    expect(member.code).toBe("SUCCESS");
    const [{ result: guest }] =
      await db`SELECT private.register_for_event(${event}::uuid, 'Synthetic Guest', 'reschedule-guest@example.test', 'register', '198.51.100.77') AS result`;
    expect(guest.code).toBe("SUCCESS");
    const before =
      await db`SELECT * FROM public.registrations WHERE event_id = ${event} ORDER BY id`;

    // 1. The date is editable with registrations, and the form says the organizer will choose.
    const context = await browser.newContext();
    contexts.push(context);
    const manager = await context.newPage();
    await adminLogin(manager, "event-manager@example.test");
    await open(manager, `${CORE}/admin/events/${event}`);
    const date = manager.getByLabel("Start date and time");
    await expect(date).toBeEditable();
    await expect(
      manager.getByText(
        /choose whether to email the 2 confirmed and waitlisted participants/
      )
    ).toBeVisible();
    await expect(
      manager.getByText(
        "While registrations exist, the event date cannot be moved."
      )
    ).toHaveCount(0);

    // 2. Move it a week later: the dialog shows the change and who would be emailed (ADR 0042),
    // and nothing is saved until the organizer confirms.
    const moved = new Date(original.getTime() + 7 * 86_400_000);
    await date.fill(muscatInput(moved));
    await manager.getByRole("button", { name: "Save changes" }).click();
    const dialog = manager.getByRole("dialog", {
      name: "Save the new schedule?",
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText("2 confirmed and waitlisted registrations")
    ).toBeVisible();
    await expect(
      dialog.getByRole("switch", {
        name: "Email participants about this change",
      })
    ).toBeChecked();
    expect(
      (
        await db`SELECT event_date FROM public.events WHERE id = ${event}`
      )[0].event_date.getTime()
    ).toBe(original.getTime());
    await expect(
      dialog.getByRole("button", { name: "Save and email", exact: true })
    ).toBeDisabled();
    await dialog
      .getByRole("button", { name: "Preview recipients and email" })
      .click();
    await expect(
      dialog.getByText(/^2 people will receive this email\.$/)
    ).toBeVisible({ timeout: 30_000 });
    await dialog
      .getByRole("button", { name: /^Save and email 2 people$/ })
      .click();
    await expect(
      manager.getByText("Participants are being notified")
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      manager.getByText(/The notice is queued for 2 people\./)
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT event_date FROM public.events WHERE id = ${event}`
          )[0].event_date.getTime(),
        { timeout: 30_000 }
      )
      .toBe(moved.getTime());
    // Every registration exactly as it was.
    expect(
      await db`SELECT * FROM public.registrations WHERE event_id = ${event} ORDER BY id`
    ).toEqual(before);
    // One event email through the Email Centre's delivery: the member and the guest (by registration).
    const campaigns =
      await db`SELECT id, event_kind FROM private.email_campaigns WHERE event_id = ${event}`;
    expect(campaigns.map((c) => c.event_kind)).toEqual(["date_changed"]);
    await expect
      .poll(
        async () =>
          (
            await db`SELECT member_id, registration_id FROM private.email_deliveries WHERE campaign_id = ${campaigns[0].id}`
          )
            .map((d) => (d.member_id ? "member" : "guest"))
            .sort(),
        { timeout: 30_000 }
      )
      .toEqual(["guest", "member"]);
    // The fixed ADR 0035 notice is no longer queued; the move is still audited.
    expect(
      await db`SELECT id FROM private.event_change_notices WHERE event_id = ${event}`
    ).toHaveLength(0);
    const [audit] =
      await db`SELECT changes FROM private.uc02_audit WHERE event_id = ${event} AND action = 'event.rescheduled'`;
    expect(audit.changes).toMatchObject({ registrations: 2, notices: 0 });

    // 3. With the test adapter each participant receives it exactly once; otherwise it waits.
    const ours = () =>
      outbox().filter((m) =>
        String(m.subject).includes("Synthetic Rescheduled Workshop")
      );
    if (SENDING) {
      await expect.poll(() => ours().length, { timeout: 60_000 }).toBe(2);
      const sent = ours();
      expect(new Set(sent.map((m) => m.to)).size).toBe(2);
      expect(sent[0].text).toContain("Your registration is kept");
    } else {
      await expect(
        manager.getByText(
          /Email sending is turned off here, so it stays queued/
        )
      ).toBeVisible();
    }

    // 4. The website's event page shows the new date (its Core cache lasts at most 30 seconds).
    const visitor = await (await browser.newContext()).newPage();
    contexts.push(visitor.context());
    const long = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Muscat",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(moved);
    await expect
      .poll(
        async () => {
          await open(visitor, `${WEB}/events/${event}`);
          return visitor.getByText(long, { exact: true }).count();
        },
        { timeout: 90_000, intervals: [5_000] }
      )
      .toBeGreaterThan(0);
  } finally {
    if (event) {
      await db`DELETE FROM private.event_change_notices WHERE event_id = ${event}`.catch(
        () => undefined
      );
      await db`DELETE FROM public.registrations WHERE event_id = ${event}`.catch(
        () => undefined
      );
      await db`UPDATE public.events SET archived_at = now() WHERE id = ${event}`.catch(
        () => undefined
      );
    }
    for (const c of contexts) await c.close();
    await db.end();
  }
});

test("a committee's Chief and Assistant Chief write for their committee only; a viewer reads without changing", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  const page = async () => {
    const c = await browser.newContext();
    contexts.push(c);
    return c.newPage();
  };
  const [{ id: relations, name: relationsName }] =
    await db`SELECT id, name FROM public.committees WHERE slug = 'relations'`;
  const [{ id: affairs }] =
    await db`SELECT id FROM public.committees WHERE slug = 'society-affairs'`;
  try {
    // 1. Board Administration gives Relations the Email Centre for its own committee.
    const board = await page();
    await adminLogin(board, "board-admin@example.test");
    await open(
      board,
      `${CORE}/admin/administration/permissions/committee/${relations}`
    );
    await board.getByLabel("View emails", { exact: true }).check();
    await board.getByLabel("Compose emails", { exact: true }).check();
    for (const key of ["email.view", "email.compose"])
      await board.locator(`select[id$="-${key}-scope"]`).selectOption("own");
    await board.getByRole("button", { name: "Save permissions" }).click();
    await expect(board.getByText("Permissions saved.")).toBeVisible();
    expect(
      (
        await db`SELECT permission, scope FROM private.group_permissions WHERE committee_id = ${relations} ORDER BY permission`
      ).map((r) => `${r.permission}:${r.scope}`)
    ).toEqual(["email.compose:own", "email.view:own"]);
    // The Society Affairs committee may read the Email Centre society-wide (its manager receives it).
    await db`SELECT private.set_group_permissions(${BOARD}::uuid, ${affairs}::uuid, NULL,
      ${db.json([...(await db`SELECT permission AS key, scope FROM private.group_permissions WHERE committee_id = ${affairs}`).map((r) => ({ key: r.key, scope: r.scope })), { key: "email.view", scope: "all" }])},
      ${db.json((await db`SELECT permission AS key, scope FROM private.group_permissions WHERE committee_id = ${affairs}`).map((r) => ({ key: r.key, scope: r.scope })))},
      true, NULL)`;
    for (const [person, position] of [
      [CHIEF, "chief"],
      [ASSISTANT, "assistant_chief"],
    ])
      await db`SELECT private.assign_leadership(${BOARD}::uuid, ${person}::uuid, ${relations}::uuid, NULL, ${position}, NULL)`;
    const [{ n: committeeCount }] =
      await db`SELECT (private.email_audience_preview(${CHIEF}::uuid, '{}'::jsonb, NULL, 0, ${relations}::uuid) ->> 'count')::int AS n`;
    expect(committeeCount).toBeGreaterThanOrEqual(2);

    // 2. The Chief writes as the committee: no Society option, its members only, no sending yet.
    const chief = await page();
    await adminLogin(chief, "waitlist-member@example.test");
    await open(chief, `${CORE}/admin/communications/email`);
    await chief.getByRole("button", { name: "New message" }).click();
    await expect(
      chief.getByRole("heading", { name: "Write a message" })
    ).toBeVisible();
    await expect(chief.locator("#email-scope")).toHaveText(relationsName);
    await expect(
      chief.getByRole("option", { name: /The Society/ })
    ).toHaveCount(0);
    await expect(
      chief.getByText(
        `${committeeCount} selected of ${committeeCount} listed; each receives an individual message.`
      )
    ).toBeVisible();
    await expect(
      chief.getByText(/needs the Send email permission for it/)
    ).toBeVisible();
    await expect(
      chief.getByRole("button", { name: /^Send to \d+ members$/ })
    ).toBeDisabled();
    await expect(
      chief.getByRole("button", { name: "Save as template" })
    ).toHaveCount(0);
    await chief
      .getByLabel("Subject (English)")
      .fill("Synthetic Relations update");
    await chief.getByLabel("Message (English)").fill("Hello {{name}}.");
    await chief.getByRole("button", { name: "Save draft" }).click();
    await expect(chief.getByText("Draft saved.")).toBeVisible();
    const [draft] =
      await db`SELECT id, committee_id FROM private.email_campaigns WHERE subject_en = 'Synthetic Relations update'`;
    expect(draft.committee_id).toBe(relations);

    // 3. The Assistant Chief has the same rights over the committee's draft.
    const assistant = await page();
    await adminLogin(assistant, "event-member@example.test");
    await open(assistant, `${CORE}/admin/communications/email`);
    const row = assistant.getByRole("row", {
      name: /Synthetic Relations update/,
    });
    await expect(row).toContainText(relationsName);
    await row.getByRole("link").click();
    await expect(
      assistant.getByRole("heading", { name: "Write a message" })
    ).toBeVisible();
    await expect(assistant.getByLabel("Subject (English)")).toHaveValue(
      "Synthetic Relations update"
    );

    // 4. A society-wide viewer sees it read-only, with nothing to write or send.
    const viewer = await page();
    await adminLogin(viewer, "project-reviewer@example.test");
    await open(viewer, `${CORE}/admin/communications/email`);
    await expect(
      viewer.getByRole("button", { name: "New message" })
    ).toHaveCount(0);
    await open(viewer, `${CORE}/admin/communications/email/${draft.id}`);
    await expect(
      viewer.getByText(/Only a composer of its scope can edit or send it/)
    ).toBeVisible();
    await expect(viewer.getByLabel("Subject (English)")).toHaveCount(0);

    // 5. With Send email for its own committee, the Chief can send (when a provider is configured).
    await db`SELECT private.set_group_permissions(${BOARD}::uuid, ${relations}::uuid, NULL,
      ${db.json([
        { key: "email.view", scope: "own" },
        { key: "email.compose", scope: "own" },
        { key: "email.send", scope: "own" },
      ])},
      ${db.json([
        { key: "email.compose", scope: "own" },
        { key: "email.view", scope: "own" },
      ])}, true, NULL)`;
    await open(chief, `${CORE}/admin/communications/email/${draft.id}`);
    await expect(
      chief.getByText(/needs the Send email permission for it/)
    ).toHaveCount(0);
    if (!SENDING)
      await expect(
        chief.getByRole("button", { name: /^Send to \d+ members$/ })
      ).toBeDisabled();
    else
      await expect(
        chief.getByRole("button", { name: `Send to ${committeeCount} members` })
      ).toBeEnabled();
  } finally {
    await db`DELETE FROM private.leadership_appointments
      WHERE member_id IN (${CHIEF}, ${ASSISTANT}) AND committee_id = ${relations}`.catch(
      () => undefined
    );
    await db`DELETE FROM private.group_permissions WHERE committee_id = ${relations}`.catch(
      () => undefined
    );
    await db`DELETE FROM private.group_permissions WHERE committee_id = ${affairs} AND permission = 'email.view'`.catch(
      () => undefined
    );
    for (const c of contexts) await c.close();
    await db.end();
  }
});
