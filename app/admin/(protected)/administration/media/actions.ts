"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { getManagerContext } from "@/lib/auth/manager";
import { logServerError } from "@/lib/api/log";
import { isUuid } from "@/lib/administration/access";
import {
  MEDIA_MESSAGES,
  mediaDelete,
  mediaGet,
  mediaList,
  mediaSaveSettings,
  mediaUpdate,
  type MediaFilter,
} from "@/lib/media/server";
import { processMediaDeletions, uploadMedia } from "@/lib/media/upload";
import { HARD_MAX_UPLOAD_BYTES } from "@/lib/media/process";
import {
  MEDIA_CATEGORIES,
  type MediaAsset,
  type MediaCategory,
  type MediaUse,
} from "@/lib/media/types";

// The media library's actions (ADR 0043), used by the storage page and by the pickers of the email
// and certificate studios. The database checks every permission; these check the signed-in manager
// and the shape of what is sent.

export type MediaActionState = {
  code: string;
  message: string;
  asset?: MediaAsset;
  usage?: MediaUse[];
} & Record<string, unknown>;

const PAGE = "/admin/administration/media";
const message = (code: string) =>
  MEDIA_MESSAGES[code] ?? MEDIA_MESSAGES.SERVER_ERROR;
const failure = (
  code: string,
  extra: Record<string, unknown> = {}
): MediaActionState => ({
  code,
  message: message(code),
  ...extra,
});

async function actor() {
  const manager = await getManagerContext();
  return manager.kind === "manager" ? manager.userId : null;
}

/** Deletes queued storage files after the response; never throws. */
function sweepAfter() {
  try {
    after(async () => {
      try {
        await processMediaDeletions();
      } catch (error) {
        logServerError("media_deletions_failed", error);
      }
    });
  } catch (error) {
    logServerError("media_deletions_unscheduled", error);
  }
}

const isCategory = (value: unknown): value is MediaCategory =>
  typeof value === "string" &&
  (MEDIA_CATEGORIES as readonly string[]).includes(value);

const text = (value: FormDataEntryValue | null, max: number) =>
  typeof value === "string" && value.trim().length <= max ? value.trim() : null;

export async function uploadMediaAction(
  form: FormData
): Promise<MediaActionState> {
  const userId = await actor();
  if (!userId) return failure("FORBIDDEN");
  const file = form.get("file");
  const category = form.get("category");
  const owner = form.get("committeeId");
  const name =
    text(form.get("name"), 120) ||
    (file instanceof File
      ? file.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 120)
      : "");
  if (
    !(file instanceof File) ||
    !file.size ||
    !isCategory(category) ||
    (owner !== null && owner !== "" && !isUuid(owner)) ||
    !name
  )
    return failure("VALIDATION_ERROR");
  if (file.size > HARD_MAX_UPLOAD_BYTES) return failure("FILE_TOO_LARGE");
  try {
    const result = await uploadMedia(
      userId,
      { bytes: Buffer.from(await file.arrayBuffer()), name: file.name },
      {
        name,
        category,
        committeeId: owner ? String(owner) : null,
        altEn: text(form.get("altEn"), 300),
        altAr: text(form.get("altAr"), 300),
      }
    );
    sweepAfter();
    if (result.code === "SUCCESS" || result.code === "DUPLICATE") {
      revalidatePath(PAGE);
      return {
        code: result.code,
        message:
          result.code === "SUCCESS"
            ? "Image added to the library."
            : message("DUPLICATE"),
        asset: "asset" in result ? result.asset : undefined,
      };
    }
    return failure(
      result.code,
      "detail" in result ? { detail: result.detail } : {}
    );
  } catch (error) {
    logServerError("media_upload_action_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function listMediaAction(filter: MediaFilter): Promise<{
  code: string;
  total: number;
  assets: (MediaAsset & { usageCount: number })[];
}> {
  const userId = await actor();
  if (!userId) return { code: "FORBIDDEN", total: 0, assets: [] };
  const clean: MediaFilter = {
    search:
      typeof filter?.search === "string" ? filter.search.slice(0, 100) : "",
    category: isCategory(filter?.category) ? filter.category : "",
    owner:
      filter?.owner === "society" || isUuid(filter?.owner)
        ? filter.owner
        : undefined,
    sort: ["recent", "largest", "name"].includes(filter?.sort as string)
      ? filter.sort
      : "recent",
    offset: Number.isSafeInteger(filter?.offset)
      ? Math.max(0, filter.offset!)
      : 0,
    limit: Number.isSafeInteger(filter?.limit)
      ? Math.min(60, Math.max(1, filter.limit!))
      : 30,
  };
  try {
    const result = await mediaList(userId, clean);
    return {
      code: result.code,
      total: result.total ?? 0,
      assets: result.code === "SUCCESS" ? (result.assets ?? []) : [],
    };
  } catch (error) {
    logServerError("media_list_failed", error);
    return { code: "SERVER_ERROR", total: 0, assets: [] };
  }
}

export async function getMediaAction(id: string): Promise<MediaActionState> {
  const userId = await actor();
  if (!userId) return failure("FORBIDDEN");
  if (!isUuid(id)) return failure("VALIDATION_ERROR");
  try {
    const result = await mediaGet(userId, id);
    if (result.code !== "SUCCESS") return failure(result.code);
    return {
      code: "SUCCESS",
      message: "",
      asset: result.asset,
      usage: result.usage,
    };
  } catch (error) {
    logServerError("media_get_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function updateMediaAction(
  id: string,
  value: { name: string; category: string; altEn?: string; altAr?: string }
): Promise<MediaActionState> {
  const userId = await actor();
  if (!userId) return failure("FORBIDDEN");
  if (
    !isUuid(id) ||
    typeof value?.name !== "string" ||
    !value.name.trim() ||
    value.name.length > 120 ||
    !isCategory(value.category) ||
    (value.altEn !== undefined &&
      (typeof value.altEn !== "string" || value.altEn.length > 300)) ||
    (value.altAr !== undefined &&
      (typeof value.altAr !== "string" || value.altAr.length > 300))
  )
    return failure("VALIDATION_ERROR");
  try {
    const result = await mediaUpdate(userId, id, {
      name: value.name.trim(),
      category: value.category,
      altEn: value.altEn?.trim() ?? "",
      altAr: value.altAr?.trim() ?? "",
    });
    if (result.code !== "SUCCESS") return failure(result.code);
    revalidatePath(PAGE);
    return { code: "SUCCESS", message: "Saved." };
  } catch (error) {
    logServerError("media_update_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function deleteMediaAction(id: string): Promise<MediaActionState> {
  const userId = await actor();
  if (!userId) return failure("FORBIDDEN");
  if (!isUuid(id)) return failure("VALIDATION_ERROR");
  try {
    const result = await mediaDelete(userId, id);
    if (result.code === "IN_USE")
      return {
        code: "IN_USE",
        message: `This image is used by ${result.count} ${result.count === 1 ? "template or item" : "templates or items"}. Remove or replace it there before deleting it.`,
        usage: result.usage ?? [],
      };
    if (result.code !== "SUCCESS") return failure(result.code);
    sweepAfter();
    revalidatePath(PAGE);
    return {
      code: "SUCCESS",
      message: "Image deleted.",
      freedBytes: result.freedBytes,
    };
  } catch (error) {
    logServerError("media_delete_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function saveMediaSettingsAction(value: {
  storageLimitBytes: number;
  maxUploadBytes: number;
  warningPercent: number;
  allowedFormats: string[];
  uploadsEnabled: boolean;
}): Promise<MediaActionState> {
  const userId = await actor();
  if (!userId) return failure("FORBIDDEN");
  if (
    !value ||
    !Number.isSafeInteger(value.storageLimitBytes) ||
    !Number.isSafeInteger(value.maxUploadBytes) ||
    !Number.isSafeInteger(value.warningPercent) ||
    !Array.isArray(value.allowedFormats) ||
    value.allowedFormats.some(
      (f) => !["png", "jpeg", "webp", "svg"].includes(f)
    ) ||
    typeof value.uploadsEnabled !== "boolean"
  )
    return failure("VALIDATION_ERROR");
  try {
    const result = await mediaSaveSettings(userId, value);
    if (result.code !== "SUCCESS") return failure(result.code);
    revalidatePath(PAGE);
    return { code: "SUCCESS", message: "Storage settings saved." };
  } catch (error) {
    logServerError("media_settings_failed", error);
    return failure("SERVER_ERROR");
  }
}
