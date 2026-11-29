import { createHash } from "node:crypto";
import {
  corsHeaders,
  isAllowedOrigin,
  preflight,
  type CorsPolicy,
} from "@/lib/api/cors";
import { logServerError } from "@/lib/api/log";
import { json, problem, readJsonBody, requestIdFrom } from "@/lib/api/http";
import { certificatePdf } from "@/lib/certificates/process";
import { linkResolve } from "@/lib/certificates/server";
export const dynamic = "force-dynamic";

const CORS: CorsPolicy = {
  methods: "POST, OPTIONS",
  headers: "Content-Type, X-Request-Id",
};
export function OPTIONS(request: Request) {
  return preflight(request, requestIdFrom(request), CORS);
}

/**
 * An external recipient's download (ADR 0033): `{token}` from the emailed link (it travels in the
 * page's fragment and this body, never a URL a server logs). Valid until the link expires and while
 * the certificate is not revoked. `{check: true}` only reports whether the link works.
 */
export async function POST(request: Request) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin, CORS);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  const body = await readJsonBody(request);
  if (!body.ok) return problem(body.reason, requestId, { headers: cors });
  const value = body.value as { token?: unknown; check?: unknown } | null;
  if (
    !value ||
    typeof value.token !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.token)
  )
    return problem("not-found", requestId, { headers: cors });
  try {
    const data = await linkResolve(
      createHash("sha256").update(value.token).digest("hex")
    );
    if (data.code !== "SUCCESS" || !data.render)
      return problem(
        data.code === "EXPIRED" || data.code === "REVOKED"
          ? "conflict"
          : "not-found",
        requestId,
        {
          headers: cors,
          errors: [{ field: "token", code: data.code }],
        }
      );
    if (value.check === true)
      return json(
        {
          data: {
            code: "SUCCESS",
            number: data.render.number,
            title: data.render.fields.certificateTitle,
            recipientName: data.render.fields.recipientName,
            expiresAt: data.expiresAt,
          },
        },
        { requestId, cacheControl: "no-store", headers: cors }
      );
    const pdf = await certificatePdf(data.render);
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...cors,
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="certificate-${data.render.number}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-request-id": requestId,
      },
    });
  } catch (error) {
    logServerError("certificate_download_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}
