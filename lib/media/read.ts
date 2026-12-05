import "server-only";

import { MEDIA_FILE_URL } from "./types";
import { readTestFile } from "./storage";

// Reads a media library file for server-side rendering (certificate PDFs and thumbnails, ADR
// 0043). Only library URLs are fetched (public Vercel Blob files, or the local test storage), never
// an arbitrary address. Files never change under their URL, so they are cached per process.

export type MediaBytes = {
  bytes: Uint8Array;
  type: "image/png" | "image/jpeg";
};

const MAX_BYTES = 12 * 1024 * 1024;
const cache = new Map<string, Promise<MediaBytes>>();

const typeOf = (bytes: Uint8Array): MediaBytes["type"] | null =>
  bytes[0] === 0x89 &&
  bytes[1] === 0x50 &&
  bytes[2] === 0x4e &&
  bytes[3] === 0x47
    ? "image/png"
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      ? "image/jpeg"
      : null;

async function load(url: string): Promise<MediaBytes> {
  let bytes: Uint8Array | null = null;
  if (url.startsWith("/v1/media/test/")) {
    const file = await readTestFile(url.slice("/v1/media/test/".length));
    bytes = file ? new Uint8Array(file) : null;
  } else {
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (
      response.ok &&
      Number(response.headers.get("content-length") ?? 0) <= MAX_BYTES
    )
      bytes = new Uint8Array(await response.arrayBuffer());
    else await response.body?.cancel();
  }
  const type = bytes && bytes.byteLength <= MAX_BYTES ? typeOf(bytes) : null;
  if (!bytes || !type) throw new Error("Media image unavailable");
  return { bytes, type };
}

/** The bytes of a library file. Throws when it cannot be read (the caller retries later). */
export function readMediaFile(url: string): Promise<MediaBytes> {
  if (!MEDIA_FILE_URL.test(url))
    return Promise.reject(new Error("Not a media library URL"));
  let pending = cache.get(url);
  if (!pending) {
    pending = load(url);
    cache.set(url, pending);
    while (cache.size > 40) cache.delete(cache.keys().next().value!);
    pending.catch(() => cache.delete(url));
  }
  return pending;
}
