import "server-only";

import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { RegistrationMethod } from "@/lib/events/registration";
import type { AttendanceScope } from "./attendance";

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
  /** Only for attendance.configure while live. */
  checkinCode: string | null;
  refreshAt: string | null;
  codeMinutes: number;
  /** attendance.configure: the mode and the session. */
  canManage: boolean;
  /** attendance.scan, .record and .export (ADR 0047). */
  canScan: boolean;
  canRecord: boolean;
  canExport: boolean;
  /** Whether check-in can run now (the event is public, or the form takes attendance). */
  available: boolean;
  activity: {
    startsAt: string | null;
    endsAt: string | null;
    location: string | null;
    title: string | null;
  } | null;
  formId: string;
  eventId: string | null;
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

/** An event's English and Arabic title and description (ADR 0050); null where a language has none. */
export type EventContent = {
  titleEn: string | null;
  titleAr: string | null;
  descriptionEn: string | null;
  descriptionAr: string | null;
};

/**
 * The registration settings of a save (ADR 0053). A key left out keeps its current value; the two
 * dates belong to the event's form and need `forms.edit`, so they are sent only when changed.
 */
export type RegistrationSettings = {
  method?: RegistrationMethod;
  url?: string | null;
  email?: string | null;
  opensAt?: string | null;
  closesAt?: string | null;
  /** The organizer confirmed changing the method of an event people registered for. */
  acknowledged?: boolean;
};

/**
 * The dashboard's save (migrations 0061, 0062, 0064): actor, event (or null), committee (or null),
 * revision (or null), the content in both languages, start, location, capacity, cover key, phone
 * requirement, the optional end time (ADR 0051) and the registration settings (null keeps them).
 */
export function saveEvent(
  values: [
    actor: string,
    event: string | null,
    committee: string | null,
    revision: number | null,
    content: EventContent,
    date: string,
    location: string,
    capacity: number | null,
    cover: string | null,
    phoneRequired: boolean,
    endsAt: string | null,
    registration: RegistrationSettings | null,
  ]
) {
  const [actor, event, committee, revision, content, date, location] = values;
  const [, , , , , , , capacity, cover, phoneRequired, endsAt, registration] =
    values;
  return result<{
    code: string;
    eventId?: string;
    revision?: number;
    notices?: number;
    field?: string;
    reason?: string;
    confirmed?: number;
    registrationKeptClosed?: boolean;
    registrationMethodChanged?: boolean;
    /** With METHOD_CHANGE_UNCONFIRMED: the change to confirm, and who registered here. */
    from?: RegistrationMethod;
    to?: RegistrationMethod;
    registrations?: number;
    waitlisted?: number;
    pending?: number;
  }>(sql`SELECT private.save_event(
    ${actor}::uuid,${event}::uuid,${committee}::uuid,${revision}::integer,
    ${JSON.stringify(content)}::jsonb,${date}::timestamptz,${location}::text,
    ${capacity}::integer,${cover}::text,${phoneRequired}::boolean,${endsAt}::timestamptz,
    ${registration ? JSON.stringify(registration) : null}::text::jsonb) AS result`);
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
/** A member's attendance in a registration form without an event (ADR 0047). */
export type MemberFormAttendance = {
  code: string;
  profile?: MemberProfile;
  registration: {
    status: string;
    attended: boolean;
    checkedInAt: string | null;
    walkIn: boolean;
  } | null;
  checkinOpen: boolean;
  checkinState: SessionState;
  mode: AttendanceMode;
  opensAt: string | null;
  closesAt: string | null;
  formId: string;
  eventId: string | null;
  title: { en: string; ar: string };
  activity: {
    startsAt: string | null;
    endsAt: string | null;
    location: string | null;
  };
};
export function memberFormAttendance(actor: string, form: string) {
  return result<MemberFormAttendance>(
    sql`SELECT private.form_member_attendance(${actor}::uuid,${form}::uuid) AS result`
  );
}
export function confirmFormAttendance(
  actor: string,
  form: string,
  checkinCode: string
) {
  return result<{
    code: string;
    checkedInAt?: string;
    alreadyAttended?: boolean;
    walkIn?: boolean;
    opensAt?: string;
  }>(
    sql`SELECT private.form_confirm_attendance(${actor}::uuid,${form}::uuid,${checkinCode}) AS result`
  );
}

/** The routine for a scope: an event's (its 0041 contract, a wrapper since 0058) or a form's. */
const ROUTINES = {
  session: ["manage_attendance_session", "form_attendance_session"],
  list: ["list_event_attendance", "form_attendance_list"],
  history: ["list_attendance_history", "form_attendance_history"],
  scan: ["scan_member_pass", "form_scan_pass"],
  manual: ["record_manual_attendance", "form_manual_attendance"],
} as const;
const routine = (name: keyof typeof ROUTINES, scope: AttendanceScope) =>
  sql.raw(`private.${ROUTINES[name][scope.kind === "form" ? 1 : 0]}`);

/**
 * Reads or changes an event's or a form's attendance session and settings (ADRs 0032, 0047). The
 * database checks the permission (attendance.view to read, .configure to act), the state and the
 * window.
 */
export function manageAttendance(
  actor: string,
  scope: AttendanceScope,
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
    sql`SELECT ${routine("session", scope)}(${actor}::uuid,${scope.id}::uuid,${operation},${secret},${options.opensAt ?? null}::timestamptz,${options.closesAt ?? null}::timestamptz,${options.mode ?? null}) AS result`
  );
}
export function listAttendance(
  actor: string,
  scope: AttendanceScope,
  filter = "all",
  search = "",
  offset = 0,
  limit = 51,
  exporting = false,
  format: "csv" | "xlsx" = "csv"
) {
  return result<AttendanceList>(
    sql`SELECT ${routine("list", scope)}(${actor}::uuid,${scope.id}::uuid,${filter},${search},${offset}::integer,${limit}::integer,${exporting},${format}) AS result`
  );
}
export function attendanceHistory(
  actor: string,
  scope: AttendanceScope,
  offset = 0,
  limit = 26
) {
  return result<AttendanceHistory>(
    sql`SELECT ${routine("history", scope)}(${actor}::uuid,${scope.id}::uuid,${offset}::integer,${limit}::integer) AS result`
  );
}
/** The signed-in member's pass for this minute; derived in the database, never stored. */
export function issueMemberPass(actor: string) {
  return result<MemberPass>(
    sql`SELECT private.issue_member_pass(${actor}::uuid) AS result`
  );
}
/** An organizer scans a member's pass at the door (attendance.scan over the event or form). */
export function scanMemberPass(
  actor: string,
  scope: AttendanceScope,
  token: string
) {
  return result<PassScan>(
    sql`SELECT ${routine("scan", scope)}(${actor}::uuid,${scope.id}::uuid,${token}) AS result`
  );
}
export function recordManualAttendance(
  actor: string,
  scope: AttendanceScope,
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
    sql`SELECT ${routine("manual", scope)}(${actor}::uuid,${scope.id}::uuid,${registration}::uuid,${attended},${reason}) AS result`
  );
}
