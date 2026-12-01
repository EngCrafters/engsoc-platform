"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/administration/access";
import { isSchemaMismatch, logServerError } from "@/lib/api/log";
import {
  problemLabel,
  type StatisticsAdmin,
  type StatisticsConfig,
} from "@/lib/statistics/config";
import {
  discardStatisticsDraft,
  publishStatistics,
  saveStatisticsDraft,
} from "@/lib/statistics/server";

// Statistics Management (ADR 0039). Each action checks statistics.manage, then its routine checks
// it again, validates the whole document and refuses a draft someone else saved meanwhile.

export type StatisticsActionResult =
  | { ok: true; data: StatisticsAdmin; message: string }
  | { ok: false; code: string; message: string };

const MESSAGES: Record<string, string> = {
  FORBIDDEN:
    "Statistics Management needs the Manage public statistics permission.",
  STALE_REVISION:
    "Someone else changed the draft meanwhile. Reload the page to see their version before saving again.",
  SCHEMA_OUTDATED:
    "Statistics Management needs migration 0049. Ask the Technical Team to apply it; trying again will not help until then.",
  SERVER_ERROR: "The change could not be saved. Try again.",
};
const fail = (code: string, field?: string): StatisticsActionResult => ({
  ok: false,
  code,
  message:
    code === "VALIDATION_ERROR"
      ? problemLabel(field)
      : (MESSAGES[code] ?? MESSAGES.SERVER_ERROR),
});

async function run(
  name: string,
  work: (
    actor: string
  ) => Promise<{ code: string; field?: string } & Record<string, unknown>>,
  message: string
): Promise<StatisticsActionResult> {
  const actor = await requirePermission("statistics.manage");
  if (!actor) return fail("FORBIDDEN");
  try {
    const result = await work(actor.userId);
    if (result.code !== "SUCCESS") return fail(result.code, result.field);
    revalidatePath("/admin/statistics");
    return { ok: true, data: result as unknown as StatisticsAdmin, message };
  } catch (error) {
    logServerError(name, error);
    return fail(isSchemaMismatch(error) ? "SCHEMA_OUTDATED" : "SERVER_ERROR");
  }
}

const revisionOk = (revision: unknown): revision is number =>
  Number.isSafeInteger(revision) && (revision as number) > 0;

export async function saveStatisticsDraftAction(
  revision: number,
  draft: StatisticsConfig
): Promise<StatisticsActionResult> {
  if (
    !revisionOk(revision) ||
    !draft ||
    typeof draft !== "object" ||
    Array.isArray(draft)
  )
    return fail("VALIDATION_ERROR");
  return run(
    "statistics_draft_failed",
    (actor) => saveStatisticsDraft(actor, revision, draft),
    "Draft saved. The preview shows it; the website changes when you publish."
  );
}

export async function publishStatisticsAction(
  revision: number
): Promise<StatisticsActionResult> {
  if (!revisionOk(revision)) return fail("VALIDATION_ERROR");
  return run(
    "statistics_publish_failed",
    (actor) => publishStatistics(actor, revision),
    "Published. The website shows the new figures within about a minute."
  );
}

export async function discardStatisticsDraftAction(
  revision: number
): Promise<StatisticsActionResult> {
  if (!revisionOk(revision)) return fail("VALIDATION_ERROR");
  return run(
    "statistics_discard_failed",
    (actor) => discardStatisticsDraft(actor, revision),
    "Draft discarded: it is back to what is published."
  );
}
