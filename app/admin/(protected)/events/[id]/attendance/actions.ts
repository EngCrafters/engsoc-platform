"use server";
import { scheduleCertificateWork } from "@/lib/certificates/process";
import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/admin-events/types";
import {
  ATTENDANCE_FILTERS,
  SESSION_OPERATIONS,
  attendanceHistory,
  listAttendance,
  manageAttendance,
  recordManualAttendance,
  scanMemberPass,
  MANUAL_CHECKIN_REASONS,
  MANUAL_UNDO_REASONS,
  type AttendanceMode,
  type SessionOperation,
} from "@/lib/event-management/server";
import {
  fromMuscatInput,
  normalizePassToken,
} from "@/lib/event-management/attendance";
import { checkinDisplay } from "@/lib/event-management/qr";
import { logServerError } from "@/lib/api/log";

// Every action re-reads the signed-in person; the database decides scope and permission
// (registrations.view to read, registrations.manage to act) for the event's committee.

export async function attendanceListAction(
  event: string,
  filter: string,
  search: string,
  offset = 0
) {
  const actor = await getManagerContext();
  if (
    actor.kind !== "manager" ||
    !isUuid(event) ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 100_000 ||
    !(ATTENDANCE_FILTERS as readonly string[]).includes(filter) ||
    typeof search !== "string" ||
    search.length > 200
  )
    return { code: "VALIDATION_ERROR" } as const;
  try {
    const [data, session] = await Promise.all([
      listAttendance(actor.userId, event, filter, search, offset),
      manageAttendance(actor.userId, event, "read"),
    ]);
    return {
      ...data,
      session:
        session.code === "SUCCESS"
          ? await checkinDisplay(event, session)
          : null,
    };
  } catch (error) {
    logServerError("attendance_list_failed", error);
    return { code: "SERVER_ERROR" } as const;
  }
}

/**
 * Session and settings. `open` starts now or at `opens` (Oman time, up to 30 days ahead) and ends
 * at `closes`, or 60 minutes after the start when no end is given; the window is at most 12 hours.
 */
export async function sessionAction(
  event: string,
  operation: string,
  input: { opens?: string; closes?: string; mode?: string } = {}
) {
  const actor = await getManagerContext();
  if (
    actor.kind !== "manager" ||
    !isUuid(event) ||
    !(SESSION_OPERATIONS as readonly string[]).includes(operation) ||
    !input ||
    typeof input !== "object"
  )
    return { code: "VALIDATION_ERROR" } as const;
  const op = operation as SessionOperation;
  let opensAt: string | null = null;
  let closesAt: string | null = null;
  let mode: AttendanceMode | null = null;
  if (op === "open") {
    if (input.opens) {
      opensAt =
        typeof input.opens === "string" ? fromMuscatInput(input.opens) : null;
      if (!opensAt)
        return { code: "VALIDATION_ERROR", field: "opens" } as const;
    }
    if (input.closes) {
      closesAt =
        typeof input.closes === "string" ? fromMuscatInput(input.closes) : null;
      if (!closesAt)
        return { code: "VALIDATION_ERROR", field: "closes" } as const;
    } else {
      const start = Math.max(Date.now(), opensAt ? Date.parse(opensAt) : 0);
      closesAt = new Date(start + 60 * 60_000).toISOString();
    }
  }
  if (op === "set_mode") {
    if (input.mode !== "open" && input.mode !== "registration_required")
      return { code: "VALIDATION_ERROR", field: "mode" } as const;
    mode = input.mode;
  }
  try {
    const session = await manageAttendance(actor.userId, event, op, {
      opensAt,
      closesAt,
      mode,
    });
    if (session.code !== "SUCCESS") return session;
    return await checkinDisplay(event, session);
  } catch (error) {
    logServerError("checkin_session_failed", error);
    return { code: "SERVER_ERROR" } as const;
  }
}

/** A member pass read by the camera or typed by a handheld scanner. */
export async function scanPassAction(event: string, raw: string) {
  const actor = await getManagerContext();
  if (actor.kind !== "manager" || !isUuid(event) || typeof raw !== "string")
    return { code: "VALIDATION_ERROR" } as const;
  const token = normalizePassToken(raw);
  if (!token) return { code: "INVALID_PASS" } as const;
  try {
    const result = await scanMemberPass(actor.userId, event, token);
    // ADR 0033: finish any automatic attendance certificate after answering.
    if (result.code === "SUCCESS" && !result.alreadyAttended)
      scheduleCertificateWork(5);
    return result;
  } catch (error) {
    logServerError("attendance_pass_scan_failed", error);
    return { code: "SERVER_ERROR" } as const;
  }
}

export async function historyAction(event: string, offset = 0) {
  const actor = await getManagerContext();
  if (
    actor.kind !== "manager" ||
    !isUuid(event) ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 100_000
  )
    return { code: "VALIDATION_ERROR" } as const;
  try {
    return await attendanceHistory(actor.userId, event, offset);
  } catch (error) {
    logServerError("attendance_history_failed", error);
    return { code: "SERVER_ERROR" } as const;
  }
}

/** Organizer-assisted attendance; the database enforces scope, eligibility and the audit. */
export async function manualAttendanceAction(
  event: string,
  registration: string,
  attended: boolean,
  reason: string
) {
  const actor = await getManagerContext();
  const reasons: readonly string[] = attended
    ? MANUAL_CHECKIN_REASONS
    : MANUAL_UNDO_REASONS;
  if (
    actor.kind !== "manager" ||
    !isUuid(event) ||
    !isUuid(registration) ||
    typeof attended !== "boolean" ||
    !reasons.includes(reason)
  )
    return { code: "VALIDATION_ERROR" } as const;
  try {
    const result = await recordManualAttendance(
      actor.userId,
      event,
      registration,
      attended,
      reason
    );
    if (result.code === "SUCCESS" && attended && !result.unchanged)
      scheduleCertificateWork(5);
    return result;
  } catch (error) {
    logServerError("manual_attendance_failed", error);
    return { code: "SERVER_ERROR" } as const;
  }
}
