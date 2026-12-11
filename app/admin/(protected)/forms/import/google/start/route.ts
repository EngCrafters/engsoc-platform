import { NextResponse } from "next/server";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import {
  authorizationUrl,
  CALLBACK_PATH,
  cookieOptions,
  googleConfig,
  newAuthorization,
  seal,
  STATE_COOKIE,
  STATE_PATH,
} from "@/lib/forms/import/oauth";
import { applicationOrigin } from "@/lib/security/request-origin";

export const dynamic = "force-dynamic";

/**
 * Starts connecting a Google account for the Google Forms import (ADR 0052): a one-time state and
 * PKCE verifier, sealed in a short cookie bound to the administrator, then Google's consent page
 * for the read-only forms scope.
 */
export async function GET(request: Request) {
  const actor = await requireAnyPermission("forms.create", "forms.edit");
  if (!actor) return new Response(null, { status: 404 });
  const into = new URL(request.url).searchParams.get("into");
  const back =
    into && isUuid(into)
      ? `/admin/forms/import?into=${into.toLowerCase()}`
      : "/admin/forms/import";
  const config = googleConfig();
  const origin = applicationOrigin(request);
  if (!config || !origin)
    return new NextResponse(null, {
      status: 303,
      headers: {
        location: `${back}${back.includes("?") ? "&" : "?"}google=not_configured`,
      },
    });
  const authorization = newAuthorization(actor.userId, back);
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      location: authorizationUrl({
        clientId: config.clientId,
        redirectUri: `${origin}${CALLBACK_PATH}`,
        state: authorization.state,
        challenge: authorization.challenge,
      }),
      "cache-control": "no-store",
    },
  });
  response.cookies.set(
    STATE_COOKIE,
    seal(authorization.payload, "state", config.secret),
    cookieOptions(STATE_PATH, authorization.maxAge)
  );
  return response;
}
