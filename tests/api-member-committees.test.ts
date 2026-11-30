import { beforeEach, describe, expect, it, vi } from "vitest";

// GET and PATCH /v1/me/committees (ADR 0038): the member's own committee and team, changed with no
// approval. The route only shapes the request; the routine decides (tests/db/committee-enrollment).

const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  own: vi.fn(),
  set: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: state.getUser } }),
}));
vi.mock("@/lib/members/committees", () => ({
  ownCommittees: state.own,
  setOwnCommittee: state.set,
}));
const route = await import("../app/v1/me/committees/route");

const USER = "11111111-1111-4111-8111-111111111111";
const COMMITTEE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const TEAM = "44444444-4444-4444-8444-444444444444";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl";
function request(method: string, body?: object | string) {
  return new Request("https://api.essqu.com/v1/me/committees", {
    method,
    headers: {
      origin: "https://essqu.com",
      authorization: `Bearer ${JWT}`,
      "content-type": "application/json",
    },
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
}
const STATE = {
  code: "SUCCESS",
  memberships: [
    {
      committeeId: COMMITTEE,
      committee: { en: "Media Committee", ar: "اللجنة الإعلامية" },
      teamId: TEAM,
      team: { en: "Photography", ar: null },
      archived: false,
      leadsCommittee: false,
      leadsTeam: false,
    },
  ],
  committees: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic");
  state.getUser.mockResolvedValue({
    data: { user: { id: USER } },
    error: null,
  });
  state.own.mockResolvedValue(STATE);
  state.set.mockResolvedValue(STATE);
});

describe("own committee and team API (ADR 0038)", () => {
  it("serves only the verified member, never cached", async () => {
    const res = await route.GET(request("GET"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await res.json()).data.memberships[0]).toMatchObject({
      committeeId: COMMITTEE,
      teamId: TEAM,
    });
    expect(state.own).toHaveBeenCalledWith(USER);
    state.own.mockResolvedValue({ code: "MEMBER_REQUIRED" });
    expect((await route.GET(request("GET"))).status).toBe(403);
  });

  it("passes join, team change, move and leave to the routine for the verified member", async () => {
    for (const change of [
      { from: null, committee: COMMITTEE, team: TEAM },
      { from: COMMITTEE, committee: COMMITTEE, team: null },
      { from: COMMITTEE, committee: OTHER, team: null },
      { from: COMMITTEE, committee: null, team: null },
    ]) {
      const res = await route.PATCH(request("PATCH", change));
      expect(res.status).toBe(200);
      expect(state.set).toHaveBeenLastCalledWith(USER, change);
    }
  });

  it("refuses a malformed change before the database", async () => {
    const field = async (body: object | string) => {
      const res = await route.PATCH(request("PATCH", body));
      expect(res.status).toBe(422);
      return (await res.json()).errors?.[0]?.field;
    };
    expect(await field({ committee: COMMITTEE, team: null })).toBe("committee");
    expect(await field({ from: null, committee: "media", team: null })).toBe(
      "committee"
    );
    expect(await field({ from: null, committee: COMMITTEE, team: "x" })).toBe(
      "team"
    );
    expect(await field({ from: COMMITTEE, committee: null, team: TEAM })).toBe(
      "team"
    );
    expect(
      await field({
        from: null,
        committee: COMMITTEE,
        team: null,
        memberId: USER,
      })
    ).toBe("committee");
    expect(state.set).not.toHaveBeenCalled();
  });

  it("answers the routine's refusals as conflicts that name the field", async () => {
    for (const [code, field] of [
      ["LEADERSHIP_HELD", "committee"],
      ["CLOSED", "team"],
      ["ALREADY_ON_COMMITTEE", "committee"],
      ["COMMITTEE_ARCHIVED", "committee"],
    ]) {
      state.set.mockResolvedValueOnce({ code, field });
      const res = await route.PATCH(
        request("PATCH", { from: COMMITTEE, committee: OTHER, team: null })
      );
      expect(res.status).toBe(409);
      expect((await res.json()).errors).toEqual([{ field, code }]);
    }
    state.set.mockResolvedValueOnce({ code: "NOT_FOUND", field: "committee" });
    expect(
      (
        await route.PATCH(
          request("PATCH", { from: OTHER, committee: null, team: null })
        )
      ).status
    ).toBe(404);
  });

  it("is unavailable, not wrong, when the database fails", async () => {
    state.set.mockRejectedValueOnce(new Error("down"));
    expect(
      (
        await route.PATCH(
          request("PATCH", { from: null, committee: COMMITTEE, team: null })
        )
      ).status
    ).toBe(503);
  });
});
