import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { withRecoveryGuard } from "@/lib/auth/recovery";

/**
 * Committee and team enrollment (ADR 0036, migration 0045): whether each committee and team is
 * open for registration, the Arabic name and descriptions shown on the registration page, and the
 * join requests registrants made. Every routine decides the permission in PostgreSQL:
 * committees.manage for a committee's settings and decisions, teams.manage (for the committee) for
 * a team's setting, and the committee page's view permissions for reading.
 */

type Result = { code: string; field?: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await withRecoveryGuard(() => db.execute<{ result: T }>(query));
  if (!Array.isArray(rows)) return rows as T;
  if (!rows.length) throw new Error("Enrollment operation unavailable");
  return rows[0].result;
}

export type JoinRequestStatus =
  "pending" | "approved" | "declined" | "cancelled";

export type JoinRequest = {
  requestId: string;
  revision: number;
  applicationId: string;
  committeeId: string;
  teamId: string | null;
  team: { en: string; ar: string | null } | null;
  status: JoinRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedByEmail: string | null;
  note: string | null;
  name: string;
  email: string;
  /** The Society membership: pending_review, approved or rejected. */
  applicationStatus: "pending_review" | "approved" | "rejected";
  /** Set once the applicant is a member; approval needs it. */
  memberId: string | null;
  onRoster: boolean;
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
  requests: JoinRequest[];
  pending: number;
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

export const decideJoinRequest = (
  actor: string,
  request: string,
  revision: number,
  decision: "approve" | "decline",
  note: string | null
) =>
  call<Result & { addedToRoster?: boolean }>(
    sql`SELECT private.decide_committee_join_request(${actor}::uuid, ${request}::uuid, ${revision}::integer, ${decision}::text, ${note}::text) AS result`
  );

export const ENROLLMENT_MESSAGES: Record<string, string> = {
  FORBIDDEN: "You don't have the permission this needs.",
  NOT_FOUND: "This committee, team or request no longer exists.",
  VALIDATION_ERROR: "Check the details and try again.",
  STALE_REVISION:
    "Someone else decided this request meanwhile. The latest state is shown.",
  ALREADY_DECIDED: "This request has already been decided.",
  MEMBERSHIP_PENDING:
    "The applicant is not a member yet (their membership or email confirmation is still pending). Approve the request once they are.",
  APPLICATION_REJECTED:
    "The applicant's Society membership was not approved, so they cannot join the committee.",
  COMMITTEE_ARCHIVED: "The committee is archived.",
  TEAM_INACTIVE:
    "The team they chose is no longer active. Decline the request, or reactivate the team first.",
  SERVER_ERROR: "Something went wrong. Try again.",
};
