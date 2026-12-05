import "server-only";

import { createHash } from "node:crypto";
import { EMPTY_PAYLOAD_SHA256, signRequest } from "@/lib/membership/storage";
import { eventStorage } from "@/lib/event-management/images";

// Template images uploaded before the media library (ADR 0041): stored in the existing private
// event-image bucket under email-images/, registered in private.email_images, and served publicly
// by GET /v1/email/images/{id} because mail clients load them. Since migration 0053 (ADR 0043) new
// images go into the shared media library (lib/media/); these are listed there with storage
// "supabase", and the library deletes one when nothing uses it.

export const MAX_EMAIL_IMAGE_BYTES = 2 * 1024 * 1024;
const KEY = /^email-images\/[0-9a-f-]{36}\.(png|jpg)$/;

async function request(
  method: "GET" | "DELETE",
  key: string,
  bytes?: Uint8Array
) {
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

/**
 * Deletes an email image from the bucket (the media library deletes an unused one, ADR 0043).
 * A missing object counts as deleted.
 */
export async function deleteEmailImage(key: string) {
  if (!KEY.test(key)) throw new Error("Invalid email image key");
  const response = await request("DELETE", key);
  await response.body?.cancel();
  if (!response.ok && response.status !== 404)
    throw new Error(`Email image deletion failed (${response.status})`);
}
