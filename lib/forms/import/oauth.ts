import "server-only";

// Connecting a Google account to read forms through the Forms API (ADR 0052). Authorization code
// flow with PKCE and a one-time state bound to the signed-in administrator; online access only (no
// refresh token); the one scope forms.body.readonly. The access token lives at most an hour in an
// encrypted httpOnly cookie scoped to /admin/forms and bound to the administrator's account; it is
// never stored in the database, logged, or given to the browser's JavaScript.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { cookies } from "next/headers";

export const GOOGLE_SCOPE =
  "https://www.googleapis.com/auth/forms.body.readonly";
export const TOKEN_COOKIE = "essqu_gforms";
export const STATE_COOKIE = "essqu_gforms_state";
export const TOKEN_PATH = "/admin/forms";
export const STATE_PATH = "/admin/forms/import/google";
export const CALLBACK_PATH = "/admin/forms/import/google/callback";
const AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const STATE_SECONDS = 600;
const MAX_TOKEN_SECONDS = 3600;

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  secret: string;
};

/** The OAuth client, or null when Google accounts can't be connected here. */
export function googleConfig(): GoogleConfig | null {
  const clientId = process.env.GOOGLE_FORMS_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.GOOGLE_FORMS_CLIENT_SECRET?.trim() ?? "";
  const secret = process.env.GOOGLE_FORMS_COOKIE_SECRET?.trim() ?? "";
  if (
    !/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
    !clientSecret ||
    secret.length < 32
  )
    return null;
  return { clientId, clientSecret, secret };
}

export const cookieOptions = (path: string, maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path,
  maxAge,
});

function key(secret: string, purpose: "token" | "state") {
  return Buffer.from(
    hkdfSync("sha256", secret, "google-forms-import", purpose, 32)
  );
}

/** A payload encrypted and authenticated with AES-256-GCM, as base64url. */
export function seal(
  payload: object,
  purpose: "token" | "state",
  secret: string
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, purpose), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** The payload of a sealed value, or null when it was changed, sealed for another purpose or key. */
export function unseal<T>(
  value: string,
  purpose: "token" | "state",
  secret: string
): T | null {
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.length < 29 || raw.length > 8192) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(secret, purpose),
      raw.subarray(0, 12)
    );
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export type StatePayload = {
  u: string;
  s: string;
  v: string;
  r: string;
  e: number;
};
export type TokenPayload = { u: string; t: string; e: number };

/** A new state and PKCE pair for one authorization. */
export function newAuthorization(userId: string, returnTo: string) {
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  return {
    state,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    payload: {
      u: userId,
      s: state,
      v: verifier,
      r: returnTo,
      e: Math.floor(Date.now() / 1000) + STATE_SECONDS,
    } satisfies StatePayload,
    maxAge: STATE_SECONDS,
  };
}

export function authorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}) {
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPE,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    access_type: "online",
    include_granted_scopes: "false",
    prompt: "select_account",
  }).toString();
  return url.toString();
}

/** Whether two state strings match, in constant time. */
export function sameState(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export class OAuthFailure extends Error {
  constructor(readonly reason: "scope" | "exchange") {
    super(reason);
    this.name = "OAuthFailure";
  }
}

/** The access token for an authorization code (PKCE), refusing one without the forms scope. */
export async function exchangeCode(
  input: {
    config: GoogleConfig;
    code: string;
    verifier: string;
    redirectUri: string;
  },
  fetcher: typeof fetch = fetch
): Promise<{ token: string; expiresIn: number }> {
  let response: Response;
  try {
    response = await fetcher(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: input.config.clientId,
        client_secret: input.config.clientSecret,
        code: input.code,
        code_verifier: input.verifier,
        grant_type: "authorization_code",
        redirect_uri: input.redirectUri,
      }).toString(),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new OAuthFailure("exchange");
  }
  if (!response.ok) throw new OAuthFailure("exchange");
  let body: Record<string, unknown>;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new OAuthFailure("exchange");
  }
  const token = body.access_token;
  const expiresIn = Number(body.expires_in);
  const scopes = typeof body.scope === "string" ? body.scope.split(" ") : [];
  if (typeof token !== "string" || !token || token.length > 4096)
    throw new OAuthFailure("exchange");
  if (!scopes.includes(GOOGLE_SCOPE)) throw new OAuthFailure("scope");
  return {
    token,
    expiresIn: Math.min(
      MAX_TOKEN_SECONDS,
      Number.isFinite(expiresIn) && expiresIn > 0
        ? expiresIn
        : MAX_TOKEN_SECONDS
    ),
  };
}

/** Asks Google to revoke a token; failures are ignored (it expires within the hour anyway). */
export async function revokeToken(
  token: string,
  fetcher: typeof fetch = fetch
) {
  try {
    await fetcher(REVOKE, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // ignored
  }
}

/** The token cookie's value for this administrator and token. */
export function tokenCookie(
  config: GoogleConfig,
  userId: string,
  token: string,
  expiresIn: number
) {
  // A minute early, so a token is never used in its last seconds.
  const seconds = Math.max(60, expiresIn - 60);
  return {
    value: seal(
      {
        u: userId,
        t: token,
        e: Math.floor(Date.now() / 1000) + seconds,
      } satisfies TokenPayload,
      "token",
      config.secret
    ),
    maxAge: seconds,
  };
}

/** The connected token of this administrator, if any and still valid. */
export async function googleToken(userId: string): Promise<string | null> {
  const config = googleConfig();
  if (!config) return null;
  const value = (await cookies()).get(TOKEN_COOKIE)?.value;
  if (!value) return null;
  const payload = unseal<TokenPayload>(value, "token", config.secret);
  if (
    !payload ||
    payload.u !== userId ||
    typeof payload.t !== "string" ||
    payload.e * 1000 <= Date.now()
  )
    return null;
  return payload.t;
}

export type GoogleConnection = {
  configured: boolean;
  connected: boolean;
  /** When the connection ends (ISO), when connected. */
  expiresAt: string | null;
};

/** Whether Google can be connected here and whether this administrator is connected. */
export async function googleConnection(
  userId: string
): Promise<GoogleConnection> {
  const config = googleConfig();
  if (!config) return { configured: false, connected: false, expiresAt: null };
  const value = (await cookies()).get(TOKEN_COOKIE)?.value;
  const payload = value
    ? unseal<TokenPayload>(value, "token", config.secret)
    : null;
  const valid =
    payload && payload.u === userId && payload.e * 1000 > Date.now();
  return {
    configured: true,
    connected: Boolean(valid),
    expiresAt: valid ? new Date(payload.e * 1000).toISOString() : null,
  };
}

/** The import page an authorization returns to: the page, optionally for one form. */
export function safeReturnPath(value: unknown) {
  return typeof value === "string" &&
    /^\/admin\/forms\/import(\?into=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/.test(
      value
    )
    ? value
    : "/admin/forms/import";
}
