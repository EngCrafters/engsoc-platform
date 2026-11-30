import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * The signed-in member's own committee and team (ADR 0038, migration 0048). The routines take the
 * identity Supabase Auth verified for this request and act only on that member's roster places;
 * each re-checks the choice (live, open, active, the team the committee's), refuses while the
 * member leads there, and audits the change. Leadership and dashboard access never change here.
 */
type Result = { code: string; field?: string } & Record<string, unknown>;

async function call(query: ReturnType<typeof sql>): Promise<Result> {
  const rows = await db.execute<{ result: Result }>(query);
  if (!rows.length) throw new Error("Member committee operation unavailable");
  return rows[0].result;
}

/** The member's roster places and the committees (with teams) they may choose. */
export const ownCommittees = (actor: string) =>
  call(sql`SELECT private.get_own_committees(${actor}::uuid) AS result`);

/**
 * One change to one roster place: `from` null joins (only with no place yet); `committee` equal
 * to `from` changes the team (null leaves it); another committee moves; `committee` null leaves.
 */
export const setOwnCommittee = (
  actor: string,
  change: { from: string | null; committee: string | null; team: string | null }
) =>
  call(
    sql`SELECT private.set_own_committee(${actor}::uuid, ${change.from}::uuid, ${change.committee}::uuid, ${change.team}::uuid) AS result`
  );
