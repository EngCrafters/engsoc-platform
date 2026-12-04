import { logServerError } from "@/lib/api/log";
import { readEmailImage } from "@/lib/email/images";
import { imageForServing } from "@/lib/email/templates";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * An image uploaded for an email template (ADR 0041), public because recipients' mail clients load
 * it. Only images the Template Studio registered are served; a stored image never changes, so it is
 * cached for a year.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  try {
    const image = await imageForServing(id);
    if (image.code !== "SUCCESS" || !image.key || !image.type)
      return new Response(null, { status: 404 });
    const bytes = await readEmailImage(image.key);
    if (!bytes) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": image.type,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch (error) {
    logServerError("email_image_failed", error);
    return new Response(null, { status: 503 });
  }
}
