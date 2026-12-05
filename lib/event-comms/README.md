# Event communications library

The emails an event sends ([ADR 0042](../../docs/adr/0042-event-communications.md), migration
0052): date and location changes, reminders, confirmations, waitlist and promotion emails,
cancellations, postponements, announcements, check-in reminders and post-event messages. They are
Email Centre campaigns with an event (`private.email_campaigns.event_id`), sent by the Email
Centre's dispatcher (`lib/email/dispatch.ts`) from published Template Studio templates. Every
routine checks the actor's permission in the event's committee; nothing here decides who may send.

- `kinds.ts`: the twelve kinds, their labels, default recipients and the fields each can fill;
  recipient groups; reminder offsets. Pure and client-safe; the migration keeps the same lists.
- `defaults.ts`: the default template of each kind (`EVENT_TEMPLATES`), seeded by 0052 as published
  Society templates (`0e000000-0000-4000-8000-0000000001NN`).
- `server.ts`: typed wrappers for `private.event_comm_*` and `private.event_reminder_*`, their
  result types and the dashboard's messages.
- `preview.ts`: the email one recipient would receive, rendered exactly as the dispatcher renders
  it (with a pending new date or location for the date-change dialog).

Callers: `app/admin/(protected)/events/[id]/communications/actions.ts` and `panel.tsx` (the
Communications tab), `app/admin/(protected)/events/change-notice-dialog.tsx` and `actions.ts` (the
notice when saving a new date or location), `components/admin/event-comms/composer.tsx` (the
shared fields and preview) and `app/admin/(protected)/events/[id]/page.tsx`.

How emails leave: `scheduleEmailDispatch()` (`lib/email/dispatch.ts`) after a send or retry, after a
registration or promotion, and when an event page has waiting or due email; the dispatcher's claim
queues due scheduled sends and reminder rules first; and the daily `/v1/internal/email-dispatch`
cron job.

Tests: `tests/event-comms.test.ts` (kinds and templates against the migration, fields, rendering,
dispatch keys and headers), `tests/db/event-communications.test.ts` (migration 0052 under the real
roles), `tests/admin-event-actions.test.ts` (the notice after saving).
