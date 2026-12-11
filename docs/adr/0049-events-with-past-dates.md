# 0049 — Events with past, present or future dates

Status: accepted (owner request, 2026-12-11). Supersedes the date rules of
[ADR 0035](0035-rescheduling-and-email-centre-permissions.md) ("a started event keeps its date and
capacity, a new date must be in the future") and the matching part of UC-02 D06. Related: migration
`0060_past_events`.

## Context

Creating an event dated 28 September 2026 on 11 December 2026 failed with "Use a future date, a
valid capacity, and complete all required fields". The routines refused any date at or before now
(`create_event`, `edit_event`), locked a started event's date and capacity, and refused to publish a
past event. The Society could not record events that took place before the platform, or correct a
date after the fact. The single generic message did not say which field was wrong.

## Decision

**Any date from 1 January 1980 to 31 December 2100 (Asia/Muscat) is accepted** when an event is
created or edited. The window only catches mistyped years (`0026` for `2026`). No database
constraint ever restricted the date; the rules lived in the routines, which migration 0060
replaces.

- **Editing**: a past or future event may move to any date in the window, with or without
  registrations, and a past event's capacity may change. Registrations, attendance, check-in
  history and certificates are kept; capacity never drops below the confirmed registrations;
  every move is audited (`event.rescheduled`, now with `wasPast` and `nowPast`). A scheduled
  check-in session moves with the event only while its new time is still ahead (unchanged). Moving
  a published event with participants still asks whether to email them (ADR 0042), also when the
  event is in the past; the organizer may save without a notice.
- **Registration closes when the event starts** (unchanged): `form_state` closes an event's form at
  the event date, `register_for_event_seat` refuses, and the public availability is `closed`. An
  event dated in the past is therefore never open for registration, and nothing reopens it: an
  event held full cannot be reopened once it has started. _(ADR 0051: moving a started event to a
  future date keeps its registration closed too; an organizer reopens it in the form's settings.)_
- **Publishing**: a past draft may be published. It then appears under Past Events on the website
  (`GET /v1/events?period=past`, unchanged) with registration closed. Events are never archived
  automatically.
- **The dashboard**: a draft stays a draft whatever its date (it was shown as "Past" before, which
  hid that it was unpublished). "Past" means a published or full event that has started. Each
  event is counted in exactly one bucket of the event counts.
- **Historical participants**: public registration is closed for a past event, so organizers add
  participants themselves: `event_add_participant` adds a confirmed registration (name, email,
  attended or not) to a published or full event that has started. It needs `registrations.manage`
  in the event's committee, and `attendance.record` to mark the person as attended (recorded as a
  manual check-in with the reason "organizer verified", as manual attendance does). A member
  account with the same email is linked. Capacity applies. No automatic email is sent (a
  confirmation for an event that is over would be wrong); an attended participant can receive an
  automatic certificate when the event's form issues on attendance. Audit `registration.added`.
  Attendance (manual marking), waitlist promotion and certificate issuing already work for any
  published or full event, past or not.
- **Statistics** need no change. The automatic `events` figure counts published and full events
  once each, past or future; in Combined mode only events after the historical cut-off count
  (ADR 0039), so a historical event dated before the cut-off is part of the entered figure, not
  counted twice; the annual record counts each event in its year unless that year has a manual
  figure.
- **Validation names the field.** The routines answer `VALIDATION_ERROR` with `field` and `reason`
  (`CAPACITY_BELOW_COUNT` with `field: capacity` and the confirmed count). The dashboard checks
  every field before sending, the server action checks again, and each problem is shown under its
  field with a summary that links to it. The generic "Use a future date…" message is gone.

## Consequences

- Organizers can record past events, correct dates either way and publish history; nothing about
  registration, attendance or certificates changes for future events.
- Review is unchanged: an event that requires review must be approved before it is published,
  past or not.
- Adding participants one by one suits small historical events; a bulk import is not part of this
  decision.
