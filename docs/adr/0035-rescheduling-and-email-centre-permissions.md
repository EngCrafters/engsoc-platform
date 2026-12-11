# 0035 — Rescheduling events with registrations, and the Email Centre's permissions

Status: accepted (owner request, 2026-11-29). Supersedes UC-02 decision D05 on rescheduling only;
amends ADR 0028 (Email Centre) and ADR 0027 (configurable permissions). Related: migration
`0044_event_reschedule_and_email_permissions`.

## Context

The owner asked for three dashboard improvements:

- **Event dates.** `/admin/events/[eventId]` refused to move the date of an event that had
  registrations ("While registrations exist, the event date cannot be moved"). UC-02's decision D05
  ruled out rescheduling after the first registration, and `edit_event` enforced it. Organizers need
  to move such events, keep every registration and attendance record, tell the participants, and
  keep a history of the moves.
- **Certificate member filters.** On `/admin/certificates/issue`, the Members method failed with
  `certificate_member_filters_failed` (PostgreSQL 42883, `schemaMismatch`) and the filters stayed on
  "Loading filters…".
- **Email Centre permissions.** One permission, `email.send`, gave the whole Email Centre
  society-wide. The owner wants separate permissions for viewing, composing, sending and managing,
  with a committee scope where it applies, through the committee and team model, and enforced in
  the dashboard, Core and the database.

## Decision

### Rescheduling

**A date may move while an event has registrations.** `edit_event` no longer refuses it. The other
rules stay: a started event keeps its date and capacity, a new date must be in the future, and the
capacity cannot drop below the confirmed registrations. _(Superseded by
[ADR 0049](0049-events-with-past-dates.md) on 2026-12-11: any date from 1980 to 2100, a started
event may move and change capacity; the capacity rule stays.)_ Registrations, waitlist order, attendance
and participant records are not touched; the event's single `event_date` is what the website, the
dashboard, attendance and certificates read, so all of them show the new date (the website's Core
cache lasts at most 30 seconds).

**Each participant is told once.** In the same transaction as the move, every confirmed or
waitlisted registration gets one notice in `private.event_change_notices`, with the date the
participant last knew and the new one. At most one notice waits per registration:

- a second move before sending replaces the waiting notice, and the new one still starts from the
  date the participant was last told;
- moving back to the date they already know sends nothing;
- a notice whose registration ended, whose event was archived or moved again, or whose address is
  suppressed (bounced or complained) is not sent.

Email preferences do not apply: the notice is about a registration the person made, not an
announcement.

**Sent through the Email Centre's transport.** Core sends the notices after the save's response
(`after()`), from the event page while any wait, and from `/v1/internal/email-dispatch` (the
scheduled worker). Each claim is a lease; the notice id is the provider's idempotency key
(`event-change-<id>`), so a retried send cannot deliver twice. Temporary failures back off and give
up after five attempts. With no provider configured, nothing is claimed and the notices wait. The
message is bilingual, gives both dates in Muscat time, and links to the event's public page.

**A scheduled check-in session moves with the event.** A session that has not opened yet shifts by
the same amount, unless the shifted start would already have passed (organizers then set its times
again). A live, paused or closed session is never moved.

**History.** Every move is audited as `event.rescheduled`: from, to, how many registrations and
notices, whether the session moved, and a `changeId` the notices carry. `event.updated` still
records the edit's before and after. The event page shows how many times the date changed and
where the latest notices stand.

### Certificate member filters

**Root cause.** The filters' routines arrive with migration 0043, which was not yet applied to the
hosted staging database (schema 42) when the failure was reported. The call failed with "function
does not exist" (42883). The fix is to apply 0043 (done on staging on 2026-11-29); nothing in the
code can substitute for the missing routine.

**Clear states.** A missing routine now answers `SCHEMA_OUTDATED` ("needs a database update that
has not been applied yet") instead of a generic error. The Members finder shows loading, empty and
failed states, with Try again, and searching by name or email still works while the filters are
unavailable. The filter options are fetched once and reused for five minutes; a failure is never
cached.

### Email Centre permissions

**Four permissions replace `email.send`'s single meaning:**

| Permission      | Allows                                                               | Scope                         |
| --------------- | -------------------------------------------------------------------- | ----------------------------- |
| `email.view`    | See messages, their recipients and results, and the template library | society-wide or own committee |
| `email.compose` | Create and edit drafts, preview recipients, send a test to oneself   | society-wide or own committee |
| `email.send`    | Queue a message and stop its sending                                 | society-wide or own committee |
| `email.manage`  | Create, edit and archive the shared templates                        | society-wide                  |

**A message belongs to the Society or to one committee** (`email_campaigns.committee_id`, NULL for
the Society). Society messages need the society-wide permission. A committee's message needs the
permission for that committee, and reaches only that committee's members: its roster and its
current Chiefs and Assistant Chiefs at committee or team level, whatever the audience filters or
the "also include" list say. The worker checks both again before every send. A sender who lost
`email.send` for the scope halts the message, and a recipient who left the committee is skipped.
Searching and naming members stays within the same reach.

**Through the committee and team model.** The permissions are granted on Administration →
Permissions like any other, so a committee's or team's Chiefs and Assistant Chiefs receive exactly
the same set (ADR 0027). Board Administration holds all four society-wide; Technical holds none, as
before.

**Nobody loses access.** Every holder of `email.send` before 0044 (Board Administration and any
group) also receives `email.view`, `email.compose` and `email.manage` with the same scope.

**Enforced three times.** Every routine checks the permission for the message's scope; Core's
actions check the permission before calling a routine (a test is sent only after the database
confirms the person composes for the draft's scope); the dashboard shows only what the person may
do (Send as, Send, Stop sending, templates, and a read-only view for viewers).

## Consequences

- New: `private.event_change_notices` (forced RLS, no grants), the audit action
  `event.rescheduled`, `email_campaigns.committee_id`, the catalog entries `email.view`,
  `email.compose` and `email.manage`.
- New runtime routines: `event_change_notice_claim`, `event_change_notice_complete`,
  `event_change_notice_summary`, and a five-argument `email_audience_preview` with the scope (the
  four-argument one remains, for the Society). Replaced with the same signatures: `edit_event`,
  `save_event_details` (both now return `notices`), `email_filter_options` (now with where the
  person may compose and send) and every Email Centre routine. New internal helpers are not
  callable by the runtime.
- `/v1/internal/email-dispatch` also sends due notices and reports them as `eventNotices`.
- Participants cannot cancel their own registration (D05 still rules out self-cancellation), so the
  notice links to the event page and does not offer it.
- Migrations 0043 and 0044 must both be applied for these changes to work on a hosted project; each
  needs the owner's approval. Both were applied to staging on 2026-11-29 with that approval.
