import "server-only";

import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { EMPTY_PAYLOAD_SHA256, signRequest } from "@/lib/membership/storage";
import { eventStorage } from "@/lib/event-management/images";

// Template backgrounds (ADR 0033): an image prepared in Canva, PowerPoint or elsewhere, stored with
// the template in the existing private event-image bucket under certificate-backgrounds/ (no new
// bucket, service or setting). Every upload is decoded and re-encoded, so only a clean PNG or JPEG
// at most A4 at 300 dpi is ever stored. Objects are never deleted: published versions and issued
// certificates keep rendering from them.

export const MAX_BACKGROUND_BYTES = 10 * 1024 * 1024;
const KEY = /^certificate-backgrounds\/[0-9a-f-]{36}\.(png|jpg)$/;
export const isBackgroundKey = (key: string) => KEY.test(key);

export async function prepareBackground(file: File) {
  if (
    !file.size ||
    file.size > MAX_BACKGROUND_BYTES ||
    !["image/jpeg", "image/png"].includes(file.type)
  )
    throw new Error("INVALID_IMAGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const png = file.type === "image/png";
  const signature = png
    ? bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!signature) throw new Error("INVALID_IMAGE");
  const image = sharp(bytes, {
    limitInputPixels: 40_000_000,
    animated: false,
    failOn: "warning",
  });
  const metadata = await image.metadata();
  if ((png ? "png" : "jpeg") !== metadata.format || (metadata.pages ?? 1) > 1)
    throw new Error("INVALID_IMAGE");
  // 3508 px is the long side of A4 at 300 dpi: sharp print, bounded storage.
  const output = image.rotate().resize({
    width: 3508,
    height: 3508,
    fit: "inside",
    withoutEnlargement: true,
  });
  const clean = await (
    png ? output.png({ compressionLevel: 9 }) : output.jpeg({ quality: 90 })
  ).toBuffer();
  if (clean.length > MAX_BACKGROUND_BYTES) throw new Error("INVALID_IMAGE");
  const size = await sharp(clean).metadata();
  return {
    key: `certificate-backgrounds/${randomUUID()}.${png ? "png" : "jpg"}`,
    bytes: clean,
    type: png ? ("image/png" as const) : ("image/jpeg" as const),
    width: size.width ?? 0,
    height: size.height ?? 0,
  };
}

async function request(method: "GET" | "PUT", key: string, bytes?: Uint8Array) {
  if (!KEY.test(key)) throw new Error("Invalid certificate background key");
  const config = eventStorage();
  const path = [
    config.endpoint.pathname.replace(/\/+$/, ""),
    config.bucket,
    ...key.split("/"),
  ].join("/");
  const url = new URL(path, config.endpoint.origin);
  const headers = signRequest({
    method,
    url,
    payloadSha256: bytes
      ? createHash("sha256").update(bytes).digest("hex")
      : EMPTY_PAYLOAD_SHA256,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    ...(bytes
      ? {
          headers: {
            "content-type": key.endsWith(".png") ? "image/png" : "image/jpeg",
          },
        }
      : {}),
  });
  delete headers.host;
  return fetch(url, {
    method,
    headers,
    ...(bytes ? { body: new Uint8Array(bytes) } : {}),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

export async function uploadBackground(
  background: Awaited<ReturnType<typeof prepareBackground>>
) {
  const response = await request("PUT", background.key, background.bytes);
  await response.body?.cancel();
  if (!response.ok) throw new Error("IMAGE_UPLOAD_FAILED");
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
      const response = await request("GET", key);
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
