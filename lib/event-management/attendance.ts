// Attendance rules shared by the dashboard's server actions and its client view (ADR 0032). Pure,
// so it is unit tested; the database remains the authority for every decision.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whose attendance: an event's (ADR 0032) or a registration form's without an event (ADR 0047).
 * The same engine serves both; an event's routines are wrappers over its form's.
 */
export type AttendanceScope = { kind: "event" | "form"; id: string };

/** A scope as a client sent it, checked; null when it is not one. */
export function attendanceScope(value: unknown): AttendanceScope | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return (v.kind === "event" || v.kind === "form") &&
    typeof v.id === "string" &&
    UUID.test(v.id)
    ? { kind: v.kind, id: v.id.toLowerCase() }
    : null;
}

/** The dashboard page of a scope's attendance. */
export const attendancePath = (scope: AttendanceScope) =>
  `/admin/${scope.kind === "form" ? "forms" : "events"}/${scope.id}/attendance`;

/** Oman has no daylight saving: dashboard times are entered and shown at UTC+04:00. */
export const MUSCAT_OFFSET = "+04:00";

/** A `datetime-local` value (YYYY-MM-DDTHH:mm) read as Oman time; null when it is not one. */
export function fromMuscatInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const at = new Date(`${value}:00${MUSCAT_OFFSET}`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The `datetime-local` value for an instant, in Oman time. */
export function toMuscatInput(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + 4 * 3600_000);
  return shifted.toISOString().slice(0, 16);
}

/**
 * A member pass as the database issues it: `ESSQU-P1.<member id>.<128-bit code>`. Handheld
 * scanners type it followed by Enter and sometimes surrounding spaces; anything else is refused
 * here before a round trip (the database checks the code itself).
 */
const PASS =
  /^ESSQU-P1\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}$/;
export function normalizePassToken(raw: string): string | null {
  const token = raw.trim();
  return token.length <= 200 && PASS.test(token) ? token : null;
}

export const METHOD_LABELS: Record<string, string> = {
  qr: "Event QR",
  pass: "Member pass",
  manual: "Manual",
};

export const STATE_LABELS: Record<string, string> = {
  closed: "Closed",
  scheduled: "Scheduled",
  live: "Live",
  paused: "Paused",
};

export const MODE_LABELS: Record<string, string> = {
  registration_required: "Registration required",
  open: "Open attendance",
};

const OPERATION_LABELS: Record<string, string> = {
  open: "Opened or rescheduled check-in",
  rotate: "Issued a new event code",
  pause: "Paused check-in",
  resume: "Resumed check-in",
  close: "Closed check-in",
};

const REASON_LABELS: Record<string, string> = {
  qr_unavailable: "couldn't scan the live code",
  no_account: "registered without a member account",
  organizer_verified: "verified in person",
  recorded_in_error: "recorded by mistake",
  not_present: "not actually present",
};

/** One history row in plain words, from the audit action and its structured details. */
export function describeHistory(
  action: string,
  details: Record<string, unknown>
): string {
  const method = METHOD_LABELS[String(details.method ?? "")] ?? "";
  const reason = REASON_LABELS[String(details.reason ?? "")] ?? "";
  switch (action) {
    case "attendance.session_changed":
      return (
        OPERATION_LABELS[String(details.operation ?? "")] ?? "Changed check-in"
      );
    case "attendance.settings_changed":
      return `Set attendance to ${MODE_LABELS[String(details.mode ?? "")] ?? "a new mode"}`;
    case "attendance.confirmed":
      return "Checked in with the event QR";
    case "attendance.pass_scanned":
      return "Checked in by scanning the member pass";
    case "attendance.walk_in":
      return `Walk-in${method ? ` · ${method}` : ""}${details.fromWaitlist ? " · was waitlisted" : ""}`;
    case "attendance.manual_confirmed":
      return `Checked in manually${reason ? ` · ${reason}` : ""}`;
    case "attendance.manual_reverted":
      return `Check-in undone${reason ? ` · ${reason}` : ""}`;
    case "attendance.exported":
      return `Exported ${Number(details.rowCount ?? 0)} rows (${String(details.format ?? "csv").toUpperCase()})`;
    default:
      return action;
  }
}

/** What the scanner shows after a pass scan, by the database's answer. */
export function scanMessage(
  code: string,
  name?: string | null,
  extra: { code?: string; alreadyAttended?: boolean; walkIn?: boolean } = {}
) {
  const who = name || "This member";
  switch (code) {
    case "SUCCESS":
      return extra.alreadyAttended
        ? { tone: "info" as const, text: `${who} was already checked in.` }
        : {
            tone: "success" as const,
            text: `${who} checked in${extra.walkIn ? " as a walk-in" : ""}.`,
          };
    case "NOT_REGISTERED":
      return {
        tone: "error" as const,
        text: `${who} is not registered, and check-in requires registration.`,
      };
    case "PENDING_REVIEW":
      return {
        tone: "error" as const,
        text: `${who} has registered but is not accepted yet. Review the response first.`,
      };
    case "WAITLISTED":
      return {
        tone: "error" as const,
        text: `${who} is on the waitlist, not confirmed.`,
      };
    case "SELF_CHECKIN":
      return {
        tone: "error" as const,
        text: "You cannot check yourself in. Ask another organizer.",
      };
    case "PASS_EXPIRED":
      return {
        tone: "error" as const,
        text: "This pass has expired. Ask the member to refresh it.",
      };
    case "INVALID_PASS":
      return {
        tone: "error" as const,
        text: "This is not a valid member pass.",
      };
    case "CHECKIN_PAUSED":
      return {
        tone: "error" as const,
        text: "Check-in is paused. Resume it to scan passes.",
      };
    case "CHECKIN_NOT_STARTED":
      return { tone: "error" as const, text: "Check-in has not started yet." };
    case "CHECKIN_CLOSED":
      return {
        tone: "error" as const,
        text: "Check-in is closed. Open it to scan passes.",
      };
    case "CONFLICT":
      return {
        tone: "error" as const,
        text: "Another registration uses this member's email. Check them in manually.",
      };
    case "MEMBER_REQUIRED":
    case "EMAIL_UNCONFIRMED":
      return {
        tone: "error" as const,
        text: "This pass does not belong to an active member.",
      };
    default:
      return {
        tone: "error" as const,
        text: "The pass could not be checked. Try again.",
      };
  }
}
