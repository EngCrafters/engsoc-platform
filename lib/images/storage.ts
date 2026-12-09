import "server-only";

import { createHash, randomUUID } from "node:crypto";
import {
  documentStorageMode,
  signRequest,
  EMPTY_PAYLOAD_SHA256,
} from "@/lib/membership/storage";
import { boundedBytes } from "@/lib/api/bounded";
import {
  contentTypeOf,
  IMAGE_PREFIX,
  isStoredImageKey,
  objectsOf,
  renditionKey,
} from "./keys";
import type { OptimizedImage } from "./optimize";
import type { ImageFacts, ImageKind, Rendition } from "./profiles";

/*
 * The pipeline's images in private Supabase Storage (ADR 0044): each kind in its own bucket, never
 * the ID-card bucket and never another kind's. Requests are signed with the same SigV4 signer as
 * membership documents; keys are checked before anything is sent.
 */

const BUCKET_ENV: Record<ImageKind, string> = {
  profile: "SUPABASE_S3_MEMBER_PHOTO_BUCKET",
  event: "SUPABASE_S3_EVENT_BUCKET",
  project: "SUPABASE_S3_PROJECT_BUCKET",
};

/** Older images reached 3 MiB; optimized ones stay near their target. */
const MAX_STORED_BYTES = 4 * 1024 * 1024;

function bucketFor(kind: ImageKind) {
  const mode = documentStorageMode({
    ...process.env,
    SUPABASE_S3_MEMBERSHIP_BUCKET: process.env[BUCKET_ENV[kind]],
  });
  const others = [
    process.env.SUPABASE_S3_MEMBERSHIP_BUCKET,
    ...(Object.keys(BUCKET_ENV) as ImageKind[])
      .filter((other) => other !== kind)
      .map((other) => process.env[BUCKET_ENV[other]]),
  ].map((bucket) => bucket?.trim());
  if (mode.mode !== "storage" || others.includes(mode.config.bucket))
    throw new Error(`Image storage for ${kind} is not configured`);
  return mode.config;
}

async function request(
  kind: ImageKind,
  method: "GET" | "PUT" | "DELETE",
  key: string,
  bytes?: Uint8Array
) {
  if (!isStoredImageKey(kind, key)) throw new Error("Invalid image key");
  const c = bucketFor(kind);
  const url = new URL(
    [c.endpoint.pathname.replace(/\/+$/, ""), c.bucket, ...key.split("/")].join(
      "/"
    ),
    c.endpoint.origin
  );
  const headers = signRequest({
    method,
    url,
    payloadSha256: bytes
      ? createHash("sha256").update(bytes).digest("hex")
      : EMPTY_PAYLOAD_SHA256,
    region: c.region,
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
    ...(bytes ? { headers: { "content-type": contentTypeOf(key) } } : {}),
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

/**
 * Stores an optimized image and its copies under a new random key, all or nothing: if one cannot
 * be stored, those already stored are removed and nothing is reported as saved.
 */
export async function storeImage(
  image: OptimizedImage
): Promise<{ key: string; stored: ImageFacts }> {
  const key = `${IMAGE_PREFIX[image.kind]}/${randomUUID()}.webp`;
  const stored: string[] = [];
  try {
    await Promise.all(
      image.renditions.map(async (rendition) => {
        const objectKey = renditionKey(key, rendition.name);
        const response = await request(
          image.kind,
          "PUT",
          objectKey,
          rendition.file
        );
        await response.body?.cancel();
        if (!response.ok) throw new Error("IMAGE_UPLOAD_FAILED");
        stored.push(objectKey);
      })
    );
  } catch {
    await Promise.all(
      stored.map((objectKey) => removeObject(image.kind, objectKey))
    );
    throw new Error("IMAGE_UPLOAD_FAILED");
  }
  const { width, height, bytes } = image.renditions[0]!;
  return { key, stored: { width, height, bytes } };
}

/**
 * One rendition of a stored image. An older image has no copies, and an optimized one whose copy
 * cannot be read falls back to the image itself, so a list never shows a hole.
 */
export async function readImage(
  kind: ImageKind,
  key: string,
  rendition: Rendition = "main"
): Promise<{ bytes: Buffer; type: string } | null> {
  const objectKey = renditionKey(key, rendition);
  const response = await request(kind, "GET", objectKey);
  if (!response.ok) {
    await response.body?.cancel();
    return objectKey !== key ? readImage(kind, key) : null;
  }
  const bytes = await boundedBytes(response, MAX_STORED_BYTES);
  return bytes ? { bytes, type: contentTypeOf(objectKey) } : null;
}

/** Best effort: a leftover object is private and unreferenced, never a broken page. */
export async function removeImage(kind: ImageKind, key: string) {
  if (!isStoredImageKey(kind, key)) return;
  await Promise.all(
    objectsOf(key).map((objectKey) => removeObject(kind, objectKey))
  );
}

async function removeObject(kind: ImageKind, key: string) {
  try {
    const response = await request(kind, "DELETE", key);
    await response.body?.cancel();
    if (!response.ok && response.status !== 404)
      console.error("image_cleanup_failed", { kind, status: response.status });
  } catch {
    console.error("image_cleanup_failed", { kind, status: null });
  }
}
