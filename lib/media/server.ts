import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import type {
  MediaAsset,
  MediaCategory,
  MediaOverview,
  MediaUse,
} from "./types";

// Typed wrappers for the private.media_* routines (migration 0053, ADR 0043). Every routine
// checks the actor's permission; nothing here decides who may do what.

type Result = { code: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Media routine unavailable");
  return rows[0].result;
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

export type MediaFilter = {
  search?: string;
  category?: MediaCategory | "";
  owner?: string;
  sort?: "recent" | "largest" | "name";
  offset?: number;
  limit?: number;
};

export const mediaOverview = (actor: string) =>
  call<Result & Partial<MediaOverview>>(
    sql`SELECT private.media_overview(${actor}::uuid) AS result`
  );

export const mediaList = (actor: string, filter: MediaFilter) =>
  call<
    Result & {
      total?: number;
      assets?: (MediaAsset & { usageCount: number })[];
    }
  >(sql`SELECT private.media_list(${actor}::uuid, ${json(filter)}) AS result`);

export const mediaGet = (actor: string, id: string) =>
  call<Result & { asset?: MediaAsset; usage?: MediaUse[] }>(
    sql`SELECT private.media_get(${actor}::uuid, ${id}::uuid) AS result`
  );

export const mediaBeginUpload = (
  actor: string,
  spec: Record<string, unknown>
) =>
  call(
    sql`SELECT private.media_begin_upload(${actor}::uuid, ${json(spec)}) AS result`
  );

export const mediaFinishUpload = (
  actor: string,
  id: string,
  files: Record<string, string>
) =>
  call<Result & { asset?: MediaAsset }>(
    sql`SELECT private.media_finish_upload(${actor}::uuid, ${id}::uuid, ${json(files)}) AS result`
  );

export const mediaAbortUpload = (
  actor: string,
  id: string,
  targets: string[]
) =>
  call(
    sql`SELECT private.media_abort_upload(${actor}::uuid, ${id}::uuid, ${json(targets)}) AS result`
  );

export const mediaUpdate = (
  actor: string,
  id: string,
  spec: Record<string, unknown>
) =>
  call(
    sql`SELECT private.media_update(${actor}::uuid, ${id}::uuid, ${json(spec)}) AS result`
  );

export const mediaDelete = (actor: string, id: string) =>
  call<Result & { count?: number; usage?: MediaUse[]; freedBytes?: number }>(
    sql`SELECT private.media_delete(${actor}::uuid, ${id}::uuid) AS result`
  );

export const mediaSaveSettings = (
  actor: string,
  spec: Record<string, unknown>
) =>
  call(
    sql`SELECT private.media_settings_save(${actor}::uuid, ${json(spec)}) AS result`
  );

export type MediaFileVariant = "original" | "web" | "thumb";

/**
 * One ready library file's storage URL and type (0054, ADR 0045). With an actor, the routine
 * checks that they may see library images; without one, it is Core's own read (the public web
 * copy, or an original for a renderer).
 */
export const mediaFile = (
  actor: string | null,
  id: string,
  variant: MediaFileVariant
) =>
  call<
    Result & {
      storage?: "blob" | "test";
      url?: string;
      type?: "image/png" | "image/jpeg" | "image/webp";
    }
  >(
    sql`SELECT private.media_file(${actor}::uuid, ${id}::uuid, ${variant}) AS result`
  );

export type ResolvedAsset = {
  url: string;
  webUrl: string;
  thumbUrl: string;
  storage: "blob" | "test" | "supabase";
  width: number;
  height: number;
  mime: string;
  name: string;
};

export const mediaResolve = (actor: string, ids: string[]) =>
  call<Result & { assets?: Record<string, ResolvedAsset> }>(
    sql`SELECT private.media_resolve(${actor}::uuid, ${json(ids)}) AS result`
  );

export const mediaDeletionsDue = (limit: number) =>
  call<
    Result & {
      deletions?: {
        id: string;
        storage: "blob" | "test" | "supabase";
        targets: string[];
      }[];
    }
  >(sql`SELECT private.media_deletions_due(${limit}::integer) AS result`);

export const mediaDeletionDone = (
  id: string,
  ok: boolean,
  error: string | null
) =>
  call(
    sql`SELECT private.media_deletion_done(${id}::uuid, ${ok}::boolean, ${error}::text) AS result`
  );

/** Plain words for the routines' codes. */
export const MEDIA_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: "Check the details and try again.",
  NOT_FOUND: "This image was not found.",
  FORBIDDEN: "You do not have permission to do this.",
  UPLOADS_DISABLED: "Uploads are turned off in the storage settings.",
  FORMAT_NOT_ALLOWED:
    "This file format is not allowed in the storage settings.",
  FILE_TOO_LARGE: "The file is larger than the upload limit.",
  STORAGE_FULL:
    "The storage limit is reached. Delete unused images, or ask for a higher limit.",
  DUPLICATE: "This image is already in the library.",
  INVALID_IMAGE:
    "This file is not a PNG, JPEG, WebP or SVG image that can be read.",
  UNSAFE_SVG:
    "This SVG contains scripts, links or embedded content, so it cannot be used. Export it again as a plain drawing, or as PNG.",
  NOT_CONFIGURED: "Media uploads are not set up on this server yet.",
  STORAGE_ERROR: "The file could not be stored. Nothing was saved; try again.",
  IN_USE: "This image is in use.",
  SERVER_ERROR: "Something went wrong. Try again.",
};
