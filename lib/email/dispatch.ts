import "server-only";

import { after } from "next/server";
import { logServerError } from "@/lib/api/log";
import { SendWindow, type SendLimitNote } from "./limits";
import { renderCampaignEmail } from "./render";
import { claimDeliveries, completeDelivery } from "./server";
import { emailConfiguration, type EmailConfiguration } from "./transport";
import { unsubscribeToken, unsubscribeUrl } from "./unsubscribe";

/** The provider's idempotency key: the delivery, and its retry round once an organizer retried it. */
export const deliveryKey = (delivery: { id: string; round?: number }) =>
  delivery.round ? `${delivery.id}:r${delivery.round}` : delivery.id;

/** One bounded batch: at most this many messages, inside one request. */
export const BATCH_SIZE = 25;
/** A claimed delivery is retried if no outcome is recorded within this many seconds. */
export const LEASE_SECONDS = 120;
/** Stop claiming new work after this long, so a batch always finishes inside its request. */
const TIME_BUDGET_MS = 20_000;

export type BatchResult = {
  enabled: boolean;
  claimed: number;
  accepted: number;
  retrying: number;
  failed: number;
  /** Set when the daily limit or a provider pause held part of the batch back (ADR 0040). */
  limited?: SendLimitNote | null;
};

/**
 * Sends one bounded batch of due deliveries (ADR 0028). The database rechecks each campaign's
 * sender and each recipient before handing a delivery out; this function renders, sends through
 * the configured transport and records every outcome. It claims no more than the daily budget
 * allows (ADR 0040): the rest stay queued, unclaimed. It finishes before returning: nothing relies
 * on work continuing after the response. Safe to run concurrently (leases), and safe to repeat.
 */
export async function dispatchEmailBatch(
  options: {
    campaignId?: string | null;
    limit?: number;
    config?: EmailConfiguration;
  } = {}
): Promise<BatchResult> {
  const config = options.config ?? emailConfiguration();
  const result: BatchResult = {
    enabled: config.sending,
    claimed: 0,
    accepted: 0,
    retrying: 0,
    failed: 0,
  };
  if (!config.sending) return result;
  const started = Date.now();
  const capacity = await SendWindow.open(
    config,
    Math.min(options.limit ?? BATCH_SIZE, BATCH_SIZE)
  );
  if (capacity?.limited) result.limited = capacity.limited;
  if (!capacity || capacity.size === 0) return result;
  try {
    await sendClaimed(capacity, options.campaignId ?? null, started, result);
  } finally {
    await capacity.close();
  }
  return result;
}

async function sendClaimed(
  capacity: SendWindow,
  campaignId: string | null,
  started: number,
  result: BatchResult
) {
  const config = capacity.configuration;
  const claimed = await claimDeliveries(
    capacity.size,
    LEASE_SECONDS,
    campaignId
  );
  const deliveries =
    claimed.code === "SUCCESS" ? (claimed.deliveries ?? []) : [];
  result.claimed = deliveries.length;
  for (const delivery of deliveries) {
    // Out of time, or the provider paused: leave the rest leased; the lease expires and a later
    // batch takes them.
    if (Date.now() - started > TIME_BUDGET_MS || capacity.halted) break;
    // Event emails are service messages to people who registered (ADR 0042): no announcement
    // unsubscribe link. Campaigns keep theirs.
    const link = delivery.eventKind
      ? null
      : unsubscribeUrl(unsubscribeToken(delivery.id, config.unsubscribeSecret));
    try {
      // A designed campaign renders from its template version (ADR 0041); a plain one as before.
      const message = await renderCampaignEmail(delivery, link);
      if (!message) {
        await completeDelivery(
          delivery.id,
          "retry",
          null,
          "The email template could not be loaded.",
          false
        );
        result.retrying += 1;
        continue;
      }
      const outcome = await capacity.send(
        {
          to: delivery.email,
          subject: message.subject,
          html: message.html,
          text: message.text,
          headers: link
            ? {
                "List-Unsubscribe": `<${link}>`,
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
              }
            : {},
          idempotencyKey: deliveryKey(delivery),
        },
        "campaign",
        delivery.id
      );
      if (outcome.kind === "accepted") {
        await completeDelivery(
          delivery.id,
          "accepted",
          outcome.providerMessageId,
          null,
          false
        );
        result.accepted += 1;
      } else if (outcome.kind === "temporary") {
        await completeDelivery(
          delivery.id,
          "retry",
          null,
          outcome.reason,
          false
        );
        result.retrying += 1;
      } else {
        await completeDelivery(
          delivery.id,
          "failed",
          null,
          outcome.reason,
          outcome.invalidAddress
        );
        result.failed += 1;
      }
    } catch (error) {
      // An unexpected transport error is treated as temporary; the attempt count bounds retries.
      logServerError("email_delivery_failed", error);
      await completeDelivery(
        delivery.id,
        "retry",
        null,
        "The provider could not be reached.",
        false
      ).catch((completion) =>
        logServerError("email_delivery_outcome_failed", completion)
      );
      result.retrying += 1;
    }
  }
}

/**
 * Sends due email after the current response (event emails a registration or an organizer just
 * queued, ADR 0042). Never throws and never delays the response: whatever is not sent now waits
 * for the next dispatch (the email worker, or the next activity that schedules one).
 */
export function scheduleEmailDispatch(campaignId: string | null = null) {
  try {
    if (!emailConfiguration().sending) return;
    after(async () => {
      try {
        await dispatchEmailBatch({ campaignId });
      } catch (error) {
        logServerError("email_dispatch_after_failed", error);
      }
    });
  } catch (error) {
    logServerError("email_dispatch_unscheduled", error);
  }
}
