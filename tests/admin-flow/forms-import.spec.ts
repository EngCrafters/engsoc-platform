import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

// Importing a Google Form (ADR 0052) through the real dashboard and database: a link that isn't a
// Google form is refused; a bilingual JSON export (the Forms API's Form resource) is read, reviewed
// (the name question every registration asks is left out, an image is reported as not imported),
// previewed in Arabic right to left and saved as a new draft form with a conditional section; the
// same export imported again into that form recognises every question already there, and only the
// question the organizer ticks is appended. Synthetic data; Google itself is not contacted.
const CORE = "http://127.0.0.1:3600";
const password = "Synthetic-test-password-42!";
/** Set to a folder to keep screenshots of the screens. */
const SHOTS = process.env.FORMS_IMPORT_SCREENSHOTS;

const sql = postgres(process.env.TEST_DATABASE_URL!, {
  prepare: false,
  max: 2,
});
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

const EXPORT = {
  formId: "1SyntheticGoogleFormId000000000000000000",
  info: {
    title: "Robotics Day / يوم الروبوتات",
    description: "Bring a laptop.\nأحضر حاسوبك.",
  },
  items: [
    {
      itemId: "00000001",
      title: "Full name / الاسم الكامل",
      questionItem: { question: { required: true, textQuestion: {} } },
    },
    {
      itemId: "00000002",
      title: "Track / المسار",
      questionItem: {
        question: {
          required: true,
          choiceQuestion: {
            type: "RADIO",
            options: [
              { value: "Software / برمجيات", goToSectionId: "00000004" },
              { value: "Civil / مدني", goToAction: "SUBMIT_FORM" },
            ],
          },
        },
      },
    },
    {
      itemId: "00000003",
      title: "Why do you want to join?",
      questionItem: { question: { textQuestion: { paragraph: true } } },
    },
    {
      itemId: "00000004",
      title: "Software / برمجيات",
      description: "For the software track.",
      pageBreakItem: {},
    },
    {
      itemId: "00000005",
      title: "Languages / اللغات",
      questionItem: {
        question: {
          required: true,
          choiceQuestion: {
            type: "CHECKBOX",
            options: [{ value: "Python" }, { value: "C++" }],
          },
        },
      },
    },
    { itemId: "00000006", title: "Logo", imageItem: { image: {} } },
  ],
};
const file = {
  name: "form.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(EXPORT)),
};

test.afterAll(async () => {
  await sql.end();
});

test("imports a bilingual Google Form as a draft and recognises it when imported again", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await adminLogin(page, "event-manager@example.test");
    await open(page, `${CORE}/admin/forms`);
    await page
      .getByRole("link", { name: "Import from Google Forms" })
      .first()
      .click();
    await page.waitForURL(/\/admin\/forms\/import$/);
    await expect(
      page.getByRole("heading", { name: "Import from Google Forms" })
    ).toBeVisible();

    // 1. Not a Google form: refused without reading anything.
    await page
      .getByLabel("Link to the form")
      .fill("https://example.com/forms/d/abc/edit");
    await page.getByRole("button", { name: "Read the form" }).click();
    await expect(page.getByText(/Only Google Forms links/)).toBeVisible();

    // 2. A JSON export is read and reviewed.
    await page.getByRole("radio", { name: "JSON export" }).click();
    await page.locator("#import-file").setInputFiles(file);
    await expect(
      page.getByText("2. Review “Robotics Day / يوم الروبوتات”")
    ).toBeVisible();
    await expect(
      page.getByText(/API doesn't say where a section goes/)
    ).toBeVisible();
    const fullName = page.getByLabel("Full name / الاسم الكامل");
    await expect(fullName).not.toBeChecked();
    await expect(page.getByText("Asked by every registration")).toBeVisible();
    await expect(page.getByLabel("Logo")).toBeDisabled();
    await expect(page.getByText("Not imported", { exact: true })).toBeVisible();
    const why = page.getByLabel("Why do you want to join?");
    await expect(why).toBeChecked();
    await why.uncheck();
    await expect(why).not.toBeChecked();
    await why.check();
    await shot(page, "1-review");

    // 3. The Arabic preview reads right to left, with the Arabic texts.
    await page.getByRole("radio", { name: "Preview" }).click();
    await page.getByRole("radio", { name: "العربية" }).click();
    const preview = page
      .locator('[dir="rtl"]')
      .filter({ hasText: "المسار" })
      .first();
    await expect(preview).toBeVisible();
    await expect(preview.getByText("برمجيات").first()).toBeVisible();
    await shot(page, "2-preview-ar");

    // 4. The title is split into English and Arabic; the form is created as a draft.
    await expect(page.getByLabel("English title")).toHaveValue("Robotics Day");
    await expect(page.getByLabel("Arabic title — عنوان النموذج")).toHaveValue(
      "يوم الروبوتات"
    );
    await page.getByRole("button", { name: "Create the form" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(
      dialog.getByText(/A draft form “Robotics Day” with 3 questions/)
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForURL(/\/admin\/forms\/[0-9a-f-]{36}\/build$/);
    const id = page.url().match(/forms\/([0-9a-f-]{36})\/build/)![1];

    const [form] =
      await sql`SELECT status, title_en, title_ar, description_ar, draft, revision FROM private.registration_forms WHERE id = ${id}`;
    expect(form).toMatchObject({
      status: "draft",
      title_en: "Robotics Day",
      title_ar: "يوم الروبوتات",
      description_ar: "أحضر حاسوبك.",
    });
    const items = form.draft.items as {
      id: string;
      type: string;
      label?: { en: string; ar: string };
      condition?: unknown;
      options?: { id: string }[];
    }[];
    expect(items.map((i) => i.type)).toEqual([
      "single_choice",
      "long_text",
      "page_break",
      "section",
      "multiple_choice",
    ]);
    expect(items[0].label).toEqual({ en: "Track", ar: "المسار" });
    expect(items[3].condition).toEqual({
      question: items[0].id,
      op: "equals",
      value: items[0].options![0].id,
    });
    const [audit] =
      await sql`SELECT changes FROM private.uc02_audit WHERE action = 'form.imported' AND changes ->> 'formId' = ${id}`;
    expect(audit.changes).toMatchObject({
      mode: "new",
      created: true,
      source: { kind: "json", formId: EXPORT.formId },
    });

    // 5. Imported again into the same form: everything already there is recognised.
    await page.getByRole("link", { name: "Import from Google Forms" }).click();
    await page.waitForURL(new RegExp(`/admin/forms/import\\?into=${id}$`));
    await page.getByRole("radio", { name: "JSON export" }).click();
    await page.locator("#import-file").setInputFiles(file);
    await expect(page.getByLabel("Track / المسار")).toBeDisabled();
    await expect(page.getByText("Already in the form").first()).toBeVisible();
    await expect(
      page.getByText("Choose at least one item to import.")
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Import \d+ question/ })
    ).toBeDisabled();
    await page.getByLabel("Full name / الاسم الكامل").check();
    await page.getByRole("button", { name: "Import 1 question" }).click();
    await expect(
      page
        .getByRole("alertdialog")
        .getByText(/1 question will be added after the form's current items/)
    ).toBeVisible();
    await shot(page, "3-append");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Import", exact: true })
      .click();
    await page.waitForURL(new RegExp(`/admin/forms/${id}/build$`));

    const [after] =
      await sql`SELECT status, draft, revision FROM private.registration_forms WHERE id = ${id}`;
    expect(after.status).toBe("draft");
    expect(after.revision).toBe(form.revision + 1);
    expect(after.draft.items.slice(0, items.length)).toEqual(items);
    expect(after.draft.items).toHaveLength(items.length + 1);
    expect(after.draft.items.at(-1).label).toEqual({
      en: "Full name",
      ar: "الاسم الكامل",
    });
  } finally {
    await context.close();
  }
});
