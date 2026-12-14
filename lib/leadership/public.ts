import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";

// The public leadership tree (ADR 0034, migration 0043): the Society's current leaders, read from
// the appointments the dashboard manages. Names, positions and a photo version only.

export type PublicLeader = {
  memberId: string;
  name: string;
  position: string;
  /** The version of the leader's photo (served by /v1/leadership/{id}/photo), or null. */
  photo: string | null;
};
export type PublicLeadership = {
  code: "SUCCESS";
  positions: { id: string; label: { en: string; ar: string } }[];
  committees: {
    id: string;
    slug: string;
    /** The English name. */
    name: string;
    /** ADR 0054: the Arabic name from the database, null when the committee has none. */
    nameAr: string | null;
    board: boolean;
    leaders: PublicLeader[];
    teams: {
      id: string;
      name: { en: string; ar: string | null };
      leaders: PublicLeader[];
    }[];
  }[];
};

export async function publicLeadership(): Promise<PublicLeadership> {
  const rows = await db.execute<{ result: PublicLeadership }>(
    sql`SELECT private.public_leadership() AS result`
  );
  if (!rows.length) throw new Error("Leadership unavailable");
  return rows[0].result;
}

/** The photo key of a current leader, or null (not a leader, no photo, or the appointment ended). */
export async function leaderPhotoKey(memberId: string): Promise<string | null> {
  const rows = await db.execute<{ result: string | null }>(
    sql`SELECT private.public_leader_photo_key(${memberId}::uuid) AS result`
  );
  return rows[0]?.result ?? null;
}
