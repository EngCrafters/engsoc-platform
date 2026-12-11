import "server-only";

// Reading a Google Form (ADR 0052). Core only contacts fixed hosts — forms.gle and docs.google.com
// for links, forms.googleapis.com for the API — at URLs it builds itself; every redirect is checked
// against the same rules (at most three), requests carry no cookies, time out after 10 seconds and
// stop at a size limit. Nothing here is evaluated: pages are searched for JSON, which is parsed.

import { isApiForm, sourceFromApiForm } from "./google-api";
import { extractPublicData, sourceFromPublicData } from "./google-public";
import type { ImportErrorCode, SourceForm } from "./source";
import {
  apiFormUrl,
  parseGoogleFormLink,
  publicPageUrl,
  shortLinkUrl,
  type GoogleFormLink,
} from "./url";

export const PAGE_LIMIT = 3 * 1024 * 1024;
export const JSON_LIMIT = 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
// A generic client name: nothing about the Society or the administrator is sent to Google.
const USER_AGENT = "Mozilla/5.0 (compatible; FormsImporter/1.0)";

export class ImportFailure extends Error {
  constructor(readonly code: ImportErrorCode) {
    super(code);
    this.name = "ImportFailure";
  }
}

type Fetcher = typeof fetch;

async function get(
  url: string,
  fetcher: Fetcher,
  headers: Record<string, string> = {}
): Promise<Response> {
  try {
    return await fetcher(url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "user-agent": USER_AGENT,
        "accept-language": "en",
        ...headers,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ImportFailure("unavailable");
  }
}

async function discard(response: Response) {
  try {
    await response.body?.cancel();
  } catch {
    // already closed
  }
}

/** The body as text, refusing more than `limit` bytes (declared or actual). */
export async function readLimited(
  response: Response,
  limit: number
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await discard(response);
    throw new ImportFailure("too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ImportFailure("too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ImportFailure) throw error;
    throw new ImportFailure("unavailable");
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(all);
}

/** Where a redirect may go: another docs.google.com form page. Sign-in means a restricted form. */
export function redirectTarget(
  location: string,
  from: string
): { next: string } | { failure: ImportErrorCode } {
  let url: URL;
  try {
    url = new URL(location, from);
  } catch {
    return { failure: "unreadable" };
  }
  const host = url.hostname.toLowerCase();
  if (host === "accounts.google.com") return { failure: "sign_in_required" };
  if (
    url.protocol !== "https:" ||
    host !== "docs.google.com" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !url.pathname.startsWith("/forms/")
  )
    return { failure: "unreadable" };
  if (/\/closedform\/?$/.test(url.pathname)) return { failure: "closed" };
  return { next: url.toString() };
}

/** The form a forms.gle short link points at (one redirect, checked like a pasted link). */
export async function resolveShortLink(
  code: string,
  fetcher: Fetcher = fetch
): Promise<Exclude<GoogleFormLink, { kind: "short" }>> {
  const response = await get(shortLinkUrl(code), fetcher);
  await discard(response);
  if (response.status === 404) throw new ImportFailure("not_found");
  if (response.status === 429) throw new ImportFailure("rate_limited");
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location)
    throw new ImportFailure("unavailable");
  const link = parseGoogleFormLink(location);
  if ("error" in link || link.kind === "short")
    throw new ImportFailure("not_google_form");
  return link;
}

/** Why a form page that carries no form data shows none. */
export function pageProblem(html: string): ImportErrorCode {
  if (/closedform|no longer accepting responses/i.test(html)) return "closed";
  if (/accounts\.google\.com\/(ServiceLogin|v3\/signin)|signin\/v2/i.test(html))
    return "sign_in_required";
  return "unreadable";
}

/** The public responder page of a form, following only redirects to other form pages. */
export async function fetchPublicPage(
  link: Exclude<GoogleFormLink, { kind: "short" }>,
  fetcher: Fetcher = fetch
): Promise<string> {
  let url = publicPageUrl(link);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await get(url, fetcher, {
      accept: "text/html,application/xhtml+xml",
    });
    if (response.status >= 300 && response.status < 400) {
      await discard(response);
      const location = response.headers.get("location");
      if (!location) throw new ImportFailure("unreadable");
      const target = redirectTarget(location, url);
      if ("failure" in target) throw new ImportFailure(target.failure);
      url = target.next;
      continue;
    }
    if (response.status === 401 || response.status === 403) {
      await discard(response);
      throw new ImportFailure("sign_in_required");
    }
    if (response.status === 404 || response.status === 410) {
      await discard(response);
      throw new ImportFailure("not_found");
    }
    if (response.status === 429) {
      await discard(response);
      throw new ImportFailure("rate_limited");
    }
    if (!response.ok) {
      await discard(response);
      throw new ImportFailure("unavailable");
    }
    if (!/text\/html/i.test(response.headers.get("content-type") ?? "")) {
      await discard(response);
      throw new ImportFailure("unreadable");
    }
    return readLimited(response, PAGE_LIMIT);
  }
  throw new ImportFailure("unreadable");
}

/** A form from the Forms API with the administrator's access token. */
export async function fetchApiForm(
  formId: string,
  token: string,
  fetcher: Fetcher = fetch
): Promise<unknown> {
  const response = await get(apiFormUrl(formId), fetcher, {
    authorization: `Bearer ${token}`,
    accept: "application/json",
  });
  const fail = async (code: ImportErrorCode): Promise<never> => {
    await discard(response);
    throw new ImportFailure(code);
  };
  if (response.status === 401) return fail("google_reconnect");
  if (response.status === 403) return fail("google_forbidden");
  if (response.status === 404) return fail("not_found");
  if (response.status === 429) return fail("rate_limited");
  if (!response.ok) return fail("unavailable");
  const body = await readLimited(response, JSON_LIMIT);
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ImportFailure("unreadable");
  }
}

/**
 * A form from a pasted link: through the API when it is an edit link and a Google account is
 * connected, otherwise from the public page (short links resolved first).
 */
export async function loadFromLink(
  input: string,
  token: string | null,
  fetcher: Fetcher = fetch
): Promise<{ source: SourceForm; method: "api" | "public" }> {
  const parsed = parseGoogleFormLink(input);
  if ("error" in parsed) throw new ImportFailure(parsed.error);
  const link =
    parsed.kind === "short"
      ? await resolveShortLink(parsed.code, fetcher)
      : parsed;
  if (link.kind === "edit" && token) {
    const json = await fetchApiForm(link.formId, token, fetcher);
    if (!isApiForm(json)) throw new ImportFailure("unreadable");
    return { source: sourceFromApiForm(json, "google_api"), method: "api" };
  }
  const html = await fetchPublicPage(link, fetcher);
  const data = extractPublicData(html);
  if (!data) throw new ImportFailure(pageProblem(html));
  const source = sourceFromPublicData(data, {
    publicId: link.kind === "published" ? link.publicId : null,
    formId: link.kind === "edit" ? link.formId : null,
  });
  if (!source) throw new ImportFailure("unreadable");
  return { source, method: "public" };
}

/** A form from an uploaded JSON export (the Forms API's Form resource). */
export function loadFromJson(text: string): SourceForm {
  if (new TextEncoder().encode(text).byteLength > JSON_LIMIT)
    throw new ImportFailure("too_large");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ImportFailure("invalid_json");
  }
  if (!isApiForm(value)) throw new ImportFailure("not_a_form");
  return sourceFromApiForm(value, "json");
}
