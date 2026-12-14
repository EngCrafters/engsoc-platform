import { beforeEach, describe, expect, it, vi } from "vitest";

// The public leadership routes (ADR 0034) with the database and Storage replaced: these tests check
// each boundary (input shape, caching, the photo version, status mapping). The routines themselves
// are covered by tests/db/member-audience-leadership.test.ts against a real database.
const state = vi.hoisted(() => ({
  publicLeadership: vi.fn(),
  leaderPhotoKey: vi.fn(),
  readPhoto: vi.fn(),
}));
vi.mock("@/lib/leadership/public", () => ({
  publicLeadership: state.publicLeadership,
  leaderPhotoKey: state.leaderPhotoKey,
}));
vi.mock("@/lib/members/photos", () => ({ readPhoto: state.readPhoto }));

const tree = await import("../app/v1/leadership/route");
const photo = await import("../app/v1/leadership/[memberId]/photo/route");

const MEMBER = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";
const request = (url: string) => new Request(`https://api.essqu.com${url}`);
const ctx = (memberId: string) => ({ params: Promise.resolve({ memberId }) });

beforeEach(() => {
  vi.clearAllMocks();
  state.readPhoto.mockResolvedValue({
    bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    type: "image/jpeg",
  });
});

describe("GET /v1/leadership", () => {
  it("answers anyone with the tree, shared at the edge for 30 seconds", async () => {
    const data = {
      code: "SUCCESS",
      positions: [],
      committees: [
        {
          id: "c",
          slug: "media",
          name: "Media",
          nameAr: "اللجنة الإعلامية",
          board: false,
          leaders: [],
          teams: [],
        },
      ],
    };
    state.publicLeadership.mockResolvedValue(data);
    const res = await tree.GET(request("/v1/leadership"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=30, stale-while-revalidate=30"
    );
    expect((await res.json()).data).toEqual(data);
  });

  it("hides database errors", async () => {
    state.publicLeadership.mockRejectedValue(
      new Error("password authentication failed for app_runtime")
    );
    const res = await tree.GET(request("/v1/leadership"));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("app_runtime");
  });
});

describe("GET /v1/leadership/{memberId}/photo", () => {
  it("serves a current leader's photo; a versioned answer may be cached", async () => {
    state.leaderPhotoKey.mockResolvedValue(`member-photos/${VERSION}.jpg`);
    const versioned = await photo.GET(
      request(`/v1/leadership/${MEMBER}/photo?v=${VERSION}`),
      ctx(MEMBER)
    );
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get("content-type")).toBe("image/jpeg");
    expect(versioned.headers.get("cache-control")).toBe(
      "public, max-age=300, s-maxage=300"
    );
    expect(versioned.headers.get("content-security-policy")).toBe(
      "default-src 'none'"
    );
    expect(state.leaderPhotoKey).toHaveBeenCalledWith(MEMBER);
    expect(state.readPhoto).toHaveBeenCalledWith(
      `member-photos/${VERSION}.jpg`
    );
    const plain = await photo.GET(
      request(`/v1/leadership/${MEMBER}/photo`),
      ctx(MEMBER)
    );
    expect(plain.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate"
    );
  });

  it("is 404 for anyone who is not a current leader, a stale version or a malformed id", async () => {
    state.leaderPhotoKey.mockResolvedValue(null);
    expect(
      (await photo.GET(request(`/v1/leadership/${MEMBER}/photo`), ctx(MEMBER)))
        .status
    ).toBe(404);
    state.leaderPhotoKey.mockResolvedValue(`member-photos/${VERSION}.jpg`);
    const stale = "33333333-3333-4333-8333-333333333333";
    expect(
      (
        await photo.GET(
          request(`/v1/leadership/${MEMBER}/photo?v=${stale}`),
          ctx(MEMBER)
        )
      ).status
    ).toBe(404);
    expect(
      (await photo.GET(request(`/v1/leadership/x/photo`), ctx("x"))).status
    ).toBe(404);
    expect(
      (
        await photo.GET(
          request(`/v1/leadership/${MEMBER}/photo?v=../../x`),
          ctx(MEMBER)
        )
      ).status
    ).toBe(404);
    expect(state.readPhoto).not.toHaveBeenCalled();
    state.readPhoto.mockRejectedValue(new Error("storage down"));
    expect(
      (await photo.GET(request(`/v1/leadership/${MEMBER}/photo`), ctx(MEMBER)))
        .status
    ).toBe(503);
  });
});
