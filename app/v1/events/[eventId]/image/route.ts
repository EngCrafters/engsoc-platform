import { getPublicEvent } from "@/lib/events";
import { publicEventOptions } from "@/lib/event-management/server";
import { readCover } from "@/lib/event-management/images";
import { isUuid } from "@/lib/admin-events/types";
import { requestedRendition } from "@/lib/images/keys";
export const dynamic = "force-dynamic";
/** An event's cover; `?size=card` or `?size=thumb` for the smaller copies (ADR 0044). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { eventId } = await params;
  if (!isUuid(eventId)) return new Response(null, { status: 404 });
  try {
    if (!(await getPublicEvent(eventId)))
      return new Response(null, { status: 404 });
    const key = (await publicEventOptions([eventId])).get(
      eventId.toLowerCase()
    )?.coverImageKey;
    const rendition = requestedRendition(
      new URL(request.url).searchParams.get("size")
    );
    const cover = key ? await readCover(key, rendition) : null;
    if (!cover) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(cover.bytes), {
      headers: {
        "content-type": cover.type,
        "cache-control": "public, max-age=60, must-revalidate",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'",
      },
    });
  } catch {
    return new Response(null, {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
}
