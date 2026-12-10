# Handoff: Universal Registration Form Builder (Phase 1 complete, on staging)

Written 2026-12-10 for whoever continues this work in a fresh chat. Everything below was checked
against the working trees at the time of writing. **Phase 1 is committed and pushed to `salim` in
both repositories, and 0056 and 0057 are applied to staging (2026-12-10). Nothing is deployed;
production is untouched.**

## 1. Objective

The owner asked (pasted brief "Engineering Society Platform — Universal Registration Form Builder")
to replace the fixed event registration (name, email, optional phone) with a reusable, Google-Forms
style **Registration Form** that is its own platform object. A form can be:

- linked to an **event**;
- linked to a **project**;
- **standalone** (recruitment, volunteering, general applications).

It must support:

- **Building:** a drag-and-drop builder, English and Arabic, conditional logic, team registration,
  file uploads, and a template library.
- **Responses:** filters, search, individual view, bulk actions, approval or automatic acceptance,
  waitlists, and CSV or Excel export.
- **Integration:** the existing Attendance, Email/Communications and Certificate engines, plus the
  member, permission and export systems.

The full brief (16 sections, testing list, constraints) was pasted in the chat; its key
constraints are in section 9 below.

## 2. Decisions made in this chat

The owner answered three questions on 2026-12-09.

1. **Generalize the engines to forms.** Attendance (sessions, QR, walk-ins), event communications
   (settings, reminder rules, automatic emails) and certificate automation are keyed to events
   today. They will be **refactored to work on registration forms**, so a standalone form has them
   without an event. They must be **generalized, not duplicated or rebuilt** (no second attendance,
   email or certificate system).
2. **Public forms render on the main website (ESWebsite) through Core's API.** An event page shows
   its event's form; a standalone or project form gets its own page (`/forms/<id>`). Core serves
   definitions and takes submissions; the website never decides rules.
3. **Two phases with a review stop.**
   - **Phase 1:** forms as the owner of registrations, versioning, migration of existing events,
     the builder, public forms, responses with review and export, teams, templates and
     permissions, fully tested. **Stop and report to the owner.**
   - **Phase 2:** the attendance, communications and certificate integrations, i.e. the engine
     generalization.

Architecture that follows from these, recorded in
[ADR 0046](../adr/0046-registration-forms.md):

- **The registration form is the common integration point.** `private.registration_forms` owns
  registrations; `public.registrations` stays the **one** registration table (no second
  registration system).
- **Every event has exactly one form.** A trigger creates it with the event, and the migration
  backfilled one per existing event. Each registration names its form and the version it
  answered. `registrations.event_id` is now nullable and set exactly for an event's form.
- **Phase 1 ownership split.** An event's form takes three things from its event: **capacity,
  phone requirement and closing time** (the event start). Everything else is the form's own:
  acceptance, waitlist, team mode, audience, opening time, questions, confirmation text and
  edit/withdraw. Phase 2 moves the remaining event-owned rules onto forms.
- **One registration engine.** `private.form_register_core` decides every registration. The old
  event routines `register_event_guest` and `register_event_member` are now **wrappers** around
  it, so `POST /v1/events/{id}/registrations` and `POST /v1/me/events/{id}/registrations` keep
  their contracts. An event whose form needs more answers `FORM_REQUIRED`: 409 with reason
  `form-required`.
- **New registration statuses (0056):**
  - `pending` (awaiting review; holds no seat);
  - `rejected`;
  - `withdrawn`.

  Every existing reader filters `confirmed`/`waitlisted`, so old behaviour is unchanged.

- **Versions.** Publishing freezes the builder's working copy (`draft`) into an immutable row in
  `private.registration_form_versions`. Responses are always read with their own version's
  labels.
- **Answers** are stored one row per question in `private.registration_answers`, with a JSON value
  whose shape is fixed by the question type. The database validates them, including conditional
  visibility. The TypeScript copy of the same rules (`lib/forms/structure.ts`) **must stay
  identical** to the SQL.
- **Teams.** The registrant is the leader. `private.registration_teams` holds the team name;
  `private.registration_team_members` holds the others, linked to `public.members` by email.
  Nobody may be in two active registrations of one form.
- **Files.** PDF, JPEG or PNG up to 4 MB, recognised by content (PDFs with active content are
  refused). They are stored in the **private event bucket** under `form-uploads/` and served to
  reviewers by a dashboard route only. Deletion goes through the existing Storage deletion queue.
- **Templates.** `private.registration_templates` holds a structure plus behaviour settings. Eight
  starters are seeded: Simple Registration, Workshop, Competition (individual), Competition
  (team), Conference, Training Program, Volunteering and Blank Form. Forms keep **no** link to
  their template.
- **Permissions** (ADR 0027 model, area `forms`, all scopable own/all), each backfilled from the
  matching event key:

  | New key           | Backfilled from        |
  | ----------------- | ---------------------- |
  | `forms.view`      | `events.view`          |
  | `forms.create`    | `events.create`        |
  | `forms.edit`      | `events.edit`          |
  | `forms.publish`   | `events.publish`       |
  | `forms.responses` | `registrations.view`   |
  | `forms.export`    | `registrations.view`   |
  | `forms.review`    | `registrations.manage` |
  | `forms.templates` | `events.edit`          |

  The Society's forms and templates need the Society-wide (`all`) scope. Chiefs and Assistant
  Chiefs get their group's grants as for every key, and nothing is hardcoded to Board
  Administration or Technical. Phase 2 will add attendance, communications and certificate keys
  for forms.

## 3. Status: Phase 1 complete, awaiting the owner's review

| Area                                      | State                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR 0046                                  | Accepted; status line records phase 1 verified locally on 2026-12-10                                                                                                                              |
| Migrations 0056 and 0057                  | Written, replayed, tested; 0057 is the authoritative source (edit it directly). Not applied anywhere                                                                                              |
| Core API, dashboard, rules, Drizzle model | Done; `db/schema.ts` describes `form_id`, `form_version`, `reviewed_*`, nullable `event_id`, the new statuses and indexes                                                                         |
| Tests                                     | Database (`tests/db/registration-forms.test.ts`, 17), unit (`tests/forms.test.ts`, 12), route (`tests/api-routes.test.ts`), browser (`tests/profile-flow/registration-forms.spec.ts`, 2)          |
| Website                                   | Done: `/forms/[id]`, forms embedded on custom event pages, project pages' forms, member edit and withdraw, uploads, Arabic and English; tests in `tests/forms` and `tests/core-api/forms.test.ts` |
| Documentation                             | Done per both repositories' `docs/maintenance.md`                                                                                                                                                 |
| Rollout scripts                           | In the repository: `scripts/rollout/` (connection guard, replay, backup, pre/post-flight for 0056/0057, apply)                                                                                    |

## 4. Files

### Core (`engsoc-platform`, branch `salim`, head `a4eb3a7`; nothing committed)

New: the migrations, `docs/adr/0046-registration-forms.md`, this file, `lib/forms/` (with its
README), `components/forms/`, `app/admin/(protected)/forms/`, `app/v1/forms/`, `app/v1/me/forms/`,
`app/v1/projects/[id]/forms/`, `scripts/rollout/`, `tests/db/registration-forms.test.ts`,
`tests/forms.test.ts`, `tests/profile-flow/registration-forms.spec.ts`.

Modified: `CLAUDE.md`, `db/schema.ts`, `db/migrations/meta/_journal.json`, `lib/auth/permissions.ts`,
`lib/api/problems.ts`, `lib/api/dto.ts`, `lib/registrations/*`, `lib/event-management/api.ts`,
`app/(marketing)/registration-form.tsx`, `app/v1/events/[eventId]/route.ts` (the form summary is
optional: a failure leaves it out), `app/admin/(protected)/events/[id]/page.tsx`,
`components/admin/admin-navigation.ts`, tests (`api-routes`, `image-pipeline`, the manager fixture,
`tests/event-flow/setup.ts` for `form-uploads/` keys, `tests/profile-flow/README.md`) and the
documentation (migrations, API, OpenAPI, integration, dashboard, permissions, storage, schema,
security, workflows, known gaps, `CURRENT_WORK.md`).

### ESWebsite (branch `salim`, head `579b883`; nothing committed)

New: `app/(platform)/forms/[id]/` (page, not found), `components/pages/forms/` (`RegistrationForm`,
`FormFields`, styles), `lib/core-api/forms.ts`, `lib/core-api/forms.server.ts`, `lib/forms/rules.ts`,
`lib/i18n/dictionaries/pages/registration-forms.ts`, `tests/forms/rules.test.ts`,
`tests/core-api/forms.test.ts`.

Modified (line endings kept per file): `app/(platform)/events/[slug]/page.tsx` (CRLF),
`app/(platform)/projects/[slug]/page.tsx`, `components/pages/events/RegistrationPanel.tsx`,
`content/platform/events.ts`, `lib/core-api/{adapter,schemas,types}.ts`, `lib/member-auth/return-path.ts`
(CRLF), `lib/routes.ts` (CRLF), and `docs/` (routes, Core API consumption, workflows, known gaps).

**Never commit the owner's own edits:** `content/activities.ts`,
`lib/i18n/dictionaries/pages/about.ts`, `lib/i18n/dictionaries/pages/projects.ts`.

## 5. Migrations

| Migration                                       | State                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0054 media private storage, 0055 image pipeline | Committed (`a4eb3a7`), pushed to `salim`, **applied to staging on 2026-12-09**. Production untouched                                                                                                                                                                                                       |
| 0056 registration review statuses               | **Applied to staging on 2026-12-10** (backup `staging-pre-0056-20261210-201908` in `C:\Users\k1404\essqu-backups`; pre-flight and post-flight passed). Production untouched                                                                                                                                |
| 0057 registration forms                         | **Applied to staging on 2026-12-10** after 0056 (history `20261210162936`; post-flight and read-only smoke test passed; 13 events and 20 registrations unchanged). The first attempt rolled back on a lock held by a stale backup session, which was ended with the owner's approval. Production untouched |

0057 redefines `register_event_guest`, `register_event_member` and `purge_member_data`, and widens
`membership_storage_deletion_key_shape` and `uc02_audit_action_check`. Its last fixes in this
cycle: an archived never-published form is allowed (the version check), the public context never
shows an unpublished project, and `project_public_forms` lists a published project's forms.

## 6. Tests and checks run (2026-12-10, all local)

| Check                                                                         | Result                                                                                                    |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Core full suite on a fresh local database                                     | 114 files, **1,064 passed**, 3 skipped (integration)                                                      |
| `tests/db/registration-forms.test.ts` / `tests/forms.test.ts`                 | 17 of 17 / 12 of 12                                                                                       |
| Core type-check, lint, format check, production build                         | Pass (the build stops once on the Next upgrade notice; the retry passes)                                  |
| Website type-check, lint, production build (`/forms/[id]` dynamic)            | Pass                                                                                                      |
| Website tests                                                                 | 222: **219 passed**, 3 failed: the known site-features tests (Disciplines is `disabled` in the config)    |
| Browser: `tests/profile-flow/registration-forms.spec.ts`                      | 2 of 2 passed                                                                                             |
| Browser: the existing `tests/event-flow/event-flow.spec.ts`                   | Passed; one earlier run failed waiting for the dashboard's streamed 404 in dev mode, and the rerun passed |
| Rollout rehearsal (`scripts/rollout/`) on a schema-55 replay with sample data | pre-0056, 0056, post-0056, 0057, post-0057: all checks passed; events and registrations unchanged         |

## 7. Open issues

Recorded in Core's [Known gaps](../known-gaps.md) (18–25) and the website's known gaps (11–13):
phase 2 engines; no review emails; a pending registrant can't be a walk-in; the profile lists event
registrations only; page-bounded promote and the 30-project picker; every event's form in the
list; C1 control characters; abandoned files wait for the deletion queue; the website's cached
form state, its copy of the rules, and project pages hiding forms when Core is unreachable.

## 8. Next steps

1. **Done:** Phase 1 committed and pushed to `salim`; 0056 and 0057 applied to staging.
2. **With approval, when wanted:** deploy Core, then the website (or the website first; both
   work), and later production (0056 then 0057 with `scripts/rollout/`, then the releases).
3. **Phase 2** (after review): attendance sessions, check-in, passes and exports keyed to forms;
   communications settings, reminders and automatic emails for forms, with approval and rejection
   kinds and form recipient groups; certificate issuing and automation by form; the event form's
   capacity, phone and closing on the form; `forms.attendance`, `forms.comms`,
   `forms.certificates` permissions.

## 9. Constraints that must not be broken

From the brief and the owner's standing instructions:

- **Rebuilding:** don't rebuild the Attendance, Email or Certificate engines, and don't create a
  second registration, email or certificate system. Generalize the existing ones.
- **Existing behaviour and data:** preserve existing events, registrations, attendance,
  communications, certificates and audit history. Don't break existing event pages or APIs.
- **Permissions:** reuse the existing permission (ADR 0027) and member architecture. Chiefs and
  Assistant Chiefs get identical group permissions. Don't hardcode Board or Technical access.
  Enforce in the dashboard, the Core API and the database.
- **No placeholders:** don't add UI-only placeholders. Tabs for features that don't exist yet stay
  out; event forms link to the event's real pages.
- **Approval required:** don't modify production; don't apply shared migrations, commit, push or
  deploy without the owner's approval. Each staging authorization covers only its named
  migrations.
- **Secrets:** never print secrets, connection strings or the staging owner URL. Don't put
  personal data in docs or external requests.
- **Core repository practice:**
  - format with Prettier;
  - Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
    (only when the owner asks for a commit);
  - "push" means `git push origin salim` in both repositories, and the owner merges into `main`;
  - no `gh` CLI; no PRs unless asked.
- **ESWebsite practice:**
  - never run Prettier on it;
  - preserve each file's line endings;
  - never commit `content/activities.ts`, `lib/i18n/dictionaries/pages/about.ts` or
    `lib/i18n/dictionaries/pages/projects.ts` (the owner's edits).
- **This machine:**
  - it is slow: run one heavy check at a time and stop background servers after use;
  - avoid `npm install` (it removes native bindings);
  - never run `npm run test:integration` (it targets staging);
  - the Next 16.4.2 dev server and build stop on every other run to show an upgrade notice: retry
    once and change no dependencies.
- **Don't revert:**
  - the 0054/0055 work (committed);
  - the renumbering (0054 media private storage, 0055 image pipeline);
  - the `FORM_REQUIRED` mapping;
  - the rewritten legacy registration routines;
  - the `>= 55` version check;
  - the TypeScript permission catalog additions.

  ADR numbers: 0044 is the image pipeline, 0045 private media storage, 0046 registration forms.

## 10. Commands to resume

From `engsoc-platform`:

```sh
# Local PostgreSQL 17 used by the tests (stopped at the time of writing). The chat scratchpad held
# a portable server, the replay script and a reset helper; if the scratchpad is gone, use Docker
# or any loopback PostgreSQL 17 and set TEST_DATABASE_URL to a database named with uc02_test.
npx vitest run                               # full suite (needs TEST_DATABASE_URL, fresh DB)
npx vitest run tests/db/registration-forms.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run build                                # retry once if it stops on the upgrade notice
```

From `ESWebsite`: `npm run lint`, `npm test`, `npm run build`. Expect 3 known failures in the
site-features tests: Disciplines is `disabled` in `config/site-features.json` while the tests
expect "coming soon".

## 11. Resume prompt

Paste this into a fresh chat:

> Continue the Universal Registration Form Builder in the Engineering Society Core repository
> (`engsoc-platform`, branch `salim`) and the website (`ESWebsite`, branch `salim`). First read
> `docs/development/cycle-registration-form-builder-handoff.md`, `docs/adr/0046-registration-forms.md`,
> `CLAUDE.md`, `AGENTS.md` and `docs/maintenance.md`. Phase 1 is complete and verified locally,
> uncommitted and unapplied. The decisions are fixed: the registration form is the common
> integration point; attendance, communications and certificates are generalized to forms in
> phase 2, never duplicated; public forms render on the website through Core's API; two phases with
> a review stop. Do only what the owner has approved in this chat (commit, push, the staging
> rollout with `scripts/rollout/README.md`, or phase 2), and respect section 9 exactly.
