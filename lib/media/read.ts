import "server-only";

import { mediaFile, type MediaFileVariant } from "./server";
import { mediaConfiguration } from "./storage";

// Reads media library files by asset id (ADR 0043; private store, ADR 0045): for Core's media
// routes and for server-side rendering (certificate PDFs and thumbnails). The database says which
// stored file an id and variant mean, and whether the actor may see it; the configured storage
// reads it with its own credentials. Nothing here fetches a URL that came from a request or a
// design.

export type LibraryFileType = "image/png" | "image/jpeg" | "image/webp";
export type LibraryFile = { bytes: Uint8Array; type: LibraryFileType };
export type MediaBytes = {
  bytes: Uint8Array;
  type: "image/png" | "image/jpeg";
};

/** The format the bytes really are. */
export function sniffLibraryFile(bytes: Uint8Array): LibraryFileType | null {
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  )
    return "image/webp";
  return null;
}

export type LibraryRead =
  | { code: "SUCCESS"; file: LibraryFile }
  | { code: "NOT_FOUND" | "FORBIDDEN" | "NOT_CONFIGURED" };

/**
 * One file of a library asset. `actor` is the signed-in person for the dashboard route (checked
 * by the database), or null for Core's own reads. Throws when the database or storage fails.
 */
export async function readLibraryFile(
  actor: string | null,
  id: string,
  variant: MediaFileVariant
): Promise<LibraryRead> {
  const found = await mediaFile(actor, id, variant);
  if (found.code === "FORBIDDEN") return { code: "FORBIDDEN" };
  if (found.code !== "SUCCESS" || !found.url || !found.type || !found.storage)
    return { code: "NOT_FOUND" };
  const config = mediaConfiguration();
  // Files are read only from the storage they were written to.
  if (!config.configured || config.storage.kind !== found.storage)
    return { code: "NOT_CONFIGURED" };
  const bytes = await config.storage.read(found.url);
  if (!bytes) return { code: "NOT_FOUND" };
  const file = new Uint8Array(bytes);
  // The bytes must be what the database recorded; anything else is never served.
  if (sniffLibraryFile(file) !== found.type)
    throw new Error("Media file does not match its recorded type");
  return { code: "SUCCESS", file: { bytes: file, type: found.type } };
}

const cache = new Map<string, Promise<MediaBytes>>();

async function loadOriginal(id: string): Promise<MediaBytes> {
  const read = await readLibraryFile(null, id, "original");
  if (
    read.code !== "SUCCESS" ||
    (read.file.type !== "image/png" && read.file.type !== "image/jpeg")
  )
    throw new Error("Media image unavailable");
  return { bytes: read.file.bytes, type: read.file.type };
}

/**
 * The original of a library image, for the certificate renderer, by the asset id its design
 * names. Throws when it cannot be read (the caller retries later). A file never changes under its
 * asset, so it is cached per process.
 */
export function readMediaFile(asset: { id: string }): Promise<MediaBytes> {
  const id = asset.id.toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
  )
    return Promise.reject(new Error("Not a media library asset"));
  let pending = cache.get(id);
  if (!pending) {
    pending = loadOriginal(id);
    cache.set(id, pending);
    while (cache.size > 40) cache.delete(cache.keys().next().value!);
    pending.catch(() => cache.delete(id));
  }
  return pending;
}
