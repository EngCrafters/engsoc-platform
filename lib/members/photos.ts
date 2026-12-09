import "server-only";

import { optimizeImage } from "@/lib/images/optimize";
import { IMAGE_PROFILES, type OptimizationReport } from "@/lib/images/profiles";
import { readImage, removeImage, storeImage } from "@/lib/images/storage";

/**
 * Member profile photos (ADR 0023): a private bucket of their own, never the ID-card, event-cover
 * or project-image bucket. The shared image pipeline's profile settings (ADR 0044) make every
 * upload a 512 px square WebP without metadata (location, camera), so what is kept is always small.
 */
export const MAX_PHOTO_UPLOAD_BYTES = IMAGE_PROFILES.profile.maxUploadBytes;

/** Checks the real file type and makes the stored photo; anything else throws an ImageError. */
export const preparePhoto = (bytes: Buffer) => optimizeImage("profile", bytes);

export async function uploadPhoto(
  photo: Awaited<ReturnType<typeof preparePhoto>>
): Promise<{ key: string; report: OptimizationReport }> {
  const { key, stored } = await storeImage(photo);
  const { width, height, bytes } = photo.source;
  return { key, report: { source: { width, height, bytes }, stored } };
}

export const readPhoto = (key: string) => readImage("profile", key);

/** Best effort: a leftover object is private and unreferenced, never a broken profile. */
export const removePhoto = (key: string) => removeImage("profile", key);
