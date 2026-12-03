import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Resend's webhooks (ADR 0040), signed the Svix way: `svix-id`, `svix-timestamp` and
 * `svix-signature` headers; the signature is base64 HMAC-SHA256 of `${id}.${timestamp}.${body}`
 * under the endpoint's secret (`whsec_` followed by base64). Only fresh, correctly signed bodies
 * are read; everything else is refused before parsing.
 */

const TOLERANCE_SECONDS = 5 * 60;

export type WebhookHeaders = {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
};

export function verifyResendSignature(
  secret: string,
  headers: WebhookHeaders,
  body: string,
  now: number = Date.now()
): boolean {
  if (!/^whsec_[A-Za-z0-9+/=]{16,}$/.test(secret)) return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const { id, timestamp, signature } = headers;
  if (!key.length || !id || !timestamp || !signature) return false;
  if (id.length > 200 || signature.length > 2000) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS)
    return false;
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest();
  return signature.split(" ").some((part) => {
    const comma = part.indexOf(",");
    if (comma < 0 || part.slice(0, comma) !== "v1") return false;
    const given = Buffer.from(part.slice(comma + 1), "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type ProviderEvent =
  | {
      kind: "event";
      providerId: string;
      event: "delivered" | "bounced" | "complained";
      detail: string | null;
    }
  | { kind: "ignored"; type: string }
  | { kind: "invalid" };

const EVENTS: Record<string, "delivered" | "bounced" | "complained"> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim()
    ? value.replace(/\s+/g, " ").trim().slice(0, max)
    : null;

/** The event a verified body reports. Other event types (sent, opened, clicked…) are ignored. */
export function parseResendEvent(payload: unknown): ProviderEvent {
  if (!payload || typeof payload !== "object") return { kind: "invalid" };
  const { type, data } = payload as { type?: unknown; data?: unknown };
  if (typeof type !== "string" || !data || typeof data !== "object")
    return { kind: "invalid" };
  const event = EVENTS[type];
  if (!event) return { kind: "ignored", type: type.slice(0, 60) };
  const providerId = text((data as { email_id?: unknown }).email_id, 200);
  if (!providerId) return { kind: "invalid" };
  let detail: string | null = null;
  if (event === "bounced") {
    const bounce = (data as { bounce?: Record<string, unknown> }).bounce ?? {};
    detail =
      [text(bounce.type, 40), text(bounce.subType, 40)]
        .filter(Boolean)
        .join(" / ") || null;
    const message = text(bounce.message, 200);
    detail = [detail, message].filter(Boolean).join(": ") || "Bounced";
  } else if (event === "complained") {
    detail = "Marked as spam by the recipient";
  }
  return { kind: "event", providerId, event, detail };
}
