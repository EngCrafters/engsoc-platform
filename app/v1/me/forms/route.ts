import { logServerError } from "@/lib/api/log";
import { problem } from "@/lib/api/http";
import {
  memberPreflight,
  memberRequest,
  memberResult,
} from "@/lib/event-management/api";
import { ownFormRegistrations } from "@/lib/members/profile";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;

/**
 * The signed-in member's own registrations in forms without an event (ADR 0047), most recent
 * first. Registrations for events stay in GET /v1/me/events.
 */
export async function GET(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    return memberResult(
      await ownFormRegistrations(auth.actor!),
      auth.requestId!,
      auth.cors!
    );
  } catch (error) {
    logServerError("member_forms_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
