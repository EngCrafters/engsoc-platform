import "server-only";

import { optimizeImage } from "@/lib/images/optimize";
import type { OptimizationReport, Rendition } from "@/lib/images/profiles";
import { readImage, removeImage, storeImage } from "@/lib/images/storage";
import { documentStorageMode } from "@/lib/membership/storage";

/**
 * The private event-image bucket's configuration. Covers reach it through the shared image
 * storage; certificate backgrounds and email images uploaded before the media library (ADR 0043)
 * are still read from it here.
 */
export function eventStorage() {
  const mode = documentStorageMode({
    ...process.env,
    SUPABASE_S3_MEMBERSHIP_BUCKET: process.env.SUPABASE_S3_EVENT_BUCKET,
  });
  if (
    mode.mode !== "storage" ||
    mode.config.bucket === process.env.SUPABASE_S3_MEMBERSHIP_BUCKET?.trim()
  ) {
    throw new Error("Event image storage is not configured");
  }
  return mode.config;
}

/**
 * Event covers (ADR 0028) in their own private bucket, optimized by the shared image pipeline's
 * event profile (ADR 0044): a WebP of at most 1600 px, with a card and a thumbnail for lists.
 */
export async function prepareCover(file: File) {
  return optimizeImage("event", Buffer.from(await file.arrayBuffer()));
}

export async function uploadCover(
  cover: Awaited<ReturnType<typeof prepareCover>>
): Promise<{ key: string; report: OptimizationReport }> {
  const { key, stored } = await storeImage(cover);
  const { width, height, bytes } = cover.source;
  return { key, report: { source: { width, height, bytes }, stored } };
}

export const removeCover = (key: string) => removeImage("event", key);

export const readCover = (key: string, rendition: Rendition = "main") =>
  readImage("event", key, rendition);
