import type { AdminEvent } from "./server";

/**
 * The seven lifecycle states a manager can see on an event. Derived, never
 * stored — `private.*` routines are the only writers of the underlying
 * columns (status, archived_at, review_required, approved_by). See
 * docs/UC-02_Deep_Dive.md "Publication lifecycle" and "O-01 review".
 */
export type EventLifecycleStatus =
  "draft" | "review" | "approved" | "published" | "full" | "past" | "archived";

export function getEventLifecycleStatus(
  event: Pick<
    AdminEvent,
    "status" | "archivedAt" | "eventDate" | "reviewRequired" | "approvedBy"
  >,
  now: Date = new Date()
): EventLifecycleStatus {
  if (event.archivedAt) return "archived";
  // A draft stays a draft whatever its date (ADR 0049): an event dated in the past is created as
  // a draft and published to appear under Past Events.
  if (event.status === "draft")
    return event.reviewRequired
      ? event.approvedBy
        ? "approved"
        : "review"
      : "draft";
  if (isEventPast(event, now)) return "past";
  return event.status === "full" ? "full" : "published";
}

/** Whether the event's start time has passed: registration is closed from then on. */
export function isEventPast(
  event: Pick<AdminEvent, "eventDate">,
  now: Date = new Date()
) {
  return new Date(event.eventDate).getTime() <= now.getTime();
}

export const EVENT_STATUS_META: Record<
  EventLifecycleStatus,
  { label: string; description: string }
> = {
  draft: {
    label: "Draft",
    description: "Visible to authorized administration only.",
  },
  review: {
    label: "Review required",
    description:
      "A different Board or Technical user must approve this revision.",
  },
  approved: {
    label: "Approved",
    description:
      "Approved by Board Administration or Technical Team and ready to publish.",
  },
  published: {
    label: "Published",
    description: "Visible on the public site and open for registration.",
  },
  full: {
    label: "Full",
    description: "Registration is closed; new sign-ups cannot be confirmed.",
  },
  past: {
    label: "Past",
    description:
      "The event has taken place. It is listed under Past Events and registration is closed.",
  },
  archived: {
    label: "Archived",
    description: "Hidden from the committee workspace by default.",
  },
};
