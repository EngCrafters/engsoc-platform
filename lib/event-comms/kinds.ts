// Event and form communications (ADR 0042, migration 0052; forms: ADR 0047, migration 0058): the
// kinds of email an event or a registration form sends, who they go to, and the fields each can
// fill. Pure and client-safe; the database keeps the same lists (private.event_comm_kinds,
// event_comm_default_recipients, form_comm_event_kinds) and a test keeps them identical.

import type { FieldKey } from "@/lib/email/design";

export const EVENT_COMM_KINDS = [
  "date_changed",
  "location_changed",
  "reminder",
  "registration_confirmation",
  "waitlist",
  "promoted",
  "cancellation",
  "postponed",
  "reopened",
  "announcement",
  "attendance_reminder",
  "post_event",
  "submission_received",
  "accepted",
  "rejected",
] as const;
export type EventCommKind = (typeof EVENT_COMM_KINDS)[number];

/** Sent by the database when a registration is created, reviewed or promoted, while turned on. */
export const AUTOMATIC_KINDS: readonly EventCommKind[] = [
  "registration_confirmation",
  "waitlist",
  "promoted",
  "submission_received",
  "accepted",
  "rejected",
];
/** Kinds only an event sends: a form without an event has no date to move or event to cancel. */
export const EVENT_ONLY_KINDS: readonly EventCommKind[] = [
  "date_changed",
  "location_changed",
  "cancellation",
  "postponed",
  "reopened",
];
/** The kinds a form offers: an event's form all of them, another form all but the event-only ones. */
export const formKinds = (eventForm: boolean): EventCommKind[] =>
  EVENT_COMM_KINDS.filter((k) => eventForm || !EVENT_ONLY_KINDS.includes(k));
/** Offered when the event's date or location is saved. */
export const CHANGE_KINDS: readonly EventCommKind[] = [
  "date_changed",
  "location_changed",
];
/** Kinds a reminder rule can send. */
export const RULE_KINDS: readonly EventCommKind[] = [
  "reminder",
  "attendance_reminder",
  "post_event",
];

export const RECIPIENT_GROUPS = [
  "confirmed",
  "waitlisted",
  "registered",
  "attendees",
  "absentees",
  "all",
  "pending",
  "rejected",
  "selected",
] as const;
export type RecipientGroup = (typeof RECIPIENT_GROUPS)[number];
/** Groups a saved setting or reminder can name (a selection belongs to one send). */
export type DefaultGroup = Exclude<RecipientGroup, "selected">;

export const GROUP_LABELS: Record<RecipientGroup, string> = {
  confirmed: "Confirmed participants",
  waitlisted: "Waitlisted participants",
  registered: "Confirmed and waitlisted",
  attendees: "Attendees (checked in)",
  absentees: "Confirmed, not checked in",
  all: "Everyone who responded",
  pending: "Awaiting review",
  rejected: "Not accepted",
  selected: "Selected people",
};

export const KIND_INFO: Record<
  EventCommKind,
  { label: string; description: string; recipients: DefaultGroup }
> = {
  date_changed: {
    label: "Date or time changed",
    description:
      "Tells participants the event moved. Offered when you save a new date.",
    recipients: "registered",
  },
  location_changed: {
    label: "Location changed",
    description:
      "Tells participants the event has a new place. Offered when you save a new location.",
    recipients: "registered",
  },
  reminder: {
    label: "Event reminder",
    description: "A reminder before the event, sent now or by a rule.",
    recipients: "confirmed",
  },
  registration_confirmation: {
    label: "Registration confirmation",
    description:
      "Sent automatically when someone registers and gets a seat, while turned on.",
    recipients: "confirmed",
  },
  waitlist: {
    label: "Waitlist notification",
    description:
      "Sent automatically when someone joins the waitlist, while turned on.",
    recipients: "waitlisted",
  },
  promoted: {
    label: "Promoted from the waitlist",
    description:
      "Sent automatically when a waitlisted person gets a seat, while turned on.",
    recipients: "confirmed",
  },
  cancellation: {
    label: "Event cancelled",
    description: "Tells participants the event will not take place.",
    recipients: "registered",
  },
  postponed: {
    label: "Event postponed",
    description:
      "Tells participants the event is postponed until a new date is set.",
    recipients: "registered",
  },
  reopened: {
    label: "Registration reopened",
    description: "Tells people registration is open again.",
    recipients: "waitlisted",
  },
  announcement: {
    label: "Custom announcement",
    description: "Any other message to the event's participants.",
    recipients: "registered",
  },
  attendance_reminder: {
    label: "Attendance reminder",
    description:
      "Reminds confirmed participants to come and check in with their pass.",
    recipients: "absentees",
  },
  post_event: {
    label: "Post-event message",
    description: "Thanks attendees after the event, or shares what follows.",
    recipients: "attendees",
  },
  submission_received: {
    label: "Registration received",
    description:
      "Sent automatically when someone registers for a form that reviews registrations, while turned on.",
    recipients: "pending",
  },
  accepted: {
    label: "Registration accepted",
    description:
      "Sent automatically when an organizer accepts a registration, while turned on.",
    recipients: "confirmed",
  },
  rejected: {
    label: "Registration not accepted",
    description:
      "Sent automatically when an organizer rejects a registration, while turned on.",
    recipients: "rejected",
  },
};

/** The same kinds in a form's words, where an event is named (ADR 0047). */
const FORM_WORDS: Partial<
  Record<EventCommKind, { label: string; description: string }>
> = {
  reminder: {
    label: "Reminder",
    description: "A reminder before the activity, sent now or by a rule.",
  },
  announcement: {
    label: "Custom announcement",
    description: "Any other message to the people who registered.",
  },
  post_event: {
    label: "Post-activity message",
    description: "Thanks attendees after the activity, or shares what follows.",
  },
};
export const kindWords = (kind: EventCommKind, scope: CommScope["kind"]) =>
  (scope === "form" && FORM_WORDS[kind]) || KIND_INFO[kind];

/** The fields every event communication fills from the event and the registration. */
export const EVENT_FIELDS: FieldKey[] = [
  "recipientName",
  "recipientEmail",
  "eventName",
  "eventDate",
  "eventTime",
  "eventLocation",
  "registrationStatus",
  "committeeName",
  "eventLink",
  "customText",
];

/**
 * The fields a kind can fill. The previous date and time exist only for a date change, and the
 * previous location only for a location change (from the audit of the latest change). With
 * `assumeChange` (choosing templates in settings) a change is taken as recorded.
 */
export function eventFieldsFor(
  kind: EventCommKind,
  previous: { date: boolean; location: boolean } = {
    date: true,
    location: true,
  }
): FieldKey[] {
  return [
    ...EVENT_FIELDS,
    ...(kind === "date_changed" && previous.date
      ? (["previousEventDate", "previousEventTime"] as FieldKey[])
      : []),
    ...(kind === "location_changed" && previous.location
      ? (["previousEventLocation"] as FieldKey[])
      : []),
  ];
}

/**
 * Whose communications: an event's (ADR 0042) or a registration form's without an event (ADR 0047).
 * An event's routines are wrappers over its form's, so both reach the same engine.
 */
export type CommScope = { kind: "event" | "form"; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A scope from a client: an event id (the 0052 contract) or a scope; null when neither. */
export function commScope(value: unknown): CommScope | null {
  if (typeof value === "string")
    return UUID.test(value) ? { kind: "event", id: value.toLowerCase() } : null;
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return (v.kind === "event" || v.kind === "form") &&
    typeof v.id === "string" &&
    UUID.test(v.id)
    ? { kind: v.kind, id: v.id.toLowerCase() }
    : null;
}

/** The scope an overview describes: its event, or its form when it has none. */
export const overviewScope = (event: {
  id: string | null;
  formId?: string;
}): CommScope =>
  event.id
    ? { kind: "event", id: event.id }
    : { kind: "form", id: event.formId ?? "" };

/** The dashboard page that shows a scope's communications. */
export const commPath = (scope: CommScope) =>
  scope.kind === "form"
    ? `/admin/forms/${scope.id}/communications`
    : `/admin/events/${scope.id}`;

export const isKind = (value: unknown): value is EventCommKind =>
  typeof value === "string" &&
  (EVENT_COMM_KINDS as readonly string[]).includes(value);
export const isGroup = (value: unknown): value is RecipientGroup =>
  typeof value === "string" &&
  (RECIPIENT_GROUPS as readonly string[]).includes(value);

/** Reminder offsets offered as presets (minutes before the start; negative: after it). */
export const OFFSET_PRESETS = [
  { minutes: 10080, label: "7 days before" },
  { minutes: 1440, label: "24 hours before" },
  { minutes: 120, label: "2 hours before" },
] as const;
export const MAX_OFFSET_BEFORE = 86400; // 60 days
export const MAX_OFFSET_AFTER = 20160; // 14 days

export function offsetLabel(minutes: number): string {
  const after = minutes < 0;
  const m = Math.abs(minutes);
  const unit =
    m % 1440 === 0
      ? `${m / 1440} day${m === 1440 ? "" : "s"}`
      : m % 60 === 0
        ? `${m / 60} hour${m === 60 ? "" : "s"}`
        : `${m} minutes`;
  return `${unit} ${after ? "after the start" : "before"}`;
}
