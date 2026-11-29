import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { isSameOriginPost } from "@/lib/security/request-origin";
import { logServerError } from "@/lib/api/log";
import { SAMPLE_VALUES, parseDesign } from "@/lib/certificates/design";
import { websiteOrigin } from "@/lib/certificates/process";
import { renderCertificatePdf } from "@/lib/certificates/render";
import { readBackground } from "@/lib/certificates/storage";

const fail = (status: number) =>
  new Response("Preview unavailable.", {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The PDF of a design being edited, with sample values (ADR 0033): nothing is saved or issued. */
export async function POST(request: Request) {
  if (!isSameOriginPost(request)) return fail(403);
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return fail(401);
  if (
    !["certificates.design", "certificates.global", "certificates.view"].some(
      (k) => canAny(manager, k as "certificates.view")
    )
  )
    return fail(403);
  const body = await request.text();
  if (body.length > 450_000) return fail(413);
  let design;
  try {
    design = parseDesign(JSON.parse(body).design);
  } catch {
    design = null;
  }
  if (!design) return fail(400);
  try {
    const background = design.background.imageKey
      ? await readBackground(design.background.imageKey)
      : null;
    const pdf = await renderCertificatePdf({
      design,
      values: SAMPLE_VALUES,
      background,
      qrUrl: `${websiteOrigin()}/certificates/verify/ES-26-0142-K7QDX`,
      title: "Certificate preview (sample values)",
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="certificate-preview.pdf"',
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    logServerError("certificate_preview_failed", error);
    return fail(503);
  }
}
