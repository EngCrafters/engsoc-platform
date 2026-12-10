import { isUuid } from "@/lib/admin-events/types";
import { problem, readJsonBody } from "@/lib/api/http";
import { logServerError } from "@/lib/api/log";
import { scheduleAutomaticCertificates } from "@/lib/certificates/schedule";
import {
  memberPreflight,
  memberRequest,
  memberResult,
} from "@/lib/event-management/api";
import {
  confirmFormAttendance,
  memberFormAttendance,
} from "@/lib/event-management/server";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;
type Context = { params: Promise<{ id: string }> };

/** The member's attendance in a registration form that takes it (ADR 0047), and the session. */
export async function GET(request: Request, { params }: Context) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  if (!isUuid(id))
    return problem("not-found", auth.requestId!, { headers: auth.cors });
  try {
    return memberResult(
      await memberFormAttendance(auth.actor!, id),
      auth.requestId!,
      auth.cors!
    );
  } catch (error) {
    logServerError("member_form_attendance_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}

/** Confirms attendance with the live code the organizers show: the event contract, for a form. */
export async function POST(request: Request, { params }: Context) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  if (!isUuid(id))
    return problem("not-found", auth.requestId!, { headers: auth.cors });
  const body = await readJsonBody(request);
  if (!body.ok)
    return problem(body.reason, auth.requestId!, { headers: auth.cors });
  const value = body.value as Record<string, unknown> | null;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => k !== "challenge") ||
    typeof value.challenge !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.challenge)
  )
    return memberResult(
      { code: "INVALID_CHALLENGE" },
      auth.requestId!,
      auth.cors!
    );
  try {
    const result = await confirmFormAttendance(
      auth.actor!,
      id,
      value.challenge
    );
    // A certificate issued on attendance is finished after answering.
    if (result.code === "SUCCESS" && !result.alreadyAttended)
      scheduleAutomaticCertificates();
    return memberResult(result, auth.requestId!, auth.cors!);
  } catch (error) {
    logServerError("member_form_attendance_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
