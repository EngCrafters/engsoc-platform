import { corsHeaders, isAllowedOrigin, preflight } from "@/lib/api/cors";
import { logServerError } from "@/lib/api/log";
import { problem, requestIdFrom } from "@/lib/api/http";
import { resolveClientIp } from "@/lib/client-ip/server";
import { recordSiteVisit } from "@/lib/statistics/server";
export const dynamic = "force-dynamic";

/** Crawlers, link previews and monitors: never counted as visitors. */
const NOT_A_VISITOR =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|monitor|lighthouse|headless|curl|wget|python|node-fetch|axios/i;

export function OPTIONS(request: Request): Response {
  return preflight(request, requestIdFrom(request));
}

/**
 * One website visit (ADR 0039), sent by the website's pages once a day per browser. Only from the
 * website's own origin; crawlers are ignored. Core counts each visitor once a day by a salted hash
 * of the address and browser that the database deletes after two days; nothing else is kept, and
 * the answer is always 204 with no body (a refused or uncounted visit looks the same).
 */
export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin);
  if (origin === null || !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  const agent = request.headers.get("user-agent");
  const done = () =>
    new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
    });
  if (!agent || NOT_A_VISITOR.test(agent)) return done();
  const ip = resolveClientIp(request.headers);
  if (!ip.ok) return done();
  try {
    await recordSiteVisit(ip.ip, agent.slice(0, 300));
  } catch (error) {
    // A visit that could not be counted is not the visitor's problem.
    logServerError("site_visit_failed", error, requestId);
  }
  return done();
}
