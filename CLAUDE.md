@AGENTS.md

# Engineering Society Platform

Read this before doing anything in this repo. It's the short version of documents
that already exist and are approved. The PDFs in `/docs` are the baseline;
later explicit owner decisions recorded in ADRs and use-case specifications
supersede only the details they identify. An unresolved contradiction remains
open rather than being silently decided by implementation.

## What this project is

One shared platform replacing scattered forms, chat groups, and Drive folders.
Every member, event, and project is a permanent record. Full explanation:
`/docs/Idea_and_Requirements_Document.pdf`.

## Current status

- Phase 0 (Foundation): charter, requirements, architecture, and roles are
  done. Standards and infra (this repo) are in progress.
- **Build order has been deliberately reordered.** UC-02 (event/workshop
  announcement, registration, and an admin dashboard) is being built
  first. UC-01 (member profiles) is deferred, not cancelled, see below.
- Use case numbers are catalog IDs from the requirements document, not a
  mandated build sequence. Don't assume UC-01 must be built before UC-02
  just because of the numbering, check this section for the real order.
- **Development Cycle 2** (owner request, 2026-11-17): expanded membership
  categories, optional SQU student verification, and committee teams with
  Chief / Assistant Chief appointments. Decision record
  `docs/adr/0025-expanded-membership-verification-and-leadership.md`; summary
  `docs/development-cycle-2.md`. Migrations 0033 and 0034 (committee-level
  leadership and the request switch, ADR 0026) were applied to staging on
  2026-11-20 with the owner's authorization; production, and deploying, need
  the owner's approval. Nobody is SQU-verified automatically.
- **Dashboard improvements** (owner request, 2026-11-22): configurable committee
  and team permissions (ADR 0027, migration 0035) and the Email Centre (ADR
  0028, migration 0036). Every protected operation needs a named permission;
  personal levels keep their meaning through a fixed mapping, and approved
  Chiefs and Assistant Chiefs receive their committee's or team's permissions.
  Email sending stays off until the owner chooses a provider and sender address.
  Summary: `docs/permissions-and-email-centre.md`. Migrations 0035 and 0036
  were applied to staging on 2026-11-22 with the owner's authorization;
  production, and deploying, need the owner's approval.
- **Automatic membership approval** (owner request, 2026-11-22): ADR 0029,
  migration 0037. A valid registration is approved at once (policy
  `automatic`); the member record still waits for a confirmed email, and
  registration grants no access. Applied to staging on 2026-11-22 with the
  owner's authorization; production, and deploying, need the owner's approval.
- **Account activation setting** (owner request, 2026-11-23): ADR 0030,
  migration 0038. Email confirmation (default) or immediate accounts created
  by Core with the Auth Admin API; separate from the approval policy. Applied
  to staging on 2026-11-23 with the owner's authorization; production, and
  deploying, need the owner's approval. Migration 0039 (same day, staging)
  lets Board Administration change both membership settings.
- **Permission management covers your own groups** (owner request,
  2026-11-24): ADR 0031, migration 0040 removes ADR 0027's self-change
  restriction for holders of `permissions.manage`. Applied to staging on
  2026-11-24 with the owner's authorization; production, and deploying, need
  the owner's approval.
- **Smart QR attendance** (Development Cycle 3.1, owner request, 2026-11-24):
  ADR 0032, migration 0041. Per-event attendance mode (registration required
  or open, with walk-ins), scheduled and pausable sessions, member passes that
  organizers scan, live statistics, Excel export and the attendance history,
  under the existing registrations permissions. Applied to staging on
  2026-11-28 with the owner's authorization; production, and deploying, need
  the owner's approval.
- **Certificate management** (Development Cycle 3, owner request,
  2026-11-24): ADR 0033, migration 0042. Templates designed in the
  dashboard's studio, issuing for events, projects, individuals and lists,
  automatic attendance certificates, PDFs rendered on demand, profile and
  email delivery, public verification, nine `certificates.*` permissions.
  `public.certificates` stays as the unused placeholder. Applied to staging
  on 2026-11-28 with the owner's authorization; production, and deploying,
  need the owner's approval.
- **Members for certificates and the public leadership tree** (owner request,
  2026-11-28): ADR 0034, migration 0043. The Email Centre's member filters,
  shared with certificate issuing; `GET /v1/leadership` and leaders' photos
  for the website's `/leadership`, public only while a leader holds an
  appointment (amends ADR 0023). Applied to staging on 2026-11-29 with the
  owner's authorization; production, and deploying, need the owner's approval.
- **Rescheduling and Email Centre permissions** (owner request, 2026-11-29):
  ADR 0035, migration 0044. A future event date may move with registrations
  (kept, each participant notified once, audited; supersedes D05 on
  rescheduling). The Email Centre has `email.view`, `email.compose`,
  `email.send` and `email.manage`, scoped to the Society or a committee.
  Applied to staging on 2026-11-29 (after 0043) with the owner's
  authorization; production, and deploying, need the owner's approval.
- **Two-step registration and committee enrollment** (owner request,
  2026-11-29): ADR 0036, migration 0045. Committees and teams open or closed
  for registration (Board Administration closed by default); a registration
  may ask to join one committee or team, stored as a join request separate
  from membership and approved onto the roster by committee managers. Grants
  no position or access. Applied to staging on 2026-11-29 with the owner's
  authorization; production, and deploying, need the owner's approval.
- **Technical Team committee removed; discipline optional** (owner request,
  2026-11-30): ADR 0037, migrations 0046 and 0047. The committee is deleted
  (refused while it owns real records; its join requests and permission rows
  go, its audit rows stay); the Technical access level is unchanged.
  Registration no longer asks for a discipline; members add, change or clear
  it in their profile; the Email Centre and certificate filters keep it. The
  certificate member list works without search text. Both applied to staging
  on 2026-11-30 with the owner's authorization; production, and deploying,
  need the owner's approval.
- **Committee membership without approval** (owner request, 2026-11-30): ADR
  0038, migration 0048. A registration's committee or team choice joins the
  roster when the membership starts (no join request); members join, change
  team, move or leave from their profile, re-checked, audited, and refused
  while they lead there. Membership never changes leadership or dashboard
  access. Applied to staging on 2026-11-30 with the owner's authorization;
  production, and deploying, need the owner's approval.
- **Public statistics** (owner request, 2026-12-01): ADR 0039, migration 0049.
  Live figures and the annual record on the home and About pages, managed in
  the dashboard's Statistics Management (modes, history, display, preview,
  publish; `statistics.view` / `statistics.manage`); website visits counted
  once a day per browser with only daily counts kept; the home and About
  leadership sections from the Board Administration's appointments. Applied
  to staging on 2026-12-01 with the owner's authorization; production, and
  deploying, need the owner's approval.
- **Real email delivery through Resend** (owner request, 2026-12-02): ADR
  0040, migration 0050. `EMAIL_TRANSPORT=resend` (native fetch) for the Email
  Centre, tests, certificate emails and event notices; a shared daily budget
  (Resend free plan: 100 a day, 30 kept for Supabase Auth), queued delivery,
  provider pauses, a signed webhook for delivered/bounced/complained, a staging
  allowlist (`EMAIL_ALLOWED_RECIPIENTS`), daily Vercel Cron jobs and a Sending
  status card. Supabase Auth's SMTP settings are unchanged. Implemented and
  tested locally; 0050 applied to staging on 2026-12-03 with the owner's
  authorization; production, and deploying, need the owner's approval, and no
  environment has the Resend variables yet.
- **Email Template Studio, event recipients and certificate email templates**
  (owner request, 2026-12-04): ADR 0041, migration 0051. Designed bilingual
  templates (blocks, styles, shared headers and footers, desktop and mobile
  preview) with drafts, immutable published versions, duplication, archive and
  restore, owned by the Society, a committee or a team; dynamic fields checked
  before sending; recipients by event registration and attendance; a template
  for certificates issued by email, previews with real details, and retrying
  failed certificate emails without reissuing. Seven new permissions,
  backfilled from the closest existing ones. Implemented and tested locally;
  0051 applied to staging on 2026-12-04 with the owner's authorization;
  production, and deploying, need the owner's approval.
- **Event communications** (owner request, 2026-12-05): ADR 0042, migration 0052. Each event's Communications tab: twelve kinds of email from published
  templates, send now, schedule or draft with a preview of the real
  recipients, reminder rules, automatic confirmation, waitlist and promotion
  emails (off until turned on), and a history with delivery states and
  retries that never email anyone twice. A new date or location asks whether
  to notify and reports what was queued; moves no longer queue the ADR 0035
  notice. Six `events.comms_*` permissions backfilled from
  `registrations.view` and `events.edit`. Implemented and tested locally;
  applied to staging on 2026-12-05 with the owner's authorization;
  production needs the owner's approval.
- **Visual email studio, shared media library and certificate email delivery**
  (Development Cycle 5, owner request, 2026-12-05): ADR 0043, migration 0053
  (after 0052). A drag-and-drop Template Studio (palette, live canvas,
  properties) with a bilingual layout (shared header, English body, Arabic
  body, shared footer); one media library for emails and certificates, files
  in Vercel Blob and metadata in Postgres, with the application's own storage
  limits and a Storage & media dashboard; library images in the Certificate
  Studio; checkbox recipient selection in the Email Centre; certificate email
  delivery states and `certificates.email_send`. Six permissions backfilled
  from the closest existing ones. Implemented and tested locally; applied to
  staging on 2026-12-05 after 0052 with the owner's authorization; no Blob
  store connected yet; production needs the owner's approval.
- **Media library on a private Blob store** (owner request, 2026-12-09): ADR
  0045, migration 0054 (after 0053). Uploads with `access: private`; Core
  serves library files (`/v1/media/{id}/web` publicly for emails,
  `/admin/media/{id}/{file}` for the dashboard) and renders by asset id; the
  database hands out delivery paths, never storage URLs. Implemented and
  tested locally; applied to staging on 2026-12-09 with the owner's
  authorization; production needs the owner's approval.
- **Image upload optimization** (owner request, 2026-12-09): ADR 0044,
  migration 0055 (after 0054). One image pipeline with `profile`, `event`
  and `project` profiles: uploads up to 10 MB, WebP within each profile's
  size and dimensions, metadata stripped, card and thumbnail copies, only
  optimized files stored. The media library and certificate assets keep
  their own rules. Implemented and tested locally; 0055 applied to staging
  on 2026-12-09 (after 0054) with the owner's authorization; the website
  must deploy before Core; production needs the owner's approval.
- **Universal registration forms, phase 1** (owner request, 2026-12-09): ADR
  0046, migrations 0056 and 0057 (two transactions). Registration forms own
  registrations: every event has exactly one (backfilled), and a form may
  belong to a project or stand alone. Builder with conditions, pages, files
  and teams, versions, templates, review, waitlists, exports, eight
  `forms.*` permissions; the website renders forms on event pages and at
  `/forms/{id}`. One registration engine; the event routines are its
  wrappers. Phase 2 generalizes attendance, communications and certificates
  to forms. Implemented and tested locally; 0056 and 0057 applied to staging
  on 2026-12-10 with the owner's authorization; Core and the website are not
  deployed; production needs the owner's approval
  (`scripts/rollout/README.md`).
- **Registration forms, phase 2** (owner request, 2026-12-10): ADR 0047,
  migration 0058 (after 0057). Attendance, communications and certificates
  work on registration forms: the form is the context and the event optional,
  with the event routines as wrappers over its form. Forms without an event
  have an activity (dates, place) and an attendance switch; review emails
  (received, accepted, not accepted; off until turned on); certificate rules
  (disabled, manual, on acceptance, attendance or completion) and an
  organizer-set completion mark; five `attendance.*` permissions backfilled
  from the registrations ones, `events.comms_*` and `certificates.*` cover
  forms. Implemented and tested locally; 0058 applied to staging on 2026-12-10
  with the owner's authorization; Core and the website are not deployed;
  production needs the owner's approval.
- **Permanent certificate deletion** (owner request, 2026-12-11): ADR 0048,
  migration 0059 (after 0058). Issued certificates can be deleted for good
  (one, a selection or what the list's filters select), separately from
  revocation, under a new `certificates.delete` permission given to the
  levels that already delete events; the record, its links and verification
  go, the audit stays. An event can be deleted once its certificates are gone.
  Implemented and tested locally; 0059 applied to staging on 2026-12-11 with
  the owner's authorization; Core is not deployed; production needs the
  owner's approval.
- **Past dates and bilingual event content** (owner request, 2026-12-11): ADR
  0049, migration 0060, and ADR 0050, migration 0061 (after 0059, in that
  order). Events may be created, moved and published with any date from 1980
  to 2100; registration still closes when an event starts; a past draft stays a
  draft until published, then lists under Past Events; organizers add
  participants to a published event that has started (attended or not, no
  automatic email). Titles and descriptions in English and Arabic, at least
  one title, each language falling back to the other; `title` and
  `description` stay the display text. Field-by-field validation messages.
  Implemented and tested locally; 0060 and 0061 applied to staging on 2026-12-11 with the owner's authorization; Core and the website are not deployed; production needs the owner's approval.
- **Event end time and schedule changes** (owner request, 2026-12-11): ADR
  0051, migration 0062 (after 0061). An optional end time; an event's schedule
  and capacity can change before, during or after it, with registrations,
  attendance and certificates kept; a started event moved to a future date
  keeps its registration closed until reopened in the form's settings;
  check-in windows are never revived; the dashboard confirms the change;
  every change audited. Implemented and tested locally; 0062 applied to staging on 2026-12-11 with the owner's authorization; Core and the website are not deployed; production needs the owner's approval.
- **Google Forms import** (owner request, 2026-12-11): ADR 0052, migration 0063
  (after 0062). A Google Form's structure — from a link, a connected Google
  account with read-only Forms access, or a JSON export — reviewed, edited and
  reordered in the dashboard, then saved as a new draft form or into a form's
  working copy (appended or replacing; answered questions protected). Never
  publishes; audited; no new table, column or permission. Implemented and
  tested locally; 0063 applied to staging on 2026-12-11 with the owner's
  authorization; Core is not deployed; production needs the owner's approval.
- **Event registration methods** (owner request, 2026-12-12): ADR 0053,
  migration 0064 (after 0063). Each event registers through its ESSQU form,
  an external link, email, or not at all; the form and its responses are kept
  whatever the method, and sign-ups made elsewhere are never counted. Team
  leaders copy what to collect from teammates; event descriptions render with
  each block's language and direction; a wider event editor and sectioned
  form settings. Implemented and tested locally; 0064 applied to staging (the
  live database) on 2026-12-12 with the owner's authorization; Core and the
  website are not deployed.
  **Note (2026-12-12):** the Supabase project called staging in this file
  serves the public sites (`docs/known-gaps.md`), so applying a migration
  there changes live data.
- **Committee and team names from the database** (owner request, 2026-12-14):
  ADR 0054, migration 0065 (after 0064). The leadership tree, events and a
  member's leadership roles also send each committee's Arabic name from
  `public.committees.name_ar`; the website keeps no committee names of its
  own. No table, column, row or grant changes. Implemented and tested
  locally; not applied or deployed. Release order: the website, then 0065
  (owner approval), then Core.

## Current build decision: event registration without member accounts

Registering for an event must work with **no member profile in
existence yet**, since UC-01 hasn't been built. This is a real schema
decision, not just a priority change:

- `registrations.memberId` changes from `NOT NULL` to **nullable**.
- New fields on `registrations`: `attendeeName` (text, required),
  `attendeeEmail` (text, required). This is how a registration captures
  who the person is without a Member row.
- When UC-01 eventually ships, a person can link their past registrations
  to their new member profile (likely matched by email). That linking
  flow is not built yet, don't build it speculatively now, just don't
  make a schema choice that blocks it later.
- Every place that currently assumes `registration.memberId` is always
  present (certificate generation, attendance display) needs to handle
  the null case. Check before assuming.

This was considered against creating a separate `Attendee` entity instead
of touching `Member`'s relationship. Rejected: it adds an entity now that
would likely get merged into Member later, schema churn without real
benefit at this stage. Keeping one `Registration` table with optional
`memberId` is the smaller, more honest change.

## The admin dashboard, new scope

Committees need a view to manage events and see who's registered, this
is new scope beyond what UC-02's original spec covered (which only
described the public-facing announce-and-register flow). Before building
it:

- Read the existing `docs/UC-02_Deep_Dive.md` and its data/security and
  acceptance/delivery companions. They now specify the dashboard.
- At minimum it needs: event list (draft/published/full), create/edit
  event, and a per-event registration list with attendee count.
- Committee-scoped access and event-scoped CSV are specified there.
  ADR 0012 supersedes the original O-01 reviewer choice: a different active
  Board or Technical user reviews when review is required.

The UC-02 specification freeze passed at commit `9c5b733` and CI verified it.
The authentication/access-control milestone and pre-domain API release are
complete. Core API v1 and the independently maintained Landing are integrated
through their Vercel URLs. Custom-domain cutover is deferred by the owner.
Earlier UC-02 milestones were implemented in dependency order; use
`docs/CURRENT_WORK.md` and `docs/api/PRE_DOMAIN_RELEASE_REPORT.md` for current
evidence, existing limitations and the later domain-cutover checklist.

## How we work

Codex is the primary technical implementation agent and owns routine
engineering work end-to-end. The historical team-learning model remains in
`/docs/Phase0_Team_Playbook.pdf`; its former branch/review process is
superseded for current development by
`docs/adr/0007-direct-main-development-workflow.md`.

When working with a contributor who is still learning: favor small,
well-explained changes over large ones. Explain _why_, not just _what_, in
plain language, they are learning the system as they go, not just shipping
code. Do not touch files outside the current use case's scope without
flagging it first.

## Stack

- **Next.js** (App Router, TypeScript, Tailwind), deployed on **Vercel**.
- **Supabase**: Postgres database, authentication, and file storage, all in
  one project.
- **Drizzle ORM** for typed database access — schema in `db/schema.ts`,
  client in `db/index.ts`.
- **Resend** for transactional email.

Supabase's MCP server is connected in Claude Code for this project, so
Claude can inspect the schema, run queries, and manage auth/storage
directly, ask it to check something in the database rather than opening
the Supabase dashboard.

Full reasoning for every choice, including the earlier Cloudflare-based
stack this replaced and why: `/docs/Technical_Blueprint.pdf`.

## Data model

`db/schema.ts` describes the implemented schema. The historical ER diagram in
`/docs/Technical_Blueprint.pdf`, Part 2, predates nullable Member links.
`docs/UC-02_Data_and_Security.md` is the UC-02 ER addendum and approved data
contract; the UC-02 migrations through 0015 are applied to staging and the
selected main project.
See ADRs 0004 and 0008. A target specification is not proof that the live
database or applied migrations already match.

**Never add a column or table that isn't backed by a written decision.** If
a feature needs new data, that's a new entry in the ER diagram and a short
ADR note first, then a schema change. Not the other way around.

## Standards

These are enforced by tooling, not just written down, see `.husky/` and
`.github/workflows/ci.yml`.

- Git: work directly on `main` using small,
  [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`,
  `fix:`, `docs:`, etc.). A commit that doesn't follow this format is rejected
  locally by the `commit-msg` hook before it's even made.
- `npm run lint` runs automatically before every commit (`pre-commit` hook).
  Before a meaningful push, Codex self-reviews the diff and runs the relevant
  lint, type-check, tests, migration/RLS validation, and production build.
  CI repeats the required checks on every push to `main`.
- Pull requests are exceptional, not routine. The optional template remains
  available for an exceptional collaboration change; it is not a merge gate.
- Every module/feature gets a short `README.md` in its folder: what it does,
  how it connects to the rest of the system.
- Separate environments: never run migrations or seed data against
  production.
- Role-based access: a committee can only manage its own events and data.

Deployment runs through Vercel's GitHub integration: a push to `main`
deploys production. Inspect GitHub Actions and the Vercel deployment after
every meaningful push; diagnose and repair failures without adding a second
deployment pipeline. Preview deployments for exceptional PRs are optional.

## Prompting practices

When asking Claude (chat or Claude Code) to build or change something in
this repo, a good prompt does three things: names the UC number, says what
"done" looks like, and says what NOT to touch.

Weak: _"add event registration"_
Better: _"Implement UC-02's public registration flow (see the use case's
main flow). Done means an event can be published, a visitor can register
with just name and email, no login required, and a confirmation is shown.
Don't build the admin dashboard yet, that's separate scope."_

The second version gets a smaller, more correct diff, because Claude isn't
guessing at scope. This matters more, not less, when the person prompting is
still learning, a vague prompt produces a plausible-looking answer that's
easy to accept without noticing it drifted from the actual use case.

If you're not sure what "done" looks like for a piece of work, that's a sign
to go re-read the relevant doc in `docs/` before prompting, not a sign to
prompt vaguely and see what comes back.

## System design principles

These come directly from the ER diagram and ADRs in
`docs/Technical_Blueprint.pdf`, restated here as working rules:

- **The data model is the contract.** A feature that needs new data updates
  the ER diagram first, then the schema, then the code. Never the reverse.
- **No silent duplication.** If a fact already lives somewhere, don't store
  it again elsewhere "for convenience." Two copies of a fact will
  eventually disagree.
- **Open decisions stay open, not guessed at.** If a doc marks something as
  an open decision, implementing around it with an assumption is how the
  schema ends up needing to change later. Flag it instead.
- **Match the use case's main flow step for step.** The order in the
  document is deliberate. If the real implementation needs to diverge,
  that's a conversation and a doc update, not a quiet judgment call.
- **Every phase gate is real**, but **build order within a phase can be
  deliberately chosen**, as it was here. What's not allowed is silently
  drifting from the documented order, it has to be a stated decision,
  written down, same as this one was.

## Working with Claude Code specifically

- Follow the same direct-main workflow as Codex: self-review, validate,
  commit coherent changes to `main`, push, then verify CI and Vercel.
- Do not routinely create branches or PRs, and do not wait for routine human
  approval. Use the optional PR template only for exceptional collaboration.
- If scope or product policy is genuinely ambiguous, use the approved docs;
  do not silently invent a decision.

## Skills

`.claude/skills/implement-use-case/` encodes how any UC gets built. More
skills will be added here over time for specific domains, UI and design
conventions, testing patterns, and so on. When a new skill is added, it
should read the docs in `docs/` the same way this file does, treat them as
the source of truth, not duplicate or contradict them.

## Use cases

All seven live in `/docs/Idea_and_Requirements_Document.pdf`. Each has
actors, precondition, trigger, main flow, alternate/exception flow, and
postcondition, plus a workflow diagram. When implementing a use case, match
its main flow step for step. If the real behavior needs to differ from the
document, that's a conversation with the technical lead and a document
update, not a silent code change.

Currently active: **UC-02, Website event & workshop announcement +
registration, plus the new admin dashboard scope described above.**
UC-02's original spec is in `/docs/Idea_and_Requirements_Document.pdf`;
its implementation deep dive is `docs/UC-02_Deep_Dive.md`. The current
specification gate applies to all additional UC-02 functionality, not just
dashboard work. Follow its owner-decision register and freeze checklist.
`docs/CURRENT_WORK.md` is the short-form handoff state (current milestone,
last commit, next exact task) — read it first when resuming this work.

**UC-01 (member registration & profile) is deferred, not cancelled.** Its
existing deep-dive doc (`/docs/UC-01_Deep_Dive.pdf`) is still accurate for
when that work resumes, nothing in it needs to change because of this
reordering.

**UC-01 membership applications: started by explicit owner direction
(October 20, 2026).** The owner's written request directs this work, which
differs from the line above; the mismatch is recorded here rather than
silently resolved. Registration goes through SQU ID verification,
review and approval instead of the deep dive's direct creation (ADR 0017,
`docs/UC-01_Membership_Applications.md`); ID cards go to private Supabase
Storage (ADR 0018). It is on branch `feat/uc01-membership-applications` and is
not deployed; `docs/UC-01_Staging_Rollout.md` is the prepared, unapplied
staging plan. The approval policy
and the other open decisions in ADR 0017 wait on the owner. UC-02 stays the
active line until the owner moves it.

### How this line gets updated

This "Currently active" line is the single source of truth for what should
be worked on. **It does not update itself.** Nothing in this repo watches
for a use case finishing and moves this line automatically, that only
happens when someone deliberately edits this file.

- **Before starting work**: confirm what's being asked matches this line.
  If someone asks for a different use case than what's listed here, stop
  and flag the mismatch rather than assuming the line is just stale and
  proceeding anyway.
- **Before closing out a use case**: check its definition of done in the
  matching deep-dive doc. Every box needs to be checked, not just "the
  code runs."
- **Closing a use case includes updating this line**, in the same coherent
  commit that finishes the last piece, or a dedicated `docs: move to UC-0X` commit
  right after. A use case isn't actually closed until this file says so.

## Row-level security is not optional

Any table reachable through an anon-key client (the marketing/public data
layer) is protected by Postgres Row Level Security, not by application
code being careful. This has caused real confusion before, RLS fails
silently, a missing or wrong policy just returns empty results, not an
error, so treat it as a required, tested part of the schema, never an
afterthought.

Rules:

- **Policies ship in the same migration as the table or column they
  protect.** A public-facing table without its RLS policies in the same
  commit is not done, don't add "write the policy later."
- **Every public-facing table needs an automated test that runs as the
  anon role specifically**, not the privileged service connection. The
  test must prove both directions: what anon is allowed to do, and at
  least one thing it's correctly blocked from doing (e.g. reading a draft
  event, or writing to a field it shouldn't touch). A migration without
  this test is not done either.
- **Document each policy next to the field comments already in
  db/schema.ts**, in plain language: what it allows, for which role, and
  why. Someone should be able to read the schema file and understand the
  access rules without reverse-engineering the SQL.
- **If a query using the anon client returns unexpectedly empty, check
  the policy before assuming the data is missing.** This is the most
  common failure mode with RLS, silent, not an error, easy to mistake for
  a data problem when it's actually a permissions one.

## Developer documentation

The developer manual starts at `docs/README.md` (setup, architecture, API, database,
permissions, operations, integration with the public website). Update the documents listed
in `docs/maintenance.md` in the same change as the code they describe.
