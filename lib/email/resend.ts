import "server-only";

import type { EmailTransport, OutgoingEmail, SendOutcome } from "./transport";

/**
 * Resend's HTTP API with the platform's native fetch (ADR 0040): no SDK. One message per request,
 * the delivery's idempotency key as Resend's `Idempotency-Key` (a repeat within Resend's window
 * returns the first message instead of sending again), a request timeout, and pacing below
 * Resend's per-second rate limit. Answers map to the shared outcomes:
 *
 * - accepted: Resend returned the message id. Acceptance is not delivery (the webhook says that).
 * - temporary: rate limited, timed out, unreachable or a server error; retried by the senders.
 *   Quotas and configuration problems (a missing, invalid or restricted key, an unverified domain
 *   or sender) also halt every sender until a set time, so queued messages wait unspent.
 * - permanent: Resend refused this message (for example an invalid recipient address).
 *
 * The API key is sent only in the Authorization header and never appears in an outcome.
 */

const ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;
/** Resend's default limit is two requests a second; stay a little below it. */
const MIN_INTERVAL_MS = 550;
const HOUR = 60 * 60 * 1000;

type Options = {
  fetch?: typeof fetch;
  timeoutMs?: number;
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type ResendError = { name?: unknown; message?: unknown };

const clip = (value: unknown, max = 200) =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, max)
    : "";

/** Retry-After in seconds (or an HTTP date), as milliseconds; null when absent or unusable. */
function retryAfter(header: string | null, now: number): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export class ResendTransport implements EmailTransport {
  readonly name = "resend";
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Serializes requests in this process so they keep their spacing. */
  private queue: Promise<void> = Promise.resolve();
  private nextAt = 0;

  constructor(
    private readonly apiKey: string,
    options: Options = {}
  ) {
    this.fetcher = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  private pace(): Promise<void> {
    const turn = this.queue.then(async () => {
      const wait = this.nextAt - this.now();
      if (wait > 0) await this.sleep(wait);
      this.nextAt = this.now() + this.minIntervalMs;
    });
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  async send(email: OutgoingEmail): Promise<SendOutcome> {
    await this.pace();
    let response: Response;
    try {
      response = await this.fetcher(ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": email.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: email.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(Object.keys(email.headers).length
            ? { headers: email.headers }
            : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: "no-store",
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      return {
        kind: "temporary",
        reason: timedOut
          ? "Resend did not answer in time."
          : "Resend could not be reached.",
      };
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return this.outcome(response, body);
  }

  private outcome(response: Response, body: unknown): SendOutcome {
    const now = this.now();
    if (response.ok) {
      const id = (body as { id?: unknown } | null)?.id;
      return typeof id === "string" && id.length > 0 && id.length <= 200
        ? { kind: "accepted", providerMessageId: id }
        : {
            kind: "temporary",
            reason: "Resend answered without a message id.",
          };
    }
    const error = (body ?? {}) as ResendError;
    const name = clip(error.name, 60);
    // Never repeat the key, even if an answer quotes it.
    const detail =
      clip(error.message).split(this.apiKey).join("[key]") ||
      `HTTP ${response.status}`;
    const reason = `Resend: ${detail}`;
    const after = retryAfter(response.headers.get("retry-after"), now);

    if (response.status === 429) {
      if (name === "daily_quota_exceeded" || name === "monthly_quota_exceeded")
        return {
          kind: "temporary",
          reason,
          halt: {
            until: new Date(
              now +
                (after ?? (name === "monthly_quota_exceeded" ? 24 : 1) * HOUR)
            ),
            reason: `The provider's ${name === "daily_quota_exceeded" ? "daily" : "monthly"} quota is used up.`,
          },
        };
      return { kind: "temporary", reason };
    }
    // The key, the domain or the sender is wrong: nothing will be accepted until it is fixed, so
    // every sender pauses instead of failing its queue.
    if (
      response.status === 401 ||
      response.status === 403 ||
      name === "invalid_from_address"
    )
      return {
        kind: "temporary",
        reason,
        halt: {
          until: new Date(now + HOUR / 2),
          reason: `Resend refused the configuration: ${detail}`,
        },
      };
    if (response.status === 409 || response.status >= 500)
      return { kind: "temporary", reason };
    if (response.status === 422 || response.status === 400) {
      // Only an answer about the recipient suppresses the address; anything else fails this one
      // message and leaves the address usable.
      const aboutRecipient =
        /`to`|"to"|\bto field\b|invalid (recipient|email address)/i.test(
          detail
        );
      return {
        kind: "permanent",
        reason,
        invalidAddress: response.status === 422 && aboutRecipient,
      };
    }
    return { kind: "temporary", reason };
  }
}
