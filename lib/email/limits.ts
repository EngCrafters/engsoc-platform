import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { logServerError } from "@/lib/api/log";
import {
  recipientAllowed,
  type EmailConfiguration,
  type OutgoingEmail,
  type SendOutcome,
} from "./transport";

/**
 * The shared send path (ADR 0040). Every sender (campaigns, tests, certificate emails, event
 * notices) opens a window before claiming work: with limits configured, the database grants at
 * most the remaining daily budget, so messages over it stay queued (never claimed, never retried,
 * never marked failed) until capacity frees. Each send then becomes an accepted provider message
 * in the ledger or frees its slot. A provider pause (quota used up, configuration refused) stops
 * every sender until it ends.
 */

export type SendSource = "campaign" | "certificate" | "notice" | "test";

/** Why a window is smaller than asked, for the dashboard. */
export type SendLimitNote = {
  reason: "daily_limit" | "paused";
  until: string | null;
  detail: string | null;
};

type Result = { code: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Email routine unavailable");
  return rows[0].result;
}

export const reserveSends = (count: number, budget: number) =>
  call<
    Result & {
      slots?: string[];
      nextSlotAt?: string | null;
      pausedUntil?: string | null;
      pauseReason?: string | null;
    }
  >(
    sql`SELECT private.email_reserve_sends(${count}::integer, ${budget}::integer) AS result`
  );

export const settleSend = (
  slot: string,
  source: SendSource,
  sourceId: string | null,
  email: string,
  providerId: string | null
) =>
  call(
    sql`SELECT private.email_settle_send(${slot}::uuid, ${source}::text, ${sourceId}::uuid, ${email}::text, ${providerId}::text) AS result`
  );

export const releaseSends = (slots: string[]) =>
  call(
    sql`SELECT private.email_release_sends(${JSON.stringify(slots)}::text::jsonb) AS result`
  );

export const pauseSending = (until: Date, reason: string) =>
  call(
    sql`SELECT private.email_pause_sending(${until.toISOString()}::timestamptz, ${reason}::text) AS result`
  );

export const recordProviderEvent = (
  providerId: string,
  event: "delivered" | "bounced" | "complained",
  detail: string | null
) =>
  call(
    sql`SELECT private.email_record_provider_event(${providerId}::text, ${event}::text, ${detail}::text) AS result`
  );

export type ProviderStatus = {
  used24h: number;
  oldestExpiresAt: string | null;
  pausedUntil: string | null;
  pauseReason: string | null;
  last24h: Record<"accepted" | "delivered" | "bounced" | "complained", number>;
  last7d: Record<"accepted" | "delivered" | "bounced" | "complained", number>;
  queued: Record<"campaigns" | "certificates" | "notices", number>;
  failed: Record<"campaigns" | "certificates" | "notices", number>;
};

export const providerStatus = (actor: string) =>
  call<Result & Partial<ProviderStatus>>(
    sql`SELECT private.email_provider_status(${actor}::uuid) AS result`
  );

const NOT_ALLOWED =
  "Not sent: only the controlled test recipients in EMAIL_ALLOWED_RECIPIENTS receive email here.";

/** One batch's share of the budget. Close it when the batch ends (in `finally`). */
export class SendWindow {
  halted = false;
  private used = 0;

  private constructor(
    readonly configuration: Extract<EmailConfiguration, { sending: true }>,
    readonly size: number,
    private readonly slots: string[] | null,
    readonly limited: SendLimitNote | null
  ) {}

  /** Asks for `wanted` sends. Sending off: an empty window. No limits: as many as asked. */
  static async open(
    config: EmailConfiguration,
    wanted: number
  ): Promise<SendWindow | null> {
    if (!config.sending || wanted < 1) return null;
    if (!config.limits) return new SendWindow(config, wanted, null, null);
    const reserved = await reserveSends(
      Math.min(wanted, 100),
      config.limits.budget
    );
    const slots = Array.isArray(reserved.slots) ? reserved.slots : [];
    const limited: SendLimitNote | null =
      reserved.code === "PAUSED"
        ? {
            reason: "paused",
            until: reserved.pausedUntil ?? null,
            detail: reserved.pauseReason ?? null,
          }
        : slots.length < wanted
          ? {
              reason: "daily_limit",
              until: reserved.nextSlotAt ?? null,
              detail: null,
            }
          : null;
    return new SendWindow(config, slots.length, slots, limited);
  }

  /**
   * Sends one message through the configured transport and records it in the ledger. Outside the
   * allowlist nothing is sent (a permanent refusal that never suppresses the address).
   */
  async send(
    email: Omit<OutgoingEmail, "from">,
    source: SendSource,
    sourceId: string | null
  ): Promise<SendOutcome> {
    if (!recipientAllowed(this.configuration.allowedRecipients, email.to))
      return { kind: "permanent", reason: NOT_ALLOWED, invalidAddress: false };
    if (this.halted) return { kind: "temporary", reason: "Sending is paused." };
    if (this.used >= this.size)
      return {
        kind: "temporary",
        reason: "The daily sending limit is reached.",
      };
    const slot = this.slots ? this.slots[this.used] : null;
    this.used += 1;
    let outcome: SendOutcome;
    try {
      outcome = await this.configuration.transport.send({
        ...email,
        from: this.configuration.from,
      });
    } catch (error) {
      if (slot) await this.settle(slot, source, sourceId, email.to, null);
      throw error;
    }
    if (slot)
      await this.settle(
        slot,
        source,
        sourceId,
        email.to,
        outcome.kind === "accepted" ? outcome.providerMessageId : null
      );
    if (outcome.kind === "temporary" && outcome.halt) {
      this.halted = true;
      await pauseSending(outcome.halt.until, outcome.halt.reason).catch(
        (error) => logServerError("email_pause_failed", error)
      );
    }
    return outcome;
  }

  /** The ledger never decides an outcome: an accepted message stays accepted if recording fails. */
  private async settle(
    slot: string,
    source: SendSource,
    sourceId: string | null,
    to: string,
    providerId: string | null
  ) {
    try {
      await settleSend(slot, source, sourceId, to, providerId);
    } catch (error) {
      logServerError("email_ledger_failed", error);
    }
  }

  /** Frees the slots this batch reserved but did not use. */
  async close() {
    if (!this.slots || this.used >= this.slots.length) return;
    await releaseSends(this.slots.slice(this.used)).catch((error) =>
      logServerError("email_release_failed", error)
    );
  }
}
