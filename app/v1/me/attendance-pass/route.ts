import { logServerError } from "@/lib/api/log";
import {
  memberPreflight,
  memberRequest,
  memberResult,
} from "@/lib/event-management/api";
import { problem } from "@/lib/api/http";
import { memberPassQr } from "@/lib/event-management/qr";
import { issueMemberPass } from "@/lib/event-management/server";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;

/**
 * The signed-in member's check-in pass (ADR 0032): `{name, token, qr, refreshAt, validMinutes}`.
 * The token changes every minute and works for three, so a screenshot soon stops working; the
 * website fetches a new one at `refreshAt`. Organizers scan it from the attendance dashboard.
 * Members only (confirmed email and a member record); never cached.
 */
export async function GET(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    const pass = await issueMemberPass(auth.actor!);
    if (pass.code !== "SUCCESS" || !pass.token)
      return memberResult(pass, auth.requestId!, auth.cors!);
    const data = { ...pass, qr: await memberPassQr(pass.token) };
    return memberResult(data, auth.requestId!, auth.cors!);
  } catch (error) {
    logServerError("member_attendance_pass_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
