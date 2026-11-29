import { logServerError } from "@/lib/api/log";
import { problem } from "@/lib/api/http";
import {
  memberPreflight,
  memberRequest,
  memberResult,
} from "@/lib/event-management/api";
import { processCertificates } from "@/lib/certificates/process";
import { memberList } from "@/lib/certificates/server";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;

/**
 * The signed-in member's certificates (ADR 0033): issued, being prepared and revoked, newest first.
 * A certificate still being prepared is finished here first, so a member who just checked in sees
 * their attendance certificate at once. Certificates issued to the member's confirmed sign-in email
 * before they joined are linked to them (audited).
 */
export async function GET(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    let data = await memberList(auth.actor!);
    const pending =
      data.code === "SUCCESS"
        ? (data.certificates as { id: string; status: string }[])
            .filter((c) => c.status === "processing")
            .map((c) => c.id)
        : [];
    if (pending.length) {
      await processCertificates({
        ids: pending.slice(0, 10),
        limit: 10,
        budgetMs: 8_000,
      });
      data = await memberList(auth.actor!);
    }
    return memberResult(data, auth.requestId!, auth.cors!);
  } catch (error) {
    logServerError("member_certificates_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
