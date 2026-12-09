import { isUuid } from "@/lib/admin-events/types";
import { logServerError } from "@/lib/api/log";
import { leaderPhotoKey } from "@/lib/leadership/public";
import { readPhoto } from "@/lib/members/photos";
export const dynamic = "force-dynamic";

/**
 * A current leader's profile photo for the public leadership tree (ADR 0034). Only while the
 * member holds an appointment shown on the tree; anyone else, and anyone without a photo, is 404.
 * `?v=` (the version the tree gives) must name the current photo; a versioned answer may be cached
 * for five minutes, an unversioned one is checked every time.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ memberId: string }> }
) {
  const { memberId } = await params;
  const version = new URL(request.url).searchParams.get("v");
  if (!isUuid(memberId) || (version !== null && !isUuid(version)))
    return new Response(null, { status: 404 });
  try {
    const key = await leaderPhotoKey(memberId);
    if (
      !key ||
      (version !== null && !key.startsWith(`member-photos/${version}.`))
    )
      return new Response(null, {
        status: 404,
        headers: { "cache-control": "no-store" },
      });
    const photo = await readPhoto(key);
    if (!photo) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(photo.bytes), {
      headers: {
        "content-type": photo.type,
        "cache-control": version
          ? "public, max-age=300, s-maxage=300"
          : "public, max-age=0, must-revalidate",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'",
      },
    });
  } catch (error) {
    logServerError("leader_photo_failed", error);
    return new Response(null, {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
}
