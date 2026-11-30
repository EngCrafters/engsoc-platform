import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";

// Registration in two steps with committee enrollment (ADRs 0036 and 0038, migrations 0045 and 0048),
// through both apps, the real database and the synthetic Auth service. Board Administration describes
// a committee in English and Arabic and closes one of its teams on the dashboard; a visitor reads a
// page note that matches the settings in force, fills the unchanged first step, discovers the
// committees, picks a committee and an open team with the searchable choice, goes back and forth
// without losing anything, and registers once; the result screen states the membership, the account
// and the committee separately. A committee closed meanwhile is refused at submission. With no
// approval, confirming the email puts the member on the roster with the team; from the profile they
// leave the team, then the committee. Every person is synthetic.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const AUTH = "http://127.0.0.1:3602";
const password = "Synthetic-test-password-42!";

/** `next dev` may reload a page while compiling it; retry an aborted navigation once. */
async function open(page: Page, url: string) {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    await page.goto(url);
  }
}
async function adminLogin(page: Page, email: string) {
  await page.goto(`${CORE}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
}
async function fillDetails(
  page: Page,
  person: { name: string; email: string }
) {
  await page.getByLabel("Full name", { exact: true }).fill(person.name);
  await page.getByLabel("Email address", { exact: true }).fill(person.email);
  await page
    .getByRole("radio", { name: "Industry Professional", exact: true })
    .check({ force: true }); // a styled chip: its label text takes the click
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByLabel(/I confirm that these details are mine/).check();
}
async function inboxLink(page: Page, email: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const mail = (await (
      await page.request.get(`${AUTH}/__test__/inbox`)
    ).json()) as {
      to: string;
      type: string;
      link?: string;
    }[];
    const found = mail.find((m) => m.to === email && m.type === "signup");
    if (found?.link) return found.link;
    await page.waitForTimeout(250);
  }
  throw new Error(`No signup email for ${email}`);
}
const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );

test("two-step registration with a committee and team: settings, discovery, eligibility, the result, the roster and the profile", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  const page = async (options = {}) => {
    const c = await browser.newContext(options);
    contexts.push(c);
    return c.newPage();
  };
  const ids: { committees: string[] } = { committees: [] };
  const [settings] =
    await db`SELECT approval_policy, account_activation FROM private.membership_settings`;
  try {
    // Fixtures: a committee with an open and a closed team (closed on the dashboard below), and a
    // committee closed throughout.
    const [{ id: robotics }] =
      await db`INSERT INTO public.committees (name, slug, description)
      VALUES ('Robotics Committee', 'robotics-e2e', 'Builds robots for competitions.') RETURNING id`;
    const [{ id: archive }] =
      await db`INSERT INTO public.committees (name, slug, registration_open)
      VALUES ('Archive Committee', 'archive-e2e', false) RETURNING id`;
    ids.committees.push(robotics, archive);
    const [{ id: drones }] =
      await db`INSERT INTO private.committee_teams (committee_id, name_en, name_ar, description_en)
      VALUES (${robotics}, 'Drones Team', 'فريق الطائرات المسيّرة', 'Flies and tunes the drones.') RETURNING id`;
    const [{ id: rovers }] =
      await db`INSERT INTO private.committee_teams (committee_id, name_en, description_en)
      VALUES (${robotics}, 'Rovers Team', 'Drives the rovers.') RETURNING id`;
    await db`UPDATE private.membership_settings SET approval_policy = 'automatic', account_activation = 'email_confirmation'`;

    // 1. The Board describes the committee in both languages and closes one team for registration.
    const board = await page();
    await adminLogin(board, "board-admin@example.test");
    await open(board, `${CORE}/admin/administration/committees/${robotics}`);
    await expect(
      board.getByText("Registration", { exact: true }).first()
    ).toBeVisible();
    await board.getByRole("button", { name: "Edit details" }).click();
    await board
      .getByLabel("الاسم بالعربية (Arabic name)")
      .fill("لجنة الروبوتات");
    await board
      .getByLabel("الوصف بالعربية (Arabic description)")
      .fill("تبني الروبوتات للمسابقات.");
    await board.getByRole("button", { name: "Save details" }).click();
    await expect(board.getByText("Committee details saved.")).toBeVisible();
    await board
      .getByRole("switch", { name: "Rovers Team: open for registration" })
      .click();
    await expect(board.getByText("Closed for registration.")).toBeVisible();
    expect(
      (
        await db`SELECT registration_open FROM private.committee_teams WHERE id = ${rovers}`
      )[0].registration_open
    ).toBe(false);
    expect(
      (
        await db`SELECT name_ar, description_ar FROM public.committees WHERE id = ${robotics}`
      )[0]
    ).toEqual({
      name_ar: "لجنة الروبوتات",
      description_ar: "تبني الروبوتات للمسابقات.",
    });

    // 2. The page note matches the settings in force: approved at once, email confirmation.
    const visitor = await page();
    await open(visitor, `${WEB}/register`);
    const note = visitor.getByTestId("registration-note");
    await expect(note).toContainText("Membership starts when you register.");
    await expect(note).toContainText(
      "Your sign-in account becomes active once you confirm your email address."
    );
    await expect(note).not.toContainText("no confirmation email");
    await expect(visitor.getByText("Step 1 of 2")).toBeVisible();

    // 3. Step 1 is the existing form; Continue checks it and sends nothing.
    const person = {
      name: "Wizard Registrant",
      email: "wizard.registrant@example.org",
    };
    await visitor
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    await expect(visitor.getByText(/fields? needs? attention/)).toBeVisible();
    await fillDetails(visitor, person);
    await visitor
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    await expect(
      visitor.getByRole("heading", { name: "Discover the committees" })
    ).toBeVisible();
    await expect(visitor.getByText("Step 2 of 2")).toBeVisible();
    expect(
      await db`SELECT 1 FROM private.membership_applications WHERE email = ${person.email}`
    ).toHaveLength(0);

    // 4. The committees as cards: descriptions, teams, and what is not accepting applications.
    const card = visitor.getByRole("article").filter({
      has: visitor.getByRole("heading", { name: "Robotics Committee" }),
    });
    await expect(card).toContainText("Builds robots for competitions.");
    await expect(card).toContainText("Drones Team");
    await expect(card).toContainText("Flies and tunes the drones.");
    await expect(card.getByText("Not accepting applications")).toBeVisible(); // the Rovers team
    const closedCard = visitor.getByRole("article").filter({
      has: visitor.getByRole("heading", { name: "Archive Committee" }),
    });
    await expect(
      closedCard.getByText("Not accepting applications")
    ).toBeVisible();
    await expect(closedCard.getByRole("button")).toBeDisabled();

    // 5. The searchable choice, then the dependent team choice (the closed team cannot be chosen).
    const combo = visitor.getByRole("combobox", { name: "Committee" });
    await combo.fill("robot");
    await expect(visitor.getByRole("option")).toHaveCount(1);
    await visitor.getByRole("option", { name: "Robotics Committee" }).click();
    await expect(combo).toHaveValue("Robotics Committee");
    const teamSelect = visitor.getByLabel("Team", { exact: true });
    await expect(
      teamSelect.locator("option", { hasText: "Rovers Team" })
    ).toBeDisabled();
    await teamSelect.selectOption({ label: "Drones Team" });
    await combo.fill("archive");
    await expect(
      visitor.getByRole("option", { name: /Archive Committee/ })
    ).toHaveAttribute("aria-disabled", "true");
    await combo.press("Escape");
    await expect(combo).toHaveValue("Robotics Committee");

    // 6. Back keeps everything; Continue returns to the same choice.
    await visitor.getByRole("button", { name: "Back", exact: true }).click();
    await expect(visitor.getByLabel("Full name", { exact: true })).toHaveValue(
      person.name
    );
    await expect(visitor.getByText("Step 1 of 2")).toBeVisible();
    await visitor
      .getByRole("button", { name: "Continue", exact: true })
      .click();
    await expect(combo).toHaveValue("Robotics Committee");
    await expect(teamSelect).toHaveValue(drones);

    // 7. One submission; the result states membership, account and committee separately.
    await visitor
      .getByRole("button", { name: "Submit registration", exact: true })
      .click();
    await expect(
      visitor.getByRole("heading", { name: "Welcome to the society" })
    ).toBeVisible();
    await expect(
      visitor.getByText("Your Society membership is approved.")
    ).toBeVisible();
    // ADR 0038: no request to review; they join when the membership starts (after confirming).
    await expect(visitor.getByTestId("enrollment-status")).toHaveText(
      "You’ll join Drones Team (Robotics Committee) as soon as your membership starts. You can change it later from your profile."
    );
    await expect(
      visitor.getByText(/Confirm your email to activate your sign-in account/)
    ).toBeVisible();
    // The page note no longer speaks once the result does.
    await expect(note).toHaveCount(0);
    expect(
      await db`SELECT committee_id, team_id FROM private.membership_applications WHERE email = ${person.email}`
    ).toEqual([{ committee_id: robotics, team_id: drones }]);
    expect(
      await db`SELECT 1 FROM private.committee_join_requests r
        JOIN private.membership_applications a ON a.id = r.application_id WHERE a.email = ${person.email}`
    ).toHaveLength(0);
    // The committee page lists them as joining when their membership starts; nothing to approve.
    await open(board, `${CORE}/admin/administration/committees/${robotics}`);
    const joining = board.getByRole("list", {
      name: "Joining when membership starts",
    });
    await expect(joining).toContainText(person.email);
    await expect(joining).toContainText("Drones Team");
    await expect(board.getByRole("button", { name: /Approve/ })).toHaveCount(0);

    // 8. A committee closed while someone is choosing it is refused at submission, clearly.
    const second = await page();
    await open(second, `${WEB}/register`);
    await fillDetails(second, {
      name: "Late Registrant",
      email: "late.registrant@example.org",
    });
    await second.getByRole("button", { name: "Continue", exact: true }).click();
    const secondCombo = second.getByRole("combobox", { name: "Committee" });
    await secondCombo.click();
    await second.getByRole("option", { name: "Robotics Committee" }).click();
    await db`UPDATE public.committees SET registration_open = false WHERE id = ${robotics}`;
    await db`UPDATE private.committee_teams SET registration_open = false WHERE id = ${drones}`;
    await second
      .getByRole("button", { name: "Submit registration", exact: true })
      .click();
    await expect(
      second.getByText(/has just stopped accepting applications/)
    ).toBeVisible();
    expect(
      await db`SELECT 1 FROM private.membership_applications WHERE email = 'late.registrant@example.org'`
    ).toHaveLength(0);
    // The Society only still works.
    await secondCombo.click();
    await second.getByRole("option", { name: /Join the Society only/ }).click();
    await second
      .getByRole("button", { name: "Submit registration", exact: true })
      .click();
    await expect(
      second.getByText(
        "You registered for the Society only, without a committee."
      )
    ).toBeVisible();
    await db`UPDATE public.committees SET registration_open = true WHERE id = ${robotics}`;

    // 9. Confirming the email starts the membership: they are on the roster with the team at once.
    await open(visitor, await inboxLink(visitor, person.email));
    // The confirmed sign-in reads the membership (the account menu), which creates the member.
    const avatar = visitor
      .getByRole("banner")
      .getByRole("button", { name: "Open your account menu" });
    await avatar.click();
    await expect(
      visitor.locator("[data-open]").getByText("Member", { exact: true })
    ).toBeVisible();
    await visitor.keyboard.press("Escape");
    const onRoster = async () =>
      db`SELECT cm.team_id FROM private.committee_members cm
        JOIN public.members m ON m.id = cm.member_id WHERE m.email = ${person.email} AND cm.committee_id = ${robotics}`;
    await expect.poll(onRoster).toEqual([{ team_id: drones }]);
    await open(board, `${CORE}/admin/administration/committees/${robotics}`);
    const rosterRow = board.getByRole("row").filter({ hasText: person.name });
    await expect(rosterRow).toContainText("Drones Team");
    await expect(
      board.getByRole("list", { name: "Joining when membership starts" })
    ).toHaveCount(0);
    // The application page shows the choice too.
    const [{ id: application }] =
      await db`SELECT id FROM private.membership_applications WHERE email = ${person.email}`;
    await open(board, `${CORE}/admin/membership/${application}`);
    await expect(board.getByText("On the committee's roster")).toBeVisible();

    // 9b. From the profile, with no approval: leave the team (keeping the committee), then the
    // committee. The closed Rovers team is not offered.
    await open(visitor, `${WEB}/profile`);
    const membership = visitor.getByRole("region", {
      name: "Committee & team",
    });
    await expect(membership).toContainText("Robotics Committee");
    await expect(membership).toContainText("Drones Team");
    await membership
      .getByRole("button", { name: "Change", exact: true })
      .click();
    const profileTeam = membership.getByLabel("Team", { exact: true });
    await expect(
      profileTeam.locator("option", { hasText: "Rovers Team" })
    ).toHaveCount(0);
    await profileTeam.selectOption({ label: "The committee itself (no team)" });
    await membership.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      membership.getByText("Saved. Your committee is up to date.")
    ).toBeVisible();
    expect(await onRoster()).toEqual([{ team_id: null }]);
    await membership
      .getByRole("button", { name: "Leave committee", exact: true })
      .click();
    await membership
      .getByRole("button", { name: "Yes, leave", exact: true })
      .click();
    await expect(membership.getByText("You left the committee.")).toBeVisible();
    await expect(membership).toContainText("You’re not on a committee yet.");
    expect(await onRoster()).toEqual([]);
    expect(
      await db`SELECT changes ->> 'source' AS source FROM private.uc02_audit
        WHERE committee_id = ${robotics} AND action IN ('committee.member_updated', 'committee.member_removed')
        ORDER BY occurred_at`
    ).toEqual([{ source: "self" }, { source: "self" }]);
    // Leaving gave or took no leadership or dashboard access.
    expect(
      await db`SELECT 1 FROM public.administrative_access a JOIN public.members m ON m.id = a.user_id
        WHERE m.email = ${person.email}`
    ).toHaveLength(0);

    // 10. Arabic, at phone width: the Arabic name and description from the dashboard.
    await db`UPDATE private.committee_teams SET registration_open = true WHERE id = ${drones}`;
    const phone = await page({ viewport: { width: 390, height: 844 } });
    await phone
      .context()
      .addCookies([{ name: "es-locale", value: "ar", url: WEB }]);
    await open(phone, `${WEB}/register`);
    await expect(phone.locator("html")).toHaveAttribute("dir", "rtl");
    expect(await noHorizontalScroll(phone)).toBe(true);
    // The first step in Arabic, by its fields' attributes (the labels are Arabic).
    await phone.locator("input[autocomplete='name']").fill("مسجّل تجريبي");
    await phone
      .locator("input[type='email']")
      .fill("arabic.registrant@example.org");
    await phone
      .locator("input[type='radio'][value='industry_professional']")
      .check({ force: true });
    for (const input of await phone
      .locator("input[autocomplete='new-password']")
      .all())
      await input.fill(password);
    await phone.locator("input[type='checkbox']").last().check();
    await phone.getByRole("button", { name: "متابعة", exact: true }).click();
    await expect(
      phone.getByRole("heading", { name: "تعرّف على اللجان" })
    ).toBeVisible();
    const arabicCard = phone
      .getByRole("article")
      .filter({ has: phone.getByRole("heading", { name: "لجنة الروبوتات" }) });
    await expect(arabicCard).toContainText("تبني الروبوتات للمسابقات.");
    await expect(arabicCard).toContainText("فريق الطائرات المسيّرة");
    expect(await noHorizontalScroll(phone)).toBe(true);
  } finally {
    await db`UPDATE private.membership_settings SET approval_policy = ${settings.approval_policy},
      account_activation = ${settings.account_activation}`.catch(
      () => undefined
    );
    // Leave the shared fixtures as later specs expect them: archive the test committees.
    for (const id of ids.committees)
      await db`UPDATE public.committees SET archived_at = now() WHERE id = ${id}`.catch(
        () => undefined
      );
    for (const c of contexts) await c.close();
    await db.end();
  }
});

test("the page note follows immediate activation, and never contradicts the result", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const [settings] =
    await db`SELECT approval_policy, account_activation FROM private.membership_settings`;
  const context = await browser.newContext();
  try {
    await db`UPDATE private.membership_settings SET approval_policy = 'automatic', account_activation = 'immediate'`;
    const visitor = await context.newPage();
    await open(visitor, `${WEB}/register`);
    const note = visitor.getByTestId("registration-note");
    await expect(note).toContainText(
      "Your sign-in account is active straight away: no confirmation email is needed."
    );
    // Changed on the dashboard, the next visit says so at once (no cached copy).
    await db`UPDATE private.membership_settings SET approval_policy = NULL, account_activation = 'email_confirmation'`;
    await open(visitor, `${WEB}/register`);
    await expect(note).toContainText("Every application is reviewed.");
    await expect(note).toContainText(
      "Your sign-in account becomes active once you confirm your email address."
    );
  } finally {
    await db`UPDATE private.membership_settings SET approval_policy = ${settings.approval_policy},
      account_activation = ${settings.account_activation}`.catch(
      () => undefined
    );
    await context.close();
    await db.end();
  }
});
