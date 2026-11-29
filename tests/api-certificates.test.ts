import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The certificate routes of Core API v1 (ADR 0033), with the database and the renderer replaced:
// these tests check each boundary (origin, input shape, session, status mapping, headers). The
// routines themselves are covered by tests/db/certificates.test.ts against a real database.
const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  verify: vi.fn(),
  linkResolve: vi.fn(),
  memberList: vi.fn(),
  memberRender: vi.fn(),
  certificatePdf: vi.fn(),
  processCertificates: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: state.getUser } }),
}));
vi.mock("@/lib/certificates/server", () => ({
  verify: state.verify,
  linkResolve: state.linkResolve,
  memberList: state.memberList,
  memberRender: state.memberRender,
}));
vi.mock("@/lib/certificates/process", () => ({
  certificatePdf: state.certificatePdf,
  processCertificates: state.processCertificates,
}));

const verifyRoute =
  await import("../app/v1/certificates/verify/[number]/route");
const downloadRoute = await import("../app/v1/certificates/download/route");
const mineRoute = await import("../app/v1/me/certificates/route");
const pdfRoute =
  await import("../app/v1/me/certificates/[certificateId]/pdf/route");

const USER = "11111111-1111-4111-8111-111111111111";
const CERT = "33333333-3333-4333-8333-333333333333";
const NUMBER = "ES-26-0142-K7QDX";
const TOKEN = "f".repeat(64);
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl";
const RENDER = {
  number: NUMBER,
  fields: {
    certificateTitle: "Certificate of Attendance",
    recipientName: "Amal",
  },
};

function request(
  url: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  return new Request(`https://api.essqu.com${url}`, {
    method: init.method ?? "GET",
    headers: {
      origin: "https://essqu.com",
      "content-type": "application/json",
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
const member = { authorization: `Bearer ${JWT}` };
const numberCtx = (n: string) => ({ params: Promise.resolve({ number: n }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic");
  state.getUser.mockResolvedValue({
    data: { user: { id: USER } },
    error: null,
  });
  state.certificatePdf.mockResolvedValue(Buffer.from("%PDF-1.7 synthetic"));
  state.processCertificates.mockResolvedValue({ claimed: 0 });
});

describe("GET /v1/certificates/verify/{number}", () => {
  it("answers anyone with the public facts, rate-limited per client address", async () => {
    state.verify.mockResolvedValue({
      code: "SUCCESS",
      status: "valid",
      number: NUMBER,
      recipientName: "Amal",
    });
    const ok = await verifyRoute.GET(
      request(`/v1/certificates/verify/${NUMBER}`, {
        headers: { "x-vercel-forwarded-for": "203.0.113.9" },
      }),
      numberCtx(NUMBER)
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect((await ok.json()).data).toMatchObject({
      status: "valid",
      recipientName: "Amal",
    });
    expect(state.verify).toHaveBeenCalledWith(NUMBER, "203.0.113.9");

    state.verify.mockResolvedValue({ code: "RATE_LIMITED" });
    const limited = await verifyRoute.GET(
      request("/v1/certificates/verify/x"),
      numberCtx(NUMBER)
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("600");

    state.verify.mockResolvedValue({ code: "NOT_FOUND" });
    expect(
      (
        await verifyRoute.GET(
          request("/v1/certificates/verify/x"),
          numberCtx("ES-00")
        )
      ).status
    ).toBe(404);
  });

  it("refuses other origins, overlong numbers and hides database errors", async () => {
    const foreign = await verifyRoute.GET(
      request("/v1/certificates/verify/x", {
        headers: { origin: "https://evil.example" },
      }),
      numberCtx(NUMBER)
    );
    expect(foreign.status).toBe(403);
    expect(
      (
        await verifyRoute.GET(
          request("/v1/certificates/verify/x"),
          numberCtx("E".repeat(41))
        )
      ).status
    ).toBe(404);
    expect(state.verify).not.toHaveBeenCalled();
    state.verify.mockRejectedValue(
      new Error("password authentication failed for app_runtime")
    );
    const down = await verifyRoute.GET(
      request("/v1/certificates/verify/x"),
      numberCtx(NUMBER)
    );
    expect(down.status).toBe(503);
    expect(await down.text()).not.toContain("app_runtime");
  });
});

describe("POST /v1/certificates/download", () => {
  it("only ever looks up the hash of a well-formed token", async () => {
    for (const body of [
      {},
      { token: "abc" },
      { token: TOKEN.toUpperCase() },
      { token: 7 },
    ])
      expect(
        (
          await downloadRoute.POST(
            request("/v1/certificates/download", { method: "POST", body })
          )
        ).status
      ).toBe(404);
    expect(state.linkResolve).not.toHaveBeenCalled();
    state.linkResolve.mockResolvedValue({
      code: "SUCCESS",
      render: RENDER,
      expiresAt: "2026-12-24T00:00:00Z",
    });
    const check = await downloadRoute.POST(
      request("/v1/certificates/download", {
        method: "POST",
        body: { token: TOKEN, check: true },
      })
    );
    expect(state.linkResolve).toHaveBeenCalledWith(
      createHash("sha256").update(TOKEN).digest("hex")
    );
    expect(check.status).toBe(200);
    expect((await check.json()).data).toEqual({
      code: "SUCCESS",
      number: NUMBER,
      title: "Certificate of Attendance",
      recipientName: "Amal",
      expiresAt: "2026-12-24T00:00:00Z",
    });
    expect(state.certificatePdf).not.toHaveBeenCalled();
  });

  it("returns the PDF as an attachment, and says why a link no longer works", async () => {
    state.linkResolve.mockResolvedValue({
      code: "SUCCESS",
      render: RENDER,
      expiresAt: "2026-12-24T00:00:00Z",
    });
    const pdf = await downloadRoute.POST(
      request("/v1/certificates/download", {
        method: "POST",
        body: { token: TOKEN },
      })
    );
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toBe(
      `attachment; filename="certificate-${NUMBER}.pdf"`
    );
    expect(pdf.headers.get("cache-control")).toBe("private, no-store");
    expect(state.certificatePdf).toHaveBeenCalledWith(RENDER);
    for (const [code, status] of [
      ["EXPIRED", 409],
      ["REVOKED", 409],
      ["NOT_FOUND", 404],
    ] as const) {
      state.linkResolve.mockResolvedValue({ code });
      const res = await downloadRoute.POST(
        request("/v1/certificates/download", {
          method: "POST",
          body: { token: TOKEN },
        })
      );
      expect(res.status).toBe(status);
      if (status === 409) expect((await res.json()).errors[0].code).toBe(code);
    }
  });
});

describe("member certificate routes", () => {
  it("requires a signed-in member", async () => {
    expect((await mineRoute.GET(request("/v1/me/certificates"))).status).toBe(
      401
    );
    state.getUser.mockResolvedValue({
      data: { user: null },
      error: { status: 401 },
    });
    expect(
      (await mineRoute.GET(request("/v1/me/certificates", { headers: member })))
        .status
    ).toBe(401);
    expect(state.memberList).not.toHaveBeenCalled();
  });

  it("finishes the member's certificates still being prepared before answering", async () => {
    state.memberList
      .mockResolvedValueOnce({
        code: "SUCCESS",
        certificates: [
          { id: CERT, status: "processing" },
          { id: "44444444-4444-4444-8444-444444444444", status: "issued" },
        ],
      })
      .mockResolvedValueOnce({
        code: "SUCCESS",
        certificates: [{ id: CERT, status: "issued" }],
      });
    const res = await mineRoute.GET(
      request("/v1/me/certificates", { headers: member })
    );
    expect(res.status).toBe(200);
    expect(state.processCertificates).toHaveBeenCalledWith({
      ids: [CERT],
      limit: 10,
      budgetMs: 8_000,
    });
    expect(state.memberList).toHaveBeenCalledTimes(2);
    expect(state.memberList).toHaveBeenCalledWith(USER);
    expect((await res.json()).data.certificates).toEqual([
      { id: CERT, status: "issued" },
    ]);
  });

  it("serves only the member's own issued certificate as a PDF", async () => {
    const ctx = (id: string) => ({
      params: Promise.resolve({ certificateId: id }),
    });
    expect(
      (
        await pdfRoute.GET(
          request("/v1/me/certificates/x/pdf", { headers: member }),
          ctx("x")
        )
      ).status
    ).toBe(404);
    state.memberRender.mockResolvedValue({ code: "NOT_FOUND" });
    expect(
      (
        await pdfRoute.GET(
          request("/v1/me/certificates/x/pdf", { headers: member }),
          ctx(CERT)
        )
      ).status
    ).toBe(404);
    expect(state.memberRender).toHaveBeenCalledWith(USER, CERT);
    state.memberRender.mockResolvedValue({ code: "SUCCESS", render: RENDER });
    const pdf = await pdfRoute.GET(
      request("/v1/me/certificates/x/pdf", { headers: member }),
      ctx(CERT)
    );
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode(await pdf.arrayBuffer())).toBe(
      "%PDF-1.7 synthetic"
    );
    state.certificatePdf.mockRejectedValue(new Error("font file missing"));
    expect(
      (
        await pdfRoute.GET(
          request("/v1/me/certificates/x/pdf", { headers: member }),
          ctx(CERT)
        )
      ).status
    ).toBe(503);
  });
});
