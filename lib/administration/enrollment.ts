import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { withRecoveryGuard } from "@/lib/auth/recovery";

/**
 * Committee and team enrollment (ADRs 0036 and 0038, migrations 0045 and 0048): whether each
 * committee and team is open for registration, the Arabic name and descriptions shown on the
 * registration page, and the registrants who join the roster when their membership starts (no
 * approval since ADR 0038). Every routine decides the permission in PostgreSQL: committees.manage
 * for a committee's settings, teams.manage (for the committee) for a team's setting, and the
 * committee page's view permissions for reading.
 */

type Result = { code: string; field?: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await withRecoveryGuard(() => db.execute<{ result: T }>(query));
  if (!Array.isArray(rows)) return rows as T;
  if (!rows.length) throw new Error("Enrollment operation unavailable");
  return rows[0].result;
}

/** A registrant who chose this committee and joins its roster when their membership starts. */
export type WaitingRegistrant = {
  applicationId: string;
  name: string;
  email: string;
  teamId: string | null;
  team: string | null;
  submittedAt: string;
  /** The Society membership: pending_review (under review) or approved (email to confirm). */
  applicationStatus: "pending_review" | "approved";
};

export type CommitteeEnrollment = {
  settings: {
    open: boolean;
    nameAr: string | null;
    description: string | null;
    descriptionAr: string | null;
  };
  teams: {
    id: string;
    name: string;
    nameAr: string | null;
    status: "active" | "inactive";
    open: boolean;
  }[];
  /** ADR 0038 (0048): registrants joining when their membership starts. */
  waiting?: WaitingRegistrant[];
  /** The team of each roster member who joined through one. */
  rosterTeams: Record<string, { id: string; name: string }>;
};

export const committeeEnrollment = (actor: string, committee: string) =>
  call<Result & Partial<CommitteeEnrollment>>(
    sql`SELECT private.admin_committee_enrollment(${actor}::uuid, ${committee}::uuid) AS result`
  );

export const setRegistrationOpen = (
  actor: string,
  kind: "committee" | "team",
  id: string,
  open: boolean
) =>
  call(
    sql`SELECT private.admin_set_registration_open(${actor}::uuid, ${kind}::text, ${id}::uuid, ${open}::boolean) AS result`
  );

export const ENROLLMENT_MESSAGES: Record<string, string> = {
  FORBIDDEN: "You don't have the permission this needs.",
  NOT_FOUND: "This committee or team no longer exists.",
  VALIDATION_ERROR: "Check the details and try again.",
  COMMITTEE_ARCHIVED: "The committee is archived.",
  SERVER_ERROR: "Something went wrong. Try again.",
};
