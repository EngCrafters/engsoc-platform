import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";
import sharp from "sharp";

// The website's page states (config/site-features.json) and the live leadership tree (Core ADR
// 0034) through both real apps, the real database and the synthetic Auth and Storage services:
// Disciplines is Coming Soon and tagged in the navigation; leaders appointed through the
// leadership routines appear on /leadership at once (Board Administration first, then each
// committee and team), with a photo once the leader uploads one, a public profile, and vacant
// seats; revoking an appointment removes the leader, and their profile then shows Not Found.
const CORE = "http://127.0.0.1:3600";
const WEB = "http://127.0.0.1:3601";
const password = "Synthetic-test-password-42!";
const BOARD = "91000000-0000-4000-8000-000000000006"; // board-admin@example.test
const MEMBER = "91000000-0000-4000-8000-000000000002"; // event-member@example.test, Synthetic Member
const HOLDER = "91000000-0000-4000-8000-000000000004"; // waitlist-member@example.test

/** `next dev` may reload a page while compiling it; retry an aborted navigation once. */
async function open(page: Page, url: string) {
  try {
    return await page.goto(url);
  } catch (error) {
    if (!String(error).includes("ERR_ABORTED")) throw error;
    return page.goto(url);
  }
}
const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1
  );

test("page states and the live leadership tree: Coming Soon, appointments, photos, profiles, vacancies and revocations", async ({
  browser,
}) => {
  test.setTimeout(420_000);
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
  const t = randomBytes(3).toString("hex");
  const created: { board?: string; committee?: string; team?: string } = {};
  const appointments: string[] = [];
  const call = async (fn: string, ...args: unknown[]) =>
    (
      await db.unsafe(
        `SELECT private.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS r`,
        args as never[]
      )
    )[0].r;
  const appoint = async (
    member: string,
    committee: string,
    team: string | null,
    position: string
  ) => {
    const r = await call(
      "assign_leadership",
      BOARD,
      member,
      committee,
      team,
      position,
      null
    );
    expect(r.code).toBe("SUCCESS");
    appointments.push(r.appointmentId);
    return r.appointmentId as string;
  };
  const revoke = async (appointment: string) => {
    const [{ revision, ended }] =
      await db`SELECT revision, ended_at IS NOT NULL AS ended FROM private.leadership_appointments WHERE id = ${appointment}`;
    if (ended) return;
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
  };
  try {
    // 1. Disciplines is Coming Soon: tagged in the navigation, the Coming Soon page at its address.
    const visitor = await newPage({ viewport: { width: 1400, height: 900 } });
    await open(visitor, `${WEB}/disciplines`);
    await expect(
      visitor.getByRole("heading", { name: "Coming Soon", level: 1 })
    ).toBeVisible();
    await expect(
      visitor.locator('section[data-module="disciplines"]')
    ).toContainText("Disciplines");
    await expect(visitor).toHaveTitle(/Disciplines · Coming soon/);
    await expect(
      visitor
        .getByRole("navigation", { name: "Sections" })
        .locator('a[href="/disciplines"]')
    ).toContainText("Soon");
    await expect(
      visitor
        .getByRole("navigation", { name: "Sections" })
        .locator('a[href="/events"]')
    ).not.toContainText("Soon");

    // 2. Leaders appointed in the dashboard's routines: the Board first, then a committee and its team.
    let [board] =
      await db`SELECT id FROM public.committees WHERE slug = 'board-administration'`;
    if (!board) {
      [board] =
        await db`INSERT INTO public.committees(name, slug) VALUES ('Board Administration', 'board-administration') RETURNING id`;
      created.board = board.id;
    }
    const [committee] =
      await db`INSERT INTO public.committees(name, slug) VALUES (${`Synthetic Outreach ${t}`}, ${`synthetic-outreach-${t}`}) RETURNING id`;
    created.committee = committee.id;
    const [team] =
      await db`INSERT INTO private.committee_teams(committee_id, name_en, name_ar)
        VALUES (${committee.id}, ${`Synthetic Field Team ${t}`}, 'فريق الميدان التجريبي') RETURNING id`;
    created.team = team.id;
    await appoint(HOLDER, board.id, null, "chief");
    const committeeChief = await appoint(MEMBER, committee.id, null, "chief");
    const teamSeat = await appoint(
      MEMBER,
      committee.id,
      team.id,
      "assistant_chief"
    );

    await open(visitor, `${WEB}/leadership`);
    const tree = visitor.getByRole("region", {
      name: "The society’s leadership tree",
    });
    const senior = tree
      .getByRole("list", { name: "Senior leadership" })
      .first();
    await expect(senior).toContainText("Synthetic Waitlist Member");
    await expect(senior).toContainText("Chief");
    await expect(tree).not.toContainText("Board Administration");
    const card = tree.getByRole("listitem").filter({
      has: visitor.getByRole("heading", { name: `Synthetic Outreach ${t}` }),
    });
    await expect(card).toContainText("Synthetic Member");
    // The committee's Assistant Chief seat is vacant; the team's Chief seat too.
    await expect(card.getByText("Vacant")).toHaveCount(2);
    await expect(card).toContainText(`Synthetic Field Team ${t}`);
    // No photo yet: the leaf frame's line drawing, never a broken image.
    await expect(senior.locator("img")).toHaveCount(0);

    // 3. The leader uploads a photo on their profile; the tree shows it, through Core's leader route.
    const holder = await newPage();
    await open(holder, `${WEB}/login?next=${encodeURIComponent("/profile")}`);
    await holder
      .getByLabel("Email address", { exact: true })
      .fill("waitlist-member@example.test");
    await holder.getByLabel("Password", { exact: true }).fill(password);
    await holder.getByRole("button", { name: "Sign in", exact: true }).click();
    await holder.waitForURL(`${WEB}/profile`);
    const photo = await sharp({
      create: { width: 800, height: 800, channels: 3, background: "#2a6f4b" },
    })
      .png()
      .toBuffer();
    await holder
      .locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]')
      .setInputFiles({
        name: "leader.png",
        mimeType: "image/png",
        buffer: photo,
      });
    await holder.getByRole("button", { name: "Save photo" }).click();
    await expect(holder.getByText(/^Profile photo optimized · /)).toBeVisible();
    const [{ photo_key: key }] =
      await db`SELECT photo_key FROM public.members WHERE id = ${HOLDER}`;
    const version = (key as string).slice(14, 50);
    await visitor.reload();
    const portrait = senior.getByAltText("Synthetic Waitlist Member, Chief");
    await expect(portrait).toBeVisible();
    await expect
      .poll(() =>
        portrait.evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBeGreaterThan(0);
    const served = await visitor.request.get(
      `${WEB}/media/leaders/${HOLDER}?v=${version}`
    );
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/webp");
    // A member who leads nothing has no public photo, even with one on file.
    expect(
      (
        await visitor.request.get(`${CORE}/v1/leadership/${BOARD}/photo`)
      ).status()
    ).toBe(404);

    // 4. A public profile: every current position, the Board's without its committee name.
    await card
      .getByRole("link", { name: "Synthetic Member, public profile" })
      .first()
      .click();
    await expect(visitor).toHaveURL(`${WEB}/leadership/${MEMBER}`);
    await expect(
      visitor.getByRole("heading", { name: "Synthetic Member", level: 1 })
    ).toBeVisible();
    await expect(
      visitor.getByText(`Chief · Synthetic Outreach ${t}`, { exact: true })
    ).toBeVisible();
    await expect(
      visitor.getByText(
        `Assistant Chief · Synthetic Field Team ${t} · Synthetic Outreach ${t}`,
        { exact: true }
      )
    ).toBeVisible();
    await open(visitor, `${WEB}/leadership/${HOLDER}`);
    await expect(
      visitor.getByText("Chief · Senior leadership", { exact: true })
    ).toBeVisible();

    // 5. Revocations show at once: the seat is vacant, and with no position left the profile is gone.
    await revoke(committeeChief);
    await open(visitor, `${WEB}/leadership`);
    await expect(card.getByText("Vacant")).toHaveCount(3);
    await expect(card).toContainText("Synthetic Member");
    await revoke(teamSeat);
    await visitor.reload();
    await expect(card).not.toContainText("Synthetic Member");
    await expect(card.getByText("Vacant")).toHaveCount(4);
    // Not found: the platform's 404 page (streamed, so the HTTP status stays 200, with noindex).
    await open(visitor, `${WEB}/leadership/${MEMBER}`);
    await expect(
      visitor.getByRole("heading", {
        name: "This drawing has no sheet.",
        level: 1,
      })
    ).toBeVisible();

    // 6. Arabic, at phone width, without horizontal scrolling.
    const arabic = await newPage({ viewport: { width: 375, height: 850 } });
    await arabic
      .context()
      .addCookies([{ name: "es-locale", value: "ar", url: WEB }]);
    await open(arabic, `${WEB}/leadership`);
    await expect(arabic.locator("html")).toHaveAttribute("dir", "rtl");
    const arTree = arabic.getByRole("region", { name: "شجرة قيادة الجماعة" });
    await expect(arTree).toContainText("Synthetic Waitlist Member");
    await expect(arTree).toContainText("رئيس");
    await expect(arTree).toContainText("فريق الميدان التجريبي");
    await expect(arTree.getByText("شاغر").first()).toBeVisible();
    expect(await noHorizontalScroll(arabic)).toBe(true);
  } finally {
    for (const context of contexts) await context.close();
    // Leave the shared database as the other specs expect it.
    for (const a of appointments) await revoke(a).catch(() => undefined);
    if (created.team)
      await db`UPDATE private.committee_teams SET status = 'archived', archived_at = now() WHERE id = ${created.team}`.catch(
        () => undefined
      );
    for (const c of [created.committee, created.board].filter(Boolean))
      await db`UPDATE public.committees SET archived_at = now() WHERE id = ${c!}`.catch(
        () => undefined
      );
    await db.end();
  }
});
