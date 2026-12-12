import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";
import { projectContent } from "../fixtures/project-content";

// Registration forms (ADR 0046) through both real apps, the real database and the synthetic Auth
// and storage services: an organizer starts a team competition from a template, publishes it and
// changes its settings; guests register on the website in English and in Arabic (conditions,
// pages, a file, a team); the organizer reviews and exports. An event's custom form is reached
// from the event page, a plain event still registers in its panel, a project page lists its form,
// and a member joins a members-only waitlist, edits and withdraws. Synthetic data only.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const MANAGER = "91000000-0000-4000-8000-000000000001"; // event-manager, Media committee
const MEMBER = "91000000-0000-4000-8000-000000000002"; // event-member
const HOLDER = "91000000-0000-4000-8000-000000000004"; // waitlist-member
const OTHER = "91000000-0000-4000-8000-000000000003"; // other-manager, Finance committee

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
/** Saves this structure and these settings as the manager, then publishes them. */
async function publish(form: string, spec: R) {
  const [{ revision }] =
    await db`SELECT revision FROM private.registration_forms WHERE id = ${form}`;
  const saved = await call("form_save", MANAGER, form, revision, spec);
  expect(saved.code).toBe("SUCCESS");
  const published = await call(
    "form_publish",
    MANAGER,
    form,
    saved.form.revision
  );
  expect(published.code).toBe("SUCCESS");
}
const status = async (form: string, email: string) =>
  (
    await db`SELECT status FROM public.registrations WHERE form_id = ${form} AND attendee_email = ${email}`
  )[0]?.status;

// `next dev` compiles a route on its first request, longer than the website waits for Core (4 s):
// compile the Core routes the website reads before the browser needs them.
test.beforeAll(async () => {
  test.setTimeout(300_000);
  const none = "00000000-0000-4000-8000-000000000000";
  for (const [method, path] of [
    ["GET", `/v1/forms/${none}`],
    ["POST", `/v1/forms/${none}/registrations`],
    ["POST", `/v1/forms/${none}/uploads`],
    ["GET", `/v1/me/forms/${none}/registration`],
    ["POST", `/v1/me/forms/${none}/registrations`],
    ["GET", `/v1/projects/${none}`],
    ["GET", `/v1/projects/${none}/forms`],
    ["GET", `/v1/events/${none}`],
    ["GET", "/v1/events?period=upcoming"],
  ])
    await fetch(`${CORE}${path}`, {
      method,
      signal: AbortSignal.timeout(180_000),
    }).catch(() => undefined);
});

test.afterAll(async () => {
  await db.end();
});

test("a team competition from a template: build, publish, register in English and Arabic, review, export", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const contexts: BrowserContext[] = [];
  try {
    // The organizer starts from the built-in team competition template and publishes it.
    const organizerContext = await browser.newContext({
      acceptDownloads: true,
    });
    contexts.push(organizerContext);
    const organizer = await organizerContext.newPage();
    organizer.on("dialog", (dialog) => void dialog.accept());
    await open(organizer, `${CORE}/admin/login`);
    await signIn(organizer, "event-manager@example.test");
    await organizer.waitForURL((u) => !u.pathname.startsWith("/admin/login"));
    await open(organizer, `${CORE}/admin/forms`);
    await organizer.waitForLoadState("networkidle");
    await organizer
      .getByLabel("Title", { exact: true })
      .fill("Synthetic hackathon");
    await organizer
      .getByLabel("Start from", { exact: true })
      .selectOption({ label: "Competition (team)" });
    await organizer.getByRole("button", { name: "Create and build" }).click();
    await organizer.waitForURL(/\/admin\/forms\/[0-9a-f-]{36}\/build$/);
    await organizer.waitForLoadState("networkidle");
    const form = organizer.url().match(/forms\/([0-9a-f-]{36})\/build/)![1];
    await expect(
      organizer.getByText("Project or idea title").first()
    ).toBeVisible();
    await organizer
      .getByRole("button", { name: "Publish", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT status FROM private.registration_forms WHERE id = ${form}`
          )[0].status
      )
      .toBe("published");

    // Settings: individuals may enter too.
    await open(organizer, `${CORE}/admin/forms/${form}/settings`);
    // The settings are a client component: wait until it has hydrated.
    await organizer.waitForLoadState("networkidle");
    await organizer
      .getByLabel("Individuals or teams", { exact: true })
      .selectOption("either");
    await organizer.getByRole("button", { name: "Save settings" }).click();
    await expect
      .poll(
        async () =>
          (
            await db`SELECT participation FROM private.registration_forms WHERE id = ${form}`
          )[0].participation
      )
      .toBe("either");

    // A second version: a condition, a page and a file question (as the builder saves them).
    const [{ draft }] =
      await db`SELECT draft FROM private.registration_forms WHERE id = ${form}`;
    await publish(form, {
      draft: {
        items: [
          ...draft.items,
          {
            id: "q_e2elaptop1",
            type: "yes_no",
            required: true,
            label: { en: "Need a laptop?", ar: "هل تحتاج إلى حاسوب محمول؟" },
          },
          {
            id: "q_e2eos00001",
            type: "short_text",
            required: true,
            label: { en: "Which operating system?", ar: "أي نظام تشغيل؟" },
            condition: { question: "q_e2elaptop1", op: "equals", value: true },
          },
          { id: "q_e2epage001", type: "page_break" },
          {
            id: "q_e2ecv00001",
            type: "file",
            validation: { types: ["pdf"] },
            label: {
              en: "Upload your CV (optional)",
              ar: "ارفع سيرتك الذاتية",
            },
          },
        ],
      },
    });

    // A guest, in English: the condition, the pages, a file, then pending review.
    const guestContext = await browser.newContext();
    contexts.push(guestContext);
    const guest = await guestContext.newPage();
    await open(guest, `${WEB}/forms/${form}`);
    await expect(
      guest.getByRole("heading", { level: 1, name: "Synthetic hackathon" })
    ).toBeVisible();
    await expect(
      guest.getByText(/The organizers review each registration/)
    ).toBeVisible();
    await guest.getByLabel("Full name").fill("Synthetic Guest Entrant");
    await guest
      .getByRole("textbox", { name: "Email (required)", exact: true })
      .fill("guest.entrant@example.test");
    await guest.getByLabel("Phone number").fill("+968 9123 4567");
    await guest.getByRole("radio", { name: "On my own" }).check();
    await guest.getByLabel(/Project or idea title/).fill("Solar kiosk");
    await guest
      .getByLabel(/Describe your idea/)
      .fill("A kiosk that charges phones from the sun.");
    await guest.getByLabel(/Our team agrees to the competition rules/).check();
    await expect(guest.getByLabel(/Which operating system/)).toHaveCount(0);
    await guest
      .getByRole("group", { name: /Need a laptop/ })
      .getByRole("radio", { name: "Yes" })
      .check();
    await guest.getByLabel(/Which operating system/).fill("Linux");
    await guest.getByRole("button", { name: "Next", exact: true }).click();
    await expect(guest.getByText("Page 2 of 2", { exact: true })).toBeVisible();
    await guest.locator('input[type="file"]').setInputFiles({
      name: "cv.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% synthetic CV\n"),
    });
    await expect(guest.getByText("Uploaded", { exact: true })).toBeVisible();
    await guest.getByRole("button", { name: "Submit registration" }).click();
    await expect(
      guest.getByText(
        "Your registration has been received. The organizers will review it."
      )
    ).toBeVisible();
    const [entry] =
      await db`SELECT id, status, attendee_phone FROM public.registrations
        WHERE form_id = ${form} AND attendee_email = 'guest.entrant@example.test'`;
    expect(entry).toMatchObject({
      status: "pending",
      attendee_phone: "+96891234567",
    });
    const answered =
      await db`SELECT question_id, value FROM private.registration_answers
      WHERE registration_id = ${entry.id} ORDER BY question_id`;
    expect(
      Object.fromEntries(answered.map((a) => [a.question_id, a.value]))
    ).toMatchObject({
      q_ctidea0001: "Solar kiosk",
      q_e2elaptop1: true,
      q_e2eos00001: "Linux",
    });
    const [file] =
      await db`SELECT registration_id, media_type FROM private.registration_uploads WHERE form_id = ${form}`;
    expect(file).toEqual({
      registration_id: entry.id,
      media_type: "application/pdf",
    });

    // A team, in Arabic: right to left, Arabic labels, a teammate.
    const arabicContext = await browser.newContext();
    contexts.push(arabicContext);
    await arabicContext.addCookies([
      { name: "es-locale", value: "ar", url: WEB },
    ]);
    const arabic = await arabicContext.newPage();
    await open(arabic, `${WEB}/forms/${form}`);
    await expect(arabic.locator("html")).toHaveAttribute("dir", "rtl");
    await arabic.getByLabel("الاسم الكامل").fill("قائد الفريق التجريبي");
    // Required fields are named with their mark for assistive technology: "(مطلوب)".
    const arabicEmail = arabic.getByRole("textbox", {
      name: "البريد الإلكتروني (مطلوب)",
      exact: true,
    });
    await arabicEmail.first().fill("team.lead@example.test");
    await arabic.getByLabel("رقم الهاتف").fill("+96892345678");
    await arabic.getByRole("radio", { name: "ضمن فريق" }).check();
    await arabic.getByLabel(/اسم الفريق/).fill("Synthetic Builders");
    await arabic
      .getByRole("textbox", { name: "الاسم (مطلوب)", exact: true })
      .fill("Synthetic Teammate");
    await arabicEmail.nth(1).fill("teammate@example.test");
    await arabic.getByLabel(/عنوان المشروع أو الفكرة/).fill("Desert drone");
    await arabic.getByLabel(/صف فكرتكم/).fill("A drone that maps dunes.");
    await arabic.getByLabel(/يوافق فريقنا على قواعد المسابقة/).check();
    await arabic
      .getByRole("group", { name: /هل تحتاج إلى حاسوب محمول/ })
      .getByRole("radio", { name: "لا" })
      .check();
    await arabic.getByRole("button", { name: "التالي", exact: true }).click();
    await arabic.getByRole("button", { name: "إرسال التسجيل" }).click();
    await expect(
      arabic.getByText("تم استلام تسجيلك، وسيراجعه المنظمون.")
    ).toBeVisible();
    const [team] = await db`SELECT t.name, r.status,
        (SELECT count(*)::int FROM private.registration_team_members m WHERE m.registration_id = r.id) AS members
      FROM private.registration_teams t JOIN public.registrations r ON r.id = t.registration_id
      WHERE r.form_id = ${form}`;
    expect(team).toEqual({
      name: "Synthetic Builders",
      status: "pending",
      members: 1,
    });

    // The organizer accepts one entry, rejects the other and exports the responses.
    await open(organizer, `${CORE}/admin/forms/${form}/responses`);
    await organizer.waitForLoadState("networkidle");
    await organizer.getByLabel("Select Synthetic Guest Entrant").check();
    await organizer
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    await expect
      .poll(() => status(form, "guest.entrant@example.test"))
      .toBe("confirmed");
    await organizer.getByLabel("Select قائد الفريق التجريبي").check();
    await organizer
      .getByRole("button", { name: "Reject", exact: true })
      .click();
    await expect
      .poll(() => status(form, "team.lead@example.test"))
      .toBe("rejected");
    // The default view, and so its export, holds the active responses; "All" adds the rejected team.
    const [active] = await Promise.all([
      organizer.waitForEvent("download"),
      organizer.getByText("Export all (CSV)").click(),
    ]);
    const activeCsv = (await readFile((await active.path())!)).toString("utf8");
    expect(activeCsv).toContain("Solar kiosk");
    expect(activeCsv).toContain("Which operating system?");
    expect(activeCsv).not.toContain("Synthetic Builders");
    await organizer
      .getByRole("navigation", { name: "Response status" })
      .getByRole("link", { name: /^All \(2\)$/ })
      .click();
    await organizer.waitForURL(/status=all/);
    await organizer.waitForLoadState("networkidle");
    const [all] = await Promise.all([
      organizer.waitForEvent("download"),
      organizer.getByText("Export all (CSV)").click(),
    ]);
    const allCsv = (await readFile((await all.path())!)).toString("utf8");
    expect(allCsv).toContain("Synthetic Builders");
    expect(allCsv).toContain("Desert drone");
    // A phone starting with + is escaped so a spreadsheet never reads it as a formula.
    expect(allCsv).toContain(`"'+96891234567"`);
    expect(
      (
        await db`SELECT count(*)::int AS n FROM private.uc02_audit
          WHERE action = 'form.responses_exported' AND changes ->> 'formId' = ${form}`
      )[0].n
    ).toBe(2);
  } finally {
    for (const context of contexts) await context.close();
  }
});

test("event, project and members-only forms on the website; a plain event still registers; scopes hold", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const contexts: BrowserContext[] = [];
  try {
    const [{ id: media }] =
      await db`SELECT id FROM public.committees WHERE slug = 'media'`;

    // An event whose form asks a question, and a plain event.
    const [{ id: clinic }] = await db`INSERT INTO public.events
      (title, description, event_date, committee_id, status, location)
      VALUES ('Synthetic robotics clinic', 'Synthetic event with questions.',
        now() + interval '5 days', ${media}, 'published', 'Lab 2') RETURNING id`;
    const [{ id: clinicForm }] =
      await db`SELECT id FROM private.registration_forms WHERE event_id = ${clinic}`;
    await publish(clinicForm, {
      draft: {
        items: [
          {
            id: "q_e2elevel01",
            type: "dropdown",
            required: true,
            label: { en: "Your level", ar: "مستواك" },
            options: [
              { id: "o_e2ebeg", label: { en: "Beginner", ar: "مبتدئ" } },
              { id: "o_e2eadv", label: { en: "Advanced", ar: "متقدم" } },
            ],
          },
        ],
      },
    });
    const [{ id: lecture }] = await db`INSERT INTO public.events
      (title, description, event_date, committee_id, status)
      VALUES ('Synthetic open lecture', 'Synthetic plain event.',
        now() + interval '6 days', ${media}, 'published') RETURNING id`;

    const guestContext = await browser.newContext();
    contexts.push(guestContext);
    const guest = await guestContext.newPage();

    // The event page shows its form, and the panel leads to it; the form registers for the event.
    await open(guest, `${WEB}/events/${clinic}`);
    await guest.waitForLoadState("networkidle");
    await expect(
      guest.getByText("This event’s registration asks a few questions.")
    ).toBeVisible();
    await guest
      .getByRole("link", { name: "Open the registration form" })
      .click();
    await expect(guest).toHaveURL(`${WEB}/events/${clinic}#registration-form`);
    const embedded = guest.locator("#registration-form");
    await embedded.getByLabel("Full name").fill("Synthetic Clinic Guest");
    await embedded
      .getByRole("textbox", { name: "Email (required)", exact: true })
      .fill("clinic.guest@example.test");
    await embedded.getByLabel(/Your level/).selectOption({ label: "Advanced" });
    await embedded.getByRole("button", { name: "Submit registration" }).click();
    await expect(embedded.getByText("You’re registered.")).toBeVisible();
    // The same form's shareable page names its event.
    await open(guest, `${WEB}/forms/${clinicForm}`);
    await expect(
      guest.getByText("Registration for the event", { exact: true })
    ).toBeVisible();
    await expect(
      guest.getByRole("heading", {
        level: 1,
        name: "Synthetic robotics clinic",
      })
    ).toBeVisible();
    await expect(
      guest.getByRole("link", { name: "View the event" })
    ).toHaveAttribute("href", `/events/${clinic}`);
    const [clinicEntry] =
      await db`SELECT event_id, status FROM public.registrations
      WHERE form_id = ${clinicForm} AND attendee_email = 'clinic.guest@example.test'`;
    expect(clinicEntry).toEqual({ event_id: clinic, status: "confirmed" });

    // A plain event keeps registering in its panel, through its own (default) form.
    await open(guest, `${WEB}/events/${lecture}`);
    await guest.waitForLoadState("networkidle");
    await guest.getByRole("button", { name: "Register", exact: true }).click();
    await guest.getByLabel("Full name").fill("Synthetic Lecture Guest");
    await guest
      .getByLabel("Email", { exact: true })
      .fill("lecture.guest@example.test");
    await guest.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(
      guest.getByText("You’re registered", { exact: true })
    ).toBeVisible();
    const [lectureEntry] = await db`SELECT r.status, f.event_id
      FROM public.registrations r JOIN private.registration_forms f ON f.id = r.form_id
      WHERE r.event_id = ${lecture}`;
    expect(lectureEntry).toEqual({ status: "confirmed", event_id: lecture });

    // A published project lists its form; the form names the project.
    const content = projectContent("Synthetic rover");
    const [{ id: project }] =
      await db`INSERT INTO private.projects (member_id, committee_id, content, status, approved_revision, published_revision, published_content)
      VALUES (${MEMBER}, ${media}, ${db.json(content as never)}, 'approved', 1, 1, ${db.json(content as never)}) RETURNING id`;
    const crew = await call("form_create", MANAGER, {
      committeeId: media,
      titleEn: "Synthetic rover crew",
      projectId: project,
    });
    expect(crew.code).toBe("SUCCESS");
    await publish(crew.id, {
      draft: {
        items: [
          {
            id: "q_e2eskill01",
            type: "short_text",
            required: true,
            label: { en: "Your skills", ar: "مهاراتك" },
          },
        ],
      },
    });
    await open(guest, `${WEB}/projects/${project}`);
    await guest.getByRole("link", { name: /Synthetic rover crew/ }).click();
    await expect(guest).toHaveURL(`${WEB}/forms/${crew.id}`);
    await expect(
      guest.getByText("Registration for the project", { exact: true })
    ).toBeVisible();
    await expect(
      guest.getByRole("link", { name: "View the project" })
    ).toHaveAttribute("href", `/projects/${project}`);

    // A members-only form with one seat, already taken: a member joins its waitlist.
    const circle = await call("form_create", MANAGER, {
      committeeId: media,
      titleEn: "Synthetic study circle",
    });
    await publish(circle.id, {
      draft: {
        items: [
          {
            id: "q_e2etopic01",
            type: "long_text",
            required: true,
            label: {
              en: "What would you like to study?",
              ar: "ماذا تود أن تدرس؟",
            },
          },
        ],
      },
      capacity: 1,
      waitlist: true,
      audience: "members",
      allowEdit: true,
      allowWithdraw: true,
      phoneMode: "hidden",
    });
    const seat = await call("form_register", circle.id, HOLDER, null, {
      answers: { q_e2etopic01: "Statics" },
    });
    expect(seat.code).toBe("SUCCESS");

    const memberContext = await browser.newContext();
    contexts.push(memberContext);
    const member = await memberContext.newPage();
    await open(member, `${WEB}/forms/${circle.id}`);
    await expect(
      member.getByText(/This form is for Society members/)
    ).toBeVisible();
    await member.getByRole("link", { name: "Sign in to register" }).click();
    await expect(member).toHaveURL(/\/login\?next=/);
    await signIn(member, "event-member@example.test");
    await expect(member).toHaveURL(`${WEB}/forms/${circle.id}`);
    await expect(
      member.getByText(/You’re registering as Synthetic Member/)
    ).toBeVisible();
    await expect(
      member.getByText(/All places are taken. You can still join the waitlist/)
    ).toBeVisible();
    await member
      .getByLabel(/What would you like to study/)
      .fill("Thermodynamics");
    await member.getByRole("button", { name: "Join the waitlist" }).click();
    await expect(
      member.getByText(/You’re on the waitlist\. You’ll be offered a place/)
    ).toBeVisible();
    await expect(
      member.getByText("On the waitlist", { exact: true })
    ).toBeVisible();
    await member.getByRole("button", { name: "Edit my answers" }).click();
    await member
      .getByLabel(/What would you like to study/)
      .fill("Fluid mechanics");
    await member.getByRole("button", { name: "Save changes" }).click();
    await expect(
      member.getByText("Your answers have been saved.")
    ).toBeVisible();
    await expect(
      member.getByText("Fluid mechanics", { exact: true })
    ).toBeVisible();
    const [waiting] =
      await db`SELECT r.status, a.value FROM public.registrations r
      JOIN private.registration_answers a ON a.registration_id = r.id
      WHERE r.form_id = ${circle.id} AND r.member_id = ${MEMBER}`;
    expect(waiting).toEqual({ status: "waitlisted", value: "Fluid mechanics" });
    await member
      .getByRole("button", { name: "Withdraw my registration" })
      .click();
    await member.getByRole("button", { name: "Withdraw", exact: true }).click();
    await expect(
      member.getByText("Your registration has been withdrawn.")
    ).toBeVisible();
    expect(
      (
        await db`SELECT status FROM public.registrations WHERE form_id = ${circle.id} AND member_id = ${MEMBER}`
      )[0].status
    ).toBe("withdrawn");

    // Another committee's manager sees none of Media's forms.
    expect((await call("form_get", OTHER, circle.id)).code).not.toBe("SUCCESS");
    const otherContext = await browser.newContext();
    contexts.push(otherContext);
    const other = await otherContext.newPage();
    await open(other, `${CORE}/admin/login`);
    await signIn(other, "other-manager@example.test");
    await other.waitForURL((u) => !u.pathname.startsWith("/admin/login"));
    await open(other, `${CORE}/admin/forms`);
    await expect(
      other.getByRole("heading", { name: "Registration forms" })
    ).toBeVisible();
    await expect(other.getByText("Synthetic study circle")).toHaveCount(0);
    await expect(other.getByText("Synthetic robotics clinic")).toHaveCount(0);
  } finally {
    for (const context of contexts) await context.close();
  }
});
