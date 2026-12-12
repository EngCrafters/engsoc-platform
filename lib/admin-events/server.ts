import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { saveEvent } from "@/lib/event-management/server";
import type { RegistrationMethod } from "@/lib/events/registration";
import {
  type AdminEvent,
  type AdminEventCursor,
  type AdminEventFilter,
  type AdminEventRegistration,
  ADMIN_EVENT_PAGE_SIZE,
} from "./types";

export type { AdminEvent } from "./types";

type AdminEventRow = Omit<
  AdminEvent,
  | "eventDate"
  | "committeeId"
  | "committeeName"
  | "archivedAt"
  | "reviewRequired"
  | "flaggedBy"
  | "approvedBy"
  | "confirmedCount"
  | "waitlistedCount"
  | "registration"
  | "registrationMethod"
> & {
  event_date: string;
  committee_id: string;
  committee_name: string;
  archived_at: string | null;
  review_required: boolean;
  flagged_by: string | null;
  approved_by: string | null;
  confirmed_count: number;
  waitlisted_count: number;
  registration_method?: RegistrationMethod;
  options?: {
    coverImageKey: string | null;
    phoneRequired: boolean;
    titleEn?: string | null;
    titleAr?: string | null;
    descriptionEn?: string | null;
    descriptionAr?: string | null;
    endsAt?: string | null;
    attendedCount?: number;
    certificateCount?: number;
    formId?: string | null;
    registration?: AdminEventRegistration | null;
  };
};

function map(row: AdminEventRow): AdminEvent {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    eventDate: row.event_date,
    location: row.location,
    committeeId: row.committee_id,
    committeeName: row.committee_name,
    status: row.status,
    capacity: row.capacity,
    revision: row.revision,
    archivedAt: row.archived_at,
    reviewRequired: row.review_required,
    flaggedBy: row.flagged_by,
    approvedBy: row.approved_by,
    confirmedCount: row.confirmed_count,
    waitlistedCount: row.waitlisted_count,
    coverImageKey: row.options?.coverImageKey ?? null,
    phoneRequired: row.options?.phoneRequired ?? false,
    registrationMethod:
      row.registration_method ??
      row.options?.registration?.method ??
      "internal",
    ...(row.options
      ? {
          titleEn: row.options.titleEn ?? null,
          titleAr: row.options.titleAr ?? null,
          descriptionEn: row.options.descriptionEn ?? null,
          descriptionAr: row.options.descriptionAr ?? null,
          endsAt: row.options.endsAt ?? null,
          attendedCount: row.options.attendedCount ?? 0,
          certificateCount: row.options.certificateCount ?? 0,
          formId: row.options.formId ?? null,
          registration: row.options.registration ?? null,
        }
      : {}),
  };
}

export type { AdminEventCursor } from "./types";

export type AdminEventList = {
  events: AdminEvent[];
  nextCursor: AdminEventCursor | null;
};

export type AdminEventCounts = {
  total: number;
  draft: number;
  review: number;
  approved: number;
  published: number;
  full: number;
  past: number;
  archived: number;
};

export async function countAdminEvents(
  actorId: string,
  committeeId: string | null
): Promise<AdminEventCounts> {
  const rows = await db.execute<{
    total_count: number;
    draft_count: number;
    review_count: number;
    approved_count: number;
    published_count: number;
    full_count: number;
    past_count: number;
    archived_count: number;
  }>(
    sql`SELECT * FROM private.count_admin_events(${actorId}::uuid, ${committeeId}::uuid)`
  );
  const row = rows[0];
  if (!row) throw new Error("Admin event counts unavailable");
  return {
    total: row.total_count,
    draft: row.draft_count,
    review: row.review_count,
    approved: row.approved_count,
    published: row.published_count,
    full: row.full_count,
    past: row.past_count,
    archived: row.archived_count,
  };
}

export async function listAdminEvents(
  actorId: string,
  options: {
    committeeId: string | null;
    filter: AdminEventFilter;
    cursor: AdminEventCursor | null;
  }
): Promise<AdminEventList> {
  const rows = await db.execute<AdminEventRow>(
    sql`SELECT * FROM private.list_admin_events(
      ${actorId}::uuid,
      ${options.committeeId}::uuid,
      ${options.filter}::text,
      ${options.cursor?.eventDate ?? null}::timestamptz,
      ${options.cursor?.id ?? null}::uuid,
      ${ADMIN_EVENT_PAGE_SIZE + 1}::integer
    )`
  );
  const hasNextPage = rows.length > ADMIN_EVENT_PAGE_SIZE;
  const events = rows.slice(0, ADMIN_EVENT_PAGE_SIZE).map(map);
  const finalEvent = events.at(-1);
  return {
    events,
    nextCursor:
      hasNextPage && finalEvent
        ? { eventDate: finalEvent.eventDate, id: finalEvent.id }
        : null,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads one event through the same fixed routine path and grant check as the
 * list, so an event the list shows a manager can always be opened by them. A
 * malformed id, a missing event and an out-of-scope event all return null (the
 * page renders 404); a malformed id never reaches the database.
 */
export async function getAdminEvent(
  actorId: string,
  eventId: string
): Promise<AdminEvent | null> {
  if (!UUID_PATTERN.test(eventId)) return null;
  const rows = await db.execute<AdminEventRow>(
    sql`SELECT e.*, private.admin_event_options(${actorId}::uuid, ${eventId}::uuid) AS options FROM private.get_admin_event(${actorId}::uuid, ${eventId}::uuid) e`
  );
  const row = rows[0];
  return row ? map(row) : null;
}

/**
 * Creates or edits an event through the dashboard's routine (`save_event`, ADR 0050, 0051, 0053).
 * Create values are [actor, committee, content, start, location, capacity, cover, phone, end,
 * registration]; edit values are [actor, event, revision, content, start, location, capacity, cover,
 * phone, end, registration].
 */
export async function writeAdminEvent(
  routine: "create_event" | "edit_event",
  values: readonly unknown[]
) {
  type Values = Parameters<typeof saveEvent>[0];
  const v = values as Values[number][];
  return saveEvent(
    (routine === "edit_event"
      ? [
          v[0],
          v[1],
          null,
          v[2],
          v[3],
          v[4],
          v[5],
          v[6],
          v[7],
          v[8],
          v[9] ?? null,
          v[10] ?? null,
        ]
      : [
          v[0],
          null,
          v[1],
          null,
          v[2],
          v[3],
          v[4],
          v[5],
          v[6],
          v[7],
          v[8] ?? null,
          v[9] ?? null,
        ]) as Values
  );
}

export type LifecycleOperation =
  | "flag_review"
  | "unflag_review"
  | "approve_event"
  | "reject_review"
  | "publish_event"
  | "hold_event_full"
  | "reopen_event"
  | "archive_event"
  | "restore_event";

export async function writeLifecycleEvent(
  operation: LifecycleOperation,
  actorId: string,
  eventId: string,
  revision: number,
  note: string | null = null
) {
  const result =
    operation === "flag_review" || operation === "unflag_review"
      ? await db.execute<{ result: { code: string; revision?: number } }>(
          sql`SELECT private.flag_review(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer, ${operation === "flag_review"}) AS result`
        )
      : operation === "approve_event"
        ? await db.execute<{ result: { code: string; revision?: number } }>(
            sql`SELECT private.approve_event(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer) AS result`
          )
        : operation === "reject_review"
          ? await db.execute<{ result: { code: string; revision?: number } }>(
              sql`SELECT private.reject_review(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer, ${note}::text) AS result`
            )
          : operation === "publish_event" || operation === "reopen_event"
            ? await db.execute<{ result: { code: string; revision?: number } }>(
                sql`SELECT private.publish_event(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer) AS result`
              )
            : operation === "hold_event_full"
              ? await db.execute<{
                  result: { code: string; revision?: number };
                }>(
                  sql`SELECT private.hold_event_full(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer) AS result`
                )
              : operation === "archive_event"
                ? await db.execute<{
                    result: { code: string; revision?: number };
                  }>(
                    sql`SELECT private.archive_event(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer) AS result`
                  )
                : await db.execute<{
                    result: { code: string; revision?: number };
                  }>(
                    sql`SELECT private.restore_event(${actorId}::uuid, ${eventId}::uuid, ${revision}::integer) AS result`
                  );
  return result[0]?.result ?? { code: "SERVER_ERROR" };
}
