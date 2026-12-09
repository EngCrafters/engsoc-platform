import { getManagerContext } from "@/lib/auth/manager";
import { readLibraryFile } from "@/lib/media/read";
import type { MediaFileVariant } from "@/lib/media/server";
import { storageErrorDetails } from "@/lib/media/storage";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VARIANTS = new Set<MediaFileVariant>(["original", "web", "thumb"]);

/**
 * A media library file for the dashboard (ADR 0045): an asset's original (the Certificate
 * Studio), web copy or thumbnail (grids and pickers). Read from the private Blob store with Core's
 * token; the database checks that the signed-in person may see library images (the media
 * permissions, the email template studio, or certificates). Anyone else gets 404.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; variant: string }> }
) {
  const { id, variant } = await params;
  if (!UUID.test(id) || !VARIANTS.has(variant as MediaFileVariant))
    return new Response(null, { status: 404 });
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return new Response(null, { status: 404 });
  try {
    const read = await readLibraryFile(
      manager.userId,
      id,
      variant as MediaFileVariant
    );
    if (read.code === "NOT_CONFIGURED")
      return new Response(null, {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    if (read.code !== "SUCCESS")
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    return new Response(new Uint8Array(read.file.bytes), {
      headers: {
        "Content-Type": read.file.type,
        "Cache-Control": "private, max-age=86400, immutable",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch (error) {
    console.error("media_file_failed", {
      route: "dashboard",
      ...storageErrorDetails(error),
    });
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
