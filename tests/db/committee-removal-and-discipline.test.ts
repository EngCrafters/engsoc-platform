import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migrations 0046 and 0047 (ADR 0037) under the real restricted roles: the Technical Team
// committee is gone from every list (Technical access is a level, not that committee), Society
// Affairs alone stays protected from archiving, a registration may leave the discipline out, and
// members set, change or clear it in their profile.
describe("Technical Team committee removed, discipline optional (0046, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  let seq = 0;
  const ip = () => `198.46.${Math.floor(++seq / 250)}.${(seq % 250) + 1}`;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function authUser(email: string) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id, email, email_confirmed_at) VALUES (${id}, ${email}, now())`;
    return id;
  }
  function register(discipline: string | null) {
    const token = randomBytes(32).toString("base64url");
    const email = `nodiscipline.${tag()}@gmail.com`;
    return call("submit_membership_application_v3", [
      "Synthetic Registrant",
      email,
      "industry_professional",
      null,
      null,
      null,
      discipline,
      [],
      "2026-11-v2",
      createHash("sha256").update(token).digest("hex"),
      ip(),
      null,
      null,
    ]).then((result) => ({ result, email }));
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

  it("removes the Technical Team committee and records it, keeping audit rows as history", async () => {
    expect(
      await admin`SELECT 1 FROM public.committees WHERE slug = 'technical-team'`
    ).toHaveLength(0);
    const [removed] = await admin<Result[]>`
      SELECT committee_id, actor_kind, changes FROM private.uc02_audit
      WHERE action = 'committee.deleted' AND changes ->> 'slug' = 'technical-team'`;
    expect(removed).toMatchObject({
      actor_kind: "migration",
      changes: { name: "Technical Team", joinRequests: [], permissionRows: 0 },
    });
    // Audit rows keep a removed committee's id without a foreign key (as deleted events' do).
    expect(
      await admin`SELECT 1 FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
        AND contype = 'f' AND confrelid = 'public.committees'::regclass`
    ).toHaveLength(0);
  });

  it("is gone from registration options, the committee list and the leadership tree", async () => {
    const options = await call("get_membership_options", []);
    expect((options.committees as Result[]).map((c) => c.slug)).not.toContain(
      "technical-team"
    );
    const list = await call("admin_list_committees", [board]);
    expect(list.code).toBe("SUCCESS");
    expect((list.committees as Result[]).map((c) => c.slug)).not.toContain(
      "technical-team"
    );
    const leadership = await call("public_leadership", []);
    expect(
      (leadership.committees as Result[]).map((c) => c.slug)
    ).not.toContain("technical-team");
  });

  it("keeps Society Affairs, and only it, protected from archiving", async () => {
    const list = await call("admin_list_committees", [board]);
    const protectedSlugs = (list.committees as Result[])
      .filter((c) => c.protected)
      .map((c) => c.slug);
    expect(protectedSlugs).toEqual(["society-affairs"]);
    const [affairs] =
      await admin`SELECT id FROM public.committees WHERE slug = 'society-affairs'`;
    expect(
      (await call("admin_set_committee_archived", [board, affairs.id, true]))
        .code
    ).toBe("PROTECTED_COMMITTEE");
  });

  it("keeps Technical access, which is a level and never needed the committee", async () => {
    const tech = await authUser(`tech.${tag()}@example.org`);
    await admin`INSERT INTO public.administrative_access(user_id, access_level, granted_by)
      VALUES (${tech}, 'TECHNICAL', ${tech})`;
    const list = await call("admin_list_committees", [tech]);
    expect(list.code).toBe("SUCCESS");
    expect((list.committees as Result[]).length).toBeGreaterThan(0);
  });

  it("accepts a registration without a discipline; the member then has none until their profile sets one", async () => {
    const { result, email } = await register(null);
    expect(result.code).toBe("SUCCESS");
    const [application] = await admin<Result[]>`
      SELECT discipline FROM private.membership_applications WHERE id = ${result.applicationId}`;
    expect(application.discipline).toBeNull();

    const user = await authUser(email);
    expect((await call("get_my_membership", [user])).member).toMatchObject({
      status: "member",
    });
    const [member] = await admin<
      Result[]
    >`SELECT major FROM public.members WHERE id = ${user}`;
    expect(member.major).toBeNull();
    // The profile is where the discipline is kept: setting one there works as before.
    const saved = await call("update_own_profile_v2", [
      user,
      null,
      "industry_professional",
      null,
      null,
      null,
      "electrical",
      [],
    ]);
    expect(saved.code).toBe("SUCCESS");
    expect(
      (await admin`SELECT major FROM public.members WHERE id = ${user}`)[0]
        .major
    ).toBe("electrical");
  });

  it("lets members set, change and clear their discipline (0047); filters and member admin follow", async () => {
    const { result, email } = await register(null);
    expect(result.code).toBe("SUCCESS");
    const user = await authUser(email);
    expect((await call("get_my_membership", [user])).code).toBe("SUCCESS");
    const profile = (discipline: string | null) =>
      call("update_own_profile_v2", [
        user,
        null,
        "industry_professional",
        null,
        null,
        null,
        discipline,
        [],
      ]);
    const major = async () =>
      (await admin`SELECT major FROM public.members WHERE id = ${user}`)[0]
        .major;
    const electrical = { disciplines: ["electrical"] };
    // Certificate member filters and the Email Centre audience (searched by this member's address).
    const certificate = async (filters: object) =>
      call("cert_member_audience", [board, filters, email, 0, false]);
    const emailCentre = async (audience: object) =>
      call("email_audience_preview", [board, audience, email, 0, null]);

    // No discipline: listed without a discipline filter, not matched by one.
    expect((await certificate({})).members).toEqual([
      expect.objectContaining({ email, discipline: null }),
    ]);
    expect((await certificate(electrical)).matching).toBe(0);
    expect((await emailCentre({})).matching).toBe(1);
    expect((await emailCentre(electrical)).matching).toBe(0);

    // Set it.
    expect((await profile("electrical")).code).toBe("SUCCESS");
    expect(await major()).toBe("electrical");
    expect((await certificate(electrical)).members).toEqual([
      expect.objectContaining({ email, discipline: "electrical" }),
    ]);
    expect((await emailCentre(electrical)).matching).toBe(1);
    // Change it.
    expect((await profile("civil")).code).toBe("SUCCESS");
    expect(await major()).toBe("civil");
    expect((await certificate(electrical)).matching).toBe(0);
    expect((await certificate({ disciplines: ["civil"] })).matching).toBe(1);

    // Clear it: null or blank, audited as a discipline change.
    const audits = async () =>
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit
          WHERE action = 'member.profile_updated' AND actor_user_id = ${user}
            AND changes -> 'fields' ? 'discipline'`
      )[0].n;
    const before = await audits();
    const cleared = await profile(null);
    expect(cleared.code).toBe("SUCCESS");
    expect(cleared.discipline).toBeNull();
    expect(await major()).toBeNull();
    expect(await audits()).toBe(before + 1);
    expect((await profile("  ")).code).toBe("SUCCESS");
    expect(await audits()).toBe(before + 1);
    expect((await certificate({ disciplines: ["civil"] })).matching).toBe(0);
    expect((await emailCentre({ disciplines: ["civil"] })).matching).toBe(0);

    // An unknown one is refused and changes nothing.
    expect(await profile("aerospace")).toEqual({
      code: "VALIDATION_ERROR",
      field: "discipline",
    });
    expect(await major()).toBeNull();

    // Member management shows a member without a discipline.
    const listed = await call("admin_list_members", [board, email, "all", 0]);
    expect(listed.code).toBe("SUCCESS");
    expect(listed.members).toEqual([
      expect.objectContaining({ id: user, discipline: null }),
    ]);
    const detail = await call("admin_get_member", [board, user]);
    expect(detail.member).toMatchObject({ id: user, discipline: null });
  });

  it("keeps a discipline that is sent, and refuses an unknown one", async () => {
    const given = await register("mechanical");
    expect(given.result.code).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT discipline FROM private.membership_applications WHERE id = ${given.result.applicationId}`
      )[0].discipline
    ).toBe("mechanical");
    expect((await register("aerospace")).result).toEqual({
      code: "VALIDATION_ERROR",
      field: "discipline",
    });
  });
});
