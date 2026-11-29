import "server-only";

import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export type EventOptions = {
  coverImageKey: string | null;
  phoneRequired: boolean;
};
export type MemberProfile = {
  code: string;
  name: string;
  email: string;
  phone: string | null;
};
export type AttendanceMode = "registration_required" | "open";
export type SessionState = "closed" | "scheduled" | "live" | "paused";
export type MemberEvent = {
  code: string;
  profile: MemberProfile;
  registration: {
    status: "confirmed" | "waitlisted";
    attended: boolean;
    checkedInAt: string | null;
    walkIn: boolean;
  } | null;
  /** True only while the session is live (not scheduled, paused or closed). */
  checkinOpen: boolean;
  checkinState: SessionState;
  mode: AttendanceMode;
  opensAt: string | null;
  closesAt: string | null;
};
export type AttendanceRow = {
  id: string;
  name: string;
  email: string;
  status: string;
  attended: boolean;
  checkedInAt: string | null;
  registeredAt: string;
  method: "qr" | "manual" | "pass" | null;
  hasAccount: boolean;
  /** Admitted at the door under open attendance (ADR 0032), not registered beforehand. */
  walkIn: boolean;
};
export type AttendanceList = {
  code: string;
  rows: AttendanceRow[];
  total: number;
  /** Registered beforehand (confirmed, not walk-ins). */
  confirmed: number;
  /** Everyone present: registered attendees and walk-ins. */
  attended: number;
  registeredAttended: number;
  absent: number;
  walkIns: number;
  waitlisted: number;
  methods: { qr: number; pass: number; manual: number };
  lastCheckInAt: string | null;
};
export const ATTENDANCE_FILTERS = [
  "all",
  "registered",
  "attended",
  "absent",
  "walk_in",
  "waitlisted",
] as const;
export type AttendanceHistoryRow = {
  id: string;
  occurredAt: string;
  action: string;
  details: Record<string, unknown>;
  actor: string | null;
  selfService: boolean;
  participant: string | null;
};
export type AttendanceHistory = {
  code: string;
  rows: AttendanceHistoryRow[];
  total: number;
};
export type MemberPass = {
  code: string;
  name?: string;
  token?: string;
  refreshAt?: string;
  validMinutes?: number;
};
export type PassScan = {
  code: string;
  name?: string | null;
  checkedInAt?: string;
  alreadyAttended?: boolean;
  walkIn?: boolean;
};
/** The live code is derived in the database from the session secret and the current minute. */
export type CheckinSession = {
  code: string;
  state: SessionState;
  isOpen: boolean;
  mode: AttendanceMode;
  opensAt: string | null;
  closesAt: string | null;
  pausedAt: string | null;
  /** Only for registrations.manage while live. */
  checkinCode: string | null;
  refreshAt: string | null;
  codeMinutes: number;
  canManage: boolean;
};
export const SESSION_OPERATIONS = [
  "read",
  "open",
  "rotate",
  "pause",
  "resume",
  "close",
  "set_mode",
] as const;
export type SessionOperation = (typeof SESSION_OPERATIONS)[number];
export const MANUAL_CHECKIN_REASONS = [
  "qr_unavailable",
  "no_account",
  "organizer_verified",
] as const;
export const MANUAL_UNDO_REASONS = [
  "recorded_in_error",
  "not_present",
] as const;

async function result<T>(query: ReturnType<typeof sql>): Promise<T> {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Event operation unavailable");
  return rows[0].result;
}

export function adminEventOptions(actor: string, event: string) {
  return result<EventOptions | null>(
    sql`SELECT private.admin_event_options(${actor}::uuid,${event}::uuid) AS result`
  );
}

export async function publicEventOptions(ids: string[]) {
  if (!ids.length) return new Map<string, EventOptions>();
  const rows = await db.execute<{
    id: string;
    cover_image_key: string | null;
    phone_required: boolean;
  }>(
    sql`SELECT * FROM private.public_event_options(${`{${ids.join(",")}}`}::uuid[])`
  );
  return new Map(
    rows.map((row) => [
      row.id,
      { coverImageKey: row.cover_image_key, phoneRequired: row.phone_required },
    ])
  );
}

export function coverImageUrl(
  eventId: string,
  key: string | null
): string | null {
  // Relative to the v1 base; the website resolves it against its configured Core.
  return key ? `/v1/events/${eventId}/image?v=${key.split("/").at(-1)}` : null;
}

/** Creates or edits an event. `notices`: participants told of a new date (ADR 0035). */
export function saveEventDetails(values: (string | number | boolean | null)[]) {
  return result<{
    code: string;
    eventId?: string;
    revision?: number;
    notices?: number;
  }>(sql`SELECT private.save_event_details(
    ${values[0]}::uuid,${values[1]}::uuid,${values[2]}::uuid,${values[3]}::integer,
    ${values[4]}::text,${values[5]}::text,${values[6]}::timestamptz,${values[7]}::text,
    ${values[8]}::integer,${values[9]}::text,${values[10]}::boolean) AS result`);
}

export function memberProfile(actor: string) {
  return result<MemberProfile>(
    sql`SELECT private.get_member_profile(${actor}::uuid) AS result`
  );
}
export function updatePhone(actor: string, phone: string) {
  return result<MemberProfile>(
    sql`SELECT private.update_member_phone(${actor}::uuid,${phone}) AS result`
  );
}
export function memberEvent(actor: string, event: string) {
  return result<MemberEvent>(
    sql`SELECT private.get_member_event(${actor}::uuid,${event}::uuid) AS result`
  );
}
/** Limited per member in the database; the client address plays no part. */
export function registerMember(actor: string, event: string, intent: string) {
  return result<{ code: string }>(
    sql`SELECT private.register_event_member(${actor}::uuid,${event}::uuid,${intent},NULL::inet) AS result`
  );
}
export function confirmAttendance(
  actor: string,
  event: string,
  checkinCode: string
) {
  return result<{
    code: string;
    checkedInAt?: string;
    alreadyAttended?: boolean;
    walkIn?: boolean;
    opensAt?: string;
  }>(
    sql`SELECT private.confirm_member_attendance(${actor}::uuid,${event}::uuid,${checkinCode}) AS result`
  );
}
/**
 * Reads or changes an event's attendance session and settings (ADR 0032). The database checks the
 * permission (registrations.view to read, .manage to act), the event state and the window.
 */
export function manageAttendance(
  actor: string,
  event: string,
  operation: SessionOperation,
  options: {
    opensAt?: string | null;
    closesAt?: string | null;
    mode?: AttendanceMode | null;
  } = {}
) {
  // A fresh secret for open/rotate/resume; the database keeps a running session's secret on re-open.
  const secret = ["open", "rotate", "resume"].includes(operation)
    ? randomBytes(32).toString("hex")
    : null;
  return result<CheckinSession>(
    sql`SELECT private.manage_attendance_session(${actor}::uuid,${event}::uuid,${operation},${secret},${options.opensAt ?? null}::timestamptz,${options.closesAt ?? null}::timestamptz,${options.mode ?? null}) AS result`
  );
}
export function listAttendance(
  actor: string,
  event: string,
  filter = "all",
  search = "",
  offset = 0,
  limit = 51,
  exporting = false,
  format: "csv" | "xlsx" = "csv"
) {
  return result<AttendanceList>(
    sql`SELECT private.list_event_attendance(${actor}::uuid,${event}::uuid,${filter},${search},${offset}::integer,${limit}::integer,${exporting},${format}) AS result`
  );
}
export function attendanceHistory(
  actor: string,
  event: string,
  offset = 0,
  limit = 26
) {
  return result<AttendanceHistory>(
    sql`SELECT private.list_attendance_history(${actor}::uuid,${event}::uuid,${offset}::integer,${limit}::integer) AS result`
  );
}
/** The signed-in member's pass for this minute; derived in the database, never stored. */
export function issueMemberPass(actor: string) {
  return result<MemberPass>(
    sql`SELECT private.issue_member_pass(${actor}::uuid) AS result`
  );
}
/** An organizer scans a member's pass at the door (registrations.manage over the event). */
export function scanMemberPass(actor: string, event: string, token: string) {
  return result<PassScan>(
    sql`SELECT private.scan_member_pass(${actor}::uuid,${event}::uuid,${token}) AS result`
  );
}
export function recordManualAttendance(
  actor: string,
  event: string,
  registration: string,
  attended: boolean,
  reason: string
) {
  return result<{
    code: string;
    attended?: boolean;
    checkedInAt?: string | null;
    unchanged?: boolean;
  }>(
    sql`SELECT private.record_manual_attendance(${actor}::uuid,${event}::uuid,${registration}::uuid,${attended},${reason}) AS result`
  );
}
