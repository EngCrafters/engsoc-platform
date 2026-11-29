import { logServerError } from "@/lib/api/log";
import { problem } from "@/lib/api/http";
import { isUuid } from "@/lib/admin-events/types";
import { memberPreflight, memberRequest } from "@/lib/event-management/api";
import { certificatePdf } from "@/lib/certificates/process";
import { memberRender } from "@/lib/certificates/server";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;

/** The member's own issued certificate as a PDF (ADR 0033). The website downloads it with the token. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ certificateId: string }> }
) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  const { certificateId } = await params;
  if (!isUuid(certificateId))
    return problem("not-found", auth.requestId!, { headers: auth.cors });
  try {
    const data = await memberRender(auth.actor!, certificateId);
    if (data.code !== "SUCCESS" || !data.render)
      return problem("not-found", auth.requestId!, { headers: auth.cors });
    const pdf = await certificatePdf(data.render);
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...auth.cors,
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="certificate-${data.render.number}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-request-id": auth.requestId!,
      },
    });
  } catch (error) {
    logServerError("member_certificate_pdf_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
