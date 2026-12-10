# Event and form communications library

A registration form without an event sends emails through the same engine
([ADR 0047](../../docs/adr/0047-registration-form-engines.md), migration 0058): `CommScope` in
`kinds.ts` says whose they are, and `server.ts` calls the event's routine or the form's. Forms add
the review kinds and leave out the event-only ones (`EVENT_ONLY_KINDS`).

The emails an event sends ([ADR 0042](../../docs/adr/0042-event-communications.md), migration
0052): date and location changes, reminders, confirmations, waitlist and promotion emails,
cancellations, postponements, announcements, check-in reminders and post-event messages. They are
Email Centre campaigns with an event (`private.email_campaigns.event_id`), sent by the Email
Centre's dispatcher (`lib/email/dispatch.ts`) from published Template Studio templates. Every
routine checks the actor's permission in the event's committee; nothing here decides who may send.

- `kinds.ts`: the fifteen kinds, their labels, default recipients and the fields each can fill;
  recipient groups; reminder offsets. Pure and client-safe; the migration keeps the same lists.
- `defaults.ts`: the default template of each kind (`EVENT_TEMPLATES`), seeded by 0052 and 0058 as
  published Society templates (`0e000000-0000-4000-8000-0000000001NN`).
- `server.ts`: typed wrappers for `private.event_comm_*`, `form_comm_*` and the reminder routines, their
  result types and the dashboard's messages.
- `preview.ts`: the email one recipient would receive, rendered exactly as the dispatcher renders
  it (with a pending new date or location for the date-change dialog).

Callers: `components/admin/event-comms/actions.ts` and `panel.tsx` (the Communications tab of an
event and of a form, `app/admin/(protected)/forms/[id]/communications/page.tsx`), `app/admin/(protected)/events/change-notice-dialog.tsx` and `actions.ts` (the
notice when saving a new date or location), `components/admin/event-comms/composer.tsx` (the
shared fields and preview) and `app/admin/(protected)/events/[id]/page.tsx`.

How emails leave: `scheduleEmailDispatch()` (`lib/email/dispatch.ts`) after a send or retry, after a
registration or promotion, and when an event page has waiting or due email; the dispatcher's claim
queues due scheduled sends and reminder rules first; and the daily `/v1/internal/email-dispatch`
cron job.

Tests: `tests/event-comms.test.ts` (kinds and templates against the migration, fields, rendering,
dispatch keys and headers), `tests/db/event-communications.test.ts` and
`registration-form-engines.test.ts` (migrations 0052 and 0058 under the real roles),
`tests/form-engines.test.ts` (scopes, a form's links and empty details), `tests/admin-event-actions.test.ts` (the notice after saving).
