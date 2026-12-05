# 0042 — Event communications

Status: accepted (owner request, 2026-12-05). Related: migration `0052_event_communications`.
Builds on ADR 0028 (the Email Centre), ADR 0035 (date-change notices), ADR 0040 (delivery through
Resend), ADR 0041 (the Template Studio) and ADR 0027 (configurable permissions). Supersedes ADR
0035's automatic date-change notice.

## Context

Moving an event's date showed organizers, before saving, that "the N confirmed and waitlisted
participants are emailed the new date". The text was fixed: it did not depend on whether anything
was queued, whether sending was configured, or where the email went. After saving, nothing said
what happened. The notice itself used a hard-coded bilingual message outside the Email Centre and
its templates. On the database the deployed dashboard uses, no date move was ever recorded after
ADR 0035 (no `event.rescheduled` audit and no notice row), while the Email Centre and certificate
emails were accepted by the provider, so the transport worked. An owner who moved a date and
received nothing therefore saw a promise the system never checked.

The owner asked for event communications: each kind of event email configurable on its own, from
published Template Studio templates with real fields; a date and location change workflow with an
explicit choice to notify; reminders sent now or by rules; history with real delivery states and
retries that never email someone twice; granular permissions; and nothing claimed as sent unless it
was queued or sent.

## Decision

### Event emails are Email Centre campaigns

An event email is a row of `private.email_campaigns` with `event_id`, `event_kind` and `origin`
(`manual`, `automatic` or `reminder_rule`), and its recipients are `private.email_deliveries`. It
uses the same dispatcher, daily budget, provider pause, allowlist, webhook, suppressions and audit;
there is no second email system. A delivery may name a registration instead of a member (guests
have no member record); `round` counts organizer retries so a retried email gets a new provider
idempotency key (`<delivery>:r<round>`). Event emails go with the event when it is deleted
permanently. The Email Centre's campaign list and campaign routines leave them out (wrappers return
`NOT_FOUND`); they are managed on the event's page.

Kinds: date or time changed, location changed, reminder, registration confirmation, waitlist
notification, promoted from the waitlist, cancelled, postponed, registration reopened, custom
announcement, attendance (check-in) reminder and post-event message.

Recipients come from the event's current registrations: confirmed, waitlisted, both, attendees
(checked in, walk-ins included), confirmed but not checked in, or chosen people. One email per
address. Event emails are service messages about something the person registered for: they ignore
the announcements preference and carry no announcement unsubscribe link, but suppressed addresses
(bounced, complained, invalid) are skipped, and a registration that ended is skipped when the email
is sent.

### Templates and fields

Each kind uses a published, designed template of the Society or of the event's committee (teams
included); twelve default Society templates (purpose `event`) are seeded, one per kind, from
`lib/event-comms/defaults.ts`. New fields: `{{eventTime}}`, `{{eventLocation}}`,
`{{registrationStatus}}`, `{{previousEventDate}}`, `{{previousEventTime}}` and
`{{previousEventLocation}}`. Values come from real data when the email is claimed for sending: the
event's current name, date, time, location and committee, the registration's status, and, for a
change notice, the previous date or location from the latest `event.updated` audit row that changed
it. A template using a field the kind cannot fill is refused (`FIELDS_UNAVAILABLE`).

### Per-event settings

`private.event_comm_settings` holds, per event and kind, the template, language, default recipients,
subject and custom text, and `enabled`: for the confirmation, waitlist and promotion kinds, whether
they are sent automatically (off by default, so the daily budget is not used without a decision);
for the change kinds, whether the save dialog starts with "notify" on (on by default).

### The date and location change workflow

Saving a new date, time or location of a published or full event with participants opens a dialog
first: old and new values, the participant count, a switch to email them, the template, recipients,
subject and custom message, and a preview with the real recipients and the email as the first one
would receive it (with the new values). "Save and email" is enabled only after a successful preview
with at least one recipient. The event is saved first, with every registration, the waitlist and
attendance kept and capacity checked; then, only if chosen, the notice is queued through
`event_comm_send`. A notice that cannot be queued never undoes the save, and the form reports
exactly what happened: queued for N people (and that sending is off, if it is), not emailed by
choice, or saved but not emailed with the reason. `edit_event` no longer queues ADR 0035 notices;
notices still waiting from before are superseded by the next move, and the dispatcher still sends
the others.

### Sending, scheduling, drafts and duplicates

`event_comm_send` sends now, schedules (up to 180 days ahead; recipients are chosen when it is
sent) or saves a draft. A request key makes a repeated submission return the first result. A send
leaves out anyone who already received the same email, unless the organizer chooses to send again:
the same kind for the same event date (reminders, date changes, postponements, reopenings), the
same location (location changes), or once per event (confirmations, waitlist, promotion,
cancellation, thanks); custom announcements are never treated as duplicates. When nobody is left
the send is refused (`NO_RECIPIENTS`). A new date-change notice cancels the waiting deliveries of an
older one.

### Reminder rules

`private.event_reminder_rules`: a reminder, check-in reminder or post-event message a number of
minutes before the start (or after it), for a group, with a template and text; at most ten per
event. A rule fires once for each date the event has (it fires again after a move). The editor is
the sender. A rule saved after its time for the current date sends nothing now. A rule that comes
due is queued by the dispatcher's claim; one no dispatch reached before the event started (or two
days after a post-event time) is recorded as missed, never sent late.

### Automatic emails

A trigger on `public.registrations` queues the confirmation (new confirmed registration), waitlist
(new waitlisted registration) and promotion (waitlisted to confirmed) emails while turned on, once
per address and event, sent as the organizer who turned them on (checked again when sent). Walk-ins
are excluded. The trigger never blocks a registration: a failure is audited (`event.comm_failed`).
The registration routes and the promote action ask for a dispatch after their response.

### When emails go out

The dispatcher's claim first queues scheduled sends and reminder rules that are due, then sends.
Dispatch runs after a send or retry, after registrations and promotions, when an event page with
waiting or due emails is viewed, from the Communications tab's "Send waiting now", and from the
daily Vercel Cron job (the Hobby plan allows one run a day). Scheduled sends and reminders therefore
go out at the first dispatch after their time; a frequent external scheduler would make them
punctual (an owner decision, in known gaps).

### History, delivery states and retries

The Communications tab lists each send with its kind, template version, subject, recipients,
sender, times, status (draft, scheduled, queued, sending, sent as accepted by the provider, sent
with failures, failed, cancelled, not sent with the reason) and counts; automatic emails are summed
by kind. "Delivered" appears only when the provider's webhook reports it. With the history
permission organizers see each recipient's state and error. `event_comm_retry` requeues failed
deliveries (and those stopped because their sender lost the permission) with a new round and the
retrying organizer as sender; accepted and delivered emails are never sent again, and suppressed
addresses stay out. Every action is audited.

### Permissions (ADR 0027 model, new area "Event communications")

| Key                      | Meaning                                                   | Backfilled from      |
| ------------------------ | --------------------------------------------------------- | -------------------- |
| `events.comms_view`      | See an event's emails, settings, reminders and recipients | `registrations.view` |
| `events.comms_send`      | Send, schedule and cancel; turn automatic emails on       | `events.edit`        |
| `events.comms_reminders` | Add, change and remove reminder rules (with `comms_send`) | `events.edit`        |
| `events.comms_templates` | Choose each kind's template, recipients and custom text   | `events.edit`        |
| `events.comms_history`   | See which recipients failed or were skipped, and why      | `registrations.view` |
| `events.comms_retry`     | Send failed emails again (with `comms_send`)              | `events.edit`        |

All are scopable (own committee or every committee). Backfills copy each holder's grant with its
scope (personal levels and committee or team configurations), so whoever can move an event can tell
its participants, and approved Chiefs and Assistant Chiefs receive them with their group's
permissions. Every routine checks the permission in the event's committee.

## Consequences

- Nothing about an event is emailed unless an organizer chose it (or turned an automatic kind on),
  and the dashboard shows what was queued, sent, failed or skipped, recipient by recipient.
- Event emails share the daily budget with campaigns and certificates (ADR 0040).
- Outside the live production deployment only allow-listed addresses receive email; others are
  recorded as failed ("not allowed"), never sent. The tab says so.
- Status: implemented and tested locally (rehearsed on a seeded 0051 database: one transaction,
  0.1 s, post-flight 12 of 12), then applied to staging on 2026-12-05 (post-flight 12 of 12).
  Production needs the owner's approval.
