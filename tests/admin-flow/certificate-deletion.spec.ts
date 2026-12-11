import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

// Permanent certificate deletion and the event deletion it unblocks (ADR 0048), through the real
// dashboard, database and synthetic Auth: a Committee Manager is offered no deletion; Board
// Administration deletes one certificate from its menu, finds an event blocked by its
// certificates, follows the link to them, deletes them together, and then deletes the event.
// Verification, profiles and the audit follow. Synthetic data only.
const CORE = "http://127.0.0.1:3600";
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006";
const MANAGER = "91000000-0000-4000-8000-000000000001"; // event-manager, Media committee
const MEMBER = "91000000-0000-4000-8000-000000000002";
const HOLDER = "91000000-0000-4000-8000-000000000004";
const TITLE = "Synthetic deletion workshop";
/** Set to a folder to keep screenshots of the screens. */
const SHOTS = process.env.CERTIFICATE_DELETION_SCREENSHOTS;

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  prepare: false,
  max: 2,
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;
async function call(fn: string, ...values: unknown[]): Promise<R> {
  const rows = await sql.unsafe(
    `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
    values as never[]
  );
  return rows[0].result as R;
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
async function adminLogin(page: Page, email: string) {
  await open(page, `${CORE}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
}
const shot = async (page: Page, name: string) => {
  if (SHOTS)
    await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};
const rendered = async (ids: string[]) => {
  for (const id of ids) await call("cert_process_complete", id, true, null);
};

test.afterAll(async () => {
  await sql.end();
});

test("certificates are deleted for good, singly and together, and their event can then be deleted", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const [{ committee_id: media }] =
    await sql`SELECT committee_id FROM public.administrative_access WHERE user_id = ${MANAGER} AND revoked_at IS NULL`;
  const template = await call(
    "cert_template_create",
    BOARD,
    "Synthetic deletion certificate",
    "attendance",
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
          text: "{{recipientName}}",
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
  expect(
    (await call("cert_template_publish", BOARD, template.id, 1)).code
  ).toBe("SUCCESS");
  // An archived event with two attendance certificates, and one certificate of its own.
  const [{ id: event }] = await sql`INSERT INTO public.events
      (title, description, event_date, committee_id, status)
      VALUES (${TITLE}, 'Synthetic event.', now() - interval '2 days', ${media}, 'published') RETURNING id`;
  for (const person of [MEMBER, HOLDER])
    await sql`INSERT INTO public.registrations (event_id, member_id, attendee_name, attendee_email, status)
      SELECT ${event}, id, full_name, email, 'confirmed' FROM public.members WHERE id = ${person}`;
  const registrations =
    await sql`SELECT id FROM public.registrations WHERE event_id = ${event}`;
  const eventIssue = await call("cert_issue_with_email", BOARD, {
    kind: "event",
    templateId: template.id,
    eventId: event,
    delivery: "profile",
    title: "",
    recipients: registrations.map((r) => ({
      registrationId: r.id,
      role: "participant",
    })),
  });
  expect(eventIssue.code).toBe("SUCCESS");
  const single = await call("cert_issue_with_email", BOARD, {
    kind: "individual",
    templateId: template.id,
    committeeId: media,
    delivery: "profile",
    title: "Certificate of Appreciation",
    values: { activityName: "Synthetic volunteering" },
    recipients: [{ memberId: MEMBER, role: "volunteer" }],
  });
  expect(single.code).toBe("SUCCESS");
  await rendered([...eventIssue.certificateIds, ...single.certificateIds]);
  await sql`UPDATE public.events SET archived_at = now() WHERE id = ${event}`;
  const numbers = (
    await sql`SELECT id, number FROM private.issued_certificates
      WHERE id = ANY (${[...eventIssue.certificateIds, ...single.certificateIds]})`
  ).reduce<Record<string, string>>((m, r) => ({ ...m, [r.id]: r.number }), {});
  const singleNumber = numbers[single.certificateIds[0]];

  // A Committee Manager sees their committee's certificates but is offered no deletion.
  const managerContext = await browser.newContext();
  const manager = await managerContext.newPage();
  await adminLogin(manager, "event-manager@example.test");
  await open(manager, `${CORE}/admin/certificates/issued?q=${singleNumber}`);
  await expect(manager.getByRole("link", { name: singleNumber })).toBeVisible();
  await manager
    .getByRole("button", { name: `Actions for ${singleNumber}` })
    .click();
  await expect(
    manager.getByRole("menuitem", { name: /Delete permanently/ })
  ).toHaveCount(0);
  await expect(
    manager.getByText("Select certificates to delete them permanently.")
  ).toHaveCount(0);
  await managerContext.close();

  const boardContext = await browser.newContext();
  const board = await boardContext.newPage();
  await adminLogin(board, "board-admin@example.test");

  // One certificate from its menu, confirmed with its number.
  await open(board, `${CORE}/admin/certificates/issued?q=${singleNumber}`);
  await board
    .getByRole("button", { name: `Actions for ${singleNumber}` })
    .click();
  await board.getByRole("menuitem", { name: /Delete permanently/ }).click();
  const dialog = board.getByRole("alertdialog");
  await expect(
    dialog.getByText("Delete this certificate permanently?")
  ).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Type the certificate number/).fill(singleNumber);
  await shot(board, "1-single");
  await confirm.click();
  await expect(
    board.getByText("1 certificate deleted permanently.")
  ).toBeVisible();
  await expect(board.getByText("No certificates match.")).toBeVisible();
  expect((await call("cert_verify", singleNumber, null)).code).toBe(
    "NOT_FOUND"
  );

  // The event is blocked by its two certificates; the dialog links to them.
  await open(board, `${CORE}/admin/events/${event}`);
  await board.getByRole("tab", { name: "Lifecycle" }).click();
  await board.getByRole("button", { name: "Delete permanently" }).click();
  await expect(
    dialog.getByText(/2 certificates were issued for this event/)
  ).toBeVisible();
  await shot(board, "2-event-blocked");
  await dialog
    .getByRole("link", { name: "Open the event's 2 certificates" })
    .click();
  await board.waitForURL(`${CORE}/admin/certificates/issued?event=${event}`);
  await board.waitForLoadState("networkidle");
  await expect(board.getByText("One event's certificates")).toBeVisible();
  await expect(
    board.getByText("2 certificates", { exact: true })
  ).toBeVisible();

  // Both together, confirmed with how many.
  await board
    .getByRole("checkbox", {
      name: "Select every certificate on this page you may delete",
    })
    .check();
  await expect(board.getByText("2 selected")).toBeVisible();
  await board
    .getByLabel("Selected certificates")
    .getByRole("button", { name: "Delete permanently" })
    .click();
  await expect(
    dialog.getByText("Delete 2 certificates permanently?")
  ).toBeVisible();
  await dialog.getByLabel(/Type the number of certificates/).fill("2");
  await shot(board, "3-bulk");
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(
    board.getByText("2 certificates deleted permanently.")
  ).toBeVisible();
  await expect(board.getByText("No certificates match.")).toBeVisible();
  for (const id of eventIssue.certificateIds as string[])
    expect((await call("cert_verify", numbers[id], null)).code).toBe(
      "NOT_FOUND"
    );
  expect(
    ((await call("cert_member_list", MEMBER)).certificates as R[]).filter((c) =>
      Object.values(numbers).includes(c.number)
    )
  ).toEqual([]);

  // Now the event goes, with its empty batch; the history keeps all three deletions and the event's.
  await open(board, `${CORE}/admin/events/${event}`);
  await board.getByRole("tab", { name: "Lifecycle" }).click();
  await board.getByRole("button", { name: "Delete permanently" }).click();
  await expect(dialog.getByText(/1 issuing record/)).toBeVisible();
  await dialog.getByLabel(/Type the event title/).fill(TITLE);
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await board.waitForURL(`${CORE}/admin/events`);
  expect(
    await sql`SELECT 1 FROM public.events WHERE id = ${event}`
  ).toHaveLength(0);
  expect(
    await sql`SELECT 1 FROM private.certificate_batches WHERE event_id = ${event}`
  ).toHaveLength(0);
  expect(
    (
      await sql`SELECT count(*)::int AS n FROM private.uc02_audit
        WHERE action = 'certificate.deleted' AND actor_user_id = ${BOARD}
          AND changes ->> 'certificateId' = ANY (${Object.keys(numbers)})`
    )[0].n
  ).toBe(3);
  expect(
    await sql`SELECT 1 FROM private.uc02_audit WHERE event_id = ${event} AND action = 'event.deleted'`
  ).toHaveLength(1);
  // The template stays.
  expect(
    await sql`SELECT 1 FROM private.certificate_templates WHERE id = ${template.id}`
  ).toHaveLength(1);
  await boardContext.close();
});
