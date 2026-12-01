import { logServerError } from "@/lib/api/log";
import { json, problem, requestIdFrom } from "@/lib/api/http";
import { publicStatistics } from "@/lib/statistics/server";
export const dynamic = "force-dynamic";

/**
 * The published public statistics (ADR 0039): for the home and About pages, whether each section
 * shows and its figures in order (hidden ones left out), and the annual record for the chart. No
 * key, like the public leadership. The edge may share an answer for 30 seconds, so a publish or a
 * new record shows within about a minute, with no website redeployment.
 */
export async function GET(request: Request) {
  const requestId = requestIdFrom(request);
  try {
    const result = await publicStatistics();
    if (result.code !== "SUCCESS")
      return problem("service-unavailable", requestId);
    const { code: _code, ...data } = result;
    void _code;
    return json(
      { data },
      {
        requestId,
        cacheControl:
          "public, max-age=0, s-maxage=30, stale-while-revalidate=30",
      }
    );
  } catch (error) {
    logServerError("public_statistics_failed", error, requestId);
    return problem("service-unavailable", requestId);
  }
}
