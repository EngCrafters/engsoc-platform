import "server-only";

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Where the media library's files live (ADR 0043). Production uses Vercel Blob through its HTTP API
// with native fetch (no SDK), as @vercel/blob 2.9 does it (API version 13): public objects with a
// random suffix and a year of caching, since a file never changes under its URL. The test adapter
// (MEDIA_STORAGE=test) writes to the temporary directory and is refused on Vercel production.

export type StoredFile = { url: string; pathname: string };

export interface MediaStorage {
  readonly kind: "blob" | "test";
  put(
    pathname: string,
    bytes: Buffer,
    contentType: string
  ): Promise<StoredFile>;
  delete(urls: string[]): Promise<void>;
}

export class MediaStorageError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "MediaStorageError";
  }
}

const BLOB_API = "https://vercel.com/api/blob";
const BLOB_API_VERSION = "13";
/** vercel_blob_rw_<storeId>_<secret> */
const TOKEN = /^vercel_blob_rw_([A-Za-z0-9]+)_[A-Za-z0-9]+$/;
const PATHNAME = /^media\/[A-Za-z0-9/_.-]{1,200}$/;

export class BlobStorage implements MediaStorage {
  readonly kind = "blob" as const;
  private readonly storeId: string;
  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch
  ) {
    const match = TOKEN.exec(token);
    if (!match)
      throw new Error(
        "BLOB_READ_WRITE_TOKEN is not a Vercel Blob read-write token"
      );
    this.storeId = match[1];
  }

  /** The public URL prefix of this store's files (host names are lower case). */
  get origin() {
    return `https://${this.storeId.toLowerCase()}.public.blob.vercel-storage.com/`;
  }

  /** The URL in its normal form when it is one of this store's files, else null. */
  own(url: string) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" &&
        `https://${parsed.hostname}/` === this.origin
        ? parsed.toString()
        : null;
    } catch {
      return null;
    }
  }

  private headers(extra: Record<string, string>) {
    return {
      authorization: `Bearer ${this.token}`,
      "x-api-version": BLOB_API_VERSION,
      "x-vercel-blob-store-id": this.storeId,
      ...extra,
    };
  }

  private async fail(response: Response): Promise<never> {
    let code = "unknown_error";
    let message = `Vercel Blob answered ${response.status}`;
    try {
      const body = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
    } catch {
      /* not JSON */
    }
    throw new MediaStorageError(code, message.slice(0, 300));
  }

  async put(pathname: string, bytes: Buffer, contentType: string) {
    if (!PATHNAME.test(pathname)) throw new Error("Invalid media pathname");
    const response = await this.fetcher(
      `${BLOB_API}/?${new URLSearchParams({ pathname })}`,
      {
        method: "PUT",
        headers: this.headers({
          "x-vercel-blob-access": "public",
          "x-content-type": contentType,
          "x-add-random-suffix": "1",
          "x-cache-control-max-age": "31536000",
          "x-content-length": String(bytes.length),
        }),
        body: new Uint8Array(bytes),
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!response.ok) return this.fail(response);
    const result = (await response.json()) as {
      url?: unknown;
      pathname?: unknown;
    };
    const url = typeof result.url === "string" ? this.own(result.url) : null;
    if (!url || typeof result.pathname !== "string")
      throw new MediaStorageError(
        "unexpected_response",
        "Vercel Blob returned an unexpected file address."
      );
    return { url, pathname: result.pathname };
  }

  async delete(urls: string[]) {
    const own = urls.flatMap((u) => this.own(u) ?? []);
    if (!own.length) return;
    const response = await this.fetcher(`${BLOB_API}/delete`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ urls: own }),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return this.fail(response);
    await response.body?.cancel();
  }
}

/** Files under the temporary directory, served by /v1/media/test/… (never in production). */
export const TEST_ROOT = path.join(tmpdir(), "essqu-media-test");

export class TestStorage implements MediaStorage {
  readonly kind = "test" as const;
  async put(pathname: string, bytes: Buffer) {
    if (!PATHNAME.test(pathname) || pathname.includes(".."))
      throw new Error("Invalid media pathname");
    const unique = pathname.replace(
      /(\.[a-z]+)$/,
      `-${Math.random().toString(36).slice(2, 10)}$1`
    );
    const file = path.join(TEST_ROOT, ...unique.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    return { url: `/v1/media/test/${unique}`, pathname: unique };
  }
  async delete(urls: string[]) {
    for (const url of urls) {
      const pathname = url.replace(/^\/v1\/media\/test\//, "");
      if (!PATHNAME.test(pathname) || pathname.includes("..")) continue;
      await rm(path.join(TEST_ROOT, ...pathname.split("/")), { force: true });
    }
  }
}

/** A test file's bytes for the serving route, or null. */
export async function readTestFile(pathname: string) {
  if (!PATHNAME.test(pathname) || pathname.includes("..")) return null;
  try {
    return await readFile(path.join(TEST_ROOT, ...pathname.split("/")));
  } catch {
    return null;
  }
}

type Env = Record<string, string | undefined>;

export type MediaConfiguration =
  | { configured: true; storage: MediaStorage }
  | { configured: false; reason: string };

/** Whether uploads can work here, and with what. Never throws. */
export function mediaConfiguration(env: Env = process.env): MediaConfiguration {
  if (env.MEDIA_STORAGE?.trim() === "test") {
    if (env.VERCEL_ENV === "production" || env.VERCEL === "1")
      return {
        configured: false,
        reason: "The test media storage is refused on Vercel.",
      };
    return { configured: true, storage: new TestStorage() };
  }
  const token = env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token)
    return {
      configured: false,
      reason:
        "No Vercel Blob store is connected (BLOB_READ_WRITE_TOKEN is not set).",
    };
  try {
    return { configured: true, storage: new BlobStorage(token) };
  } catch {
    return {
      configured: false,
      reason: "BLOB_READ_WRITE_TOKEN is not a Vercel Blob read-write token.",
    };
  }
}

/** The public URL prefixes images may come from (used by the certificate renderer). */
export function mediaOrigins(env: Env = process.env): string[] {
  const config = mediaConfiguration(env);
  if (!config.configured) return [];
  return config.storage instanceof BlobStorage ? [config.storage.origin] : [];
}
