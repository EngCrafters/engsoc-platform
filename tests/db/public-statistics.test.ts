import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0049 (ADR 0039) under the real restricted roles: the public statistics configuration
// (draft, preview, publish), each mode with no double counting, the annual record with unknown and
// hidden years, the pages' display, the delegated permissions, the audit, and website visits.
describe("public statistics (0049, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  async function call(fn: string, values: unknown[], db: Sql = runtime) {
    const rows = await db.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function user(email = `stats.${tag()}@example.org`) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id, email, email_confirmed_at) VALUES (${id}, ${email}, now())`;
    return id;
  }
  async function withAccess(level: string, committee: string | null = null) {
    const id = await user();
    await admin`INSERT INTO public.administrative_access(user_id, access_level, committee_id, granted_by)
      VALUES (${id}, ${level}, ${committee}, ${id})`;
    return id;
  }
  async function member() {
    const id = await user();
    await admin`INSERT INTO public.members(id, full_name, email, category)
      VALUES (${id}, ${`Stats ${tag()}`}, ${`m.${tag()}@example.org`}, 'industry_professional')`;
    return id;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `st-${tag()}`;
    await admin`INSERT INTO public.committees(id, name, slug) VALUES (${id}, ${`ST ${slug}`}, ${slug})`;
    return id;
  }
  const value = (view: Result, page: string, key: string) =>
    (view.pages[page].items as Result[]).find((i) => i.key === key)?.value;

  let board = "";
  let state: Result;
  /** Saves `change(draft)` as the draft, then publishes it; returns the admin view. */
  async function publish(change: (draft: Result) => void) {
    const current = await call("admin_statistics", [board]);
    const draft = structuredClone(current.draft);
    change(draft);
    const saved = await call("admin_save_statistics_draft", [
      board,
      current.draftRevision,
      draft,
    ]);
    expect(saved.code).toBe("SUCCESS");
    const published = await call("admin_publish_statistics", [
      board,
      saved.draftRevision,
    ]);
    expect(published.code).toBe("SUCCESS");
    return published;
  }
  const publicView = () => call("public_statistics", []);

  beforeAll(async () => {
    board = await withAccess("BOARD_ADMIN");
    state = await call("admin_statistics", [board]);
  });
  afterAll(async () => {
    // Later suites and runs start from the default again.
    await admin`UPDATE private.public_statistics_config
      SET draft = private.statistics_default_config(), published = private.statistics_default_config()`;
    await close(admin, runtime);
  });

  it("starts with every statistic automatic and the default pages", async () => {
    expect(state.code).toBe("SUCCESS");
    expect(state.canManage).toBe(true);
    expect(state.unpublished).toBe(false);
    const view = await publicView();
    expect((view.pages.home.items as Result[]).map((i) => i.key)).toEqual([
      "members",
      "visitors",
      "projects",
      "events",
    ]);
    expect((view.pages.about.items as Result[]).map((i) => i.key)).toEqual([
      "events",
      "projects",
      "members",
      "leaders",
    ]);
    expect(view.chart.foundationYear).toBe(2000);
    expect(view.chart.years[0].year).toBe(2000);
    expect(view.chart.years.at(-1).year).toBe(
      Number(
        new Intl.DateTimeFormat("en", {
          year: "numeric",
          timeZone: "Asia/Muscat",
        }).format(new Date())
      )
    );
  });

  it("counts members, events, projects and leaders from the records, live", async () => {
    const before = await publicView();
    const m = await member();
    const c = await committee();
    await admin`INSERT INTO public.events(title, description, event_date, committee_id, status) VALUES
      ('Stats published', 'A synthetic event.', now() + interval '3 days', ${c}, 'published'),
      ('Stats draft', NULL, now() + interval '3 days', ${c}, 'draft')`;
    await admin`INSERT INTO private.leadership_appointments (member_id, committee_id, position_id, source, appointed_by)
      VALUES (${m}, ${c}, 'chief', 'direct', ${board})`;
    const after = await publicView();
    expect(value(after, "home", "members")).toBe(
      value(before, "home", "members") + 1
    );
    // A draft event does not count; a published one does.
    expect(value(after, "home", "events")).toBe(
      value(before, "home", "events") + 1
    );
    expect(value(after, "about", "leaders")).toBe(
      value(before, "about", "leaders") + 1
    );
  });

  it("publishes a manual value, combines history without counting twice, and hides a statistic", async () => {
    const c = await committee();
    // Two published events: one before the historical cutoff, one after.
    await admin`INSERT INTO public.events(title, description, event_date, committee_id, status) VALUES
      ('Before cutoff', 'A synthetic event.', '2026-06-15T10:00:00+04', ${c}, 'published'),
      ('After cutoff', 'A synthetic event.', '2026-10-15T10:00:00+04', ${c}, 'published')`;
    const [{ after }] = await admin<
      Result[]
    >`SELECT count(*)::int AS after FROM public.events
      WHERE status IN ('published', 'full') AND (event_date AT TIME ZONE 'Asia/Muscat')::date > '2026-09-01'`;
    const result = await publish((d) => {
      d.statistics.events = {
        mode: "combined",
        manual: null,
        historical: 100,
        historicalUntil: "2026-09-01",
        note: "Society archive, verified",
      };
      d.statistics.members = {
        mode: "manual",
        manual: 1200,
        historical: null,
        historicalUntil: null,
        note: null,
      };
      d.statistics.visitors.mode = "hidden";
    });
    expect(result.evaluation.statistics.events).toMatchObject({
      mode: "combined",
      historical: 100,
      platformPart: after,
      value: 100 + after,
    });
    const view = await publicView();
    expect(value(view, "about", "events")).toBe(100 + after);
    expect(value(view, "home", "members")).toBe(1200);
    // Hidden: left out, no empty card.
    expect((view.pages.home.items as Result[]).map((i) => i.key)).toEqual([
      "members",
      "projects",
      "events",
    ]);
  });

  it("keeps the annual record: manual years, unknown never zero, hidden years and statistics", async () => {
    const result = await publish((d) => {
      d.history.foundationYear = 2001;
      d.history.years = {
        "2003": {
          hidden: false,
          note: "From the 2003 annual report",
          events: { status: "manual", value: 12, hidden: false },
          projects: { status: "unknown", value: null, hidden: false },
        },
        "2004": {
          hidden: true,
          note: null,
          events: { status: "auto", value: null, hidden: false },
          projects: { status: "auto", value: null, hidden: false },
        },
        "2005": {
          hidden: false,
          note: null,
          events: { status: "auto", value: null, hidden: false },
          projects: { status: "manual", value: 3, hidden: true },
        },
      };
    });
    const years = result.evaluation.years as Result[];
    expect(years[0].year).toBe(2001);
    expect(years.find((y) => y.year === 2003)).toMatchObject({
      shown: { events: 12, projects: "unknown" },
      note: "From the 2003 annual report",
    });
    const chart = (await publicView()).chart.years as Result[];
    expect(chart.find((y) => y.year === 2003)).toEqual({
      year: 2003,
      events: 12,
      projects: "unknown",
    });
    // A hidden year is left out; a hidden statistic in a year is null.
    expect(chart.some((y) => y.year === 2004)).toBe(false);
    expect(chart.find((y) => y.year === 2005)).toMatchObject({
      projects: null,
    });
    expect(chart[0].year).toBe(2001);
  });

  it("follows each page's display: order, visibility, labels, sections and the chart", async () => {
    await publish((d) => {
      d.statistics.visitors.mode = "automatic";
      d.pages.home.items = [
        {
          key: "events",
          visible: true,
          label: { en: "Events held", ar: "فعاليات أقيمت" },
        },
        { key: "members", visible: false, label: { en: null, ar: null } },
        { key: "projects", visible: true, label: { en: null, ar: null } },
        { key: "visitors", visible: true, label: { en: null, ar: null } },
        { key: "leaders", visible: false, label: { en: null, ar: null } },
      ];
      d.pages.about.enabled = false;
      d.pages.about.chart = false;
    });
    const view = await publicView();
    expect(view.pages.home.items).toEqual([
      expect.objectContaining({
        key: "events",
        label: { en: "Events held", ar: "فعاليات أقيمت" },
      }),
      expect.objectContaining({ key: "projects" }),
      expect.objectContaining({ key: "visitors" }),
    ]);
    expect(view.pages.about).toEqual({ enabled: false, items: [] });
    expect(view.chart).toBeNull();
  });

  it("refuses an invalid draft and names the problem", async () => {
    const current = await call("admin_statistics", [board]);
    const bad = (change: (d: Result) => void) => {
      const d = structuredClone(current.draft);
      change(d);
      return call("admin_save_statistics_draft", [
        board,
        current.draftRevision,
        d,
      ]);
    };
    const future = new Date(Date.now() + 5 * 86400000)
      .toISOString()
      .slice(0, 10);
    for (const [change, field] of [
      [
        (d: Result) => (d.statistics.members.mode = "estimated"),
        "statistics.members",
      ],
      [
        (d: Result) =>
          (d.statistics.members = {
            ...d.statistics.members,
            mode: "manual",
            manual: null,
          }),
        "statistics.members.manual",
      ],
      [
        (d: Result) =>
          (d.statistics.events = {
            ...d.statistics.events,
            mode: "combined",
            historical: 5,
            historicalUntil: null,
          }),
        "statistics.events.historicalUntil",
      ],
      [
        (d: Result) =>
          (d.statistics.events = {
            ...d.statistics.events,
            mode: "combined",
            historical: 5,
            historicalUntil: future,
          }),
        "statistics.events.historicalUntil",
      ],
      [
        (d: Result) =>
          (d.statistics.projects = {
            ...d.statistics.projects,
            mode: "manual",
            manual: -3,
          }),
        "statistics.projects.manual",
      ],
      [
        (d: Result) => (d.pages.home.items[1].key = d.pages.home.items[0].key),
        "pages.home.items",
      ],
      [
        (d: Result) => (d.pages.home.items[0].label.en = "x".repeat(61)),
        "pages.home.items",
      ],
      [(d: Result) => d.pages.about.items.pop(), "pages.about.items"],
      [
        (d: Result) => (d.history.foundationYear = 1900),
        "history.foundationYear",
      ],
      [
        (d: Result) =>
          (d.history.years = {
            "1999": {
              hidden: false,
              note: null,
              events: { status: "auto", value: null, hidden: false },
              projects: { status: "auto", value: null, hidden: false },
            },
          }),
        "history.years.1999",
      ],
      [
        (d: Result) =>
          (d.history.years = {
            "2010": {
              hidden: false,
              note: null,
              events: { status: "unknown", value: 4, hidden: false },
              projects: { status: "auto", value: null, hidden: false },
            },
          }),
        "history.years.2010.events",
      ],
      [(d: Result) => (d.extra = true), "config"],
    ] as const)
      expect(await bad(change as (d: Result) => void)).toEqual({
        code: "VALIDATION_ERROR",
        field,
      });
    // Nothing was saved.
    expect((await call("admin_statistics", [board])).draftRevision).toBe(
      current.draftRevision
    );
  });

  it("keeps the website on the published copy until publishing; stale drafts and discards are safe and audited", async () => {
    const before = await publicView();
    const current = await call("admin_statistics", [board]);
    const draft = structuredClone(current.draft);
    draft.statistics.projects = {
      mode: "manual",
      manual: 77,
      historical: null,
      historicalUntil: null,
      note: null,
    };
    const saved = await call("admin_save_statistics_draft", [
      board,
      current.draftRevision,
      draft,
    ]);
    expect(saved).toMatchObject({ code: "SUCCESS", unpublished: true });
    expect(value(saved.preview, "home", "projects")).toBe(77);
    // The website still shows what is published.
    expect(value(await publicView(), "home", "projects")).toBe(
      value(before, "home", "projects")
    );
    // A second editor holding the old revision cannot overwrite it.
    expect(
      (
        await call("admin_save_statistics_draft", [
          board,
          current.draftRevision,
          current.draft,
        ])
      ).code
    ).toBe("STALE_REVISION");
    const discarded = await call("admin_discard_statistics_draft", [
      board,
      saved.draftRevision,
    ]);
    expect(discarded).toMatchObject({ code: "SUCCESS", unpublished: false });
    expect(discarded.draft.statistics.projects.mode).not.toBe("manual");
    const audit = await admin<
      Result[]
    >`SELECT action, changes FROM private.uc02_audit
      WHERE actor_user_id = ${board} AND action LIKE 'statistics.%' ORDER BY occurred_at DESC LIMIT 2`;
    expect(audit.map((a) => a.action)).toEqual([
      "statistics.draft_discarded",
      "statistics.draft_saved",
    ]);
    expect(audit[1].changes.sections).toEqual(["statistics.projects"]);
  });

  it("is managed by holders of the statistics permissions, including through a committee", async () => {
    const outsider = await user();
    const manager = await withAccess("COMMITTEE_MANAGER", await committee());
    const technical = await withAccess("TECHNICAL");
    expect((await call("admin_statistics", [outsider])).code).toBe("FORBIDDEN");
    expect((await call("admin_statistics", [manager])).code).toBe("FORBIDDEN");
    expect((await call("admin_publish_statistics", [manager, 1])).code).toBe(
      "FORBIDDEN"
    );
    expect((await call("admin_statistics", [technical])).canManage).toBe(true);
    // Delegated: a committee given statistics.view; its Chief may read but not change.
    const c = await committee();
    await admin`INSERT INTO private.group_permissions (committee_id, permission, scope) VALUES (${c}, 'statistics.view', 'all')`;
    const chief = await member();
    await admin`INSERT INTO private.leadership_appointments (member_id, committee_id, position_id, source, appointed_by)
      VALUES (${chief}, ${c}, 'chief', 'direct', ${board})`;
    const delegated = await call("admin_statistics", [chief]);
    expect(delegated).toMatchObject({ code: "SUCCESS", canManage: false });
    expect(
      (
        await call("admin_save_statistics_draft", [
          chief,
          delegated.draftRevision,
          delegated.draft,
        ])
      ).code
    ).toBe("FORBIDDEN");
  });

  it("counts a visit once per visitor per day and keeps nothing personal", async () => {
    const before = (await call("admin_statistics", [board])).evaluation
      .statistics.visitors.automatic;
    expect(
      await call("record_site_visit", ["203.0.113.40", "Synthetic Browser"])
    ).toEqual({ code: "SUCCESS", counted: true });
    expect(
      await call("record_site_visit", ["203.0.113.40", "Synthetic Browser"])
    ).toEqual({ code: "SUCCESS", counted: false });
    expect(
      (await call("record_site_visit", ["203.0.113.41", "Synthetic Browser"]))
        .counted
    ).toBe(true);
    const after = (await call("admin_statistics", [board])).evaluation
      .statistics.visitors.automatic;
    expect(after).toBe(before + 2);
    // Only a salted hash per visitor, and only for today and yesterday.
    const seen = await admin<
      Result[]
    >`SELECT visitor FROM private.site_visit_seen`;
    expect(
      seen.every((r) => Buffer.isBuffer(r.visitor) && r.visitor.length === 32)
    ).toBe(true);
    expect(JSON.stringify(seen)).not.toContain("203.0.113");
    await admin`INSERT INTO private.site_visit_seen (day, visitor) VALUES (current_date - 5, '\\x00')`;
    await admin`INSERT INTO private.site_visit_salts (day, salt) VALUES (current_date - 5, '\\x00')`;
    await call("record_site_visit", ["203.0.113.40", "Synthetic Browser"]);
    expect(
      await admin`SELECT 1 FROM private.site_visit_seen WHERE day < current_date - 1`
    ).toHaveLength(0);
    expect(
      await admin`SELECT 1 FROM private.site_visit_salts WHERE day < current_date - 1`
    ).toHaveLength(0);
  });

  it("keeps tables and internal routines away from the runtime and the browser roles", async () => {
    await expect(
      runtime`SELECT * FROM private.public_statistics_config`
    ).rejects.toThrow();
    await expect(
      runtime`SELECT * FROM private.site_visit_seen`
    ).rejects.toThrow();
    await expect(
      runtime`SELECT private.statistics_evaluate('{}'::jsonb)`
    ).rejects.toThrow();
    await expect(
      admin.begin(async (tx) => {
        await tx.unsafe("SET LOCAL ROLE anon");
        await tx`SELECT private.public_statistics()`;
      })
    ).rejects.toThrow();
  });
});
