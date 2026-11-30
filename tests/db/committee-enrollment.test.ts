import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";

// Migrations 0045 and 0048 (ADRs 0036 and 0038) under the real restricted roles: committee and team
// registration settings, the committee choice made at registration and checked in the same
// transaction, the roster place it becomes when the membership starts (no approval), and the
// member's own changes from the profile. app_runtime calls the routines as Core does.
describe("committee enrollment at registration (0045, 0048, real restricted roles)", () => {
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

  it("keeps the committee choice with the application, with no request to decide (ADR 0038)", async () => {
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
      enrollment: { committeeId: c, teamId: t, status: "accepted" },
    });
    // No join request: the choice is the application's.
    expect(await requestOf(joined.result.applicationId)).toBeUndefined();
    expect(
      await admin`SELECT committee_id, team_id FROM private.membership_applications WHERE id = ${joined.result.applicationId}`
    ).toEqual([{ committee_id: c, team_id: t }]);
    const [audit] = await admin<Result[]>`SELECT changes FROM private.uc02_audit
      WHERE action = 'membership.submitted' AND changes ->> 'applicationId' = ${joined.result.applicationId}`;
    expect(audit.changes).toMatchObject({ committeeId: c, teamId: t });
    // The applicant sees it with the activation mode: accepted, joining when membership starts.
    const status = await call("get_membership_application_status", [
      hash(joined.token),
    ]);
    expect(status).toMatchObject({
      code: "SUCCESS",
      status: "approved",
      accountActivation: expect.stringMatching(
        /^(email_confirmation|immediate)$/
      ),
      enrollment: {
        committeeId: c,
        teamId: t,
        status: "accepted",
        committee: { en: expect.any(String) },
      },
    });
    // The committee page lists them as joining when their membership starts.
    const page = await call("admin_committee_enrollment", [board, c]);
    expect(page.waiting).toEqual([
      expect.objectContaining({
        applicationId: joined.result.applicationId,
        teamId: t,
      }),
    ]);
    expect(page.pending).toBe(0);
    // A second registration with the same address is refused.
    const again = await register({ committee: c, email: joined.email });
    expect(again.result.code).toBe("ALREADY_APPLIED");
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.committee_join_requests WHERE committee_id = ${c}`
      )[0].n
    ).toBe(0);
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
    // A refused choice stores nothing; the one accepted (the open team) is kept with its application.
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.membership_applications WHERE committee_id = ${closed}`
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

  it("puts the new member on the roster with their team when membership starts; no position or access", async () => {
    const c = await committee();
    const t = await team(c);
    const { result, email, token } = await register({ committee: c, team: t });
    const member = await becomeMember(email);
    expect(
      await admin`SELECT team_id FROM private.committee_members WHERE committee_id = ${c} AND member_id = ${member}`
    ).toEqual([{ team_id: t }]);
    const [added] = await admin<
      Result[]
    >`SELECT committee_id, actor_kind, changes FROM private.uc02_audit
      WHERE action = 'committee.member_added' AND changes ->> 'applicationId' = ${result.applicationId}`;
    expect(added).toMatchObject({
      committee_id: c,
      actor_kind: "authenticated",
      changes: { memberId: member, teamId: t, source: "registration" },
    });
    expect(
      (await call("get_membership_application_status", [hash(token)]))
        .enrollment.status
    ).toBe("joined");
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
    // The committee page: on the roster with the team, no longer waiting.
    const page = await call("admin_committee_enrollment", [board, c]);
    expect(page.waiting).toEqual([]);
    expect(page.rosterTeams[member]).toMatchObject({ id: t });
    const manager = await authUser(`mgr.${tag()}@example.org`);
    await admin`INSERT INTO public.administrative_access(user_id, access_level, committee_id, granted_by)
      VALUES (${manager}, 'COMMITTEE_MANAGER', ${c}, ${board})`;
    // Only the committee page's viewers read it (committees.view, or teams or leadership for it).
    expect((await call("admin_committee_enrollment", [manager, c])).code).toBe(
      "FORBIDDEN"
    );
  });

  it("leaves out a team no longer active, skips an archived committee, and cancels with a rejected application", async () => {
    const c = await committee();
    const t = await team(c);
    const inactive = await register({ committee: c, team: t });
    await admin`UPDATE private.committee_teams SET status = 'inactive' WHERE id = ${t}`;
    const first = await becomeMember(inactive.email);
    expect(
      await admin`SELECT team_id FROM private.committee_members WHERE committee_id = ${c} AND member_id = ${first}`
    ).toEqual([{ team_id: null }]);

    const gone = await committee();
    const skipped = await register({ committee: gone });
    await admin`UPDATE public.committees SET archived_at = now() WHERE id = ${gone}`;
    const second = await becomeMember(skipped.email);
    expect(
      await admin`SELECT 1 FROM private.committee_members WHERE member_id = ${second}`
    ).toHaveLength(0);
    expect(
      await admin`SELECT changes ->> 'reason' AS reason FROM private.uc02_audit
        WHERE action = 'committee.join_skipped' AND committee_id = ${gone}`
    ).toEqual([{ reason: "committee_unavailable" }]);

    const rejected = await register({ committee: c });
    await admin`UPDATE private.membership_applications SET status = 'rejected', decided_by = ${board}, decided_at = now(), auto_approved = false
      WHERE id = ${rejected.result.applicationId}`;
    expect(
      (await call("get_membership_application_status", [hash(rejected.token)]))
        .enrollment.status
    ).toBe("cancelled");
    expect(
      (await call("admin_committee_enrollment", [board, c])).waiting
    ).toEqual([]);
  });

  it("shows the choice on the dashboard's application, keeps internals private, and goes with a purged member", async () => {
    const c = await committee();
    const { result, email } = await register({ committee: c });
    const detail = await call("get_membership_application", [
      board,
      result.applicationId,
    ]);
    expect(detail.application.enrollment).toMatchObject({
      committeeId: c,
      status: "accepted",
      teamId: null,
    });
    await expect(
      runtime`SELECT * FROM private.committee_join_requests`
    ).rejects.toThrow();
    for (const internal of [
      "SELECT private.enrollment_problem($1, NULL)",
      "SELECT private.registration_roster_join($1, $1, $1)",
      "SELECT private.member_leads_in($1, $1, NULL)",
    ])
      await expect(runtime.unsafe(internal, [c])).rejects.toThrow();
    const member = await becomeMember(email);
    await admin`SELECT private.purge_member_data(${member}::uuid, 'member-photos-test')`;
    expect(
      await admin`SELECT 1 FROM private.membership_applications WHERE id = ${result.applicationId}`
    ).toHaveLength(0);
    expect(
      await admin`SELECT 1 FROM private.committee_members WHERE member_id = ${member}`
    ).toHaveLength(0);
  });

  it("lets a member join, change team, move and leave from the profile, re-checked and audited", async () => {
    const c = await committee();
    const t = await team(c);
    const t2 = await team(c);
    const closedTeam = await team(c, { registration_open: false });
    const inactiveTeam = await team(c, { status: "inactive" });
    const c2 = await committee();
    const t3 = await team(c2);
    const closed = await committee({ registration_open: false });
    const society = await register();
    const member = await becomeMember(society.email);
    const set = (
      from: string | null,
      to: string | null,
      teamId: string | null
    ) => call("set_own_committee", [member, from, to, teamId]);
    const places = async () =>
      admin<
        Result[]
      >`SELECT committee_id, team_id FROM private.committee_members WHERE member_id = ${member} ORDER BY committee_id`;

    const own = await call("get_own_committees", [member]);
    expect(own.memberships).toEqual([]);
    expect((own.committees as Result[]).map((x) => x.id)).toContain(c);

    // Joining: re-checked like registration.
    expect(await set(null, closed, null)).toEqual({
      code: "CLOSED",
      field: "committee",
    });
    expect(await set(null, c, t3)).toEqual({
      code: "VALIDATION_ERROR",
      field: "team",
    });
    expect(await set(null, null, t)).toEqual({
      code: "VALIDATION_ERROR",
      field: "team",
    });
    const joined = await set(null, c, t);
    expect(joined.code).toBe("SUCCESS");
    expect(joined.memberships).toEqual([
      expect.objectContaining({
        committeeId: c,
        teamId: t,
        leadsCommittee: false,
      }),
    ]);
    expect((await set(null, c2, null)).code).toBe("ALREADY_ON_COMMITTEE");

    // The team: change it, refused when closed or inactive, then leave it and keep the committee.
    expect((await set(c, c, t2)).code).toBe("SUCCESS");
    expect(await set(c, c, closedTeam)).toEqual({
      code: "CLOSED",
      field: "team",
    });
    expect(await set(c, c, inactiveTeam)).toEqual({
      code: "VALIDATION_ERROR",
      field: "team",
    });
    expect((await set(c, c, null)).code).toBe("SUCCESS");
    expect(await places()).toEqual([{ committee_id: c, team_id: null }]);

    // Moving: one transaction, two audit rows sharing a change id.
    const moved = await set(c, c2, t3);
    expect(moved.code).toBe("SUCCESS");
    expect(await places()).toEqual([{ committee_id: c2, team_id: t3 }]);
    const audit = await admin<
      Result[]
    >`SELECT committee_id, action, changes FROM private.uc02_audit
      WHERE changes ->> 'memberId' = ${member} AND changes ->> 'source' = 'self'
      ORDER BY occurred_at, action`;
    expect(audit.map((a) => a.action)).toEqual([
      "committee.member_added",
      "committee.member_updated",
      "committee.member_updated",
      "committee.member_added",
      "committee.member_removed",
    ]);
    const [added, removed] = audit.slice(3);
    expect(added.committee_id).toBe(c2);
    expect(removed.committee_id).toBe(c);
    expect(added.changes.changeId).toBe(removed.changes.changeId);

    // A committee an administrator already put them on cannot be moved into twice.
    const other = await committee();
    await admin`INSERT INTO private.committee_members (committee_id, member_id) VALUES (${other}, ${member})`;
    expect((await set(c2, other, null)).code).toBe("ALREADY_ON_COMMITTEE");
    expect((await set(other, null, null)).code).toBe("SUCCESS");
    // An archived committee accepts no roster change.
    const archived = await committee();
    await admin`INSERT INTO private.committee_members (committee_id, member_id) VALUES (${archived}, ${member})`;
    await admin`UPDATE public.committees SET archived_at = now() WHERE id = ${archived}`;
    expect((await set(archived, null, null)).code).toBe("COMMITTEE_ARCHIVED");
    // Leaving.
    expect((await set(c2, null, null)).code).toBe("SUCCESS");
    expect(await places()).toEqual([{ committee_id: archived, team_id: null }]);
    expect((await set(c, null, null)).code).toBe("NOT_FOUND");
    // Only members.
    const stranger = await authUser(`stranger.${tag()}@example.org`);
    expect((await call("get_own_committees", [stranger])).code).toBe(
      "MEMBER_REQUIRED"
    );
    expect(
      (await call("set_own_committee", [stranger, null, c, null])).code
    ).toBe("MEMBER_REQUIRED");
  });

  it("never changes leadership: a leader cannot leave or move away until the appointment ends", async () => {
    const c = await committee();
    const t = await team(c);
    const c2 = await committee();
    const society = await register();
    const member = await becomeMember(society.email);
    expect((await call("set_own_committee", [member, null, c, t])).code).toBe(
      "SUCCESS"
    );
    const [appointment] = await admin<Result[]>`
      INSERT INTO private.leadership_appointments (member_id, team_id, position_id, source, appointed_by)
      VALUES (${member}, ${t}, 'chief', 'direct', ${board}) RETURNING id`;
    const own = await call("get_own_committees", [member]);
    expect(own.memberships[0]).toMatchObject({
      leadsCommittee: true,
      leadsTeam: true,
    });
    for (const [to, teamId, field] of [
      [c, null, "team"],
      [c2, null, "committee"],
      [null, null, "committee"],
    ] as const)
      expect(await call("set_own_committee", [member, c, to, teamId])).toEqual({
        code: "LEADERSHIP_HELD",
        field,
      });
    expect(
      await admin`SELECT team_id FROM private.committee_members WHERE member_id = ${member}`
    ).toEqual([{ team_id: t }]);
    // Once an administrator ends the appointment, the member may leave; access never changed.
    await admin`UPDATE private.leadership_appointments SET ended_at = now(), ended_by = ${board},
      end_reason = 'Term ended' WHERE id = ${appointment.id}`;
    expect(
      (await call("set_own_committee", [member, c, null, null])).code
    ).toBe("SUCCESS");
    expect(
      await admin`SELECT 1 FROM public.administrative_access WHERE user_id = ${member}`
    ).toHaveLength(0);
  });

  it("filters and member administration follow the roster", async () => {
    const c = await committee();
    const t = await team(c);
    const c2 = await committee();
    const society = await register();
    const member = await becomeMember(society.email);
    const email = society.email;
    expect((await call("set_own_committee", [member, null, c, t])).code).toBe(
      "SUCCESS"
    );
    const certificate = async (filters: object) =>
      (await call("cert_member_audience", [board, filters, email, 0, false]))
        .matching;
    const emailCentre = async (audience: object) =>
      (await call("email_audience_preview", [board, audience, email, 0, null]))
        .matching;
    // A team's roster members now match its Teams filter (ADR 0038), not only its leaders.
    expect(await certificate({ teams: [t] })).toBe(1);
    expect(await emailCentre({ teams: [t] })).toBe(1);
    expect(await certificate({ committees: [c] })).toBe(1);
    expect(
      (await call("admin_get_member", [board, member])).committees
    ).toEqual([expect.objectContaining({ id: c, team: expect.any(String) })]);

    expect((await call("set_own_committee", [member, c, c2, null])).code).toBe(
      "SUCCESS"
    );
    expect(await certificate({ teams: [t] })).toBe(0);
    expect(await emailCentre({ teams: [t] })).toBe(0);
    expect(await certificate({ committees: [c2] })).toBe(1);
    expect(
      (await call("admin_get_member", [board, member])).committees
    ).toEqual([expect.objectContaining({ id: c2, team: null })]);
  });
});
