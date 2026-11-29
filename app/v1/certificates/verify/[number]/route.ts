import {
  corsHeaders,
  isAllowedOrigin,
  preflight,
  type CorsPolicy,
} from "@/lib/api/cors";
import { logServerError } from "@/lib/api/log";
import { json, problem, requestIdFrom } from "@/lib/api/http";
import { resolveClientIp } from "@/lib/client-ip/server";
import { verify } from "@/lib/certificates/server";
export const dynamic = "force-dynamic";

const CORS: CorsPolicy = { methods: "GET, OPTIONS", headers: "X-Request-Id" };
export function OPTIONS(request: Request) {
  return preflight(request, requestIdFrom(request), CORS);
}

/**
 * Public certificate verification by full number (ADR 0033): anyone, no key. Only what the certificate
 * itself shows (recipient name, title, activity, issuer, dates) and whether it is valid, revoked or
 * replaced; never an email. Sixty look-ups per address per ten minutes.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ number: string }> }
) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin, CORS);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  const { number } = await params;
  const ip = resolveClientIp(request.headers);
  if (!ip.ok)
    return problem("service-unavailable", requestId, { headers: cors });
  if (!number || number.length > 40)
    return problem("not-found", requestId, { headers: cors });
  try {
    const data = await verify(decodeURIComponent(number), ip.ip);
    if (data.code === "RATE_LIMITED")
      return problem("rate-limited", requestId, {
        headers: { ...cors, "retry-after": "600" },
      });
    if (data.code !== "SUCCESS")
      return problem("not-found", requestId, { headers: cors });
    return json(
      { data },
      { requestId, cacheControl: "no-store", headers: cors }
    );
  } catch (error) {
    logServerError("certificate_verify_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}
