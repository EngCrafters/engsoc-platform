import "server-only";

import { appendFile } from "node:fs/promises";
import { ResendTransport } from "./resend";

/**
 * The Email Centre's delivery boundary (ADR 0028; Resend added by ADR 0040). Every sender (the
 * Email Centre's campaigns and tests, certificate emails and event-date notices) goes through
 * `emailConfiguration()`: one transport, one sender, one set of limits. Credentials stay on the
 * server and are never returned to a page.
 */

export type OutgoingEmail = {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** The delivery id: a provider must treat a repeat with the same key as the same message. */
  idempotencyKey: string;
};

export type SendOutcome =
  | { kind: "accepted"; providerMessageId: string }
  | {
      kind: "temporary";
      reason: string;
      /**
       * The provider cannot take more for a while (its daily quota, a rejected key, an unverified
       * domain): stop this batch and pause every sender until then, so queued messages wait
       * instead of spending their attempts.
       */
      halt?: { until: Date; reason: string };
    }
  | { kind: "permanent"; reason: string; invalidAddress: boolean };

export interface EmailTransport {
  readonly name: string;
  send(email: OutgoingEmail): Promise<SendOutcome>;
}

/** The provider's daily allowance, less what is kept for Supabase Auth's own emails. */
export type SendLimits = {
  /** EMAIL_DAILY_LIMIT: messages the provider accepts in any 24 hours. */
  daily: number;
  /** EMAIL_AUTH_RESERVE: kept free for sign-in, confirmation and recovery emails. */
  authReserve: number;
  /** What the Email Centre, certificates and notices may use together: daily − authReserve. */
  budget: number;
};

export type EmailProvider = "test" | "resend";

export type EmailConfiguration =
  | {
      sending: true;
      transport: EmailTransport;
      from: string;
      unsubscribeSecret: string;
      provider?: EmailProvider | null;
      /** Null or absent: no counting (the test adapter without EMAIL_DAILY_LIMIT). */
      limits?: SendLimits | null;
      /** Null or absent: every recipient. Otherwise only these addresses and @domains. */
      allowedRecipients?: string[] | null;
    }
  | {
      sending: false;
      /** Why sending is off, in words the page shows. */
      reason: string;
      missing: string[];
      provider?: EmailProvider | null;
    };

type Env = Record<string, string | undefined>;

/** Any production-like Vercel runtime (production and preview): the test adapter is refused. */
const isProduction = (env: Env) =>
  env.VERCEL_ENV === "production" ||
  (env.NODE_ENV === "production" && Boolean(env.VERCEL));

/** Only the production deployment may email real members without an allowlist. */
const isLiveProduction = (env: Env) => env.VERCEL_ENV === "production";

const ADDRESS = /^[^\s<>@,;"]+@[^\s<>@,;"]+\.[^\s<>@,;"]+$/;
const DOMAIN = /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** `Name <address>` or a bare address, one line, no control characters. */
export function validSender(from: string): boolean {
  if (from.length > 320 || /[\r\n\t]/.test(from)) return false;
  const named = /^([^<>]{1,100}) <([^<>]+)>$/.exec(from);
  return ADDRESS.test(named ? named[2] : from);
}

/** EMAIL_ALLOWED_RECIPIENTS: comma-separated addresses and @domains; null when invalid. */
export function parseAllowedRecipients(raw: string): string[] | null {
  const entries = raw
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (!entries.length || entries.length > 50) return null;
  return entries.every((x) => ADDRESS.test(x) || DOMAIN.test(x))
    ? entries
    : null;
}

export function recipientAllowed(
  allowed: string[] | null | undefined,
  to: string
): boolean {
  if (!allowed) return true;
  const address = to.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  return allowed.some((entry) =>
    entry.startsWith("@") ? address.slice(at) === entry : address === entry
  );
}

const wholeNumber = (raw: string | undefined) =>
  raw !== undefined && /^\d{1,6}$/.test(raw.trim()) ? Number(raw.trim()) : null;

/**
 * The provider's limits. Resend's free plan accepts 100 messages a day, shared with Supabase
 * Auth's SMTP; by default 30 of them stay free for Auth, so the dashboard senders use 70.
 */
function sendLimits(
  env: Env,
  provider: EmailProvider
): { limits: SendLimits | null } | { problem: string } {
  const rawDaily = env.EMAIL_DAILY_LIMIT?.trim();
  const rawReserve = env.EMAIL_AUTH_RESERVE?.trim();
  if (!rawDaily && provider === "test") return { limits: null };
  const daily = rawDaily ? wholeNumber(rawDaily) : 100;
  if (daily === null || daily < 1 || daily > 100_000)
    return { problem: "EMAIL_DAILY_LIMIT" };
  const authReserve = rawReserve
    ? wholeNumber(rawReserve)
    : Math.min(30, Math.floor(daily * 0.3));
  if (authReserve === null || authReserve >= daily)
    return { problem: "EMAIL_AUTH_RESERVE" };
  return { limits: { daily, authReserve, budget: daily - authReserve } };
}

/**
 * A recording adapter for tests and local review. It never contacts a provider. Addresses whose
 * local part is `fail-temporary` or `fail-permanent` (and `invalid`) simulate provider answers, so
 * retries and failure reporting can be tested. With EMAIL_TEST_OUTBOX set, each accepted message
 * is appended to that file as one JSON line.
 */
export class TestTransport implements EmailTransport {
  readonly name = "test";
  readonly sent: OutgoingEmail[] = [];
  constructor(private readonly outbox?: string) {}
  async send(email: OutgoingEmail): Promise<SendOutcome> {
    const local = email.to.split("@")[0];
    if (local.startsWith("fail-temporary"))
      return { kind: "temporary", reason: "Simulated temporary failure" };
    if (local.startsWith("fail-permanent") || local.startsWith("invalid"))
      return {
        kind: "permanent",
        reason: "Simulated rejected address",
        invalidAddress: true,
      };
    this.sent.push(email);
    if (this.outbox)
      await appendFile(
        this.outbox,
        `${JSON.stringify({ ...email, sentAt: new Date().toISOString() })}\n`
      );
    return {
      kind: "accepted",
      providerMessageId: `test-${email.idempotencyKey}`,
    };
  }
}

let testTransport: TestTransport | null = null;
let resendTransport: { key: string; transport: ResendTransport } | null = null;

/** The configured transport, or why sending is disabled. Reads server configuration only. */
export function emailConfiguration(env: Env = process.env): EmailConfiguration {
  const missing: string[] = [];
  const name = env.EMAIL_TRANSPORT?.trim() || "";
  const from = env.EMAIL_FROM?.trim() || "";
  const secret = env.EMAIL_UNSUBSCRIBE_SECRET?.trim() || "";
  if (!name) missing.push("EMAIL_TRANSPORT");
  if (!from || !validSender(from)) missing.push("EMAIL_FROM");
  if (secret.length < 32) missing.push("EMAIL_UNSUBSCRIBE_SECRET");
  if (name && name !== "test" && name !== "resend")
    return {
      sending: false,
      reason: `No adapter exists for the email provider "${name}". Supported: resend (and test outside production).`,
      missing: ["EMAIL_TRANSPORT"],
      provider: null,
    };
  const provider = (name || null) as EmailProvider | null;
  if (name === "test" && isProduction(env))
    return {
      sending: false,
      reason: "The test adapter is refused in production.",
      missing: ["EMAIL_TRANSPORT"],
      provider,
    };
  const apiKey = env.RESEND_API_KEY?.trim() || "";
  if (name === "resend" && !/^re_[A-Za-z0-9_]{8,200}$/.test(apiKey))
    missing.push("RESEND_API_KEY");
  let limits: SendLimits | null = null;
  if (provider) {
    const resolved = sendLimits(env, provider);
    if ("problem" in resolved) missing.push(resolved.problem);
    else limits = resolved.limits;
  }
  // Outside production a real provider emails only controlled test addresses, so a staging member
  // list never receives a campaign. In production the list is optional (a cautious rollout).
  const rawAllowed = env.EMAIL_ALLOWED_RECIPIENTS?.trim() || "";
  const allowedRecipients = rawAllowed
    ? parseAllowedRecipients(rawAllowed)
    : null;
  if (rawAllowed && !allowedRecipients)
    missing.push("EMAIL_ALLOWED_RECIPIENTS");
  if (name === "resend" && !rawAllowed && !isLiveProduction(env))
    return {
      sending: false,
      reason:
        "Outside production, real sending needs EMAIL_ALLOWED_RECIPIENTS: the controlled test addresses (or @domains) that may receive email here. Member lists are never emailed from staging.",
      missing: [...missing, "EMAIL_ALLOWED_RECIPIENTS"],
      provider,
    };
  if (missing.length)
    return {
      sending: false,
      reason:
        name === "resend"
          ? "Resend is selected, but its configuration is incomplete or invalid. Drafts, audiences and previews work; sending stays off."
          : "Sending is not configured yet: the sender address and email provider are still to be chosen. Drafts, audiences and previews work; sending stays off.",
      missing,
      provider,
    };
  if (name === "resend") {
    if (!resendTransport || resendTransport.key !== apiKey)
      resendTransport = { key: apiKey, transport: new ResendTransport(apiKey) };
    return {
      sending: true,
      transport: resendTransport.transport,
      from,
      unsubscribeSecret: secret,
      provider: "resend",
      limits,
      allowedRecipients,
    };
  }
  testTransport ??= new TestTransport(
    env.EMAIL_TEST_OUTBOX?.trim() || undefined
  );
  return {
    sending: true,
    transport: testTransport,
    from,
    unsubscribeSecret: secret,
    provider: "test",
    limits,
    allowedRecipients,
  };
}
