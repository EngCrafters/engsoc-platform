import "server-only";

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// Where the media library's files live (ADR 0043; private store, ADR 0045). Production uses a
// private Vercel Blob store through its HTTP API with native fetch (no SDK), as @vercel/blob 2.9
// does it (API version 13): files are uploaded with `access: private` and a random suffix, and
// read back with the store's read-write token, which never leaves Core. Browsers and mail clients
// load library files through Core's own routes (/v1/media/<id>/web and /admin/media/<id>/<file>),
// never from Blob. The test adapter (MEDIA_STORAGE=test) writes to the temporary directory and is
// refused on Vercel.

export type StoredFile = { url: string; pathname: string };

export interface MediaStorage {
  readonly kind: "blob" | "test";
  put(
    pathname: string,
    bytes: Buffer,
    contentType: string
  ): Promise<StoredFile>;
  /** A stored file's bytes; null when it does not exist. Throws when storage fails. */
  read(url: string): Promise<Buffer | null>;
  delete(urls: string[]): Promise<void>;
}

type StorageOperation = "put" | "read" | "delete";

export class MediaStorageError extends Error {
  constructor(
    /** Vercel Blob's own error code (`bad_request`, `forbidden`, `store_suspended`…), or ours. */
    readonly code: string,
    message: string,
    readonly operation?: StorageOperation,
    /** The HTTP status Vercel Blob answered with. */
    readonly status?: number,
    /** Vercel's request id, for a support request. */
    readonly vercelId?: string
  ) {
    super(message);
    this.name = "MediaStorageError";
  }
}

/** Never let a credential reach a log line, whatever a provider's message contains. */
const redact = (text: string) =>
  text
    .replace(/vercel_blob_rw_[A-Za-z0-9_]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 300);

/**
 * What operators may see of a storage failure: the operation, Blob's status, code and message,
 * Vercel's request id. Never the token, the request headers or the file.
 */
export function storageErrorDetails(error: unknown) {
  if (error instanceof MediaStorageError)
    return {
      name: error.name,
      code: error.code,
      ...(error.operation ? { operation: error.operation } : {}),
      ...(error.status ? { status: error.status } : {}),
      message: redact(error.message),
      ...(error.vercelId ? { vercelId: error.vercelId } : {}),
    };
  const e = error as { name?: unknown; message?: unknown } | null;
  return {
    name: typeof e?.name === "string" ? e.name : typeof error,
    ...(typeof e?.message === "string" ? { message: redact(e.message) } : {}),
  };
}

const BLOB_API = "https://vercel.com/api/blob";
const BLOB_API_VERSION = "13";
/** vercel_blob_rw_<storeId>_<secret> */
const TOKEN = /^vercel_blob_rw_([A-Za-z0-9]+)_[A-Za-z0-9]+$/;
const PATHNAME = /^media\/[A-Za-z0-9/_.-]{1,200}$/;
/** The largest library file Core reads back (an A4 original at 300 dpi fits well within this). */
export const MAX_READ_BYTES = 12 * 1024 * 1024;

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

  /** Where this store's files are (host names are lower case). */
  get origin() {
    return `https://${this.storeId.toLowerCase()}.private.blob.vercel-storage.com/`;
  }

  /**
   * The URL in its normal form when it is one of this store's files, else null. Files written
   * while the code still uploaded publicly (`.public.` host) stay this store's files.
   */
  own(url: string) {
    try {
      const parsed = new URL(url);
      const store = this.storeId.toLowerCase();
      return parsed.protocol === "https:" &&
        (parsed.hostname === `${store}.private.blob.vercel-storage.com` ||
          parsed.hostname === `${store}.public.blob.vercel-storage.com`) &&
        PATHNAME.test(parsed.pathname.slice(1))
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

  private async fail(
    operation: StorageOperation,
    response: Response
  ): Promise<never> {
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
    throw new MediaStorageError(
      code,
      redact(message),
      operation,
      response.status,
      response.headers.get("x-vercel-id") ?? undefined
    );
  }

  async put(pathname: string, bytes: Buffer, contentType: string) {
    if (!PATHNAME.test(pathname)) throw new Error("Invalid media pathname");
    const response = await this.fetcher(
      `${BLOB_API}/?${new URLSearchParams({ pathname })}`,
      {
        method: "PUT",
        headers: this.headers({
          // The store is private: a public upload into it is refused (`bad_request`).
          "x-vercel-blob-access": "private",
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
    if (!response.ok) return this.fail("put", response);
    const result = (await response.json()) as {
      url?: unknown;
      pathname?: unknown;
    };
    const url = typeof result.url === "string" ? this.own(result.url) : null;
    if (!url || typeof result.pathname !== "string")
      throw new MediaStorageError(
        "unexpected_response",
        "Vercel Blob returned an unexpected file address.",
        "put",
        response.status
      );
    return { url, pathname: result.pathname };
  }

  /** A private file is read with the token, as the SDK's get() does; bounded in size. */
  async read(url: string) {
    const own = this.own(url);
    if (!own) throw new Error("Not a file of this media store");
    const response = await this.fetcher(own, {
      method: "GET",
      headers: { authorization: `Bearer ${this.token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) return this.fail("read", response);
    return boundedBody(response);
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
    if (!response.ok) return this.fail("delete", response);
    await response.body?.cancel();
  }
}

/** A response body of at most MAX_READ_BYTES, counted as it arrives. */
async function boundedBody(response: Response) {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_READ_BYTES || !response.body) {
    await response.body?.cancel();
    throw new MediaStorageError(
      "file_too_large",
      "A media file is larger than Core reads.",
      "read",
      response.status
    );
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_READ_BYTES) {
      await reader.cancel();
      throw new MediaStorageError(
        "file_too_large",
        "A media file is larger than Core reads.",
        "read",
        response.status
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Files under the temporary directory (never on Vercel). Their URLs, `/v1/media/test/<pathname>`,
 * only name them in the database: like Blob files, they are served through Core's media routes.
 */
export const TEST_ROOT = path.join(tmpdir(), "essqu-media-test");
const TEST_PREFIX = "/v1/media/test/";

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
    return { url: `${TEST_PREFIX}${unique}`, pathname: unique };
  }
  async read(url: string) {
    return url.startsWith(TEST_PREFIX)
      ? readTestFile(url.slice(TEST_PREFIX.length))
      : null;
  }
  async delete(urls: string[]) {
    for (const url of urls) {
      const pathname = url.replace(/^\/v1\/media\/test\//, "");
      if (!PATHNAME.test(pathname) || pathname.includes("..")) continue;
      await rm(path.join(TEST_ROOT, ...pathname.split("/")), { force: true });
    }
  }
}

/** A test file's bytes, or null. */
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
