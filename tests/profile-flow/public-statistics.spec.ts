import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";

// Public statistics and the public leadership sections (ADR 0039, migration 0049), through both
// apps and the real database. The home page's figures come from Core; Board Administration changes
// one in Statistics Management, saves a draft (the website does not change), previews it and
// publishes it (the website does); a hidden figure leaves no card; the annual record shows an
// unknown year as unknown; the Board's appointed Chief appears on the home and About pages and
// leaves them when the appointment ends. Every person is synthetic.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006"; // board-admin@example.test
const HOLDER = "91000000-0000-4000-8000-000000000004"; // waitlist-member@example.test

async function open(page: Page, url: string) {
  try {
    await page.goto(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    await page.goto(url);
  }
}

test("Statistics Management drafts, previews and publishes; the website follows, and shows the Board's leaders", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const db = postgres(process.env.TEST_DATABASE_URL!, {
    prepare: false,
    max: 2,
  });
  const contexts: BrowserContext[] = [];
  const newPage = async () => {
    const c = await browser.newContext();
    contexts.push(c);
    return c.newPage();
  };
  const call = async (fn: string, ...args: unknown[]) =>
    (
      await db.unsafe(
        `SELECT private.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS r`,
        args as never[]
      )
    )[0].r;
  let createdBoard: string | null = null;
  let appointment: string | null = null;
  try {
    const [{ members }] =
      await db`SELECT count(*)::int AS members FROM public.members`;

    // 1. The home page shows the live figures: members from the records, no demonstration figures.
    const visitor = await newPage();
    await open(visitor, `${WEB}/`);
    const strip = visitor.locator("#at-a-glance");
    await expect(strip).toContainText("Society members");
    await expect(strip).toContainText(
      new Intl.NumberFormat("en").format(members)
    );
    await expect(strip).not.toContainText("Demo figure");

    // 2. Statistics Management: Members becomes manual, Website visitors is hidden on the home page.
    const board = await newPage();
    await board.goto(`${CORE}/admin/login`);
    await board
      .getByLabel("Email address", { exact: true })
      .fill("board-admin@example.test");
    await board.getByLabel("Password", { exact: true }).fill(password);
    await board.getByRole("button", { name: "Sign in", exact: true }).click();
    await board.waitForURL((url) => !url.pathname.startsWith("/admin/login"));
    await open(board, `${CORE}/admin/statistics`);
    await expect(
      board.getByRole("heading", {
        name: "Statistics Management — إدارة الإحصائيات",
      })
    ).toBeVisible();
    await board
      .getByLabel("Members: mode", { exact: true })
      .selectOption("manual");
    await board.getByLabel("Manual value", { exact: true }).fill("1234");
    const home = board.getByRole("list", { name: "Home page statistics" });
    await home
      .getByRole("listitem")
      .filter({ hasText: "Website visitors" })
      .getByRole("checkbox")
      .uncheck();
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board
        .getByText("Draft saved. The preview shows it", { exact: false })
        .last()
    ).toBeVisible();
    // The preview shows the draft; the website does not change until it is published.
    const preview = board.getByRole("region", { name: "Home page preview" });
    await expect(preview).toContainText("1,234");
    await expect(preview).not.toContainText("Website visitors");
    await open(visitor, `${WEB}/`);
    await expect(strip).not.toContainText("1,234");
    await board.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(
      board
        .getByText("Published. The website shows the new figures", {
          exact: false,
        })
        .last()
    ).toBeVisible();
    await open(visitor, `${WEB}/`);
    await expect(strip).toContainText("1,234");
    // A hidden figure leaves no card: three figures, no gap.
    await expect(strip.locator("dt")).toHaveCount(3);
    await expect(strip).not.toContainText("Website visitors");
    expect(
      (
        await db`SELECT action FROM private.uc02_audit WHERE actor_user_id = ${BOARD}
          AND action LIKE 'statistics.%' ORDER BY occurred_at DESC LIMIT 2`
      ).map((r) => r.action)
    ).toEqual(["statistics.published", "statistics.draft_saved"]);

    // 3. The annual record: 2003's projects unknown, never zero, on the About page.
    await board
      .getByLabel("2003 projects: source", { exact: true })
      .selectOption("unknown");
    await board
      .getByRole("button", { name: "Save draft", exact: true })
      .click();
    await expect(
      board
        .getByText("Draft saved. The preview shows it", { exact: false })
        .last()
    ).toBeVisible();
    await board.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(
      board
        .getByText("Published. The website shows the new figures", {
          exact: false,
        })
        .last()
    ).toBeVisible();
    const about = await newPage();
    await open(about, `${WEB}/about`);
    const table = about.getByRole("table", {
      name: "Activities and projects by year",
    });
    await expect(table.getByRole("row", { name: /^2003/ })).toContainText(
      "Unknown"
    );
    await expect(about.locator("#at-a-glance")).toContainText(
      "Leadership members"
    );

    // 4. The Board's Chief, appointed in the dashboard's routines, on the home and About pages.
    let [boardCommittee] =
      await db`SELECT id FROM public.committees WHERE slug = 'board-administration' AND archived_at IS NULL`;
    if (!boardCommittee) {
      [boardCommittee] =
        await db`INSERT INTO public.committees(name, slug) VALUES ('Board Administration', 'board-administration') RETURNING id`;
      createdBoard = boardCommittee.id;
    }
    const appointed = await call(
      "assign_leadership",
      BOARD,
      HOLDER,
      boardCommittee.id,
      null,
      "chief",
      null
    );
    expect(appointed.code).toBe("SUCCESS");
    appointment = appointed.appointmentId;
    await open(visitor, `${WEB}/`);
    const leaders = visitor.locator("#leadership");
    await expect(leaders).toContainText("Synthetic Waitlist Member");
    await expect(leaders).toContainText("Chief");
    await open(about, `${WEB}/about`);
    await expect(about.locator("#structure")).toContainText(
      "Synthetic Waitlist Member"
    );
    // The appointment ends: the sections follow at once and name nobody.
    const [{ revision }] =
      await db`SELECT revision FROM private.leadership_appointments WHERE id = ${appointment}`;
    expect(
      (
        await call(
          "revoke_leadership_appointment",
          BOARD,
          appointment,
          revision,
          "Synthetic term ended",
          null
        )
      ).code
    ).toBe("SUCCESS");
    appointment = null;
    await open(visitor, `${WEB}/`);
    await expect(leaders).not.toContainText("Synthetic Waitlist Member");
    await expect(leaders).toContainText("No leaders appointed yet.");
  } finally {
    for (const c of contexts) await c.close();
    if (appointment) {
      const [row] =
        await db`SELECT revision FROM private.leadership_appointments WHERE id = ${appointment}`;
      await call(
        "revoke_leadership_appointment",
        BOARD,
        appointment,
        row.revision,
        "Synthetic term ended",
        null
      ).catch(() => undefined);
    }
    if (createdBoard)
      await db`UPDATE public.committees SET archived_at = now() WHERE id = ${createdBoard}`.catch(
        () => undefined
      );
    await db`UPDATE private.public_statistics_config
      SET draft = private.statistics_default_config(), published = private.statistics_default_config()`.catch(
      () => undefined
    );
    await db.end();
  }
});
