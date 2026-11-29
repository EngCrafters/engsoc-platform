import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/admin-events/types";
import { logServerError } from "@/lib/api/log";
import { SAMPLE_VALUES, parseDesign } from "@/lib/certificates/design";
import { websiteOrigin } from "@/lib/certificates/process";
import { renderCertificatePng } from "@/lib/certificates/render";
import { templateGet } from "@/lib/certificates/server";
import { readBackground } from "@/lib/certificates/storage";

/** A template's draft as a small PNG with sample values, for the template library (ADR 0033). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager" || !isUuid(id))
    return new Response(null, { status: 404 });
  try {
    const data = await templateGet(manager.userId, id);
    const design = data.code === "SUCCESS" ? parseDesign(data.draft) : null;
    if (!design) return new Response(null, { status: 404 });
    const background = design.background.imageKey
      ? await readBackground(design.background.imageKey)
      : null;
    const png = await renderCertificatePng(
      {
        design,
        values: SAMPLE_VALUES,
        background,
        qrUrl: `${websiteOrigin()}/certificates/verify/ES-26-0142-K7QDX`,
        title: "Preview",
      },
      480
    );
    return new Response(new Uint8Array(png), {
      headers: {
        "content-type": "image/png",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    logServerError("certificate_thumbnail_failed", error);
    return new Response(null, { status: 503 });
  }
}
