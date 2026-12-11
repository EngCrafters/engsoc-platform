# 0051 — Event end time and schedule changes after an event has started

Status: accepted (owner request, 2026-12-11). Extends [ADR 0049](0049-events-with-past-dates.md)
(any date; started events may move) and the events data contract. Related: migration
`0062_event_end_time`.

## Context

ADR 0049 let administrators move any event's date and capacity, but an event still had a single
start time, and two consequences of moving an event were left implicit: moving an event that had
already started to a future date reopened its registration (registration closes at the start, so a
later start opened it again), and nothing warned the organizer before changing the schedule of an
event that had registrations or attendance. The owner asked for editable start and end times
regardless of the lifecycle, without reopening registration or reviving attendance codes, with a
confirmation warning instead of a block, and with every change audited.

## Decision

**An optional end time.** `public.events.ends_at` (timestamptz, nullable), after the start
(`events_end_after_start`), within the same 1980–2100 window. No end time means the event is
described by its start alone, as before. The end is public like the start: `anon` may read it on
published events, the public API adds `endsAt` (ISO 8601 or null), and an event form's activity ends
at it (reminder rules timed after an event use it).

**Schedule changes are allowed whatever the event's state** — before, during or after it, with
registrations, attendance records or certificates. Registrations, attendance, certificates and the
event's ID are kept; capacity never drops below the confirmed registrations. Archived events stay
read-only until restored (unchanged): archiving is the reversible way to retire an event, not a
lifecycle step of a live one.

- **When the start moves, the end moves with it** unless a new end is given (the single-language
  and older routines keep the duration).
- **Registration never reopens by itself.** When a published or full event that has started moves
  to a future start, its registration form's closing time is set to the moment of the change, so
  registration stays closed; an organizer reopens it by changing or clearing the closing date in the
  form's settings. A draft is not affected (it opens when published).
- **Check-in is not revived.** A scheduled check-in window moves with the event only while its new
  time is still ahead (unchanged); a live, paused or closed window is never changed, and check-in
  codes are derived per minute from the window's secret, so an expired code stays expired.
- **Derived states follow the new times:** the dashboard's lifecycle status and counts, the public
  upcoming and past lists, availability and the form's state are all computed at read time. Public
  availability also follows the event's registration form: `closed` when the form is not open
  (closed early, closing date passed, not yet open), so the website never offers a registration
  the form would refuse.
- **Audit.** `event.updated` records the previous and new start, end, capacity and texts, and
  `event.rescheduled` the previous and new start and end, the registrations kept, whether the event
  was or is past, and whether registration was kept closed — each with the administrator.
- **Confirmation, not a block.** The dashboard checks the schedule (a real date and time, the end
  after the start, the window) and, when the start, end or location of an event with registrations
  or attendance records changes, shows a warning before saving: the old and new values, how many
  registrations, attendance records and certificates are kept, that registration does not reopen
  and check-in is not revived, and (when allowed) whether to email participants (ADR 0042).

## Consequences

- Multi-day events and events with a finish time can be described; certificates and emails keep
  using the start date.
- An organizer who moves a finished event to the future must reopen registration deliberately.
- The public "past" list still means "has started"; the website places an event that has started but
  not ended among upcoming events with registration closed, and among past events once it ends.
