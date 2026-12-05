// Event communications (ADR 0042, migration 0052): the kinds of email an event sends, who they go
// to, and the fields each can fill. Pure and client-safe; the database keeps the same lists
// (private.event_comm_kinds, event_comm_default_recipients, event_comm_fields) and a test keeps
// them identical.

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
] as const;
export type EventCommKind = (typeof EVENT_COMM_KINDS)[number];

/** Sent by the database when a registration is created or promoted, while turned on. */
export const AUTOMATIC_KINDS: readonly EventCommKind[] = [
  "registration_confirmation",
  "waitlist",
  "promoted",
];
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
};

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
