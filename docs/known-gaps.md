# Known gaps

Findings recorded while documenting the commit in [docs/README.md](README.md#version-documented).
Nothing was fixed as part of the documentation task. Each item says how it was established.

## Confirmed implementation issues and limitations

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Evidence                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | **The Storage deletion queue drains only opportunistically**, from `after()` callbacks when a reviewer opens `/admin/membership`, after a membership decision, and after a permanent deletion. It returns early unless the **membership** Storage configuration is complete, even for queued event covers, project images and member photos. With no reviewer activity, or without the membership bucket variables, queued objects stay in Storage. There is no scheduled job.                                                                                                                                                                                                                                                                                                                                                                                    | **Source** (`lib/membership/server.ts` `processMembershipStorageDeletions`) |
| 2   | **Host separation is off in production.** `CORE_API_HOST_ENFORCEMENT` is not enabled: `https://api.essqu.com/admin/login` serves the dashboard, so the API and admin trees are reachable on each other's hostnames.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **Deployed** (2026-10-24)                                                   |
| 3   | **`GET` member routes write.** `GET /v1/me/membership` links and may activate, `GET /v1/me/profile` may sync the email, and `GET /v1/me/events` and `GET /v1/me/events/{id}/attendance` link guest registrations. Intentional and audited, but they are not safe or idempotent in HTTP terms, and caches or prefetchers must not call them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | **Source**                                                                  |
| 4   | **`/v1/health` checks the database only**: schema version and reachability. Supabase Auth and Storage outages are invisible to it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **Source**                                                                  |
| 5   | **A legacy routine stays callable.** `private.register_for_event` (the original guest routine) remains executable by `app_runtime` but is no longer called. The application uses `register_event_guest`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | **Source** (catalog and caller search)                                      |
| 6   | **`members.status = 'graduate'` is unreachable.** No routine sets it. If set by hand, member routes accept the graduate but project writes refuse them, while the website still offers project submission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **Source**                                                                  |
| 7   | **CSV exports work only from the `APP_ORIGIN` host.** Production exports require the browser `Origin` to equal `APP_ORIGIN`. The dashboard answers on several hosts (`engsoc-platform.vercel.app`, `admin.essqu.com`, `api.essqu.com`), and `.env.example` suggests `https://engsoc-platform.vercel.app`, so exports fail from the other hosts unless the setting matches the host in use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **Source**; impact **Inferred**                                             |
| 8   | **Default CORS origins are narrow.** Unset `CORE_API_ALLOWED_ORIGINS` allows only `https://essqu.com` and `https://www.essqu.com`. `essqu-web.vercel.app`, Preview origins and localhost must be configured explicitly. The variable is missing from `.env.example`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **Source**                                                                  |
| 9   | **Account erasure needs `SUPABASE_SERVICE_ROLE_KEY`** to finish. Without it, erasures stay "pending" after the database part. This is by design and is retried from the overview.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **Source**                                                                  |
| 10  | **Own registrations are capped** at the 100 most recent events (`list_own_registrations`). Older registrations are not listed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | **Source**                                                                  |
| 11  | **Decisions on SQU verification and leadership requests are not emailed** (ADR 0025). Members see them on `/profile` only. Core has no application-originated email.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **Source**; owner decision 5                                                |
| 12  | **SQU verification evidence has no retention period.** `document_retention_days` is `NULL`, so evidence is kept after the decision and the cleanup does nothing. Once a holder of `settings.verification` sets a period (ADR 0027), the cleanup still runs only when a reviewer opens the verification list, like the deletion queue (item 1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | **Source**; owner decision 1                                                |
| 13  | **Legacy members without an SQU address have no category.** Migration 0033 backfills only `squ.edu.om` rows; others show no category until the member edits their profile. Nobody is SQU-verified by the migration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **Source**                                                                  |
| 14  | **The 0025/0026 submission routines and the previous form stay accepted for one release** (ADR 0025 release compatibility). The previous form's student ID and file are discarded. Remove both in a later migration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **Source**                                                                  |
| 15  | **Technical still reviews membership applications.** SQU verification and leadership are reviewed by holders of `squ.review` and `leadership.review` (initially Board Administration and Society Affairs; ADR 0027), but application review keeps 0025's rule, which includes Technical (ADR 0017 open decision 5). Position limits default to one Chief and one Assistant Chief per team and per committee (migration 0035).                                                                                                                                                                                                                                                                                                                                                                                                                                     | **Source**; owner decisions 2 and 4                                         |
| 16  | **Fixed 2026-11-22: Core hung on database routes under concurrent requests.** Observed on 2026-11-20 and 2026-11-22 (first blamed on hosted migrations): `/v1/health`, membership registration and every other database route stopped answering until Core restarted. The cause was postgres.js pipelining concurrent queries on the one runtime connection through Supabase's transaction pooler, which can lose a pipelined reply; with no query timeout the connection then waited forever. Reproduced against staging (eight concurrent health checks: one wrong answer, seven hung). The runtime client now runs one query at a time per connection ([`db/one-query-per-connection.ts`](../db/one-query-per-connection.ts), `tests/db-query-gate.test.ts`). Concurrent queries in one process now wait their turn, which costs one database round trip each. | **Source**; owner decisions 2 and 4                                         |
| 17  | **Dev only: the admin login page can reload endlessly when the Turbopack dev server is stuck rebuilding.** Seen 2026-11-22 on a long-running `npm run dev`: the page loaded, connected to hot reload, was told `reloadPage: "HMR hash mismatch"` and reloaded, over and over (the terminal shows `GET /admin/login 200` and recompiling). The dev server's build version moved on between the page connecting and subscribing because it kept rebuilding; no application code, redirect, session or database call was involved. Restarting the dev server cleared it, and a fresh server stays stable through edits and writes to build folders. Production has no hot reload. If it recurs, restart the dev server.                                                                                                                                              |

## Documentation inconsistencies

| #   | Where                                                       | Problem                                                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Root `README.md`                                            | "Current status" says Core production remains at `engsoc-platform.vercel.app` and custom domains are untouched. `api.essqu.com` and `admin.essqu.com` serve Core (**Deployed**, 2026-10-24). It still mentions the UC-02 specification gate for migrations, and its project structure omits most current directories. |
| 2   | `CLAUDE.md`                                                 | "Currently active" still names UC-02, and says UC-01 is on an unmerged branch and not deployed. UC-01 membership, profiles, projects and administration are merged into `main`. It also says migrations "through 0015" are applied.                                                                                   |
| 3   | `db/README.md`                                              | Says 0002 is not in the Drizzle journal (it is, `idx 2`), that hand-written migrations have snapshots (snapshots stop at 0004), that 0025 is unapplied (staging is at 0032 per `CURRENT_WORK.md`), and that `private` holds one table.                                                                                |
| 4   | `ACCESS_CONTROL.md`                                         | "Assignment and recovery" says `/admin/access` is for Technical users; ADR 0024 opened it to Board. The "Original rollout assignments" section lists real account email addresses; keep personal data out of new documents.                                                                                           |
| 5   | `docs/adr/0024-administration-and-permanent-deletion.md`    | Says 0032 is unapplied to hosted environments. `CURRENT_WORK.md` records staging at 0032 on 2026-10-22.                                                                                                                                                                                                               |
| 6   | `docs/api/openapi.v1.yaml`                                  | No project endpoints. Lists `api.essqu.com` as "planned, deferred".                                                                                                                                                                                                                                                   |
| 7   | `docs/api/EVENT_ATTENDANCE.md`                              | Describes `GET /v1/me/profile` as `{code,name,email,phone}`; the handler returns the ADR 0023 profile and `features`.                                                                                                                                                                                                 |
| 8   | `tests/db/README.md`                                        | Says `npm run test` includes the staging anon RLS test. `vitest.config.mts` excludes `tests/integration`; it runs with `npm run test:integration`.                                                                                                                                                                    |
| 9   | `docs/AUTH_AND_EMAIL.md` §9 versus ESWebsite `.env.example` | Local port conventions conflict: the website on `3001` versus Core on `3001`.                                                                                                                                                                                                                                         |
| 10  | `.env.example`                                              | Omits `CORE_API_ALLOWED_ORIGINS` and `CORE_API_HOST_ENFORCEMENT`. Lists `RESEND_API_KEY`, which no code reads.                                                                                                                                                                                                        |
| 11  | `db/schema.ts`                                              | Still declares audit foreign keys to events and registrations, which 0032 dropped. It does not model ten `private` tables and the Auth view. See [Database schema](reference/database-schema.md#authoritative-sources-and-drift).                                                                                     |
| 12  | ADR 0007 versus history                                     | ADR 0007 describes direct commits to `main`; recent history merges pull requests through `staging` (PRs #12–#14).                                                                                                                                                                                                     |
| 13  | `CURRENT_WORK.md`                                           | Mixes current and historical notes, and records the production database at 0024, which conflicts with the deployed health check (next section).                                                                                                                                                                       |

## Unverified infrastructure settings

| #   | Setting                                                                                                                                                                                                                                                                                                                                                                                                                          | Status                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1   | **Which Supabase project and database production uses.** On 2026-10-24, Core's production client bundles (all three hosts) and the website's production CSP referenced the project ID recorded as staging in `CURRENT_WORK.md`, and `api.essqu.com/v1/health` reported schema ≥ 32 while production is recorded at 0024. **Inferred:** production runs on the staging project. If true, staging testing touches production data. | **Deployed** evidence; intent **Unknown**          |
| 2   | Supabase Auth settings in the project production actually uses: sign-up and confirmation, minimum password length 8, redirect allow-list entries for every website origin and Core's callback, token-hash templates, custom SMTP.                                                                                                                                                                                                | **Unknown** (recorded as verified on staging only) |
| 3   | Storage buckets in that project: existence, `public = false`, distinct names for ID cards, event covers, project images and member photos.                                                                                                                                                                                                                                                                                       | **Unknown**                                        |
| 4   | Vercel environment scopes and values: `APP_ORIGIN`, `AUTH_REDIRECT_ORIGIN`, `PUBLIC_WEBSITE_ORIGIN`, `CORE_API_ALLOWED_ORIGINS`, `MEMBER_*`, `SUPABASE_S3_*`, the service-role key. On 2026-10-22 a preflight from `https://essqu.com` was allowed.                                                                                                                                                                              | Partly **Deployed**; otherwise **Unknown**         |
| 5   | The `app_runtime` password rotation in the project production uses, and that the runtime URL logs in as `app_runtime` (the release gate fails privileged roles at build time).                                                                                                                                                                                                                                                   | **Unknown**                                        |
| 6   | Backups: no managed backup or PITR was recorded in October 2026 (Free plan). The current plan and any newer backup are unknown.                                                                                                                                                                                                                                                                                                  | **Unknown**                                        |
| 7   | API client rows (production and staging): names, environments, scopes, expiry.                                                                                                                                                                                                                                                                                                                                                   | **Unknown**                                        |
| 8   | That Vercel always overwrites `x-vercel-forwarded-for`, which the rate limits trust. The code records this as a tracked assumption.                                                                                                                                                                                                                                                                                              | **Unknown** (`lib/client-ip/server.ts`)            |
| 9   | Whether the membership approval policy is set in each environment. Approvals are refused while it is unset. Migration 0037 sets it to `automatic` (ADR 0029) wherever it is applied: staging since 2026-11-22 (previously `single_step`). Account activation (0038, ADR 0030) defaults to email confirmation; immediate activation also needs `SUPABASE_SERVICE_ROLE_KEY` on Core's server.                                      | **Unknown**                                        |

## Missing features and incomplete flows

- `public.certificates`, `public.archive_items` and `public.mentorship_connections` exist from the
  original model, but nothing writes them: certificates are `private.issued_certificates` since
  0042, and no code manages the archive or handles mentorship. The website's network page is a
  Coming Soon prototype.
- No transition into or out of `graduate`.
- No membership suspension (ADR 0024: no approved policy).
- No automatic expiry or deletion of applications, members or records: intentionally excluded by
  the owner.
- The public event DTO has no type, end time, capacity counts, disciplines, programme or Arabic
  text. The website keeps those designs hidden.
- No scheduled jobs and no webhooks: there is no on-demand revalidation signal to the website, and
  the Storage queue drains opportunistically.
- Administrators' Auth sessions cannot be invalidated by Core when access is revoked. Authorization
  still ends on the next request (ADR 0014).
- **Email Centre delivery through Resend is unverified live** (ADR 0040). The adapter, the daily
  budget, the signed webhook and the daily Vercel Cron jobs are implemented and tested with a
  stubbed provider (unit tests) and migration 0050 under the real roles; 0050 is applied to staging
  (2026-12-03) but not production. **Inferred:** the staging database's send ledger records
  messages the provider accepted on 2026-12-03 (Email Centre) and 2026-12-04 (certificates), so a
  deployment using that database has the Resend variables; which Vercel environment it is, and
  its allowlist, are not recorded here. On the free plan the dashboard senders share 70 messages a day by
  default, so a larger campaign continues over several days; the cron runs once a day (Hobby).
- **The Email Template Studio is unverified in a browser** (ADR 0041, migration 0051 applied to
  staging on 2026-12-04, not production; the Core code is not deployed). Database, unit and route
  tests pass, and the full suite; no browser test
  of the studio, the composer's template choice or the certificate email preview has been run, and
  no designed email has been opened in real mail clients (Gmail, Outlook, Apple Mail), so their
  rendering is **unverified**. Designed emails carry no images until `APP_ORIGIN` is set.
- **Event communications are not verified live** (ADR 0042, migration 0052). Database (13 tests
  under the real roles), unit and the full suite pass, 0052 was rehearsed on a seeded 0051
  database, and it was **applied to staging on 2026-12-05**; production is untouched. The
  date-change dialog has a browser test (preview, save and email, delivery through the recording
  test adapter); the Communications tab has none, and no event email has been delivered through
  Resend yet (that test needs the owner's approval and a controlled recipient).
- **The media library, the visual studio and certificate email delivery are not verified
  live** (ADR 0043, migration 0053). Database (7 tests under the real roles), unit, the
  full suite and a browser test (upload, settings, both studios, delete protection, recipient
  selection) pass with the local test storage, and 0053 was rehearsed on a seeded 0052 database
  and **applied to staging on 2026-12-05** after 0052. A **private** Blob store is connected in
  production, where every upload failed with `bad_request` because Core uploaded publicly (fixed by
  ADR 0045 and migration 0054, applied to staging on 2026-12-09; **Core with the fix is not
  deployed** and production's database is untouched). The Blob adapter
  (`lib/media/storage.ts`, written against the API of `@vercel/blob` 2.9 without the package) is
  tested only against recorded request shapes and the local test storage: **no upload, read or
  deletion has reached a real Blob store yet**. No designed email with a library image has been
  opened in real mail clients (the browser test delivers one through the recording adapter), and
  no certificate email's delivered state has come from Resend's webhook yet.
- **Media files served by Core (ADR 0045).** Each library image a browser or mail client loads
  without a cached copy is a Core function call and a private Blob read, and the public web copy
  of any ready asset can be loaded by anyone who has its address (an unguessable asset id, as in
  the emails that link it). With host enforcement on (`CORE_API_HOST_ENFORCEMENT`, at the domain
  cutover) the admin host refuses `/v1` paths, so the dashboard's email previews would not show
  library images or older email images until previews use the API host. Designs saved before 0054
  could only use the local test storage (no real upload succeeded); they still render, because
  images are read by asset id, but the Certificate Studio canvas shows such an image only after it
  is chosen again.
- **Media library limits (ADR 0043).** Uploads are at most 3.5 MB (a server action's body). SVG is
  stored as PNG (rasterized at 300 dpi), so vector logos print as bitmaps; SVGs with scripts,
  handlers or external references are refused rather than cleaned. Drag and drop needs a mouse or
  trackpad (HTML5 drag events); touch screens use the click and move buttons. Images in sent emails
  are loaded from Blob each time an email is opened: deleting an image that only old, superseded
  versions or sent emails used is allowed and removes it from those emails. Blob storage and data
  transfer count against the Vercel plan; the application's limit (default 500 MB) is separate
  from it and must be set below the plan's allowance. Duplicates are recognized only for the same
  uploaded file, not for visually identical images. Email images uploaded before 0053 can be used
  in emails but not in certificates.
- **The image pipeline is not deployed** (ADR 0044, migration 0055). Unit tests (formats,
  orientation, transparency, CMYK and 16-bit sources, limits, copies, keys), database tests
  (0055's checks and routines under the real roles), the full suite and the browser tests
  (profile photo, event cover, project images, leadership photos) pass locally against a local
  S3-compatible stand-in. 0055 is applied to staging (2026-12-09), but **neither application is
  deployed with the pipeline**, and no image has been optimized into
  real Supabase Storage. The website must be deployed before this Core release (the previous
  website refuses WebP covers).
- **Image pipeline limits (ADR 0044).** Vercel refuses request bodies over 4.5 MB, so a file over
  3.5 MB is shrunk in the browser before it is sent (needs `createImageBitmap`; a large file the
  browser cannot decode is refused with a message). The server then optimizes what arrives, not
  the original. HEIC and AVIF are not accepted; iPhones usually convert HEIC to JPEG on upload. Images stored before 0055 are not
  reprocessed: they keep their JPEG or PNG files, have no card or thumbnail copies, and lists
  download them whole until someone replaces them. Optimization runs inside the request (typically
  under half a second for a 48-megapixel photo on a development machine; the 20-second decode
  timeout bounds the worst case). Profile photos that come from somewhere other than the website's
  positioning step are cropped automatically around their most interesting part.
- **Event communication limits (ADR 0042).** Scheduled sends and reminder rules go out at the first
  email dispatch after their time: after a send, a registration or a promotion, when an event page
  with due email is viewed, from "Send waiting now", or by the daily Vercel Cron job (Hobby allows
  one a day). A reminder no dispatch reaches before the event starts is recorded as missed, not
  sent; a frequent external scheduler calling `/v1/internal/email-dispatch` with the secret would
  make them punctual (an owner decision). The previous date in a change notice is the one before
  the latest recorded move, for everyone (a participant not told of an earlier move sees that
  one). Reminder rules do not check whether a manual reminder just went out. Automatic
  confirmation, waitlist and promotion emails use the shared daily budget (70 a day on the free
  plan), which is why they are off until turned on. Notices queued by 0044 before 0052 are still
  sent but no longer summarized on the event page. Plain (Markdown) templates cannot be used for
  event emails; designed ones only.
- **Template Studio limits (ADR 0041).** A team's template is governed by its committee's
  permissions (there is no team-level email scope). Automatic attendance certificates always use
  the default certificate email. A draft keeps the template version it was saved with until it is
  saved again. Uploaded template images are public by their random link and never deleted, because
  sent emails keep showing them.
- **What each personal level includes is fixed** by migration 0035. Changing it needs a new
  migration; Administration → Permissions edits committees and teams only.
- **Attendance (ADR 0032).** Organizers cannot check in an unregistered member by email under
  open attendance (they scan the member's pass instead); the pass key has no rotation procedure;
  camera scanning needs a secure origin and a browser camera permission, so the handheld-scanner
  field is the fallback. The dashboard's attendance page is English only, like the rest of the
  dashboard; the member-facing pages are English and Arabic.
- **Certificates (ADR 0033), migration 0042 applied to staging only** (2026-11-28; production and
  deployment wait for the owner).
  - A template background must be a PNG or JPEG; a PDF background is refused (export it to an
    image first).
  - PDF text is drawn as glyph outlines (for exact Arabic shaping), so it cannot be selected or
    searched in a PDF viewer.
  - Certificate emails share the Email Centre's transport, so they are off until a provider is
    configured; certificates still reach profiles, and external recipients' emails wait in the
    queue (`email_status = 'queued'`).
  - No scheduler calls `/v1/internal/certificates-dispatch`: a certificate whose render failed in
    its request waits for the next dashboard visit, member list, issue progress poll or retry.
  - The College of Engineering emblem in `src/logos` is 200 px wide; the studio warns when it is
    placed larger than about 120 points.
  - Backgrounds are never deleted (a published version may use them) and there is no shared asset
    library; the Asset Library and Vercel Blob stay inactive.
  - The dashboard's certificate pages are English only; the website's are English and Arabic.
- **Leadership on the website (ADR 0034), migration 0043 on staging only (2026-11-29).** The
  homepage and About page still show the earlier hand-written senior leadership. Committee names are
  stored in English only; the website translates the committees seeded by migration 0016 and
  shows any other committee's English name in Arabic. A leader's public profile shows their
  positions only, because no public member profile exists.
- **Certificate member filters need 0043 on every hosted database.** Without it
  `cert_member_filter_options` does not exist (PostgreSQL 42883, logged as
  `certificate_member_filters_failed` with `schemaMismatch`); the finder then says so
  (`SCHEMA_OUTDATED`) and keeps the name search. Fixed on staging on 2026-11-29 by applying 0043;
  production is not at 0043.
- **Public statistics (ADR 0039), migration 0049 on staging only (2026-12-01).** Production is not
  at 0049: there this website would show no figures, no annual chart and no Board names on the home
  and About pages. Website visitors start counting on the day it reaches a host; earlier
  analytics can only be added as a Combined historical value. A visitor is a browser per day, so
  one person on two devices counts twice and a shared network with the same browser counts once.
  The annual record counts projects by their content's year (else the year created).
- **Committee membership without approval (ADR 0038), migration 0048 on staging only
  (2026-11-30).** Production is not at 0048. Under email confirmation a registrant joins the roster only after confirming;
  the committee page lists them as joining meanwhile. A member joins one committee from the profile
  (administrators may add more). Pending leadership requests are not touched by a membership change.
- **Technical Team committee removal and optional discipline (ADR 0037), migrations 0046 and
  0047 on staging only (2026-11-30).** Production is at neither: this Core release with the
  website that sends no discipline would refuse registrations there (the 0045 routine requires
  one), and clearing a profile discipline needs 0047, so both go first. Staging's three Technical
  Team join requests were removed (their application ids are in the `committee.deleted` audit
  row).
- **Committee enrollment (ADR 0036), migration 0045 on staging only (2026-11-29).** Committee
  and team descriptions start empty (only English committee descriptions existed), so the
  registration page shows "No description yet" until administrators write them; the old Google
  Form's descriptions are not imported. A registrant cannot change the committee choice after
  submitting, and existing members cannot ask to join a committee from their profile. Decisions
  need `committees.manage` (society-wide); a committee's own Chiefs cannot decide them yet.
- **Rescheduling and Email Centre scopes (ADR 0035), migration 0044 on staging only
  (2026-11-29).** Since 0052 (ADR 0042) a move queues no notice by itself: the organizer chooses to
  notify, through event communications. Participants cannot cancel
  their own registration (D05), so the notice offers no way to withdraw. Templates are one shared
  library (`email.manage` is society-wide); a committee cannot keep its own templates. A
  scheduled check-in session moves with its event only while its shifted start is still ahead.
- **The browser harness runs `next dev`.** First visits to a route compile it and can reload the
  page under a test; specs retry such aborted navigations once. Production builds do not do this.

## Recommendations

These are suggestions, not decisions:

1. Resolve the production Supabase project question with the owner first. It affects data
   protection and every rollout note.
2. Drain the Storage deletion queue independently of the membership bucket and of reviewer
   activity, for example with an authenticated maintenance trigger.
3. Enable `CORE_API_HOST_ENFORCEMENT` once both hostnames are confirmed, and set `APP_ORIGIN` to
   the dashboard's canonical host.
4. Add the project endpoints and current servers to `openapi.v1.yaml`. Update the stale README,
   `CLAUDE.md` status, `db/README.md` and ADR 0024 header.
5. Add `CORE_API_ALLOWED_ORIGINS` and `CORE_API_HOST_ENFORCEMENT` to `.env.example`. Mark
   `RESEND_API_KEY` as unused or remove it.
6. Bring `db/schema.ts` in line with the migrations, or document it as intentionally partial at
   the top of the file.
7. Revoke `EXECUTE` on the unused `register_for_event` in a future migration, if nothing external
   depends on it.
8. Consider extending `/v1/health` (or a separate check) to report Auth and Storage reachability
   without disclosing configuration.
