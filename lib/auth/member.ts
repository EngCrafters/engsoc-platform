import "server-only";

import { createClient } from "@supabase/supabase-js";
import { logServerError } from "@/lib/api/log";

/**
 * The person behind a Supabase access token that the public website sends as a
 * Bearer header (ADR 0019). Supabase Auth verifies the token itself; the actor
 * is the user it returns (ADR 0015), never anything the request claims. This
 * proves only who is signed in: membership and administrative access are
 * decided separately, by the database.
 */

// Header.payload.signature, base64url: anything else is not a session token
// (for example an `essq_` API key) and never reaches Supabase.
const JWT_SHAPE =
  /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;

/**
 * How long Supabase Auth gets to verify a token. Without a limit a slow Auth call holds the request
 * until the function's own limit, long after the website has given up; with it, Core answers 503
 * quickly and the website asks again (ESWebsite lib/member-auth/membership.ts).
 */
export const AUTH_CHECK_TIMEOUT_MS = 5_000;

/** `fetch` with a deadline, keeping any signal the caller passed. Uses the global fetch at call time. */
export function fetchWithTimeout(timeoutMs: number): typeof fetch {
  return (input, init = {}) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, deadline])
      : deadline;
    return globalThis.fetch(input, { ...init, signal });
  };
}

export type MemberTokenResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "unauthorized" | "unavailable" };

export function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(
    request.headers.get("authorization")?.trim() ?? ""
  );
  return match ? match[1] : null;
}

export async function verifyMemberAccessToken(
  token: string,
  requestId?: string
): Promise<MemberTokenResult> {
  if (token.length > 4096 || !JWT_SHAPE.test(token)) {
    return { ok: false, reason: "unauthorized" };
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { ok: false, reason: "unavailable" };
  try {
    const client = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: fetchWithTimeout(AUTH_CHECK_TIMEOUT_MS) },
    });
    const { data, error } = await client.auth.getUser(token);
    if (data.user) return { ok: true, userId: data.user.id };
    // Supabase answers a bad, expired or revoked token with 4xx; anything else
    // is Supabase being unreachable, which must not look like "signed out".
    const status = (error as { status?: number } | null)?.status ?? 0;
    if (status >= 400 && status < 500)
      return { ok: false, reason: "unauthorized" };
    logServerError("member_auth_unavailable", error, requestId);
    return { ok: false, reason: "unavailable" };
  } catch (error) {
    logServerError("member_auth_unavailable", error, requestId);
    return { ok: false, reason: "unavailable" };
  }
}
