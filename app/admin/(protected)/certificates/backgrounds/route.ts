import { getManagerContext } from "@/lib/auth/manager";
import { canAny, type PermissionKey } from "@/lib/auth/permissions";
import { isBackgroundKey, readBackground } from "@/lib/certificates/storage";

const KEYS: PermissionKey[] = [
  "certificates.view",
  "certificates.design",
  "certificates.global",
  "certificates.issue",
  "certificates.issue_linked",
];

/** A template background image for the studio (ADR 0033); private Storage, dashboard session only. */
export async function GET(request: Request) {
  const manager = await getManagerContext();
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (
    manager.kind !== "manager" ||
    !KEYS.some((k) => canAny(manager, k)) ||
    !isBackgroundKey(key)
  )
    return new Response(null, { status: 404 });
  const image = await readBackground(key);
  if (!image) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "content-type": image.type,
      "cache-control": "private, max-age=3600, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
