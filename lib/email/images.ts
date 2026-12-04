import "server-only";

import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { EMPTY_PAYLOAD_SHA256, signRequest } from "@/lib/membership/storage";
import { eventStorage } from "@/lib/event-management/images";

// Template images (ADR 0041): stored in the existing private event-image bucket under
// email-images/ (no new bucket), registered in private.email_images, and served publicly by
// GET /v1/email/images/{id} because mail clients load them. Every upload is decoded and re-encoded
// to a clean PNG or JPEG at most 1200 px wide and 2 MB. Objects are never deleted: sent emails keep
// showing them.

export const MAX_EMAIL_IMAGE_BYTES = 2 * 1024 * 1024;
/** What the studio sends: a server action accepts 4 MB (next.config.ts), form overhead included. */
export const MAX_EMAIL_UPLOAD_BYTES = 3.5 * 1024 * 1024;
const KEY = /^email-images\/[0-9a-f-]{36}\.(png|jpg)$/;

export async function prepareEmailImage(file: File) {
  if (
    !file.size ||
    file.size > MAX_EMAIL_UPLOAD_BYTES ||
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
  const output = image.rotate().resize({
    width: 1200,
    height: 4000,
    fit: "inside",
    withoutEnlargement: true,
  });
  const clean = await (
    png ? output.png({ compressionLevel: 9 }) : output.jpeg({ quality: 85 })
  ).toBuffer();
  if (clean.length > MAX_EMAIL_IMAGE_BYTES) throw new Error("IMAGE_TOO_LARGE");
  const size = await sharp(clean).metadata();
  return {
    key: `email-images/${randomUUID()}.${png ? "png" : "jpg"}`,
    bytes: clean,
    type: png ? ("image/png" as const) : ("image/jpeg" as const),
    width: size.width ?? 0,
    height: size.height ?? 0,
  };
}

async function request(method: "GET" | "PUT", key: string, bytes?: Uint8Array) {
  if (!KEY.test(key)) throw new Error("Invalid email image key");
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

export async function uploadEmailImage(
  image: Awaited<ReturnType<typeof prepareEmailImage>>
) {
  const response = await request("PUT", image.key, image.bytes);
  await response.body?.cancel();
  if (!response.ok) throw new Error("IMAGE_UPLOAD_FAILED");
}

export async function readEmailImage(key: string) {
  if (!KEY.test(key)) return null;
  const response = await request("GET", key);
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength <= MAX_EMAIL_IMAGE_BYTES ? bytes : null;
}
