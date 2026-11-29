import { logServerError } from "@/lib/api/log";
import { json, problem, requestIdFrom } from "@/lib/api/http";
import { publicLeadership } from "@/lib/leadership/public";
export const dynamic = "force-dynamic";

/**
 * The public leadership tree (ADR 0034): live committees and active teams with their current
 * Chiefs and Assistant Chiefs. No key, like the public projects. The edge may share an answer for
 * 30 seconds, so appointments and revocations show within about a minute.
 */
export async function GET(request: Request) {
  const requestId = requestIdFrom(request);
  try {
    const data = await publicLeadership();
    return json(
      { data },
      {
        requestId,
        cacheControl:
          "public, max-age=0, s-maxage=30, stale-while-revalidate=30",
      }
    );
  } catch (error) {
    logServerError("public_leadership_failed", error, requestId);
    return problem("service-unavailable", requestId);
  }
}
