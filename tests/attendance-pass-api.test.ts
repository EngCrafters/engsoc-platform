import jsQR from "jsqr";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /v1/me/attendance-pass (ADR 0032): the member's own short-lived pass, as a token and a QR
// Core renders. The database issues the token; here it is mocked.
const state = vi.hoisted(() => ({ getUser: vi.fn(), pass: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: state.getUser } }),
}));
vi.mock("@/lib/event-management/server", () => ({
  issueMemberPass: state.pass,
}));
const route = await import("../app/v1/me/attendance-pass/route");
const USER = "11111111-1111-4111-8111-111111111111";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl";
const TOKEN = `ESSQU-P1.${USER}.${"ab".repeat(16)}`;
function request(headers: Record<string, string> = {}) {
  return new Request("https://api.essqu.com/v1/me/attendance-pass", {
    headers: {
      origin: "https://essqu.com",
      authorization: `Bearer ${JWT}`,
      ...headers,
    },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic");
  state.getUser.mockResolvedValue({
    data: { user: { id: USER } },
    error: null,
  });
  state.pass.mockResolvedValue({
    code: "SUCCESS",
    name: "Synthetic Member",
    token: TOKEN,
    refreshAt: "2026-11-24T10:01:00Z",
    validMinutes: 3,
  });
});

describe("member attendance pass", () => {
  it("returns the pass with a scannable QR of exactly the token, never cached", async () => {
    const response = await route.GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://essqu.com"
    );
    const { data } = await response.json();
    expect(data).toMatchObject({
      code: "SUCCESS",
      name: "Synthetic Member",
      token: TOKEN,
      validMinutes: 3,
    });
    expect(state.pass).toHaveBeenCalledWith(USER);
    expect(data.qr).toMatch(/^data:image\/png;base64,/);
    const raw = await sharp(Buffer.from(data.qr.split(",")[1], "base64"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(
      jsQR(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height)
        ?.data
    ).toBe(TOKEN);
  });

  it("refuses signed-out callers, foreign origins and non-members without a QR", async () => {
    expect((await route.GET(request({ authorization: "" }))).status).toBe(401);
    expect(
      (await route.GET(request({ origin: "https://evil.test" }))).status
    ).toBe(403);
    state.pass.mockResolvedValue({ code: "MEMBER_REQUIRED" });
    const refused = await route.GET(request());
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).not.toContain("qr");
    state.pass.mockRejectedValue(new Error("secret SQL"));
    const failed = await route.GET(request());
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret SQL");
  });
});
