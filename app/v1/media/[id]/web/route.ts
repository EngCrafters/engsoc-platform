import { readLibraryFile } from "@/lib/media/read";
import { storageErrorDetails } from "@/lib/media/storage";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The web copy of a media library image (ADR 0045), public because recipients' mail clients load
 * the images in delivered emails. The Blob store is private: Core reads the file with its token
 * and serves it here, so no storage address or credential reaches a client. Only web copies (at
 * most 1200 px wide) are public; originals and thumbnails are for the dashboard
 * (/admin/media/{id}/{file}). A file never changes under its asset, so it is cached for a year;
 * a deleted asset answers 404.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  try {
    const read = await readLibraryFile(null, id, "web");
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
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch (error) {
    console.error("media_file_failed", {
      route: "public",
      ...storageErrorDetails(error),
    });
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
