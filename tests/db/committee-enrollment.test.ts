import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0045 (ADR 0036) under the real restricted roles: committee and team registration
// settings, the committee choice made at registration and checked in the same transaction, and the
// join requests committee managers decide. app_runtime calls the routines as Core does.
describe("committee enrollment at registration (0045, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  let seq = 0;
  const ip = () => `198.45.${Math.floor(++seq / 250)}.${(seq % 250) + 1}`;
  async function call(fn: string, values: unknown[], db: Sql = runtime) {
    const rows = await db.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function authUser(email: string, confirmed = true) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id, email, email_confirmed_at)
      VALUES (${id}, ${email}, ${confirmed ? new Date() : null})`;
    return id;
  }
  async function committee(fields: Record<string, unknown> = {}) {
    const id = randomUUID();
    const slug = (fields.slug as string) ?? `ce-${tag()}`;
    await admin`INSERT INTO public.committees ${admin({ id, name: `CE ${slug}`, slug, ...fields })}`;
    return id;
  }
  async function team(
    committeeId: string,
    fields: Record<string, unknown> = {}
  ) {
    const [{ id }] = await admin`INSERT INTO private.committee_teams ${admin({
      committee_id: committeeId,
      name_en: `Team ${tag()}`,
      ...fields,
    })} RETURNING id`;
    return id as string;
  }
  const hash = (token: string) =>
    createHash("sha256").update(token).digest("hex");
  function register(
    choice: {
      committee?: string | null;
      team?: string | null;
      email?: string;
    } = {}
  ) {
    const token = randomBytes(32).toString("base64url");
    const email = choice.email ?? `enrol.${tag()}@gmail.com`;
    return call("submit_membership_application_v3", [
      "Synthetic Registrant",
      email,
      "industry_professional",
      null,
      null,
      null,
      "civil",
      [],
      "2026-11-v2",
      hash(token),
      ip(),
      choice.committee ?? null,
      choice.team ?? null,
    ]).then((result) => ({ result, email, token }));
  }
  const requestOf = async (applicationId: string) =>
    (
      await admin<
        Result[]
      >`SELECT * FROM private.committee_join_requests WHERE application_id = ${applicationId}`
    )[0];
  /** The applicant confirms the address and signs in: the member record follows (automatic policy). */
  async function becomeMember(email: string) {
    const user = await authUser(email);
    expect((await call("get_my_membership", [user])).code).toBe("SUCCESS");
    return user;
  }

  let board = "";
  let previousPolicy: string | null = null;
  beforeAll(async () => {
    board = await authUser(`board.${tag()}@example.org`);
    await admin`INSERT INTO public.administrative_access(user_id, access_level, granted_by) VALUES (${board}, 'BOARD_ADMIN', ${board})`;
    previousPolicy = (
      await admin`SELECT approval_policy FROM private.membership_settings`
    )[0].approval_policy;
    await admin`UPDATE private.membership_settings SET approval_policy = 'automatic'`;
  });
  afterAll(async () => {
    await admin`UPDATE private.membership_settings SET approval_policy = ${previousPolicy}`;
    await close(admin, runtime);
  });

  it("keeps Board Administration closed by default, and every other committee and team open", async () => {
    const existing =
      await admin`SELECT id FROM public.committees WHERE slug = 'board-administration'`;
    const boardCommittee =
      existing[0]?.id ??
      (await committee({
        slug: "board-administration",
        name: "Board Administration",
      }));
    const [b] =
      await admin`SELECT registration_open FROM public.committees WHERE id = ${boardCommittee}`;
    expect(b.registration_open).toBe(false);
    const other = await committee();
    const t = await team(other);
    expect(
      (
        await admin`SELECT registration_open FROM public.committees WHERE id = ${other}`
      )[0].registration_open
    ).toBe(true);
    expect(
      (
        await admin`SELECT registration_open FROM private.committee_teams WHERE id = ${t}`
      )[0].registration_open
    ).toBe(true);
  });

  it("offers live committees and active teams to the form, with names, descriptions and settings", async () => {
    const live = await committee({
      name_ar: "لجنة تجريبية",
      description: "What it does.",
      description_ar: "ما تقوم به.",
    });
    const active = await team(live, { description_en: "Builds things." });
    const inactive = await team(live, { status: "inactive" });
    const archived = await committee({ archived_at: new Date() });
    const options = await call("get_membership_options", []);
    const mine = options.committees.find((c: Result) => c.id === live);
    expect(mine).toMatchObject({
      name: { ar: "لجنة تجريبية" },
      description: { en: "What it does.", ar: "ما تقوم به." },
      open: true,
    });
    expect(mine.teams.map((t: Result) => t.id)).toEqual([active]);
    expect(mine.teams[0]).toMatchObject({
      description: { en: "Builds things.", ar: null },
      open: true,
    });
    expect(JSON.stringify(options)).not.toContain(inactive);
    expect(options.committees.map((c: Result) => c.id)).not.toContain(archived);
    // The Board comes first when it exists, and nothing private is published.
    expect(options.committees[0].slug).toBe("board-administration");
    expect(JSON.stringify(options.committees)).not.toContain("@");
  });

  it("records a committee choice as a pending request, separate from the approved membership", async () => {
    const c = await committee();
    const t = await team(c);
    const society = await register();
    expect(society.result).toMatchObject({
      code: "SUCCESS",
      status: "approved",
      enrollment: null,
    });
    expect(await requestOf(society.result.applicationId)).toBeUndefined();

    const joined = await register({ committee: c, team: t });
    expect(joined.result).toMatchObject({
      code: "SUCCESS",
      status: "approved",
      enrollment: { committeeId: c, teamId: t, status: "pending" },
    });
    expect(await requestOf(joined.result.applicationId)).toMatchObject({
      committee_id: c,
      team_id: t,
      status: "pending",
    });
    const [audit] = await admin<
      Result[]
    >`SELECT committee_id, actor_kind, changes FROM private.uc02_audit
      WHERE action = 'committee.join_requested' AND changes ->> 'applicationId' = ${joined.result.applicationId}`;
    expect(audit).toMatchObject({
      committee_id: c,
      actor_kind: "anonymous",
      changes: { teamId: t },
    });
    // The applicant sees it with the activation mode.
    const status = await call("get_membership_application_status", [
      hash(joined.token),
    ]);
    expect(status).toMatchObject({
      code: "SUCCESS",
      status: "approved",
      accountActivation: expect.stringMatching(
        /^(email_confirmation|immediate)$/
      ),
      enrollment: { committeeId: c, teamId: t, status: "pending" },
    });
    // A second registration with the same address is refused and makes no second request.
    const again = await register({ committee: c, email: joined.email });
    expect(again.result.code).toBe("ALREADY_APPLIED");
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.committee_join_requests WHERE committee_id = ${c}`
      )[0].n
    ).toBe(1);
  });

  it("checks eligibility at submission: closed committees and teams, foreign or inactive teams, archived committees", async () => {
    const closed = await committee({ registration_open: false });
    const openTeam = await team(closed);
    const closedTeam = await team(closed, { registration_open: false });
    const inactiveTeam = await team(closed, { status: "inactive" });
    const elsewhere = await team(await committee());
    const archived = await committee({ archived_at: new Date() });
    const refused = async (choice: {
      committee?: string | null;
      team?: string | null;
    }) => (await register(choice)).result;

    expect(await refused({ committee: closed })).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "committee",
      reason: "closed",
    });
    // A closed committee does not close its teams.
    expect((await refused({ committee: closed, team: openTeam })).code).toBe(
      "SUCCESS"
    );
    expect(
      await refused({ committee: closed, team: closedTeam })
    ).toMatchObject({ field: "team", reason: "closed" });
    expect(
      await refused({ committee: closed, team: inactiveTeam })
    ).toMatchObject({ field: "team", reason: "invalid" });
    expect(await refused({ committee: closed, team: elsewhere })).toMatchObject(
      { field: "team", reason: "invalid" }
    );
    expect(await refused({ committee: archived })).toMatchObject({
      field: "committee",
      reason: "invalid",
    });
    expect(await refused({ committee: randomUUID() })).toMatchObject({
      field: "committee",
      reason: "invalid",
    });
    expect(await refused({ team: openTeam })).toMatchObject({
      field: "committee",
      reason: "invalid",
    });
    // A refused choice stores nothing at all.
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.committee_join_requests WHERE committee_id = ${closed}`
      )[0].n
    ).toBe(1);
  });

  it("lets committees.manage open and close a committee, and teams.manage its teams, audited", async () => {
    const c = await committee();
    const t = await team(c);
    const outsider = await authUser(`out.${tag()}@example.org`);
    await admin`INSERT INTO public.administrative_access(user_id, access_level, committee_id, granted_by)
      VALUES (${outsider}, 'COMMITTEE_MANAGER', ${c}, ${board})`;
    expect(
      (
        await call("admin_set_registration_open", [
          outsider,
          "committee",
          c,
          false,
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (await call("admin_set_registration_open", [outsider, "team", t, false]))
        .code
    ).toBe("NOT_FOUND");
    expect(
      (
        await call("admin_set_registration_open", [
          board,
          "committee",
          c,
          false,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (await call("admin_set_registration_open", [board, "team", t, false]))
        .code
    ).toBe("SUCCESS");
    expect(
      (await call("admin_set_registration_open", [board, "parade", t, false]))
        .code
    ).toBe("VALIDATION_ERROR");
    const options = await call("get_membership_options", []);
    expect(options.committees.find((x: Result) => x.id === c)).toMatchObject({
      open: false,
      teams: [{ id: t, open: false }],
    });
    const actions = (
      await admin`SELECT action FROM private.uc02_audit WHERE committee_id = ${c} AND actor_user_id = ${board}
      ORDER BY occurred_at`
    ).map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "committee.registration_changed",
        "team.registration_changed",
      ])
    );
  });

  it("edits the Arabic name and descriptions with the six-argument form, and leaves them with the four-argument one", async () => {
    const c = await committee();
    const name = (
      await admin`SELECT name FROM public.committees WHERE id = ${c}`
    )[0].name;
    expect(
      (
        await call("admin_update_committee", [
          board,
          c,
          name,
          "لجنة",
          "English text.",
          "نص عربي.",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      await admin`SELECT name_ar, description, description_ar FROM public.committees WHERE id = ${c}`
    ).toEqual([
      {
        name_ar: "لجنة",
        description: "English text.",
        description_ar: "نص عربي.",
      },
    ]);
    expect(
      (
        await call("admin_update_committee", [
          board,
          c,
          name,
          "Changed English.",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT name_ar, description_ar FROM public.committees WHERE id = ${c}`
      )[0]
    ).toEqual({
      name_ar: "لجنة",
      description_ar: "نص عربي.",
    });
    expect(
      (await call("admin_update_committee", [board, c, name, "x", null, null]))
        .field
    ).toBe("nameAr");
  });

  it("approves a request once the applicant is a member, putting them on the roster with their team; no position or access", async () => {
    const c = await committee();
    const t = await team(c);
    const { result, email } = await register({ committee: c, team: t });
    const request = await requestOf(result.applicationId);
    // Not a member yet: the email is not confirmed.
    expect(
      (
        await call("decide_committee_join_request", [
          board,
          request.id,
          1,
          "approve",
          null,
        ])
      ).code
    ).toBe("MEMBERSHIP_PENDING");
    const member = await becomeMember(email);
    const manager = await authUser(`mgr.${tag()}@example.org`);
    await admin`INSERT INTO public.administrative_access(user_id, access_level, committee_id, granted_by)
      VALUES (${manager}, 'COMMITTEE_MANAGER', ${c}, ${board})`;
    expect(
      (
        await call("decide_committee_join_request", [
          manager,
          request.id,
          1,
          "approve",
          null,
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("decide_committee_join_request", [
          board,
          request.id,
          7,
          "approve",
          null,
        ])
      ).code
    ).toBe("STALE_REVISION");
    expect(
      await call("decide_committee_join_request", [
        board,
        request.id,
        1,
        "approve",
        null,
      ])
    ).toMatchObject({
      code: "SUCCESS",
      status: "approved",
      addedToRoster: true,
    });
    expect(
      await admin`SELECT team_id FROM private.committee_members WHERE committee_id = ${c} AND member_id = ${member}`
    ).toEqual([{ team_id: t }]);
    expect(
      (
        await call("decide_committee_join_request", [
          board,
          request.id,
          2,
          "decline",
          null,
        ])
      ).code
    ).toBe("ALREADY_DECIDED");
    // Nothing else is granted.
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.leadership_appointments WHERE member_id = ${member}`
      )[0].n
    ).toBe(0);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM public.administrative_access WHERE user_id = ${member}`
      )[0].n
    ).toBe(0);
    // The committee page shows it, with the roster member's team.
    const enrollment = await call("admin_committee_enrollment", [board, c]);
    expect(enrollment.requests[0]).toMatchObject({
      status: "approved",
      memberId: member,
      onRoster: true,
      team: { en: expect.any(String) },
    });
    expect(enrollment.rosterTeams[member]).toMatchObject({ id: t });
    // Only the committee page's viewers read it (committees.view, or teams or leadership for it).
    expect((await call("admin_committee_enrollment", [manager, c])).code).toBe(
      "FORBIDDEN"
    );
  });

  it("declines with a note, cancels with a rejected membership, and keeps an existing roster place", async () => {
    const c = await committee();
    const declined = await register({ committee: c });
    const d = await requestOf(declined.result.applicationId);
    expect(
      (
        await call("decide_committee_join_request", [
          board,
          d.id,
          1,
          "decline",
          "Full this term.",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await requestOf(declined.result.applicationId)).toMatchObject({
      status: "declined",
      decision_note: "Full this term.",
    });

    const rejected = await register({ committee: c });
    await admin`UPDATE private.membership_applications SET status = 'rejected', decided_by = ${board}, decided_at = now(), auto_approved = false
      WHERE id = ${rejected.result.applicationId}`;
    const r = await requestOf(rejected.result.applicationId);
    expect(
      (
        await call("decide_committee_join_request", [
          board,
          r.id,
          1,
          "approve",
          null,
        ])
      ).code
    ).toBe("APPLICATION_REJECTED");
    expect(
      (await call("get_membership_application_status", [hash(rejected.token)]))
        .enrollment.status
    ).toBe("cancelled");

    const already = await register({ committee: c });
    const member = await becomeMember(already.email);
    await admin`INSERT INTO private.committee_members(committee_id, member_id) VALUES (${c}, ${member})`;
    const a = await requestOf(already.result.applicationId);
    expect(
      await call("decide_committee_join_request", [
        board,
        a.id,
        1,
        "approve",
        null,
      ])
    ).toMatchObject({
      code: "SUCCESS",
      addedToRoster: false,
    });
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.committee_members WHERE committee_id = ${c} AND member_id = ${member}`
      )[0].n
    ).toBe(1);
  });

  it("shows the choice on the dashboard's application, keeps the table private, and goes with a purged member", async () => {
    const c = await committee();
    const { result, email } = await register({ committee: c });
    const detail = await call("get_membership_application", [
      board,
      result.applicationId,
    ]);
    expect(detail.application.enrollment).toMatchObject({
      committeeId: c,
      status: "pending",
      teamId: null,
    });
    await expect(
      runtime`SELECT * FROM private.committee_join_requests`
    ).rejects.toThrow();
    await expect(
      runtime.unsafe("SELECT private.enrollment_problem($1, NULL)", [c])
    ).rejects.toThrow();
    const member = await becomeMember(email);
    await admin`SELECT private.purge_member_data(${member}::uuid, 'member-photos-test')`;
    expect(await requestOf(result.applicationId)).toBeUndefined();
  });
});
