# Current work - handoff state

**CURRENT — Committee and team names from the database (December 14, 2026, Muscat):** ADR 0054,
migration `0065_committee_names_from_database` (after 0064). The public leadership tree showed the
website's own Arabic committee names, not the dashboard's (a renamed committee kept its old name),
and events matched organisers against a static list. Now four readers also send each committee's
Arabic name from `public.committees.name_ar` (`nameAr` in `/v1/leadership`, `/v1/me/leadership`
and its options; `committeeNameAr` in events), and the website keeps no names of its own. No table,
column, row or grant changes. Tested locally: the full Core suite (1,264 passed, 3 skipped), the
0065 self-check and a rehearsal with `flight-0065.mjs`. **Not applied or deployed.** Release order:
the website, then 0065 (owner approval), then Core (`scripts/rollout/README.md`).

**CURRENT — Connectivity and membership-status investigation (December 14, 2026, Muscat):**

- **Report:** [`docs/investigations/2026-12-14-connectivity-and-membership.md`](investigations/2026-12-14-connectivity-and-membership.md).
- **Vercel logs for the window:** every request that reached Core succeeded (969, no 5xx; the
  firewall blocked nothing). Campus failures of `api.`/`admin.` happen before Vercel; DNS of the
  CNAME or hostname filtering is still to be decided by the campus test.
- **On `salim`:**
  - website `819f73d`: membership retries, request IDs, reference, Try again, one shared request;
  - Core `51780d6`: a 5 s Auth check limit, logs with request IDs, a 10 s connect timeout;
  - functions in Tokyo `hnd1` (Core `b653fb0`, website `5833b2f`): measured 9–17× faster server
    time for database routes;
  - the hourly uptime check and campus diagnostic (`1a30237`).
- **Deployed:** Core (PR #30) on 2026-12-14 at 13:15 UTC, the website (PR #20) at 13:17 UTC; both
  run in `hnd1`. The uptime check and these documents are on `salim`.
- **Awaiting approval:** credential rotation, the DNS change after the campus test, and
  `statement_timeout` for `app_runtime`.

**Event registration methods, teammate details and event text (December 12, 2026,
Muscat):** ADR 0053, migration `0064_event_registration_methods` (after 0063). Each event registers
people in one of four ways, chosen in the event editor: its ESSQU form (unchanged: individuals,
teams, custom and conditional questions, members and guests), an external link (Google Forms or any
`http`/`https` site, opened in a new tab), email (a `mailto:` link with the event's title as the
subject, and the address to copy) or no registration. Stored on `events` (`registration_method`,
`registration_url`, `registration_email`); every existing event is `internal`. The form's dates and
manual close apply to every method; the link or address is public only while registration is open;
registrations made elsewhere are never counted. Changing the method keeps the form and every
response and asks first when people are registered (`METHOD_CHANGE_UNCONFIRMED`, audited
`event.registration_changed`); organizers still add attendees to started events. Team forms offer
"Copy required details": a message in the page's language with name, email and the form's teammate
questions (from their wording, or set per question in the builder; Core sends
`teammateQuestions`). Event descriptions are read into paragraphs, headings and lists with each
block's language and direction (`lib/events/description.ts`, ESWebsite's copy, one shared
fixture); the public event page no longer shows the organizing committee. The event editor is a
wide page with English and Arabic in tabs or side by side, a formatting toolbar, a live preview
and a sticky save bar; a form's settings are in sections, each field saying where it appears, with
a live preview; a form's own title, introduction and confirmation now show for every event form.
A saved time with seconds no longer counts as a date change. Tested locally: the full Core suite
(1,261 passed, 3 skipped), 14 database tests for 0064, about 60 new unit tests; the browser specs
for past and bilingual events, the event flow, rescheduling, registration forms, form engines, the
Google Forms import and the public pages (desktop and mobile, on a production build); scripted
browser checks of the editor, settings, builder and both sites in English, Arabic and on phones;
ESWebsite's suite (274 of 277; the 3 failures predate this work) and its production build; a
rollout rehearsal at schema 63 (`scripts/rollout/flight-0064.mjs`: every check passed, unchanged
and availability lines equal). Committed and pushed to `salim` (Core `0b9342e`, website `3886dd7`). **0064 applied to staging on
2026-12-12** with the owner's authorization (backup `staging-pre-0064-20261212-145342`, 77 tables, 1,368 rows,
checksums verified; every pre-flight and post-flight check passed, unchanged and availability lines
equal; a read-only smoke test passed and the live sites answered, still on the previous Core). Not
deployed; the next steps are deploying Core (its schema check requires 64), then the website.
**Established 2026-12-12:** the Supabase project these documents call staging serves essqu.com,
admin.essqu.com and api.essqu.com, so 0064 is in the live database
([Known gaps](known-gaps.md#unverified-infrastructure-settings), item 1).

**Google Forms import (December 11, 2026, Muscat):** ADR 0052, migration
`0063_form_import` (after 0062). "Import from Google Forms" on the forms list, the new-form card and
the builder opens `/admin/forms/import`. A form is read from an edit link through a connected Google
account (OAuth with PKCE, the read-only `forms.body.readonly` scope, online access, the token in an
encrypted cookie for at most an hour), from a responder or `forms.gle` link (the public page's
embedded data, best effort), or from a JSON export (the Forms API's Form resource). One shared
normaliser turns every source into ESSQU questions and a report (supported, partly supported, not
imported, with the reason for each change): English and Arabic text split into the two fields; the
name, email and phone every registration asks left out by default; questions already in the form
recognised; "Other" as an option with a follow-up question; grids as one question per row; Google's
go-to-section as exact section conditions, flagged where one condition can't express it. The
administrator leaves items out, edits and reorders them in the builder, previews in English and
Arabic, and saves a new draft form, or appends to or replaces a form's working copy; answered
questions stay unless removed explicitly and are never changed or reused (`form_import` enforces
it); nothing is published; every import is audited (`form.imported`). No new table, column or
permission (`forms.create`, `forms.edit`). Core contacts only `forms.gle`, `docs.google.com`,
`oauth2.googleapis.com` and `forms.googleapis.com`, with checked redirects, timeouts and size
limits. Tested locally: the full Core suite (1,192 passed, 3 skipped), 45 new unit tests, 7 new
database tests (including guest and member registration, responses and export on an imported form),
the browser journey `tests/admin-flow/forms-import.spec.ts` and the registration forms journeys,
type-check, lint, format and the build; a rollout rehearsal at schema 62
(`scripts/rollout/flight-0063.mjs`: every check passed, unchanged counts equal); the link reader
against live Google forms (two public forms read, one branching form mapped to 7 conditional
sections; sign-in-only, closed and missing forms reported). **0063 applied to staging on 2026-12-11** with the owner's authorization (backup `staging-pre-0063-20261211-164420`, 77 tables, 1,350 rows, checksums verified; pre-flight, post-flight and a read-only smoke test passed; 6 forms, 10 versions, 1 registration and every working copy unchanged). Committed and pushed to `salim`; Core is not deployed; production untouched. The Google account route also needs a Google Cloud OAuth client and
`GOOGLE_FORMS_CLIENT_ID`, `GOOGLE_FORMS_CLIENT_SECRET` and `GOOGLE_FORMS_COOKIE_SECRET`
([Configuration](reference/configuration.md#google-forms-import-adr-0052)). Deployment order: 0063,
then Core; the website needs no change.

**Event end time and schedule changes (December 11, 2026, Muscat):** ADR 0051,
migration `0062_event_end_time` (after 0061). Administrators edit an event's start and, new, its
optional end time whatever its state — before, during or after the event, past to future and back,
with registrations, attendance or certificates — and its capacity as long as it covers the confirmed
registrations; registrations, attendance, certificates and the event's ID are kept. Moving a published
event that has started to a future date keeps its registration closed (the form's closing time is set
to the moment of the change; organizers reopen it in the form's settings, and the event page says
so); check-in windows that are open, paused or closed are never changed, and expired codes stay
expired. Statuses, public lists, availability (now also following the event's form) and the form's
state follow the new times; `event.updated` and `event.rescheduled` record the previous and new start
and end with the administrator. The dashboard confirms, never blocks, a schedule change of an event
with registrations or attendance records (what is kept, registration and check-in behaviour, the
optional notice); the website shows the time range. Archived events stay read-only until restored.
Tested locally: the full Core suite (1,140 passed, 3 skipped), 6 new database tests, 3 new unit
tests, the browser journey (now also moving the finished event with its participant and attendance
to next week, the warning, the closed registration, the website's time range) plus the event and
rescheduling flows, type-check, lint, format and both builds; the website's tests (235 of 238; the
same 3 Disciplines page-state failures); a rollout rehearsal at schema 61
(`scripts/rollout/flight-0062.mjs`: every check passed, unchanged counts equal). **0062 applied to staging on 2026-12-11** with the owner's authorization (backup `staging-pre-0062-20261211-113209`, 77 tables, 1,303 rows, checksums verified; pre-flight, post-flight and a read-only smoke test passed; 8 events, 5 registrations, the events' dates and the forms' closing times unchanged). Committed and pushed to `salim`; Core and the website are not deployed; production untouched. Deployment order: 0062, Core, then the website.

**Past dates and bilingual event content (December 11, 2026, Muscat):** ADR 0049,
migration `0060_past_events`, and ADR 0050, migration `0061_bilingual_event_content` (after 0059, in
that order). Events can be created, moved and published with any date from 1980 to 2100: a past
date records an event that already took place. Registration still closes when an event starts, so a
past event is never open; a past draft stays a draft until published, then lists under Past Events
(website and Core's public page). Organizers add participants to a published event that has started
(name, email, attended or not; `registrations.manage`, and `attendance.record` for attended; no
automatic email; a member account with the same email is linked); attendance, waitlist promotion and
certificates work as for any published event. Statistics count each published event once (ADR 0039's
cut-off rule unchanged). The event form has an English and an Arabic panel (Arabic right to left), at
least one title, each language falling back to the other; every field is checked before saving and
each refusal is shown under its field with a linked summary instead of the old generic message.
Existing titles and descriptions moved to the language they are written in (`title` and
`description` stay the display text, enforced by constraints). The public API adds `titleEn`,
`titleAr`, `descriptionEn`, `descriptionAr` (and `titleEn`/`titleAr` on `/me/events`); event emails
name the event in each part's language. The website shows cards, the timeline, event pages,
registration forms, the member's events and page titles in the visitor's language. Tested locally:
the full Core suite (1,132 passed, 3 skipped), 9 new database tests, 21 new unit tests, the browser
journey through the dashboard and the website (English and Arabic) plus the event and rescheduling
flows, type-check, lint, format and both builds; the website's tests (232 of 235 pass; the 3 failures
are the existing Disciplines page-state mismatch in `config/site-features.json`, unrelated); a
rollout rehearsal at schema 59 with Arabic and English events (`scripts/rollout/flight-0060-0061.mjs`:
every check passed, counts and display text unchanged). **0060 and 0061 applied to staging on 2026-12-11** with the owner's authorization (backup `staging-pre-0060-20261211-103834`, 77 tables, 1,288 rows, checksums verified; pre-, mid- and post-flight and a read-only smoke test passed; 8 events, 5 registrations and the display text unchanged; 4 titles filed as English and 4 as Arabic). Committed and pushed to `salim`; Core and the website are not deployed; production untouched. Deployment order: 0060, 0061, Core, then the website (the website may also go first).
Rollout: `scripts/rollout/README.md` (0060 and 0061).

**Permanent certificate deletion (December 11, 2026, Muscat):** ADR 0048, migration
`0059_certificate_deletion` (after 0058). The issued certificates list offers "Delete
permanently" in each row's menu, row selection, select all on the page and all matching the
filters, with a typed confirmation (the number, or how many). `cert_delete` checks
`certificates.delete` for each certificate and reports those kept (outside access, or another
committee's); it removes the record, its download links and verification, keeps the audit, and never
touches templates, media or members. `certificates.delete` is given to the levels that hold
`events.delete` (Board Administration and Technical). An event can be deleted once its
certificates are gone (its empty batches go with it); while some remain, the deletion dialog says how
many and links to them. Tested locally (database, unit, browser, the full suite, build). **0059 applied to staging on
2026-12-11** with the owner's authorization (backup `staging-pre-0059-20261211-074913`; pre-flight, post-flight and a
read-only smoke test passed; 8 certificates, 3 batches and 9 events unchanged). Committed and
pushed to `salim`; Core is not deployed; production untouched.

**Registration forms, phase 2: attendance, communications and certificates (December 10,
2026, Muscat):** ADR 0047, migration `0058_registration_form_engines` (after 0057). The three
engines that act on registrations are keyed on the registration form; the event routines stay as
wrappers over the event's form, so events keep their pages, data, API answers, emails and
certificates. A form without an event has its own activity (start, end, location) and attendance
switch, the same check-in (live QR, member passes, walk-ins, manual records, export, history), the
same emails plus three review emails (off until turned on), and a certificate rule (disabled, manual,
on acceptance, on attendance, on completion). Organizers mark responses completed; the waitlist's
head can be promoted from any page; members see form registrations on their profile and check in at
the website's `/forms/{id}/attendance`. Five `attendance.*` permissions, backfilled with the same
scope from `registrations.view` and `.manage`. Tested locally: the full suite, the new database and
unit tests, the browser journeys, type-check, lint, format, both builds, and a rollout rehearsal on
an event that was live at schema 57. **0058 applied to staging on
2026-12-10** with the owner's authorization (backup `staging-pre-0058-20261210-232410`; pre-flight,
post-flight and a read-only smoke test passed; 13 events, 20 registrations, 6 sessions and 8
certificates unchanged). Committed and pushed to `salim`; Core and the website are not deployed;
production untouched. Rollout: `scripts/rollout/README.md` (0058). Handoff:
`docs/development/cycle-registration-forms-phase2-handoff.md`.

**Universal registration forms, phase 1 (December 10, 2026, Muscat):** ADR 0046,
migrations `0056_registration_review_statuses` and `0057_registration_forms` (two transactions,
after 0055). Registration forms own registrations: every existing event gets its form (published,
version 1) and every registration is linked to it; new events get theirs from a trigger. Forms
may also belong to a project or stand alone. The dashboard (`/admin/forms`) has the builder
(twelve question types, sections, descriptions, page breaks, conditions, bilingual labels,
desktop and mobile preview), versions, settings (dates, capacity, acceptance, audience, teams,
editing and withdrawing, confirmation), responses with review, waitlist promotion and CSV/Excel
export, and a template library with eight starters; eight `forms.*` permissions backfilled from
the events and registrations ones. One engine (`form_register_core`); `register_event_guest` and
`register_event_member` are its wrappers and answer `FORM_REQUIRED` when the form asks more. The
website renders forms (`/forms/{id}`, embedded on event pages, listed on project pages) in
English and Arabic, with conditions, pages, files, teams, waitlists, member sign-in, editing and
withdrawing. Tested locally: unit, database (`tests/db/registration-forms.test.ts`), the full
suite, both browser journeys (`tests/profile-flow/registration-forms.spec.ts`), the existing event
flow, type-check, lint, format and both production builds. **0056 and 0057 applied to
staging on 2026-12-10** with the owner's authorization (backup `staging-pre-0056-20261210-201908`;
all pre-flight, post-flight and smoke checks passed; 13 events and 20 registrations unchanged).
Committed and pushed to `salim`; Core and the website are not deployed; production untouched. Rollout: `scripts/rollout/README.md` (backup, pre-flight, 0056,
post-flight, 0057, post-flight), then Core, then the website; each needs the owner's approval.
Handoff: `docs/development/cycle-registration-form-builder-handoff.md`.

**Media library on a private Vercel Blob store (December 9, 2026, Muscat):** ADR 0045,
migration `0054_media_private_storage` (requires 0053; independent of the image pipeline). In
production every Storage & media upload failed with `media_upload_failed { MediaStorageError,
bad_request }`: the connected Blob store is private and Core uploaded with `access: public`; the
database would also have refused the private file address. Now Core uploads with `access: private`,
reads files back with its token and serves them itself: `GET /v1/media/{id}/web` (the web copy,
public, for delivered emails) and `GET /admin/media/{id}/{original|web|thumb}` (dashboard,
checked by `private.media_file`); the certificate renderer reads originals by asset id. The
database keeps the private storage URLs and hands out only those delivery paths. Storage failures
are logged with the operation, Blob's status, code, message and request id, tokens redacted.
`BLOB_WEBHOOK_PUBLIC_KEY` is not needed (browser-direct uploads only). Tested locally: unit,
database, the full suite, and the media browser test with a test email delivered through the
recording adapter whose library image loads with no session. **0054 applied to staging on
2026-12-09** with the owner's authorization (backup `staging-pre-0054-20261209-190547`; pre-flight
4 of 4; one transaction, 4.7 s; post-flight 7 of 7); committed with the image pipeline. **No real
Blob store contacted yet; Core with the fix not deployed; production untouched.** Release: apply
0054 and 0055 to production, deploy the website, then Core; each needs the owner's approval.

**Image upload optimization (December 9, 2026, Muscat):** ADR 0044, migration
`0055_image_pipeline` (requires 0054). One image pipeline (`lib/images/`) for member profile
photos, event covers and project images, with a profile for each: uploads of JPEG, PNG or WebP up
to 10 MB, the real format checked from the bytes, decompression bombs refused from the header (70
megapixels, 16384 px a side), EXIF orientation applied, then a 512 px square (profile photos), at
most 1600 px (event covers) or 1920 px (project images), never enlarged, compressed to WebP within
300 KB, 900 KB or 1 MB, metadata and colour profiles stripped, transparency kept (white behind
photos), and 600 px card and 300 px thumbnail copies for events and projects. Only the optimized
files are stored, all or nothing; a failure keeps the existing image. Image routes take
`?size=card|thumb`; older JPEG and PNG images stay valid and are not reprocessed. Files over 3.5
MB are shrunk in the browser first (Vercel's 4.5 MB request limit). The dashboard and the website
report "4032 × 3024 → 1600 × 1200 · 6.8 MB → 412 KB"; the website's profile photo is positioned
by the member (drag, arrow keys, zoom) before saving, and its lists use the copies. The media
library (ADR 0043), certificates, documents and evidence are untouched. Tested locally: unit,
database, browser tests of the four upload flows, type-check and lint. **0055 applied to staging
on 2026-12-09** after 0054 (backup `staging-pre-0055-20261209-190656`; pre-flight 7 of 7; one
transaction, 4.4 s; post-flight 12 of 12). Release order: the website first (the previous website
refuses WebP covers), then Core; each needs the owner's approval. The health check requires
schema 55.

**Visual email studio, shared media library and certificate email delivery (Development
Cycle 5, December 5, 2026, Muscat):** ADR 0043, migration `0053_media_library` (requires 0052).
_Email templates_ open in a three-panel studio: elements, sections, reusable headers and footers,
dynamic fields and library images dragged (or clicked) onto a live canvas drawn by the sending
renderer, with drop indicators, reordering and moves between sections, and a properties panel;
English only, Arabic only or both (shared header once, English body, Arabic body right to left,
shared footer once), previewed on desktop and phone widths. _Administration → Storage & media_ is
one media library for emails and certificates: images checked and re-encoded by sharp (SVG
screened and rasterized), stored in Vercel Blob with a web copy and a thumbnail, metadata, owner and
usage in Postgres; the application's own storage limit, largest upload, warning level, formats and
uploads switch; usage, largest and recent files; rename, categorize, describe, and delete only
what nothing uses. The Certificate Studio has an Images tab and a library background picker;
library images print in the PDF. The Email Centre selects recipients with checkboxes ("Select all
matching", untick, or tick one by one) and shows the database's count of final recipients.
Certificate emails show sent (accepted), delivered (webhook) or failed (bounces and complaints
too), and "Profile and email" needs `certificates.email_send`. Six permissions (`media.view`,
`media.upload`, `media.edit`, `media.delete`, `media.settings`, `certificates.email_send`),
backfilled from the design, publishing, managing and issuing permissions. The old email-only and
certificate-only image uploads are removed. Tested locally: database, unit, the full suite (1012
passed, 3 skipped), browser tests of the main workflows, type-check and lint; rehearsed on a seeded 0052 database
(0.1 s, pre-flight 3 of 3, post-flight 10 of 10). **0052, then 0053, were applied to staging on
2026-12-05** with the owner's authorization (backups `staging-pre-0052-20261205-222902` and
`staging-pre-0053-20261205-223056`; pre-flights all checks; one transaction each with its history
row, 7.9 s and 6.9 s; post-flights 12 of 12 and 10 of 10). Committed together with event
communications and pushed to `salim`; merging into `main` is the owner's step. **No Vercel Blob
store connected (`BLOB_READ_WRITE_TOKEN`); no real upload or delivery test yet; production
untouched**: all need the owner's approval. The health check requires schema 53.

**Event communications (December 5, 2026, Muscat):** ADR 0042, migration
`0052_event_communications` (requires 0051). Each event's page has a **Communications** tab:
twelve kinds of email (date or time changed, location changed, reminder, registration
confirmation, waitlist, promoted from the waitlist, cancelled, postponed, registration reopened,
announcement, check-in reminder, post-event message), each with its own published Template Studio
template, language, recipients and custom text; send now, schedule or save a draft, with a preview
of the real recipients and the email; reminder rules (7 days, 24 hours, 2 hours or any time before
or after the start); confirmation, waitlist and promotion emails sent automatically only when
turned on; a history with real delivery states (draft, scheduled, queued, sent as accepted by the
provider, failed, not sent with the reason), each recipient's state, and retries that never email
anyone twice. Saving a new date or location of an event with participants now opens a dialog
(old and new values, notify or not, template, recipients, preview) and reports exactly what was
queued; the old fixed text that promised an email is gone, and moves no longer queue the ADR 0035
notice by themselves. Event emails are Email Centre campaigns with an event, sent by the same
dispatcher, budget and Resend transport; twelve default event templates are seeded. Six
permissions (`events.comms_view`, `comms_send`, `comms_reminders`, `comms_templates`,
`comms_history`, `comms_retry`), backfilled from `registrations.view` and `events.edit`.
Tested locally: 13 new database tests under the real roles, unit tests, the full suite (989
passed, 3 skipped), type-check and lint; rehearsed on a seeded 0051 database (0.1 s, post-flight
12 of 12). **Applied to staging on 2026-12-05** with the owner's authorization, before 0053 (see
above), and committed with it. **No real delivery test yet; production untouched**: both need the
owner's approval.

**Email Template Studio, event recipients and certificate email templates (December 4,
2026, Muscat):** ADR 0041, migration `0051_email_template_studio` (requires 0050). _Email Centre →
Email templates_ (`/admin/communications/email/templates`) is a library (search; status, purpose
and owner filters) and a block editor for templates owned by the Society, a committee or a team:
headings, text, buttons, images and logos, dividers and spacers in header, body and footer
sections, reusable header and footer templates, theme and block styles, English and Arabic with
direction, desktop and mobile preview, drafts, immutable published versions, duplicate, archive and
restore. The composer uses a published template with English and Arabic custom text; fields a
message cannot supply are warned about and refused when queuing (`FIELDS_UNAVAILABLE`).
Recipients can be chosen by event (registered, attended, registered but did not attend,
open-attendance participants, or all), without a search term, and resolved by the server. When
issuing certificates by profile and email, a published template is chosen and previewed with the
first recipient; failed certificate emails are retried without reissuing. Seven permissions
(`email.templates`, `email.templates_publish`, `email.audience_society`,
`email.audience_events`, `email.history`, `certificates.email_templates`,
`certificates.email_retry`), each backfilled from the closest existing one, so nobody loses
access. Tested locally (database, unit and the full suite, 968 tests); no browser test was run.
**0051 was applied to staging on 2026-12-04** with the owner's authorization (backup `staging-pre-0051-20261204-152600`; pre-flight all checks; one transaction with its history row, 6.0 s; post-flight 10 of 10: the seven
permissions backfilled for every holder with the same scope, the default certificate template
published, the new tables closed). Committed (`e7c18ad`), pushed to `salim` and merged into
`main` (PR #22); production needs the owner's approval.

**Email delivery through Resend (December 3, 2026):** ADR 0040, migration 0050, applied to staging
on 2026-12-03 with the owner's authorization and pushed to branch `salim`. No environment has the
Resend variables yet.

**CURRENT — public statistics and the public leadership sections (December 1, 2026, Muscat):**
ADR 0039, migration `0049_public_statistics` (requires 0048). The home page's members, visitors,
projects and events, the About page's events, projects, members and leadership members, and the
About page's annual record now come from Core (`GET /v1/statistics`), replacing the demonstration
figures and sample record. Statistics Management — إدارة الإحصائيات (`/admin/statistics`) edits a
draft: each statistic Automatic, Manual, Combined (a verified historical value up to a date plus
the platform after it, so nothing is counted twice) or Hidden; the annual record from the
foundation year (manual, unknown never zero, hidden years and figures, notes, restore automatic);
each page's sections, order, visibility, English and Arabic labels and the chart; a preview of the
saved draft and of what is published; publish or discard, audited. `statistics.view` and
`statistics.manage` (Board Administration, Technical, assignable to committees and teams).
Website visits are counted once a day per browser (`POST /v1/visits`) by a salted hash deleted
after two days. The home and About leadership sections show the Board Administration's appointed
leaders (Chief first). Tested locally (database, unit, route, website and browser). **0049 was applied to staging on 2026-12-01** with the owner's authorization (backup
`staging-pre-0049-20261201-224511`; 7.0 s; post-flight 7 of 7: on staging the home page shows 10
members, 1 project and 11 events), and the work was committed and pushed to branch `salim` (not
`main`, so nothing deploys). Production, and deploying, need the owner's approval.

**CURRENT — committee and team membership without approval (November 30, 2026, Muscat):** ADR
0038, migration `0048_automatic_committee_membership` (requires 0047). A registration's committee
or team choice is kept with the application (no join request) and the member joins that roster,
with the team, when the membership starts; the committee page lists registrants still joining and
no longer has an Approve / Decline card. Every pending join request is closed by 0048 (accepted, or
declined with a rejected application) and kept as history. From the profile's new "Committee &
team" card (English and Arabic), members join a committee, change or leave their team, move to
another open committee, or leave: no approval, re-checked in the database, audited, and refused
while they hold a Chief or Assistant Chief appointment there. Leadership and dashboard access never
change. The member filters' Teams now match roster members, and the member's administration page
names each roster place's team. Tested locally (database, unit, route, website and browser).
**0048 was applied to staging on 2026-11-30** with the owner's authorization (backup
`staging-pre-0048-20261130-231743`; 6.2 s; post-flight 10 of 10), and the work was committed and
pushed to branch `salim` (not `main`, so nothing deploys). Production, and deploying, need the
owner's approval.

**CURRENT — Technical Team committee removed, certificate member filters, discipline optional
(November 30, 2026, Muscat):** ADR 0037, migrations
`0046_remove_technical_committee_and_optional_discipline` (requires 0045) and
`0047_optional_profile_discipline` (requires 0046). The Technical Team
committee is deleted by 0046, which first refuses if it still has events, projects, certificates,
email campaigns, manager grants, teams, roster places or leadership; it removes the committee's
join requests and permission rows, keeps its audit rows (the audit's foreign key to committees is
dropped) and records one `committee.deleted` row. The Technical access level is unchanged.
On staging (read-only, 2026-11-30; pre-flight passed) the committee has three pending join
requests and seven audit rows, nothing else. The certificate Members method refused every request without search text
(`!text("")` is true in `memberAudienceAction`) and showed the event form's validation message;
an empty search is now valid, certificate screens use certificate wording, and the filters are
open from the start. `/register` no longer asks for a discipline (website, Core validation and
the submission routine). In the profile it is optional (0047): members add, change or clear it
("No discipline"); the Email Centre and certificate filters, member administration and the
public pages keep using it. Tested locally (database, unit, route, website and browser). **0046 was applied to staging on 2026-11-30** with the owner's
authorization (backup `staging-pre-0046-20261130-222054`; pre-flight all checks; 6.7 s;
post-flight 10 of 10: the committee gone from registration options and the leadership tree, its
three join requests removed and named in the audit row, both Technical grants unchanged), and
**0047 the same day** (backup `staging-pre-0047-20261130-223931`; 6.3 s; post-flight 5 of 5,
every member's discipline unchanged). Committed and pushed to branch `salim` with the owner's
authorization (not `main`, so nothing deploys). Production, and deploying, need the owner's
approval.

**CURRENT — registration in two steps with committee enrollment (November 29, 2026, Muscat):**
ADR 0036, migration `0045_committee_enrollment` (requires 0044). The registration page's note
and result could contradict each other (the note read settings cached up to three times; the
result followed the actual submission): the note is now read fresh and steps aside once the
result screen speaks, and the result states the membership, the account and the committee
request separately. `/register` has two steps: the unchanged form, then the committees and teams
as cards with a searchable choice, a dependent team choice and "Join the Society only". Every
committee and team is open or closed for registration (Board Administration closed by default),
with Arabic names and descriptions editable on the dashboard; the choice is checked at
submission and stored as a join request that committee managers approve onto the roster. Tested
locally (database, unit, route, website and browser). **0045 was applied to staging on
2026-11-29** with the owner's authorization (backup first; pre-flight 5 of 5, 16.4 s, post-flight
12 of 12). Production, and deploying, need the owner's approval.

**CURRENT — event rescheduling, certificate member filters and Email Centre permissions
(November 29, 2026, Muscat):** ADR 0035, migration `0044_event_reschedule_and_email_permissions`
(requires 0043). An event with registrations can now move to a new future date: registrations and
attendance are kept, a scheduled check-in session moves with it, every confirmed or waitlisted
participant gets one bilingual notice through the Email Centre's transport (replaced if the date
moves again before sending, skipped if the date returns to what they know), and each move is
audited as `event.rescheduled` and summarised on the event page. The certificate Members filters
failed on staging because 0043 was not applied there (42883); the finder now reports
`SCHEMA_OUTDATED` with Try again, empty and loading states, and caches the filter options. The
Email Centre's `email.send` is split into `email.view`, `email.compose`, `email.send` and
`email.manage`; a message belongs to the Society or one committee and a committee's message
reaches only its members; everyone who held `email.send` keeps every ability. Tested locally
(database, unit, route and browser). **0043 and 0044 were applied to staging on 2026-11-29**
with the owner's authorization, after a full backup (0043: pre-flight 5 of 5, 10.4 s,
post-flight 11 of 11; 0044: pre-flight 5 of 5, 20.6 s, post-flight 10 of 10). Production, and
deploying, need the owner's approval. The code and migration were committed to branch `salim`
as `ae18a0b` and pushed (2026-11-29 09:33, not by the assistant); the later documentation and
browser-spec updates are uncommitted.

**CURRENT — members for certificates, page states and the live leadership tree (November 28–29,
2026, Muscat):** ADR 0034, migration `0043_member_audience_and_leadership` (requires 0042). The
certificate issue page's "One person" method is now "Members": the Email Centre's filters (shared
component and one shared database definition), a name or email search, and adding one member or
every match. The website's `config/site-features.json` sets every page to enabled, Coming Soon or
disabled (disabled pages leave the navigation and show the Not Found page); Disciplines is Coming Soon.
`/leadership` draws the real tree from `GET /v1/leadership` (current appointments; the Board
first), with leaders' photos served only while they lead and a public profile per leader at
`/leadership/{id}`. Tested locally (database, unit, route and browser). **0043 was applied to
staging on 2026-11-29** with the owner's authorization (see the entry above).

**CURRENT — certificate management (Development Cycle 3, November 24–28, 2026, Muscat):** ADR
0033, migration `0042_certificates` (requires 0041). An independent, society-wide module:
`/admin/certificates` (overview, React Konva Template Studio, issuing for events, projects,
individuals and CSV/Excel lists, issued certificates with revoke, reissue, retry and resend,
settings, history), automatic attendance certificates per event, PDFs rendered on demand from
each certificate's frozen record (nothing stored), delivery to the profile or profile and email
(external recipients get a time-limited link; email stays off until a provider is chosen), the
website's Certificates Center, profile card, public verification by number or QR and link
download. Nine `certificates.*` permissions in the existing system. Backgrounds use the existing
event bucket; the Asset Library and Vercel Blob stay inactive. Tested locally (database, unit,
route and browser). **0041 and 0042 were applied to staging on November 28** with the owner's
authorization (0041: pre-flight 9 of 9, post-flight 12 of 12; 0042: pre-flight 9 of 9,
post-flight 16 of 16; full logical backup first, `docs/how-to/migrations.md`). Production is
untouched. Nothing is committed, pushed or deployed.

**CURRENT — smart QR attendance (Development Cycle 3.1, November 24, 2026, Muscat):** ADR 0032,
migration `0041_smart_qr_attendance`. Per-event attendance settings (registration required or
open; scheduled start and end; pause, resume, close), walk-ins recorded as registrations, members'
own short-lived pass (`GET /v1/me/attendance-pass`, shown on the website's profile and attendance
page) scanned by organizers from the dashboard (camera or handheld scanner), live statistics,
walk-in filters, CSV and Excel export, and the attendance history. Permissions are unchanged
(`registrations.view` reads, `registrations.manage` acts, per committee or society-wide). Tested
locally (database, unit and browser). **0041 was applied to staging on November 28** with the
owner's authorization, together with 0042. Nothing is committed, pushed or deployed.

**CURRENT — permission management covers the groups you lead (November 24, 2026, Muscat):**
ADR 0031, migration `0040_permission_management_own_groups`. The owner's Board Administration
Chief could change every committee and team except the three they lead, because ADR 0027 refused
`SELF_CHANGE`. The owner removed that restriction: holders of `permissions.manage` change any
group, their own included, up to full access; the audit marks those changes `ownGroup`. Tested
locally (database and browser) and **applied to staging on November 24** with the owner's
authorization (pre-flight 4 of 4, post-flight 9 of 9). Also fixed: dashboard forms submitted before the page's JavaScript was ready sent
`Origin: null` under the global `no-referrer` policy and Next.js refused them ("Invalid Server
Actions request", seen on the owner's dev server and reproduced locally); `app/admin/layout.tsx`
now gives every dashboard page `same-origin` referrer metadata, the registration export's fix.
Nothing is committed, pushed or deployed.

**CURRENT — Board manages the membership settings (November 23, 2026, Muscat):** the Account
activation card was missing for the owner because `settings.membership_policy` belonged to the
Technical level only and the owner's account is Board Administration. Migration
`0039_board_membership_settings` (owner decision, ADR 0030) gives Board that permission, so Board
and Technical change both the approval policy and account activation on `/admin/membership`.
Applied to staging on November 23 (post-flight 7 of 7). A live staging check (10 of 10) switched
the setting through its routine, registered synthetic people through the running website in both
modes (no real email sent), and erased them afterwards.

**Account activation setting and dashboard error screen (November 23, 2026, Muscat):**
ADR 0030, migration `0038_account_activation_setting`. Administrators with
`settings.membership_policy` choose on `/admin/membership` between email confirmation (default)
and immediate activation, where Core creates the registrant's account with the Auth Admin API
(no confirmation email) and the browser signs in once with a one-time token and sets its own
password. Separate from the approval policy; audited; needs `SUPABASE_SERVICE_ROLE_KEY` on Core's
server, otherwise registrations fall back to email confirmation. `app/admin/error.tsx` replaces
the generic crash page when the dashboard cannot confirm access. The admin login reload loop of
November 22 was the Turbopack dev server's "HMR hash mismatch" reload cycle, cleared by restarting
the dev server (`docs/known-gaps.md`). Tested locally (database, unit and browser). **0038 was applied to staging on November 23**
with the owner's authorization (pre-flight 11 of 11, post-flight 18 of 18); staging keeps email
confirmation until an administrator changes the setting. Nothing is committed, pushed or deployed.

**CURRENT — automatic membership approval (November 22, 2026, Muscat):** ADR 0029, migration
`0037_automatic_membership_approval`. A third approval policy, `automatic`, approves a valid
registration in the same transaction that stores it; the migration makes it the active policy
(audited as a migration). The member record still waits for the applicant's confirmed email (the
confirmation link, then `GET /v1/me/membership`); registration grants no permission, level,
committee place or leadership. The website shows "Welcome to the society" instead of "Application
received" and its wording follows `approval` from `GET /v1/membership-options`. Tested on a local
replay (9 new database tests), in unit tests and in the local browser flow (5 of 5). **0037 was
applied to staging on November 22** with the owner's authorization (pre-flight 14 of 14,
post-flight 23 of 23; `docs/how-to/migrations.md`). Production is untouched; nothing is
committed, pushed or deployed.

**CURRENT — permissions, verification settings and Email Centre (November 22, 2026, Muscat):**
ADRs 0027 and 0028, migrations `0035_configurable_permissions` and `0036_email_centre`. Every
protected operation needs a named permission; each committee and team has its own configuration,
which its approved Chiefs and Assistant Chiefs receive; personal levels keep their access through a
fixed mapping. Verification and leadership settings are editable by holders of
`settings.verification`. Communications → Email Centre builds audiences and messages; sending is
off until the owner chooses a provider and sender address. Summary, URLs, verification and
performance: `docs/permissions-and-email-centre.md`.

Staging was migrated to 0035 and 0036 on November 22 with the owner's authorization (backup,
rollback script generated from staging, post-flight 15 of 15). Development Cycle 2 (0033 and 0034,
November 20) is in `docs/development-cycle-2.md`. Nothing is committed, pushed or deployed;
production is untouched. Next: owner review, then commit, deploy Core, then the website.

**CURRENT — administration and permanent deletion (October 22, 2026, Muscat):** ADR 0024 and
forward migration `0032_administration` add a Society administration section for Board
Administration and the Technical Team: an overview and permission matrix, committees
(create, edit, archive, rosters, managers), members, and the accounts page opened to Board for
Committee Managers. Events, projects, membership records and (Technical only) whole accounts can
be deleted permanently after a preview, typed confirmation and, for people, password re-entry.
Audit rows are kept; erased accounts are pseudonymized. `npm run test:admin-flow` drives it in
the browser.

Staging was migrated to 0032 on October 22 with the owner's authorization. The rollout followed
the 0031 plan:

1. A schema comparison against a local replay and a rehearsal (25 of 25 checks).
2. A backup, then 0032 in one transaction, then post-flight checks (10 of 10, every existing row's
   fingerprint unchanged).
3. 12 of 12 end-to-end checks through the local dashboard with synthetic accounts, which were then
   removed back to the exact baseline.

Without `SUPABASE_SERVICE_ROLE_KEY` an account erasure stops at "pending" after removing the data,
by design; production needs that key for complete erasure. Production is untouched. Its database
must reach schema 32 before the release gate lets this code deploy.

**CURRENT — smart navbar and member profiles (October 21, 2026, Muscat):** ADR 0023 and forward
migration `0031_member_profiles` give members a real `/profile`. The website's navbar follows the
Supabase session: Join while signed out, and an avatar menu once signed in. An applicant gets the
menu without member privileges.

- **Edits.** Members edit their phone, year, discipline and interests, and upload or remove a
  photo. Photos are re-encoded into a new private bucket, `SUPABASE_S3_MEMBER_PHOTO_BUCKET`.
- **Corrections.** Name and student ID change only through a correction that a membership
  reviewer decides on the dashboard.
- **Feature switches.** `ESWebsite/config/site-features.json` now holds the page flags that
  `content/site.ts` reads, plus the profile switches. Core enforces its own matching
  `MEMBER_PHOTO_UPLOADS` and `MEMBER_PROFILE_EDITING`.
- **Verification.** `npm run test:profile-flow` drives register → confirm → pending → approved →
  profile → edit → photo → correction → refresh → sign out end to end on the local harness.

Staging was migrated to 0031 on October 22 with the owner's authorization. The rollout followed
the 0027–0030 plan:

1. A schema comparison against a local replay and a rehearsal (9 of 9 checks).
2. A backup, then 0031 in one transaction, then post-flight checks (7 of 7).
3. A new private `member-photos` bucket.
4. 13 of 13 end-to-end checks through the local apps with synthetic accounts, which were then
   removed back to the exact baseline counts.

Production is untouched. Deploying Core needs `SUPABASE_S3_MEMBER_PHOTO_BUCKET`. Nothing was
pushed or deployed.

**CURRENT — audit repairs (October 21, 2026, Muscat):** ADR 0022 and forward migration
`0030_attendance_reliability_and_limits` fix the audit's confirmed defects locally.

- **Check-in codes.** Codes are derived per minute in the database, so screens no longer
  invalidate each other, and each code works for three minutes.
- **Guest linking.** Guest registrations link to the member who confirmed that email.
- **Manual attendance.** Organizers record or undo it with fixed reasons, audited.
- **Rate limits.** Signed-in registration is limited per member, not per address. Guests and
  applications allow 20 per address, and old IP attempts are purged.
- **Release gate.** `npm run build` refuses, on Vercel production, a database older than the code
  or a privileged runtime role. `GET /v1/health` reports schema compatibility.
- **Diagnostics and descriptions.** Member API failures are logged with SQLSTATE only, and Core's
  public pages render description links safely.

Staging was migrated to 0030 on October 21 with the owner's authorization. The rollout covered a
backup, a rehearsal, post-flight checks, the image buckets, a rotated restricted runtime role and
16 of 16 end-to-end checks on staging (`docs/STAGING_ROLLOUT_0027_0030.md`). Production is
untouched: it needs the same plan, each step approved separately. Nothing was pushed or deployed.

**CURRENT — Projects and static page flags (October 21, 2026, Muscat):** The owner's
correction removes all unfinished dashboard/API/database page controls. ESWebsite's
existing `content/site.ts` is the sole developer-controlled flag list; Projects is
active and the other unfinished modules retain their original Coming Soon views.
ADR 0021 and `docs/api/PROJECTS.md` describe private member drafts/media, Society
Affairs/Board/Technical review, explicit approval/publication, retained public
snapshots during edits, private decision history and scoped authorization.
Forward migration `0029_member_projects` follows 0027/0028 and remains unapplied
to hosted environments. Disposable localhost migration tests were explicitly
approved. Deployment also needs a distinct private project bucket and restricted
runtime configuration. Existing branches, membership/event work and designs remain.
No push, merge, hosted mutation or deployment was performed.

**CURRENT — local event extension (October 21, 2026, Muscat):** The owner's event
handoff is implemented on the existing local feature branches, preserving the
membership commits. ADR 0020 and `docs/api/EVENT_ATTENDANCE.md` describe image
uploads, safe links, private phones, profile registration, and scoped QR attendance.
Local verification covers 558 Core tests, 97 website tests, both production builds,
45 existing browser tests (one intentional skip), and the two-app event workflow.
The event workflow uses real restricted PostgreSQL routines with synthetic local
Auth/Storage adapters; it is not hosted Supabase verification. Staging was inspected
read-only: its journal ends at 0026; 0027's function/column are absent. Apply neither
0027 nor new 0028 without approval. Deployment also needs a separate private event
bucket, matching website/CORS origins, and an `app_runtime` URL (the local configured
URL currently logs in as postgres). No push, deployment or hosted mutation occurred.
The dated handoffs below describe earlier releases.

**CURRENT — pre-domain functional verification complete (October 19, 2026, Dubai):** This note supersedes
the dated handoffs below. Work began at Core `15875f4`; the serving Core remains
`https://engsoc-platform.vercel.app`. ADR 0016 separates Landing from Core.
Core main `6e71995` passed GitHub CI `39160613952` and reached Vercel deployment
`https://engsoc-platform-59x8jkk42-eng-crafters.vercel.app`. Core deployment ID is `dpl_F5pTn1aWz6rudnq9nyTy5J9pgVeH`.
Staging includes runtime fixes `25c433d` and the CI-only
shared-fixture assertion correction `4ca9f82`.
The private GitHub repository `EngCrafters/essqu-web` preserves Landing source
`17bdcc4244f608a5b3ec8361db470ec1ae32a8c0` and is connected to the separate
Vercel project `essqu-web` (`prj_yXxcM8AlVAuARpepUJMUAo4N20AL`). GitHub reports
the `EngCrafters` namespace as type **User**, not Organization.

Staging `wnrdgnmmcdedmilnzzsl` has migration `0024_api_clients` applied through
Supabase MCP. Read-only invariants passed: forced RLS with the routine-owner
SELECT policy, runtime routine execution, no anon/authenticated/PUBLIC execution,
zero runtime table grants, and five existing registrations retained. Staging
clients and the restricted runtime are provisioned. Core and Landing serve their
explicit staging aliases. Full live run `7e31d8dd-bea1-4c25-9edc-6d83b93fc046`
passed read authentication/scope and exact DTO, visibility, precise upcoming/past
pagination, CORS and validation, all five conflict reasons, confirmed/waitlist and
duplicate outcomes, capacity-one concurrency (201/409, exactly one confirmed),
and real 429 with Retry-After 600. A real Landing browser registration returned
201 with credential-free exact payload, request-ID echo and no automatic retry.
Four anonymous success audit outcomes reconciled. Cleanup left zero fixtures and
retained the five existing staging registrations. Landing English/Arabic
desktop/mobile QA and CI passed.

Production `rbeyqrfypowyocmnmvwu` has migration `0024_api_clients`, version
`20261018200028` (October 18 UTC; completion October 19 Dubai), applied through
MCP after all seven prechecks and the successful live matrix. All eleven
application tables (ten prior plus registry) have forced RLS. The registry owner,
owner SELECT policy, verifier owner/SECURITY DEFINER/search path and execution
grants passed postflight. `app_runtime` has zero direct and effective table
privileges and is NOBYPASSRLS; anon/authenticated/PUBLIC cannot execute the verifier.
Seven registrations retained the exact pre/post fingerprint
`d6768a9e715e9e9fb4a43f63b5616214`; `register_for_event` retained fingerprint
`54ffeccd2ed187f21f420be46e95c17f`. Bogus API reads changed from 503 to 401.
Production client `ESSQU Landing Production` is active with production-only
`events:read`, installed as a Landing Production Secret. Live reads passed
401/403/200, existing public detail 200, and immediate canary revocation 401.
Landing production is Ready at `https://essqu-web.vercel.app`, deployment
`essqu-obivj77wp-eng-crafters.vercel.app`, merge
`8f5c0bffb0cf431c98777bc3d6111f014dd3db7b`, CI `39161420446` passed.
Landing deployment ID is `dpl_4Kj8rku9wS9iUUKdTwCHsaRcPU8M`.
Final actual-secret browser verification passed for English/Arabic on desktop/mobile: 16
main-route responses plus four details were 200; one upcoming/two past events,
correct direction and no overflow. The exact private key was compared in memory
against 358 loaded HTML/RSC/JS responses plus URLs/headers/storage/cookies with
zero violations; 20 canceled-prefetch bodies were separately unreadable, with no
pending scans. Four registration POSTs were aborted before network with exact
credential-free payload and request ID, generic failure guidance and no retry
within 1.2 seconds. No production registration was written. The real browser
confirmed-201 flow is proven on staging. The owner explicitly accepted the lack of a
verified managed backup **only for unchanged additive migration 0024**, after
successful live staging and concurrency checks. That prerequisite passed;
the waiver does not authorize other DDL, existing-row DML, a local dump/PII export,
a subscription upgrade or domain/Auth changes. The owner confirmed keeping
Landing under the GitHub User namespace `EngCrafters`.
The Supabase organization is Free; authenticated backup
inspection returned `backups: null`, empty `physical_backup_data`,
`pitr_enabled: false`, and `walg_enabled: true`. WAL archiving alone does not
establish a usable backup or restoration path. No backup is claimed. Production
0024 was applied under this narrow waiver; API-client provisioning is a separate
scoped operation, and no production attendee mutation was used for verification.

Independent review found 0024 byte-identical at `15875f4` and `1eac4db`:
SHA-256 `cab56a820213bf11bca3f72d0581ed3505b509de8886e66837446c81b5de5479`.
It creates only registry objects and touches no existing rows. Its final checks
cover only registry runtime table grants, runtime execution and PUBLIC execution;
pre/post checks must separately verify RLS, ownership, other execution grants and
existing data counts. The SQL has no explicit transaction wrapper; the completed
MCP application sent `BEGIN;`, the unchanged reviewed 0024 file, and `COMMIT;`
in one request, with no other DDL or migration. This makes atomicity explicit
without assuming undocumented backend transaction behavior.

Pre-domain functionality is complete. Fresh real-credential login/logout and
emailed recovery/reset were not repeated; existing leaked-password protection
and development-only advisory follow-ups remain deferred. No backup was created
and the waiver does not extend to future DDL.

Custom domains and DNS are untouched. Auth origins and host enforcement remain
unchanged. The current release checklist is
[CUSTOM_DOMAIN_CUTOVER_RUNBOOK.md](api/CUSTOM_DOMAIN_CUTOVER_RUNBOOK.md);
[PRODUCTION_CUTOVER_RUNBOOK.md](api/PRODUCTION_CUTOVER_RUNBOOK.md) retains the
production migration and credential procedure.

Final local gates for the updated runtime source passed: format, lint, migration
consistency, types, 421 unit/database tests across 44 files, and webpack build.
The browser suite passed 43 tests with one intentional skip against the updated
runtime source; the missing pinned Chromium executable was installed before that
successful rerun. Later script/test additions require their own relevant checks.
`npm audit --omit=dev --json` returned zero vulnerabilities on October 18.
The older disposable HTTP script produced expected diagnostics but uses a local
superuser and lacks assertions; it is not evidence of a hosted restricted-role run.

**FOCUSED PRODUCTION FIX (October 8, 2026):** CSV export investigation confirmed
native form POSTs sent `Origin: null` under the global `no-referrer` policy;
Vercel Host/forwarded headers and request URL were correct. Registration-only
`same-origin` metadata preserves same-site Origin without cross-site Referer.
The POST guard now uses dedicated server-only `APP_ORIGIN`, rejects missing/null
origins and mismatched Referer, and does not trust proxy hosts. Production
`APP_ORIGIN` is configured to the canonical site. Auth/scope/routines/CSV format
and UI appearance are unchanged. Fix `749cdc5` passed GitHub CI 37766411559 and
Vercel production dpl_E5bMhvFfXRz1VTwGmnoTUXujjdYp is READY. Real browser
confirmed/waitlisted downloads passed with exact private data comparison and
two correctly attributed export audit entries. Local: 256 tests and 43 browser
passes / one intentional skip. Details are in HARDENING_AUDIT_2026-10-07.md;
the prior lifecycle handoff below remains applicable.

**CURRENT (October 8, 2026):** Recovery production pilot **PASS** and Board
production pilot **PASS**, confirmed by the owner. The disposable Support test
identity has been revoked and retains no application access. It remains in Auth
for historical attribution; it has a retained grant and four audit references.
The real Support email has not been supplied. Do not reactivate the placeholder.

The focused access-lifecycle extension in ADR 0014 preserves the existing
Technical / Board / single-committee Manager hierarchy. Migration 0023 adds
atomic selected-manager replacement and serializes all access mutations. It
preserves history, rejects stale scope and competing grants, and uses the existing
UI for Auth-only onboarding, replacement and explicit account/access status.
Supported Admin sign-out needs the target session JWT; no unsupported user-ID
session revocation or automatic Auth deletion is added.

Staging and an isolated restore of a fresh production archive passed the migration
and replacement rehearsal. Migration 0023 is now applied in production; read-only
RLS reconciliation confirms Technical/Board global, Finance/Media one scope each,
and the old Support identity zero scope. A rolled-back Support mutation is denied.
Local gates pass: 232 tests, 37 Playwright passes / one intentional skip, format,
lint, types, db:check, build and diff hygiene. Lifecycle commit f2312a9 is pushed;
GitHub CI 37648796359 passed and Vercel dpl_54CPe83riFnuzwGrDMExdS4YNwyE is READY
on that SHA. Live Technical directory/details/history/onboarding/replacement
controls and mobile checks pass without production account mutations.
The sole remaining release hold is the real Support manager email, assignment
and private sign-in pilot. Final evidence is in HARDENING_AUDIT_2026-10-07.md.
Final evidence commit 730edd7 also passed GitHub CI 37649639032 and reached
Vercel READY at dpl_CFNxAJUNmNA1TFQXyH7znDrsnRVs. October 8 production smoke
checks confirm public/login/recovery/reset responses and the unauthenticated
access redirect with security headers. No application changes followed the
validated lifecycle implementation.
No landing-page migration or broad UI redesign has started.

The earlier exposed migration credential was production, not staging: rotation,
old-password rejection, affected private-store updates and log review are complete.
Resend/DNS/delivery, production RLS/grants, backup limitations and log-access 403
cause are verified. A logical restore is proven; paid leaked-password protection,
automated backup/PITR, stronger DMARC/CSP, development advisories, future directory
pagination and the external Auth/audit boundary remain documented follow-ups.

Current authority is ADRs 0012 through 0014 and ACCESS_CONTROL.md. The dated handoffs below
are historical; their old account state and open items are superseded by this note.

**AUTH + USER ADMINISTRATION (October 5, 2026):** Commit `de0a1c1` fixed
password recovery and added the Technical-only user directory at
`/admin/access` (see `docs/AUTH_AND_EMAIL.md` and ADR 0013). Recovery now lands
on `/auth/callback` (PKCE code or token-hash link), `/auth/reset` requires a live
recovery session and a confirmed password, and a root-level relay removes any
`#access_token` fragment (for example from a Dashboard-sent email) from the URL
and completes the sign-in. A production end-to-end run with a throwaway account
passed: fragment relay, callback landing, validation, password update, session
end, sign-in, and the expired-link message. Production Auth URLs were probed
(Site URL and the `/auth/callback` allow-list correct; localhost and foreign
hosts not honoured). Migrations 0021 (directory, per-user audit, secret-free
Auth admin audit) and 0022 were applied to staging then production.

**ACCESS BUG FOUND AND FIXED (0022):** the committee RLS helper read only the
legacy `request.jwt.claim.sub` setting, which Supabase's API no longer sets, so a
signed-in Technical, Board or Manager user saw zero committees and the app
showed "Administrative access not assigned". The local test harness hid it by
setting only the legacy setting. Fixed to read the JSON `request.jwt.claims`
first; the harness's `auth.uid()` stub now mirrors Supabase and
`tests/db/jwt-claims-policy.test.ts` covers it. Production was re-checked in a
rolled-back transaction under real claims: Technical 8 committees, Board 8, no
access 0. Real accounts have not yet signed in since the fix.

**PRODUCTION IDENTITIES (reconciled October 5):** Technical `hishamalhn@gmail.com`;
Board `engineeringsociety.squ@gmail.com`; Committee Managers
`unknown11110000@gmail.com` (Support & Logistics; invitation still unaccepted,
email unconfirmed), `loay1784@gmail.com` (Finance) and
`alshifa.alrawahi112@gmail.com` (Media); the last two were created confirmed
with no password and no email, so they set a password through "Forgot your
password?" once email works, or the Technical team uses a temporary password.
Forum, Evening, Relations and Society Affairs have no manager. Each assignment
is audited with an owner-directed reconciliation note.

**HISTORICAL OCTOBER 5 OPEN ITEMS (superseded by the current note above):** (1) enter the Mailtrap Sandbox SMTP credentials in
Supabase and paste the token-hash templates (`docs/AUTH_AND_EMAIL.md` sections
3-4), then run its verification checklist; Mailtrap is a sandbox only and real
delivery needs a verified domain and provider; (2) the Technical, Board and
Support users sign in to complete the pilot; (3) consider enabling Auth
leaked-password protection (advisor warning).

**ACCESS HIERARCHY INITIATIVE (October 4, 2026):** The owner has explicitly
authorized finalizing application access before any landing-page migration.
The owner initially supplied five emails, then clarified that the Support
address was a placeholder and that the Technical lead will grant the real
manager accounts later. The owner selected transferable
Technical ownership through the application, protected by a last-active-owner
database rule. ADR 0012 records this update. Migrations 0016–0019 were
rehearsed locally and on staging, then applied to production. Local gates
passed: format, lint, typecheck, 136 tests, Drizzle migration check, production
build, 20 Playwright browser tests and diff check. Commit `887a3e2` is deployed;
GitHub CI run `37192635891` passed and Vercel Production deployment
`6839336389` reached success. The follow-up archive commit `dcdd103` also
passed GitHub CI run `37193456285` and reached Vercel Ready at deployment
`dpl_EQmpvevsq94DyCDTaQWPdA5pNk5c`. The existing robot/auth UI was left
intact.
Technical and Board access rows are active and audited. The placeholder Support
grant was revoked immediately after clarification; RLS now gives it zero
visible committees, and `manager.revoked` records both states. Invitations had
already been sent to Technical and the Support placeholder; the latter cannot
access administration even if the invitation is accepted. Board Auth already
existed. Finance and Media accounts were not created or assigned. Technical
Auth confirmed and signed in after deployment at 09:44 UTC. Auth logs also show
a Board password login after deployment, but no authenticated screen checks
have been confirmed. The owner controls both inboxes but does not have both
passwords. Recovery requests between 09:59 and 10:03 UTC for both accounts were
rejected by Supabase Auth with `over_email_send_rate_limit` (HTTP 429); no reset
email was sent by those attempts. Retry through `/admin/recovery` only after the
email quota clears. Because the SSR recovery flow stores a PKCE verifier in the
requesting browser, the owner must submit each request and open its email link
in that same browser/device, then choose passwords without sharing them. An
agent-initiated recovery request would not complete in the owner's browser.
On October 5, the owner reported that a recovery email requested from the
Supabase Dashboard redirected to the site root with session tokens in the URL.
The exposed refresh session was globally signed out through Supabase Auth
(HTTP 204). Access tokens may remain valid until their expiry; the link must
not be reused. The owner should request a fresh link from the production
`/admin/recovery` page in the browser where they will open the email. No link,
token, or password was recorded in this repository.
The production pilot remains unverified; the manager pilot also needs the real
Support identity from the owner.
Migration 0020 was applied to production after backup and migration safety
checks. It renamed only the confirmed M8 smoke identity to `Legacy Events
(archived M8 smoke)`, preserved its five event and four registration IDs, and
recorded the archive with IDs, counts and timestamp. The archive path passed
local backup/restore tests; staging's four active non-smoke `Events` records
were correctly left untouched.
[ADR 0012](adr/0012-application-access-hierarchy.md) and
[ACCESS_CONTROL.md](ACCESS_CONTROL.md) record the three levels, single-committee
manager rule, eight-committee catalog, audit and rollout gates. The specification
was pushed in `b73b6ec` and GitHub CI run `37170504881` passed. Production
read-only inspection found one `Events` committee with five archived M8 smoke
events, four registrations and one active manager; staging had the same
committee ID, four events and two active managers. The owner decided to keep
`Events` isolated as legacy smoke data and to allow a different Board or
Technical actor to review. Migrations 0016–0019 and the access UI were applied
to staging on October 4. Staging now has eight
live committees, an isolated legacy row and four events, no active legacy
access, two migration revocation audits, and FORCE RLS. The old staging manager
Auth test confirms that the old account has no final committee scope. The
second migration adds a private Auth identity view because Supabase does not
retain schema `USAGE` for the custom routine owner. Production has now advanced
through 0019. Read-only checks found eight live committees, one isolated legacy
row, no active legacy grant, FORCE RLS on access/events/registrations, and
correct Technical, Board, Support-placeholder and no-role committee visibility
(8/8/0/0 after revocation).
The fresh production logical backup is stored outside the repository at
`%LOCALAPPDATA%\\engsoc-platform\\backups\\pre-access-2026-10-04.dump` (381,824
bytes). PostgreSQL 17 `pg_restore --list` found 523 archive entries, and a full
archive decode to `/dev/null` succeeded. The local migration rehearsal and
backup/restore test passed. Supabase reports WAL archiving but no listed physical
backup or PITR window; the logical archive is the confirmed recovery artifact.
Finance and Media addresses were not provisioned after the owner reserved
manager assignment for the Technical lead. No landing-page change has been made.
Production's five titles all begin `M8 release smoke`; all five remain archived,
and the four registrations use test-pattern email addresses. The controlled
archive is complete without deleting foreign-key-linked audit evidence.

See `docs/UC-02_Acceptance_and_Delivery.md` for release evidence and
`docs/UC-02_Deep_Dive.md` for the frozen behavior contract.

**HISTORICAL MILESTONE:** Finalize the access hierarchy and production pilot
before any landing-page migration. UC-02 M8 release history below is retained
as context; the old maintenance-only manager model is superseded by ADR 0012.

**SOURCE AND CHECKS:** The M8 integrity pass at `2fdc72f` delivered scoped
overview counts, bounded export, event editing guards, safe recovery guidance,
and cross-surface/revocation tests. The manager feedback fix at `0ad7809` keeps
edit and lifecycle success visible through refresh. Its local gates passed:
format, lint, typecheck, 120 tests, DB migration check, production build,
20 desktop/mobile browser tests and diff check. GitHub CI run `36765216880`
succeeded.

**STAGING:** Project `wnrdgnmmcdedmilnzzsl` has migration 0015 and
ENABLE/FORCE RLS on all ten UC-02 tables. A real `app_runtime` login could
call the scoped count routine and was denied direct event-table reads. The
deployed staging manager smoke passed counts, export, promotion, foreign-scope
denial, malformed cursor and mobile checks; its fixtures were removed.

**MAIN SECURITY AND BACKUP:** The owner selected original main project
`rbeyqrfypowyocmnmvwu`. Live inspection on September 24 corrected the stale
RLS preflight: all ten UC-02 tables had ENABLE/FORCE RLS. The prechange schema
and data dump restored in disposable Supabase Postgres 17.6; migrations
0007–0015 replayed on that restore and were then applied to main. Main routine
ownership, fixed search paths and restricted grants were checked. The owner
confirmed the first maintenance actor; the Events committee, manager grant and
matching audit row were created. Main Auth sign-in passed. The rotated main
`app_runtime` password supported a real scoped routine login while direct
event-table access was denied.

**SERVING DEPLOYMENT:** Vercel Production variables target main; unused
privileged variables and the temporary staging manager smoke variables were
removed. GitHub's Production deployment record links `0ad7809` to Vercel
deployment `dpl_4J2mcjwg8pQBDSejGqiJhXDR1Fto`, which reached Ready and
served the public alias during the main-project smoke.
The deployed main Auth session and full manager workflow passed: create,
review/self-approval denial, edit and success feedback, publish, public
confirmed/waitlisted/duplicate outcomes, scoped lists and CSV, archive,
restore and public hiding. Three synthetic events were archived; registration
and audit history is retained. The smoke harness's redundant cleanup check
failed after all workflow assertions, was corrected, and a separate read-only
archived-record verification exited successfully. Vercel's error log query
returned no errors for this deployment.

**NEXT EXACT TASK:** Have the named Technical and Board users sign in and verify
their live access. The owner must provide the real Support manager before the
manager pilot can run. The Technical lead will later create/select and assign
the Finance and Media managers through `/admin/access`; do not send invitations
or assign those roles on their behalf. Leave Forum, Evening, Relations and
Society Affairs managerless.

**PARALLEL INITIATIVE — DESIGN SYSTEM:** The owner separately authorized a
project-wide design-system pass (tokens, theming, component foundation,
restrained Canvas UI/GSAP on auth) on October 1, 2026. See
`docs/adr/0010-project-wide-design-system.md`. This is presentation-only and
does not change, weaken, or substitute for the UC-02 closure decision above —
it may land commits on `main` in the same window as this hold. See
`docs/DESIGN_SYSTEM.md` once written for the resulting conventions.
