import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { logServerError } from "@/lib/api/log";
import { getManagerContext } from "@/lib/auth/manager";
import {
  CALLBACK_PATH,
  cookieOptions,
  exchangeCode,
  googleConfig,
  OAuthFailure,
  safeReturnPath,
  sameState,
  STATE_COOKIE,
  STATE_PATH,
  TOKEN_COOKIE,
  TOKEN_PATH,
  tokenCookie,
  unseal,
  type StatePayload,
} from "@/lib/forms/import/oauth";
import { applicationOrigin } from "@/lib/security/request-origin";

export const dynamic = "force-dynamic";

/**
 * Google's answer to the consent page (ADR 0052). The state must be the one sealed for this
 * administrator in the last ten minutes; the code is exchanged with the PKCE verifier, and the
 * access token is kept only in an encrypted cookie. Always returns to the import page.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const config = googleConfig();
  const sealed = (await cookies()).get(STATE_COOKIE)?.value;
  const state =
    config && sealed
      ? unseal<StatePayload>(sealed, "state", config.secret)
      : null;
  const back = safeReturnPath(state?.r);
  const finish = (outcome: string) => {
    const response = new NextResponse(null, {
      status: 303,
      headers: {
        location: `${back}${back.includes("?") ? "&" : "?"}google=${outcome}`,
        "cache-control": "no-store",
      },
    });
    response.cookies.delete({ name: STATE_COOKIE, path: STATE_PATH });
    return response;
  };

  const manager = await getManagerContext();
  const origin = applicationOrigin(request);
  if (manager.kind !== "manager") return new Response(null, { status: 404 });
  if (!config || !origin) return finish("not_configured");
  if (
    !state ||
    state.u !== manager.userId ||
    typeof state.s !== "string" ||
    typeof state.v !== "string" ||
    state.e * 1000 < Date.now() ||
    !sameState(url.searchParams.get("state") ?? "", state.s)
  )
    return finish("expired");
  if (url.searchParams.get("error")) return finish("denied");
  const code = url.searchParams.get("code") ?? "";
  if (!code || code.length > 2048) return finish("failed");
  try {
    const granted = await exchangeCode({
      config,
      code,
      verifier: state.v,
      redirectUri: `${origin}${CALLBACK_PATH}`,
    });
    const cookie = tokenCookie(
      config,
      manager.userId,
      granted.token,
      granted.expiresIn
    );
    const response = finish("connected");
    response.cookies.set(
      TOKEN_COOKIE,
      cookie.value,
      cookieOptions(TOKEN_PATH, cookie.maxAge)
    );
    return response;
  } catch (error) {
    if (error instanceof OAuthFailure && error.reason === "scope")
      return finish("scope");
    logServerError("google_forms_connect_failed", error);
    return finish("failed");
  }
}
