import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /v1/statistics and POST /v1/visits (ADR 0039). The routines decide the figures and the
// counting (tests/db/public-statistics); these routes shape the answers.

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  publicStatistics: vi.fn(),
  recordSiteVisit: vi.fn(),
}));
vi.mock("@/lib/statistics/server", () => ({
  publicStatistics: state.publicStatistics,
  recordSiteVisit: state.recordSiteVisit,
}));
const statistics = await import("../app/v1/statistics/route");
const visits = await import("../app/v1/visits/route");

const VIEW = {
  code: "SUCCESS",
  publishedAt: "2026-12-01T08:00:00Z",
  pages: {
    home: {
      enabled: true,
      items: [{ key: "members", label: { en: null, ar: null }, value: 12 }],
    },
    about: { enabled: false, items: [] },
  },
  chart: {
    foundationYear: 2000,
    years: [{ year: 2000, events: "unknown", projects: null }],
  },
};
const visit = (headers: Record<string, string>) =>
  new Request("https://api.essqu.com/v1/visits", { method: "POST", headers });
const BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
  state.publicStatistics.mockResolvedValue(VIEW);
  state.recordSiteVisit.mockResolvedValue({ code: "SUCCESS", counted: true });
});

describe("GET /v1/statistics", () => {
  it("publishes the published view, shared at the edge for 30 seconds", async () => {
    const res = await statistics.GET(
      new Request("https://api.essqu.com/v1/statistics")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage=30");
    const body = await res.json();
    expect(body.data).toEqual({
      publishedAt: VIEW.publishedAt,
      pages: VIEW.pages,
      chart: VIEW.chart,
    });
  });

  it("is unavailable, never invented, when the database fails", async () => {
    state.publicStatistics.mockRejectedValueOnce(new Error("down"));
    expect(
      (await statistics.GET(new Request("https://api.essqu.com/v1/statistics")))
        .status
    ).toBe(503);
  });
});

describe("POST /v1/visits", () => {
  it("counts a browser's visit from the website, with its address and browser only", async () => {
    const res = await visits.POST(
      visit({
        origin: "https://essqu.com",
        "user-agent": BROWSER,
        "x-vercel-forwarded-for": "203.0.113.9",
      })
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://essqu.com"
    );
    expect(state.recordSiteVisit).toHaveBeenCalledWith("203.0.113.9", BROWSER);
  });

  it("refuses other origins and ignores crawlers and link previews", async () => {
    expect(
      (
        await visits.POST(
          visit({ origin: "https://example.org", "user-agent": BROWSER })
        )
      ).status
    ).toBe(403);
    expect((await visits.POST(visit({ "user-agent": BROWSER }))).status).toBe(
      403
    );
    for (const agent of [
      "Googlebot/2.1",
      "WhatsApp/2.23",
      "facebookexternalhit/1.1",
      "curl/8.4",
      "",
    ])
      expect(
        (
          await visits.POST(
            visit({
              origin: "https://essqu.com",
              "user-agent": agent,
              "x-vercel-forwarded-for": "203.0.113.9",
            })
          )
        ).status
      ).toBe(204);
    expect(state.recordSiteVisit).not.toHaveBeenCalled();
  });

  it("answers the same when the visit cannot be counted", async () => {
    state.recordSiteVisit.mockRejectedValueOnce(new Error("down"));
    expect(
      (
        await visits.POST(
          visit({
            origin: "https://essqu.com",
            "user-agent": BROWSER,
            "x-vercel-forwarded-for": "203.0.113.9",
          })
        )
      ).status
    ).toBe(204);
  });
});
