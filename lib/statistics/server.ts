import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { StatisticsConfig } from "./config";

/**
 * Public statistics (ADR 0039, migration 0049). Every routine decides in PostgreSQL:
 * statistics.view to read Statistics Management, statistics.manage to save, publish or discard;
 * the public view and visit counting need no actor.
 */
type Result = { code: string; field?: string } & Record<string, unknown>;

async function call(query: ReturnType<typeof sql>): Promise<Result> {
  const rows = await db.execute<{ result: Result }>(query);
  if (!rows.length) throw new Error("Statistics operation unavailable");
  return rows[0].result;
}

export const publicStatistics = () =>
  call(sql`SELECT private.public_statistics() AS result`);

export const adminStatistics = (actor: string) =>
  call(sql`SELECT private.admin_statistics(${actor}::uuid) AS result`);

export const saveStatisticsDraft = (
  actor: string,
  revision: number,
  draft: StatisticsConfig
) =>
  call(
    sql`SELECT private.admin_save_statistics_draft(${actor}::uuid, ${revision}::integer, ${JSON.stringify(draft)}::text::jsonb) AS result`
  );

export const publishStatistics = (actor: string, revision: number) =>
  call(
    sql`SELECT private.admin_publish_statistics(${actor}::uuid, ${revision}::integer) AS result`
  );

export const discardStatisticsDraft = (actor: string, revision: number) =>
  call(
    sql`SELECT private.admin_discard_statistics_draft(${actor}::uuid, ${revision}::integer) AS result`
  );

/** Counts a website visit once per visitor per day; only the day's count is kept. */
export const recordSiteVisit = (ip: string, agent: string | null) =>
  call(
    sql`SELECT private.record_site_visit(${ip}::inet, ${agent}::text) AS result`
  );
