import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/admin-events/types";
import { logServerError } from "@/lib/api/log";
import {
  parseDesign,
  fieldValues,
  verificationUrl,
} from "@/lib/certificates/design";
import { certificatePdf, websiteOrigin } from "@/lib/certificates/process";
import { renderCertificatePng } from "@/lib/certificates/render";
import { readBackground } from "@/lib/certificates/storage";
import { get } from "@/lib/certificates/server";

/**
 * An issued certificate's PDF for the dashboard (certificates.view over its committee), or with
 * ?format=png an image of it: Core forbids framing its responses, so the page shows the image.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager" || !isUuid(id))
    return new Response(null, { status: 404 });
  try {
    const data = await get(manager.userId, id);
    if (
      data.code !== "SUCCESS" ||
      !["issued", "revoked"].includes(data.render.status)
    )
      return new Response(null, { status: 404 });
    if (new URL(request.url).searchParams.get("format") === "png") {
      const design = parseDesign(data.render.design);
      if (!design) return new Response(null, { status: 503 });
      const background = design.background.imageKey
        ? await readBackground(design.background.imageKey)
        : null;
      const png = await renderCertificatePng(
        {
          design,
          values: fieldValues(data.render.fields, data.render.number),
          background,
          qrUrl: verificationUrl(websiteOrigin(), data.render.number),
          title: data.render.number,
        },
        1200
      );
      return new Response(new Uint8Array(png), {
        headers: {
          "content-type": "image/png",
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    const pdf = await certificatePdf(data.render);
    const download = new URL(request.url).searchParams.has("download");
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `${download ? "attachment" : "inline"}; filename="certificate-${data.render.number}.pdf"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    logServerError("certificate_admin_pdf_failed", error);
    return new Response(null, { status: 503 });
  }
}
