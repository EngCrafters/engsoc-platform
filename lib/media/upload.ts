import "server-only";

import { logServerError } from "@/lib/api/log";
import { deleteEmailImage } from "@/lib/email/images";
import { MediaImageError, processImage } from "./process";
import {
  mediaAbortUpload,
  mediaBeginUpload,
  mediaDeletionDone,
  mediaDeletionsDue,
  mediaFinishUpload,
} from "./server";
import {
  mediaConfiguration,
  storageErrorDetails,
  type MediaStorage,
} from "./storage";
import type { MediaAsset, MediaCategory } from "./types";

export type UploadResult =
  | { code: "SUCCESS"; asset: MediaAsset }
  | { code: "DUPLICATE"; asset: MediaAsset }
  | { code: string; detail?: Record<string, unknown> };

/**
 * One upload to the media library (ADR 0043): checked and processed by Core, the room reserved by
 * the database (permission in the owner's scope, uploads on, format, size, storage limit), the
 * files stored, then the asset recorded. A failure at any point releases the reservation and
 * queues any file already stored, so storage use is never counted for nothing.
 */
export async function uploadMedia(
  actor: string,
  file: { bytes: Buffer; name: string },
  meta: {
    name: string;
    category: MediaCategory;
    committeeId: string | null;
    altEn?: string | null;
    altAr?: string | null;
  },
  maxUploadBytes?: number
): Promise<UploadResult> {
  const config = mediaConfiguration();
  if (!config.configured)
    return { code: "NOT_CONFIGURED", detail: { reason: config.reason } };
  let image;
  try {
    image = await processImage(file.bytes, maxUploadBytes);
  } catch (error) {
    return {
      code: error instanceof MediaImageError ? error.code : "INVALID_IMAGE",
    };
  }
  const begun = await mediaBeginUpload(actor, {
    name: meta.name,
    category: meta.category,
    committeeId: meta.committeeId,
    altEn: meta.altEn ?? null,
    altAr: meta.altAr ?? null,
    storage: config.storage.kind,
    mime: image.mime,
    sourceFormat: image.sourceFormat,
    bytes: image.bytes,
    uploadBytes: file.bytes.length,
    width: image.width,
    height: image.height,
    sha256: image.sha256,
  });
  if (begun.code === "DUPLICATE")
    return { code: "DUPLICATE", asset: begun.asset as MediaAsset };
  if (begun.code !== "SUCCESS" || typeof begun.id !== "string")
    return { code: begun.code, detail: begun };
  const id = begun.id;
  const stored: string[] = [];
  const put = async (name: string, bytes: Buffer, type: string) => {
    const result = await config.storage.put(`media/${id}/${name}`, bytes, type);
    stored.push(result.url);
    return result;
  };
  try {
    const original = await put(
      `original.${image.ext}`,
      image.original,
      image.mime
    );
    const web = image.web
      ? await put(`web.${image.ext}`, image.web, image.mime)
      : original;
    const thumb = await put("thumb.webp", image.thumb, "image/webp");
    const finished = await mediaFinishUpload(actor, id, {
      url: original.url,
      pathname: original.pathname,
      webUrl: web.url,
      webPathname: web.pathname,
      thumbUrl: thumb.url,
      thumbPathname: thumb.pathname,
    });
    if (finished.code !== "SUCCESS" || !finished.asset)
      throw new Error(finished.code);
    return { code: "SUCCESS", asset: finished.asset };
  } catch (error) {
    // Blob's status, code and message say why (a public upload into a private store answers
    // bad_request); the token and the file never reach the log.
    console.error("media_upload_failed", {
      assetId: id,
      storage: config.storage.kind,
      filesStored: stored.length,
      ...storageErrorDetails(error),
    });
    await mediaAbortUpload(actor, id, stored).catch((abort) =>
      logServerError("media_upload_abort_failed", abort)
    );
    return { code: "STORAGE_ERROR" };
  }
}

/**
 * Deletes queued storage files (deleted assets, abandoned uploads). Bounded; a failure is retried
 * later with back-off. Safe to repeat: deleting a missing file succeeds.
 */
export async function processMediaDeletions(limit = 20) {
  const due = await mediaDeletionsDue(limit);
  if (due.code !== "SUCCESS" || !due.deletions?.length) return 0;
  const config = mediaConfiguration();
  let done = 0;
  for (const item of due.deletions) {
    try {
      if (item.storage === "supabase") {
        for (const key of item.targets) await deleteEmailImage(key);
      } else {
        const storage: MediaStorage | null =
          config.configured && config.storage.kind === item.storage
            ? config.storage
            : null;
        if (!storage) throw new Error(`No ${item.storage} media storage here`);
        await storage.delete(item.targets);
      }
      await mediaDeletionDone(item.id, true, null);
      done++;
    } catch (error) {
      console.error("media_deletion_failed", {
        deletionId: item.id,
        storage: item.storage,
        ...storageErrorDetails(error),
      });
      await mediaDeletionDone(
        item.id,
        false,
        error instanceof Error ? error.message : "failed"
      ).catch(() => undefined);
    }
  }
  return done;
}
