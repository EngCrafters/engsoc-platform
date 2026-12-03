import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { logServerError } from "@/lib/api/log";
import {
  BATCH_SIZE,
  dispatchEmailBatch,
  type BatchResult,
} from "@/lib/email/dispatch";
import { dispatchChangeNotices } from "@/lib/event-management/change-notices";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Leave time for the last batch to finish inside maxDuration. */
const RUN_BUDGET_MS = 35_000;

/**
 * Sends queued event date-change notices (ADR 0035), then Email Centre deliveries (ADR 0028) in
 * bounded batches while full batches keep coming, the daily budget allows (ADR 0040) and time is
 * left, for a scheduler such as Vercel Cron (which sends `Authorization: Bearer <CRON_SECRET>`)
 * or any other caller holding the secret. EMAIL_DISPATCH_SECRET and CRON_SECRET are both
 * accepted; with neither configured the route refuses everything. Each call finishes its batches
 * before answering.
 */
function authorized(request: Request) {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return [process.env.EMAIL_DISPATCH_SECRET, process.env.CRON_SECRET].some(
    (value) => {
      const secret = value?.trim();
      if (!secret || secret.length < 32) return false;
      const expected = Buffer.from(`Bearer ${secret}`);
      return (
        given.length === expected.length && timingSafeEqual(given, expected)
      );
    }
  );
}

async function run(request: Request) {
  if (!authorized(request))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const started = Date.now();
    const eventNotices = await dispatchChangeNotices();
    const total: BatchResult & { batches: number } = {
      ...(await dispatchEmailBatch()),
      batches: 1,
    };
    let last = total.claimed;
    while (
      total.enabled &&
      last === BATCH_SIZE &&
      !total.limited &&
      Date.now() - started < RUN_BUDGET_MS
    ) {
      const next = await dispatchEmailBatch();
      total.batches += 1;
      total.claimed += next.claimed;
      total.accepted += next.accepted;
      total.retrying += next.retrying;
      total.failed += next.failed;
      total.limited = next.limited ?? null;
      last = next.claimed;
    }
    return NextResponse.json(
      { ...total, eventNotices },
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    logServerError("email_dispatch_failed", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}

export const GET = run;
export const POST = run;
