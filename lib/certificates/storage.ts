import "server-only";

import { EMPTY_PAYLOAD_SHA256, signRequest } from "@/lib/membership/storage";
import { eventStorage } from "@/lib/event-management/images";

// Template backgrounds uploaded before the media library (ADR 0033): stored in the existing private
// event-image bucket under certificate-backgrounds/ and named by templates' `imageKey`. Since
// migration 0053 (ADR 0043) backgrounds and images come from the shared media library
// (lib/media/); these stay readable, and are never deleted, because published versions and issued
// certificates keep rendering from them.

export const MAX_BACKGROUND_BYTES = 10 * 1024 * 1024;
const KEY = /^certificate-backgrounds\/[0-9a-f-]{36}\.(png|jpg)$/;
export const isBackgroundKey = (key: string) => KEY.test(key);

async function request(key: string) {
  if (!KEY.test(key)) throw new Error("Invalid certificate background key");
  const config = eventStorage();
  const path = [
    config.endpoint.pathname.replace(/\/+$/, ""),
    config.bucket,
    ...key.split("/"),
  ].join("/");
  const url = new URL(path, config.endpoint.origin);
  const headers = signRequest({
    method: "GET",
    url,
    payloadSha256: EMPTY_PAYLOAD_SHA256,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  delete headers.host;
  return fetch(url, {
    method: "GET",
    headers,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

const cache = new Map<
  string,
  Promise<{ bytes: Uint8Array; type: "image/png" | "image/jpeg" } | null>
>();
/** A background's bytes (cached: a stored background never changes). */
export function readBackground(key: string) {
  if (!KEY.test(key)) return Promise.resolve(null);
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await request(key);
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_BACKGROUND_BYTES) return null;
      return {
        bytes,
        type: key.endsWith(".png")
          ? ("image/png" as const)
          : ("image/jpeg" as const),
      };
    })().catch(() => null);
    cache.set(key, pending);
    // A handful of backgrounds at most (each up to 10 MB): drop the oldest.
    while (cache.size > 6) cache.delete(cache.keys().next().value!);
    // A failed read is not cached.
    void pending.then((v) => {
      if (!v) cache.delete(key);
    });
  }
  return pending;
}
