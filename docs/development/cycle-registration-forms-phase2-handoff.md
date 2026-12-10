# Handoff: Registration forms, phase 2 (attendance, communications, certificates)

Started 2026-12-10 from the pushed phase 1 baseline (Core `6986f24`, website `cba57ea`; staging at
schema 57). Design: [ADR 0047](../adr/0047-registration-form-engines.md). Committed and
pushed to `salim`, and 0058 applied to staging, on 2026-12-10 with the owner's approval. Core and the
website are not deployed; production is untouched.

## Owner decisions (2026-12-10)

1. One permission set per engine: `events.comms_*` and `certificates.*` cover forms; five new
   generic `attendance.*` keys backfilled from `registrations.view` / `.manage`.
2. "On completion" = an organizer-set completed mark on a response.
3. New automatic emails (submission received, accepted, rejected) are off until turned on.

## Plan and progress

Migration `db/migrations/0058_registration_form_engines.sql` (authoritative; edit directly):

- [x] Version 58; `attendance` permission area and five keys, backfilled; audit actions.
- [x] Context: `registration_forms.activity_starts_at`, `activity_ends_at`, `activity_location`,
      `attendance_enabled`; `registrations.completed_at`, `completed_by`; `form_activity(f)`; the
      derive trigger (`form_id` ↔ `event_id`) on every engine table.
- [x] Attendance: sessions keyed by form; `form_attendance_*` engine; event routines as wrappers;
      `attendance.*` checks; `PENDING_REVIEW` for walk-ins with a pending response.
- [x] Communications: `form_id` on settings, reminder rules and campaigns; kinds
      `submission_received`, `accepted`, `rejected`; groups `all`, `pending`, `rejected`;
      `form_comm_*` engine with event wrappers; trigger on registrations; reminders from
      `form_activity`. (The Email Centre's audience is unchanged: see below.)
- [x] Certificates: `form_id` on settings, batches and certificates; rule
      (`disabled`/`manual`/`on_acceptance`/`on_attendance`/`on_completion`); batch kind `form`;
      triggers; form recipients and issuing; event automation kept (`on_attendance`).
- [x] Completion mark in `form_review` (`complete`, `uncomplete`); responses carry it.
- [x] `form_responses` returns the waitlist head; own registrations include forms.
- [x] Grants and self-check.

Application:

- [x] `lib/auth/permissions.ts` (attendance area and labels; comms and certificate labels).
- [x] Attendance and communications server modules and actions take a scope (event or form).
- [x] Form workspace tabs: Attendance, Communications, Certificates; settings for activity and
      attendance; completion actions; promote the queue head.
- [x] API: `GET`/`POST /v1/me/forms/{id}/attendance`; form state carries activity; own
      registrations include forms.
- [x] Website: `/forms/[id]/attendance`, activity on the form page, profile lists forms.
- [x] Tests: database (`tests/db/registration-form-engines.test.ts`), unit, existing event suites,
      browser journeys; docs per `docs/maintenance.md`.

## What changed from the plan

- **No form filter in the Email Centre.** The first draft of 0058 let a member audience name forms.
  Events there are checked against the sender's access one by one; forms were not, so anyone who may
  send email could have selected members by another committee's responses. It was removed before any
  database had it. A form's people are emailed from the form's Communications tab.
- **Found and fixed while reviewing 0058:** a form's people on the Certificates tab are shown only to
  whoever issues or automates certificates (as for events); a response rejected and then accepted is
  emailed the new outcome; a reminder from a form without a date is sent once; the completion mark
  never blocks a later withdrawal or rejection; `PENDING_REVIEW` reaches members as a clear message.
- **Event code that moved:** the attendance screen to `components/admin/attendance/`, the
  communications screen to `components/admin/event-comms/`, both with a scope instead of an event id.

## Event behaviour: what stays and what is new

Routes, pages, API answers, stored rows, settings, emails, reminders, certificates and their
de-duplication keys stay. New for events, all additive:

- attendance is granted with `attendance.*` (backfilled, so nobody loses access); changing
  `registrations.manage` no longer changes attendance;
- an event's Communications tab also offers the three review emails, off;
- an event's form can choose another certificate rule on its Certificates tab;
- new audit rows carry `formId`; batches issued automatically are labelled "Automatic".

## Rollout (each step needs the owner's approval)

1. Done 2026-12-10: committed and pushed both repositories to `salim`.
2. Done 2026-12-10: staging (backup, `flight-0058.mjs --stage pre`, apply 0058, `--stage post`
   ([`scripts/rollout/README.md`](../../scripts/rollout/README.md))). Details:
   [Migrations](../how-to/migrations.md).
3. Deploy Core, then the website, before organizers open check-in on a form.

## Checks (local, 2026-12-10)

| Check                                                                               | Result                                                                                   |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Core: full suite on a fresh database                                                | 1,086 passed, 3 skipped                                                                  |
| Core: type-check, lint, format, production build                                    | Passed                                                                                   |
| Website: tests                                                                      | 222 of 225; the 3 failures (`config/site-features.json` page visibility) predate phase 2 |
| Website: type-check, lint, production build                                         | Passed                                                                                   |
| Browser: `form-engines.spec.ts` (new, with the recording email adapter)             | Passed                                                                                   |
| Browser: `registration-forms.spec.ts`, `event-flow.spec.ts`, `certificates.spec.ts` | Passed                                                                                   |
| Rollout rehearsal of 0058 on an event live at schema 57                             | All checks passed; counts unchanged                                                      |

`certificates.spec.ts` needed two fixes unrelated to phase 2: a media address from before 0054, and
warming up a route. With `EVENT_FLOW_EMAIL=test` it still stops at the emailed download link, because
emails link to https only and the local website is http (since ADR 0041). No real email was sent.
