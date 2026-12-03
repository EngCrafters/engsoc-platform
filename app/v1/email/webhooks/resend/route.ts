import { NextResponse } from "next/server";
import { logServerError } from "@/lib/api/log";
import { recordProviderEvent } from "@/lib/email/limits";
import { parseResendEvent, verifyResendSignature } from "@/lib/email/webhook";

export const dynamic = "force-dynamic";

const MAX_BODY = 256 * 1024;
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

/**
 * Resend's delivery events (ADR 0040): delivered, bounced and complained, for every message the
 * platform sent (campaigns, tests, certificate emails, event notices). The signature is verified
 * with RESEND_WEBHOOK_SECRET before the body is read; without the secret the route refuses
 * everything. Events for messages Core did not send (Supabase Auth's SMTP emails share the
 * account) are acknowledged and ignored. A database failure answers 500 so Resend retries.
 */
export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim() ?? "";
  if (!secret) return json({ error: "not_configured" }, 503);
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY) return json({ error: "too_large" }, 413);
  const body = await request.text();
  if (body.length > MAX_BODY) return json({ error: "too_large" }, 413);
  const verified = verifyResendSignature(
    secret,
    {
      id: request.headers.get("svix-id"),
      timestamp: request.headers.get("svix-timestamp"),
      signature: request.headers.get("svix-signature"),
    },
    body
  );
  if (!verified) return json({ error: "invalid_signature" }, 401);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  const event = parseResendEvent(payload);
  if (event.kind === "invalid") return json({ error: "invalid_body" }, 400);
  if (event.kind === "ignored") return json({ ignored: event.type });
  try {
    const result = await recordProviderEvent(
      event.providerId,
      event.event,
      event.detail
    );
    return json({
      recorded: result.code === "SUCCESS",
      code: result.code,
    });
  } catch (error) {
    logServerError("email_webhook_failed", error);
    return json({ error: "unavailable" }, 500);
  }
}
