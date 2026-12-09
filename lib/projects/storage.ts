import "server-only";
import { ImageError, optimizeImage } from "@/lib/images/optimize";
import type { OptimizationReport, Rendition } from "@/lib/images/profiles";
import { readImage, removeImage, storeImage } from "@/lib/images/storage";

export { boundedBytes } from "@/lib/api/bounded";

/**
 * A project's images (ADR 0029): kept in their own private bucket, optimized by the shared image
 * pipeline's project profile (ADR 0044) into a WebP of at most 1920 px with a card and a thumbnail.
 */
export async function uploadProjectImage(
  bytes: Buffer
): Promise<{ key: string; report: OptimizationReport }> {
  let image;
  try {
    image = await optimizeImage("project", bytes);
  } catch (error) {
    throw new Error(
      error instanceof ImageError ? "INVALID_IMAGE" : "IMAGE_UPLOAD_FAILED"
    );
  }
  const { key, stored } = await storeImage(image);
  const { width, height, bytes: size } = image.source;
  return { key, report: { source: { width, height, bytes: size }, stored } };
}

export const removeProjectImage = (key: string) => removeImage("project", key);

export const readProjectImage = (key: string, rendition: Rendition = "main") =>
  readImage("project", key, rendition);
