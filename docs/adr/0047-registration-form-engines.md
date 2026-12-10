# 0047 — Attendance, communications and certificates on registration forms

Status: accepted (owner request, 2026-12-10). Phase 2 of [ADR 0046](0046-registration-forms.md).
Related: migration `0058_registration_form_engines`. Builds on ADR 0032 (smart QR attendance), ADR
0042 (event communications), ADR 0033 and 0043 (certificates and their email delivery) and ADR
0027 (configurable permissions).

## Context

Phase 1 made the registration form the owner of registrations: every event has exactly one form,
and a form may also belong to a project or stand alone. The three engines that act on registrations
are still keyed to events:

- attendance: `private.event_checkin_sessions` (one session per event: mode, schedule, pause,
  rotating code), the member pass, walk-ins, manual corrections, statistics, export and history;
- communications: `private.event_comm_settings` (automatic emails per kind),
  `private.event_reminder_rules`, and event campaigns in the Email Centre's tables
  (`email_campaigns.event_id`, `event_kind`), with deduplication per event and kind;
- certificates: `private.certificate_event_settings` (automatic certificates on attendance), and
  `certificate_batches` / `issued_certificates` carrying an event or a project.

A standalone or project form therefore has no check-in, no emails and no certificates, and
reviewing a response emails nobody.

## Decision

### The form is the context; the event is optional

Each engine is re-keyed on the registration form. The event's own routines and pages stay, as thin
wrappers that resolve the event's form and call the same engine, so existing event behaviour, data,
URLs and API contracts are unchanged.

- `private.event_checkin_sessions`, `private.event_comm_settings`, `private.event_reminder_rules`,
  `private.certificate_event_settings`, `private.email_campaigns`, `private.certificate_batches`
  and `private.issued_certificates` gain `form_id` (a foreign key to `private.registration_forms`).
  Every existing event row is backfilled with its event's form. The tables keep their historical
  names to avoid churn in untouched code.
- Where a table keeps `event_id`, it is derived, never chosen: a trigger sets it from the form
  (`NULL` for a form without an event) and refuses any other value. One fact, one source.
- The settings tables' keys move from the event to the form (`event_checkin_sessions` and
  `certificate_event_settings`: one row per form; `event_comm_settings`: one row per form and kind).
- History stays where it is: audit rows keep their `event_id`; new form rows record the form in
  `changes ->> 'formId'`, as phase 1 does.

A form without an event gets the activity details an event would have given it, on the form:

| Column               | Meaning                                                                 |
| -------------------- | ----------------------------------------------------------------------- |
| `activity_starts_at` | When the activity starts (check-in window, reminders, certificate date) |
| `activity_ends_at`   | When it ends (optional; post-activity emails count from it)             |
| `activity_location`  | Where it takes place (emails, the check-in page)                        |
| `attendance_enabled` | Whether the form takes attendance at all                                |

An event's form leaves the first three empty and takes them from its event (the start is
`event_date`; an event has no end, so its end is its start); `attendance_enabled` is always true
for an event's form, as every event has had attendance. `private.form_activity(form)` is the one
place that answers "when and where" for both.

### Attendance

The session row belongs to the form. One engine (`form_attendance_*`) opens, schedules, pauses,
rotates and closes it, checks members in with the rotating code or their pass, records walk-ins
under open attendance, records and corrects attendance by hand, lists, counts and exports, and
reads the history. For a form without an event it is available while the form is published or
closed (registration closed, attendance continues) and not archived, and only when
`attendance_enabled`. A walk-in is a confirmed registration of the form, as for events. A member
whose response is still `pending` gets `PENDING_REVIEW` instead of the earlier unique-index
conflict.

Members check in on the website at `/forms/{id}/attendance` (an event's form keeps
`/events/{id}/attendance`) through `GET` and `POST /v1/me/forms/{id}/attendance`. The member pass
works for any form.

### Communications

The automatic emails, reminder rules and manual sends of ADR 0042 work per form, through the same
campaigns, deliveries, templates, transport, daily budget, retries and history. New kinds:

| Kind                  | Sent when                                           | Default recipients |
| --------------------- | --------------------------------------------------- | ------------------ |
| `submission_received` | a response arrives pending review                   | the respondent     |
| `accepted`            | an organizer accepts a pending response with a seat | the respondent     |
| `rejected`            | an organizer rejects a response                     | the respondent     |

`registration_confirmation`, `waitlist` and `promoted` keep their meaning (a pending response
accepted onto the waitlist gets `waitlist`). `reminder`, `attendance_reminder`, `post_event`
(post-activity) and `announcement` apply to every form, timed from `form_activity`. The event-only
kinds (`date_changed`, `location_changed`, `cancellation`, `postponed`, `reopened`) stay for
event forms. Every automatic email is **off until an organizer turns it on** with a template, as
in ADR 0042.

Recipient groups: `all` (every active or decided response), `confirmed` (accepted), `pending`,
`rejected`, `waitlisted`, `registered`, `attendees`, `absentees` and `selected`. The Email Centre's
member audience is unchanged: a form's participants are emailed from the form, where its committee's
permissions apply (a form filter there would need the same per-form check events have).

### Certificates

A form's certificate settings choose a template, a title, a delivery (profile, or profile and
email, using the existing certificate email template) and a **rule**:

| Rule            | Issues                                                         |
| --------------- | -------------------------------------------------------------- |
| `disabled`      | nothing                                                        |
| `manual`        | only what organizers issue to responses they select            |
| `on_acceptance` | when a response becomes confirmed (accepted, or automatic)     |
| `on_attendance` | when a response's attendance is recorded (the event behaviour) |
| `on_completion` | when an organizer marks the response completed                 |

An event's existing automatic setting becomes `on_attendance` (enabled) or `manual` (disabled);
its deduplication key is unchanged, so nobody receives a second certificate. Manual issuance to
selected responses goes through the existing issuing engine with a new batch kind `form`; reissue,
revoke, verification, email delivery and retries are unchanged.

**Completion** is a new mark on a response (`registrations.completed_at`, `completed_by`), set and
cleared by organizers with `forms.review`, for programmes where attendance alone isn't enough. It
is audited and never changes the response's status.

### Permissions (one set per engine)

Events and forms share each engine's keys, so one grant controls one engine everywhere:

- **Attendance:** five new scopable keys, `attendance.view` (state, lists, statistics, history),
  `attendance.configure` (mode, sessions, schedule, pause), `attendance.scan` (member passes),
  `attendance.record` (manual attendance and corrections) and `attendance.export`. Backfilled with
  the same scope from `registrations.view` (view, export) and `registrations.manage` (configure,
  scan, record). Event attendance switches from the registrations keys to these.
- **Communications:** the existing `events.comms_*` keys now cover forms too.
- **Certificates:** the existing `certificates.*` keys: `certificates.issue_linked` issues for
  forms, `certificates.automation` sets a form's rule, `certificates.revoke`, `.email_send` as
  before.

Approved Chiefs and Assistant Chiefs keep receiving their committee's or team's grants. The
dashboard, the API and the routines check the same keys.

### Dashboard and website

A form's workspace shows Overview, Build, Settings, Responses, Attendance, Communications and
Certificates. The attendance and communications screens are the event screens, given a scope
(event or form) instead of an event id; certificate settings and issuing reuse the certificate
engine's components. A disabled capability shows its configuration, never removed data.
An event's form links its Attendance and Communications tabs to the event's pages, so an event
keeps one place for each.

The member profile lists form registrations as well as events. Promoting from the waitlist uses
the queue's head across all pages.

## Consequences

- Existing events keep their pages, routes, API answers, settings, emails, reminders, certificates
  and history; administrators recreate nothing.
- After the migration, attendance permissions are granted with the `attendance.*` keys; changing
  `registrations.manage` no longer changes attendance.
- Personal data in attendance, emails and certificates of non-event forms is erased like the
  event equivalents (`purge_member_data` already covers registrations, deliveries and certificates).
- An organizer's reversed decision is a new outcome: a response rejected and then accepted is told
  both, while the same outcome is told once.
- In a form's email, a detail line ("**Date:** …") whose value the form doesn't have is left out;
  event emails render as before.
- Implemented and tested locally, and applied to staging, on 2026-12-10; not applied to production.
