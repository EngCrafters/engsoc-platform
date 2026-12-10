import "server-only";

import { createHash } from "node:crypto";
import { boundedBytes } from "@/lib/api/bounded";
import { eventStorage } from "@/lib/event-management/images";
import {
  hasActivePdfContent,
  sniffDocumentType,
} from "@/lib/membership/document";
import { EMPTY_PAYLOAD_SHA256, signRequest } from "@/lib/membership/storage";
import { MAX_FILE_BYTES } from "./structure";

// File answers of registration forms (ADR 0046): PDF, JPEG or PNG up to 4 MB, recognised by their
// content (a PDF with active content is refused). Stored in the private event bucket under
// form-uploads/, read only by the dashboard's reviewers, deleted through the Storage deletion queue.

export type FormFileType = "application/pdf" | "image/jpeg" | "image/png";
const KEY = /^form-uploads\/[0-9a-f-]{36}\.(pdf|jpg|png)$/;

export type FileCheck =
  | { ok: true; mediaType: FormFileType; sha256: string }
  | { ok: false; code: "required" | "too_large" | "unsupported_type" };

/** What the bytes are; the declared type and the name decide nothing. */
export function checkFormFile(bytes: Uint8Array | null): FileCheck {
  if (!bytes || bytes.byteLength === 0) return { ok: false, code: "required" };
  if (bytes.byteLength > MAX_FILE_BYTES)
    return { ok: false, code: "too_large" };
  const type = sniffDocumentType(bytes);
  if (
    type !== "application/pdf" &&
    type !== "image/jpeg" &&
    type !== "image/png"
  )
    return { ok: false, code: "unsupported_type" };
  if (type === "application/pdf" && hasActivePdfContent(bytes))
    return { ok: false, code: "unsupported_type" };
  return {
    ok: true,
    mediaType: type,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** A file name to keep: its last path part, without control characters, at most 200 long. */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);
  return clean || "file";
}

/** The bucket uploads go to; throws when event storage is not configured. */
export const formFileBucket = () => eventStorage().bucket;

async function request(
  method: "GET" | "PUT",
  key: string,
  body?: Uint8Array,
  type?: string
) {
  if (!KEY.test(key)) throw new Error("Invalid form file key");
  const config = eventStorage();
  const url = new URL(
    [
      config.endpoint.pathname.replace(/\/+$/, ""),
      config.bucket,
      ...key.split("/"),
    ].join("/"),
    config.endpoint.origin
  );
  const headers = signRequest({
    method,
    url,
    payloadSha256: body
      ? createHash("sha256").update(body).digest("hex")
      : EMPTY_PAYLOAD_SHA256,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    ...(body && type ? { headers: { "content-type": type } } : {}),
  });
  delete headers.host;
  return fetch(url, {
    method,
    headers,
    ...(body ? { body: new Uint8Array(body) } : {}),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

export async function storeFormFile(
  key: string,
  bytes: Uint8Array,
  type: FormFileType
) {
  const response = await request("PUT", key, bytes, type);
  await response.body?.cancel();
  if (!response.ok) throw new Error("FORM_FILE_UPLOAD_FAILED");
}

/** A stored file's bytes (bounded), or null when it is missing. */
export async function readFormFile(key: string) {
  const response = await request("GET", key);
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  return boundedBytes(response, MAX_FILE_BYTES);
}
