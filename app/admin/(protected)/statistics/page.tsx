import { AdminPageHeader } from "@/components/admin/page-header";
import { ErrorState } from "@/components/admin/error-state";
import { requireAnyPermission } from "@/lib/administration/access";
import { isSchemaMismatch, logServerError } from "@/lib/api/log";
import type { StatisticsAdmin } from "@/lib/statistics/config";
import { adminStatistics } from "@/lib/statistics/server";
import { StatisticsManager } from "./statistics-manager";

export const dynamic = "force-dynamic";

/**
 * Statistics Management — إدارة الإحصائيات (ADR 0039): every public statistic with its calculated,
 * historical and public value, how each is calculated, the annual record, what the home and About
 * pages show, and a preview before publishing. statistics.view reads; statistics.manage edits.
 */
export default async function StatisticsPage() {
  const actor = await requireAnyPermission(
    "statistics.view",
    "statistics.manage"
  );
  if (!actor)
    return (
      <ErrorState
        title="Statistics Management needs a statistics permission"
        description="View public statistics and Manage public statistics are assigned under Administration → Permissions."
      />
    );
  let data: StatisticsAdmin | null = null;
  let outdated = false;
  try {
    const result = await adminStatistics(actor.userId);
    if (result.code === "SUCCESS") data = result as unknown as StatisticsAdmin;
  } catch (error) {
    outdated = isSchemaMismatch(error);
    logServerError("statistics_admin_failed", error);
  }
  if (!data)
    return (
      <ErrorState
        title="Statistics Management is unavailable"
        description={
          outdated
            ? "It needs migration 0049. Ask the Technical Team to apply it."
            : "The statistics could not be loaded. Try again shortly."
        }
      />
    );
  return (
    <section aria-labelledby="statistics-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="statistics-title"
        title="Statistics Management — إدارة الإحصائيات"
        description="The figures the website shows on its home and About pages, and the annual record. Changes stay in a draft you can preview; publishing updates the website within about a minute."
      />
      <StatisticsManager initial={data} />
    </section>
  );
}
