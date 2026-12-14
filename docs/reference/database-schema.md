# Database schema

The application schema as defined by the journaled SQL migrations `0000`–`0033` in
[`db/migrations/`](../../db/migrations/). Migration 0033 (ADR 0025, Development Cycle 2) is
described from its source and was replayed on the same kind of disposable local database on
2026-11-18; it is not applied to any hosted database.

**How this was verified (2026-10-24).** The column, constraint, index, policy, routine and trigger
lists below were extracted **read-only** from a disposable local PostgreSQL 17 database. An
earlier session built it by replaying every journaled migration (`private.core_schema_version()`
= 32). Its routines match the `CREATE FUNCTION` statements in the migrations, except one
test-harness probe (`private.unapproved_probe`) and two routines that 0023 dropped. The local
database stubs Supabase's `auth` schema, so details of `auth.*` itself are not described here.
**No hosted database was queried.** Which migrations are applied remotely is covered in
[Migrations](../how-to/migrations.md#what-is-applied-where).

Security (roles, grants, RLS, routines) is in [Database security](database-security.md). Files
are in [Storage](storage.md).

## Schemas

| Schema    | Purpose                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `public`  | Core domain tables: committees, events, registrations, members, access. Forced RLS on every table; browser roles see almost nothing (see Database security). |
| `private` | Never exposed through PostgREST. Applications, documents, projects, audit, API clients, rate limits, check-in sessions, and every routine.                   |
| `auth`    | Supabase Auth (managed by Supabase). Core references `auth.users(id)` by foreign keys and reads it only through the view `private.access_auth_users`.        |

## Enumerated types

| Type                                    | Values                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| `public.administrative_access_level`    | `COMMITTEE_MANAGER`, `BOARD_ADMIN`, `TECHNICAL`                                              |
| `public.event_status`                   | `draft`, `published`, `full`                                                                 |
| `public.registration_status`            | `confirmed`, `waitlisted`, `superseded`; `pending`, `rejected`, `withdrawn` (0056, ADR 0046) |
| `public.member_status`                  | `member`, `graduate`                                                                         |
| `private.membership_application_status` | `pending_review`, `verified`, `approved`, `rejected`                                         |
| `public.archive_type`                   | `project`, `magazine`                                                                        |
| `public.archive_source`                 | `native`, `migrated`                                                                         |
| `public.mentorship_status`              | `requested`, `confirmed`                                                                     |

Other closed vocabularies are CHECK constraints on `text` columns: project status, change-request
fields and status, approval policy, storage deletion reason, check-in method, revocation kind,
audit actor kind and action.

## Entity relationships

The diagrams use underscores for schema-qualified names (`auth_users` means `auth.users`).

### Identity, access and committees

```mermaid
erDiagram
  auth_users ||--o| administrative_access : "one grant row per user"
  committees |o--o{ administrative_access : "scope of a COMMITTEE_MANAGER"
  auth_users ||--o| members : "members.id equals auth user id (no FK)"
  committees ||--o{ committee_members : "roster"
  members ||--o{ committee_members : "roster place"
  auth_users ||--o| account_erasures : "pending erasure (user_id unique, no FK)"
  administrative_access {
    uuid user_id PK
    administrative_access_level access_level
    uuid committee_id FK
    timestamptz revoked_at
    text revocation_kind
  }
  committees {
    uuid id PK
    text name UK
    text slug UK
    timestamptz archived_at
  }
  members {
    uuid id PK
    text email UK
    text university_id UK
    member_status status
  }
```

### Events and registrations

```mermaid
erDiagram
  committees ||--o{ events : "owns"
  events ||--o{ registrations : "has"
  members |o--o{ registrations : "member_id (nullable)"
  registrations |o--o| registrations : "superseded_by"
  events ||--o| event_checkin_sessions : "check-in session"
  registrations ||--o| certificates : "certificate (legacy, unused)"
  events {
    uuid id PK
    uuid committee_id FK
    event_status status
    timestamptz event_date
    int capacity
    int revision
    boolean review_required
    uuid flagged_by FK
    uuid approved_by FK
    text cover_image_key
    boolean phone_required
    timestamptz archived_at
    text title_en
    text title_ar
    text description_en
    text description_ar
    timestamptz ends_at
  }
  registrations {
    uuid id PK
    uuid event_id FK
    uuid member_id FK
    text attendee_email
    registration_status status
    boolean attended
    text checkin_method
    boolean walk_in
  }
```

### Membership

```mermaid
erDiagram
  membership_applications ||--o| membership_documents : "legacy ID card (deleted at decision)"
  membership_categories ||--o{ membership_applications : "category (0033)"
  institutions |o--o{ membership_applications : "institution_id (0033)"
  members |o--o{ membership_applications : "member_id after activation"
  auth_users |o--o{ membership_applications : "auth_user_id, verified_by, decided_by"
  members ||--o{ member_change_requests : "corrections"
  auth_users |o--o{ member_change_requests : "decided_by"
  membership_applications {
    uuid id PK
    text email
    text university_id
    membership_application_status status
    text status_token_hash UK
    int revision
    uuid auth_user_id FK
    uuid member_id FK
  }
  membership_documents {
    uuid application_id PK
    text media_type
    bytea content
    text storage_bucket
    text storage_key
  }
```

`membership_settings` (one row), `membership_submission_attempts` and
`membership_storage_deletions` have no foreign keys.

### Projects

```mermaid
erDiagram
  members ||--o{ projects : "author"
  committees ||--o{ projects : "committee"
  projects ||--o{ project_media : "images"
  projects ||--o{ project_history : "history"
  auth_users ||--o{ project_history : "actor_id"
  projects {
    uuid id PK
    uuid member_id FK
    uuid committee_id FK
    jsonb content
    int revision
    text status
    int approved_revision
    int published_revision
    jsonb published_content
  }
```

### Certificates (0042)

```mermaid
erDiagram
  committees |o--o{ certificate_templates : "owner (NULL: the Society)"
  committee_teams |o--o{ certificate_templates : "team (optional)"
  certificate_templates ||--o{ certificate_template_versions : "published versions"
  certificate_template_versions ||--o{ certificate_batches : "issued with"
  certificate_batches ||--o{ issued_certificates : "one per recipient"
  certificate_template_versions ||--o{ issued_certificates : "frozen version"
  events |o--o{ issued_certificates : "event (optional)"
  projects |o--o{ issued_certificates : "project (optional)"
  registrations |o--o{ issued_certificates : "attendance (optional)"
  members |o--o{ issued_certificates : "recipient (NULL: external)"
  issued_certificates |o--o| issued_certificates : "replaces / replaced_by"
  issued_certificates ||--o{ certificate_links : "external download links"
  events ||--o| certificate_event_settings : "automatic attendance certificates"
  issued_certificates {
    uuid id PK
    text number UK
    uuid batch_id FK
    uuid template_version_id FK
    uuid member_id FK
    text recipient_email
    jsonb fields
    text dedupe_key
    text status
    text delivery
    text email_status
  }
```

### Audit and API clients

`private.uc02_audit` references `committees(id)` and `auth.users(id)` (actor). Since 0032 its
`event_id` and `registration_id` are plain UUIDs **without** foreign keys, so deleting an event
keeps its history readable. `private.api_clients` is standalone.

## Tables

Types are PostgreSQL types. "Null" means nullable. Defaults are shown without casts. Constraints
are summarized under each table. The complete definitions are in the migrations named.

### Identity, access and committees

#### `public.committees` (0000; slug 0016; description, archive 0032)

| Column        | Type        | Null | Default             |
| ------------- | ----------- | ---- | ------------------- |
| `id`          | uuid        | no   | `gen_random_uuid()` |
| `name`        | text        | no   |                     |
| `slug`        | text        | yes  |                     |
| `description` | text        | yes  |                     |
| `archived_at` | timestamptz | yes  |                     |
| `updated_at`  | timestamptz | yes  |                     |

- **Uniqueness:** `name`; `slug`; names are also unique ignoring case (checked by the routines).
- **Slug format:** `^[a-z0-9]+(-[a-z0-9]+)*$`. A `NULL` slug marks the legacy `Events` row, which
  is excluded from operations.
- **Description:** at most 1,000 characters, no control characters except line breaks.
- **Archiving:** a trigger, `events_committee_not_archived`, refuses new events in an archived
  committee.
- **Stable catalog** (ACCESS_CONTROL.md): `support-logistics`, `relations`, `society-affairs`,
  `finance`, `forum`, `evening`, `media`. 0016 also seeded `technical-team`; migration 0046
  (ADR 0037) deleted it.

#### `public.administrative_access` (0003 as `committee_managers`; renamed and extended 0016; `revocation_kind` 0032)

| Column            | Type                        | Null | Default             |
| ----------------- | --------------------------- | ---- | ------------------- |
| `user_id`         | uuid                        | no   |                     |
| `committee_id`    | uuid                        | yes  |                     |
| `granted_at`      | timestamptz                 | no   | `now()`             |
| `granted_by`      | uuid                        | no   |                     |
| `revoked_at`      | timestamptz                 | yes  |                     |
| `revoked_by`      | uuid                        | yes  |                     |
| `access_level`    | administrative_access_level | no   | `COMMITTEE_MANAGER` |
| `revocation_kind` | text                        | yes  |                     |

- **Primary key** `user_id`: one row per user, revoked rows kept.
- **Foreign keys:** `user_id`, `granted_by` and `revoked_by` reference `auth.users`;
  `committee_id` references `committees`.
- **Scope CHECK:** `committee_id` is present exactly when `access_level = 'COMMITTEE_MANAGER'`.
- **Revocation:** `revoked_by` requires `revoked_at`. `revocation_kind` is `revoked` or
  `suspended`. The trigger `administrative_access_revocation_kind` keeps the kind consistent on
  update.

#### `public.members` (0000; phone 0028; photo, interests, `updated_at` 0031)

| Column             | Type          | Null | Default  |
| ------------------ | ------------- | ---- | -------- |
| `id`               | uuid          | no   |          |
| `full_name`        | text          | no   |          |
| `email`            | text          | no   |          |
| `university_id`    | text          | yes  |          |
| `year`             | integer       | yes  |          |
| `major`            | text          | yes  |          |
| `status`           | member_status | no   | `member` |
| `created_at`       | timestamptz   | no   | `now()`  |
| `phone`            | text          | yes  |          |
| `photo_key`        | text          | yes  |          |
| `interests`        | text[]        | yes  |          |
| `updated_at`       | timestamptz   | yes  |          |
| `category`         | text          | yes  |          |
| `institution_id`   | text          | yes  |          |
| `institution_name` | text          | yes  |          |

- **0033:** `university_id` is nullable (members admitted after 0033 have none). `category`
  references `private.membership_categories`, `institution_id` references
  `private.institutions`, and `institution_name` (2–120 characters) holds a typed university.
  A row has an institution **or** a typed name, never both (`members_institution_choice`).
- **Identity:** `id` is the member's Auth user ID by convention (written by activation), but
  there is **no foreign key** to `auth.users`.
- **Uniqueness:** `email` and `university_id` (several `NULL`s are allowed).
- **Naming:** `year` holds the academic year and `major` the discipline ID. The API exposes them
  as `academicYear` and `discipline`.
- **Phone:** `^\+[1-9][0-9]{6,14}$`.
- **Photo:** `photo_key` matches `^member-photos/<uuid>.(jpg|webp)$` (`webp` since 0055, ADR 0044).
- **Interests:** at most 4, no `NULL`s, a subset of `cad`, `simulation`, `embedded`, `robotics`,
  `structures`, `process`, `data`, `programming`, `power`, `reservoir`, `quality`, `management`,
  `sustainability`, `hse`.
- **Writers:** activation inserts rows; profile and photo routines update them;
  `delete_member_record` and `erase_account` delete them.

#### `private.committee_members` (0032)

| Column           | Type        | Null | Default             |
| ---------------- | ----------- | ---- | ------------------- |
| `committee_id`   | uuid        | no   |                     |
| `member_id`      | uuid        | no   |                     |
| `responsibility` | text        | yes  |                     |
| `added_at`       | timestamptz | no   | `clock_timestamp()` |

Primary key `(committee_id, member_id)`. Foreign keys to `committees` and `members`.
`responsibility` is 1–120 characters with no control characters. Being on a roster grants
nothing.

#### `private.account_erasures` (0032)

| Column         | Type        | Null | Default             |
| -------------- | ----------- | ---- | ------------------- |
| `id`           | uuid        | no   | `gen_random_uuid()` |
| `user_id`      | uuid        | no   |                     |
| `requested_by` | uuid        | no   |                     |
| `requested_at` | timestamptz | no   | `clock_timestamp()` |
| `attempts`     | integer     | no   | `0`                 |

`user_id` is unique, with no foreign key, so the row survives deletion of the Auth identity until
`complete_account_erasure` confirms it.

#### `private.access_auth_users` (view, 0017; extended later)

`id`, `email`, `email_confirmed_at`, `created_at`, `last_sign_in_at`, `invited_at` from
`auth.users`. It is owned by `postgres` and selectable only by `uc02_routine_owner`.

### Events and registrations

#### `public.events` (0000; review and capacity fields 0003; cover and phone 0028; languages 0061)

| Column              | Type         | Null | Default             |
| ------------------- | ------------ | ---- | ------------------- |
| `id`                | uuid         | no   | `gen_random_uuid()` |
| `title`             | text         | no   |                     |
| `description`       | text         | yes  |                     |
| `event_date`        | timestamptz  | no   |                     |
| `location`          | text         | yes  |                     |
| `committee_id`      | uuid         | no   |                     |
| `status`            | event_status | no   | `draft`             |
| `created_at`        | timestamptz  | no   | `now()`             |
| `capacity`          | integer      | yes  |                     |
| `revision`          | integer      | no   | `1`                 |
| `archived_at`       | timestamptz  | yes  |                     |
| `review_required`   | boolean      | no   | `false`             |
| `flagged_by`        | uuid         | yes  |                     |
| `approved_by`       | uuid         | yes  |                     |
| `approved_at`       | timestamptz  | yes  |                     |
| `approved_revision` | integer      | yes  |                     |
| `cover_image_key`   | text         | yes  |                     |
| `phone_required`    | boolean      | no   | `false`             |
| `title_en`          | text         | yes  |                     |
| `title_ar`          | text         | yes  |                     |
| `description_en`    | text         | yes  |                     |
| `description_ar`    | text         | yes  |                     |
| `ends_at`           | timestamptz  | yes  |                     |

- **Languages (0061, ADR 0050):** `title_en`, `title_ar` are trimmed and 1–200 characters;
  `description_en`, `description_ar` have text and at most 10,000 characters. `title` and
  `description` are the display text: `events_title_languages` and `events_description_languages`
  require `title = coalesce(title_en, title_ar)` and `description = coalesce(description_en,
description_ar)` once a language column is set (a row without any, such as a test fixture,
  reads as English). 0061 moved each existing text to the language it is written in. `anon` has
  column `SELECT` on the four columns, like `title` and `description`, through the same row policy.
- **End (0062, ADR 0051):** `ends_at` is optional and after the start (`events_end_after_start`);
  `anon` has column `SELECT` on it like the start. The routines keep it within the same window.
- **Dates:** no constraint. The routines accept 1980-01-01 to 2100-12-31 (Asia/Muscat), past dates
  included (0060, ADR 0049).
- **Text bounds:** `title` is trimmed and 1–200 characters; `description` at most 10,000;
  `location` at most 500. A non-draft event needs a non-blank description.
- **Numbers:** `capacity > 0` when set; `revision > 0`.
- **Review CHECKs:**
  - approval fields are all set or all `NULL`;
  - `review_required` implies `flagged_by`;
  - when not review-required, `flagged_by` and every approval field are `NULL`;
  - `approved_by <> flagged_by` (no self-approval).
- **Cover:** `cover_image_key` matches `^event-covers/<uuid>.(jpg|png|webp)$` (`webp` since 0055).
  The card and thumbnail copies of a WebP cover are found from its key and are not recorded.
- **Indexes:** `(committee_id, event_date, id)`, and a partial index on `(event_date, id)` for
  live published or full events.
- **Lifecycle** (derived by [`lib/admin-events/status.ts`](../../lib/admin-events/status.ts), not
  stored): draft → review → approved → published ↔ full; a published or full event is past once
  `event_date` passes, a draft stays a draft whatever its date (0060); archived ↔ restored.

#### `public.registrations` (0000, with nullable `member_id` per ADR 0004; status and supersession 0003; phone 0028; check-in method 0030; walk-ins 0041)

| Column           | Type                | Null           | Default             |
| ---------------- | ------------------- | -------------- | ------------------- |
| `id`             | uuid                | no             | `gen_random_uuid()` |
| `member_id`      | uuid                | yes            |                     |
| `event_id`       | uuid                | yes since 0057 |                     |
| `attendee_name`  | text                | no             |                     |
| `attendee_email` | text                | no             |                     |
| `attended`       | boolean             | no             | `false`             |
| `checked_in_at`  | timestamptz         | yes            |                     |
| `registered_at`  | timestamptz         | no             | `now()`             |
| `status`         | registration_status | no             | `confirmed`         |
| `superseded_by`  | uuid                | yes            |                     |
| `attendee_phone` | text                | yes            |                     |
| `checkin_method` | text                | yes            |                     |
| `walk_in`        | boolean             | no             | `false`             |
| `form_id`        | uuid                | no (0057)      |                     |
| `form_version`   | integer             | no (0057)      |                     |
| `reviewed_by`    | uuid                | yes            |                     |
| `reviewed_at`    | timestamptz         | yes            |                     |
| `completed_at`   | timestamptz         | yes            |                     |
| `completed_by`   | uuid                | yes            |                     |

- **Attendee fields:** the email is stored lower-cased and trimmed, at most 254 characters; the
  name is 1–200 characters after trimming; the phone is in international format.
- **Supersession:** status `superseded` exactly when `superseded_by` is set, and never by itself.
- **Check-in:** `checkin_method` is `qr`, `manual` or `pass` (an organizer scanned the member's
  pass, 0041) and requires `attended`.
- **Walk-ins** (0041, ADR 0032): `walk_in` marks a member admitted under open attendance without
  a seat; such a row is never `waitlisted`.
- **Partial unique indexes** (active statuses `confirmed` and `waitlisted`): one active
  registration per `(event_id, attendee_email)`, and one per `(event_id, member_id)` when linked.
- **Ordering:** the index `(event_id, status, registered_at, id)` serves FIFO waitlist order and
  paging.
- **Forms** (0057, ADR 0046): every registration belongs to a registration form and names the
  published version it answered (`(form_id, form_version)` references
  `private.registration_form_versions`). `event_id` is set exactly when the form is an event's
  (trigger `registrations_form_default` fills and checks it). One active registration per
  `(form_id, attendee_email)` and per `(form_id, member_id)`, where active includes `pending`;
  the index `(form_id, status, registered_at, id)` serves a form's order. `reviewed_by` and
  `reviewed_at` record an organizer's accept or reject.
- **Completion** (0058, ADR 0047): `completed_at` and `completed_by` are an organizer's mark on a
  confirmed response. It neither changes the status nor blocks a later change of it.

#### `private.event_checkin_sessions` (0028; per-minute codes 0030; settings 0041; per form 0058)

| Column        | Type        | Null | Default                 |
| ------------- | ----------- | ---- | ----------------------- |
| `form_id`     | uuid        | no   |                         |
| `event_id`    | uuid        | yes  |                         |
| `is_open`     | boolean     | no   | `false`                 |
| `closes_at`   | timestamptz | yes  |                         |
| `code_secret` | text        | yes  |                         |
| `mode`        | text        | no   | `registration_required` |
| `opens_at`    | timestamptz | yes  |                         |
| `paused_at`   | timestamptz | yes  |                         |

Primary key and foreign key `form_id` (cascade); `event_id` is unique and derived from the form (NULL
without an event, 0058). An open session requires `closes_at` and a 64-hex
`code_secret`; `opens_at` is before `closes_at`; a closed session has no `opens_at` or
`paused_at` and keeps its `mode` (`open` or `registration_required`). Codes are
`sha256(secret || ':' || minute)` (`private.checkin_code`), so they are never stored.

#### `private.member_pass_keys` (0041)

One row (`id = 1`): `secret` (64 hex, random at migration time) and `created_at`. Forced RLS with
the routine-owner policy and no grants. A member pass code is the first 128 bits of
`sha256(secret || ':pass:' || member || ':' || minute)` (`private.member_pass_code`).

#### `public.registration_attempts` (0001) and `private.member_registration_attempts` (0030)

Rate-limit logs: `(ip_address inet, created_at)` for guests and `(member_id, created_at)` for
members, indexed by key and time. `private.purge_rate_limit_attempts` deletes rows older than one
hour.

#### `public.certificates` (0000)

`id`, `registration_id` (unique, foreign key to `registrations`), `issued_at`,
`certificate_url`. The original data model's placeholder; nothing writes it. Certificates are
`private.issued_certificates` (0042, below). A row here still blocks permanent deletion of its
event (0059 keeps that rule for this unused table).

### Membership

#### `private.membership_applications` (0025; `auth_user_id` 0027)

| Column                 | Type                          | Null | Default             |
| ---------------------- | ----------------------------- | ---- | ------------------- |
| `id`                   | uuid                          | no   | `gen_random_uuid()` |
| `full_name`            | text                          | no   |                     |
| `email`                | text                          | no   |                     |
| `university_id`        | text                          | yes  |                     |
| `academic_year`        | smallint                      | yes  |                     |
| `discipline`           | text                          | yes  |                     |
| `interests`            | text[]                        | no   | `{}`                |
| `consent_version`      | text                          | no   |                     |
| `consent_accepted_at`  | timestamptz                   | no   | `now()`             |
| `status`               | membership_application_status | no   | `pending_review`    |
| `status_token_hash`    | text                          | no   |                     |
| `submitted_at`         | timestamptz                   | no   | `now()`             |
| `verified_by`          | uuid                          | yes  |                     |
| `verified_at`          | timestamptz                   | yes  |                     |
| `decided_by`           | uuid                          | yes  |                     |
| `decided_at`           | timestamptz                   | yes  |                     |
| `decision_note`        | text                          | yes  |                     |
| `member_id`            | uuid                          | yes  |                     |
| `activated_at`         | timestamptz                   | yes  |                     |
| `document_deleted_at`  | timestamptz                   | yes  |                     |
| `revision`             | integer                       | no   | `1`                 |
| `auth_user_id`         | uuid                          | yes  |                     |
| `category`             | text                          | yes  |                     |
| `institution_id`       | text                          | yes  |                     |
| `institution_name`     | text                          | yes  |                     |
| `auto_approved`        | boolean                       | no   | `false`             |
| `account_activation`   | text                          | yes  |                     |
| `immediate_account_id` | uuid                          | yes  |                     |

- **0038:** `account_activation` is the mode in force at submission (`email_confirmation` or
  `immediate`, ADR 0030); `immediate_account_id` (unique when set) is the Auth account Core reserved
  and created without email verification. A reserved ID requires `immediate`.
- **0037:** `auto_approved` marks an application the `automatic` policy approved at submission
  (ADR 0029): `decided_at` set, `decided_by` `NULL`.
- **0033:** `university_id` and `academic_year` are nullable; new applications have no student
  ID, and only University Students give a year. `category`, `institution_id` and
  `institution_name` are as on `members`, with `membership_institution_choice`. Rows from before
  0033 with an `squ.edu.om` email were backfilled to `university_student` at `squ`; others keep
  `NULL`.
- **Field CHECKs:**
  - `email` is lower-case, trimmed, at most 254 characters and `x@y.z`-shaped (0033; before, an
    `squ.edu.om` address);
  - `university_id` is 6–10 digits;
  - `academic_year` is 1–5;
  - `discipline` matches `^[a-z][a-z-]{1,40}$`;
  - at most 4 interests;
  - the note is at most 500 characters;
  - `status_token_hash` is 64 hex characters and unique.
- **Consistency CHECKs:**
  - verification fields are both set or both `NULL`;
  - `verified` requires a verifier;
  - `approved` or `rejected` exactly when `decided_at` is set; a decision names its reviewer
    in `decided_by` unless `auto_approved`, which only an `approved` row may be
    (`membership_decision_consistency`, rewritten in 0037);
  - `activated_at` and `member_id` are set together, and only on `approved` applications.
- **Partial unique indexes:** one open application (`pending_review`, `verified`, `approved`) per
  `email` and per `university_id`.
- **Foreign keys:** `member_id` references `members`; `verified_by`, `decided_by` and
  `auth_user_id` reference `auth.users`.

#### `private.membership_documents` (0025; Storage reference 0026)

| Column           | Type        | Null | Default |
| ---------------- | ----------- | ---- | ------- |
| `application_id` | uuid        | no   |         |
| `media_type`     | text        | no   |         |
| `byte_size`      | integer     | no   |         |
| `sha256`         | text        | no   |         |
| `content`        | bytea       | yes  |         |
| `created_at`     | timestamptz | no   | `now()` |
| `storage_bucket` | text        | yes  |         |
| `storage_key`    | text        | yes  |         |

- **Keys:** primary key and foreign key `application_id` (`ON DELETE CASCADE`).
- **Location:** exactly one of `content` or (`storage_bucket`, `storage_key`).
- **Type and size:** JPEG, PNG, WebP or PDF; 1 byte to 4 MiB. When `content` is stored, its length
  must equal `byte_size`.
- **Storage key:** `membership-id-cards/<uuid v4>.<ext>`, with an extension matching the type.
- **Removal:** the trigger `membership_document_removed` queues a storage-backed object for
  deletion when its row is deleted.

#### `private.membership_settings` (0025)

A single row (`singleton = true`) with `approval_policy` set to `two_step`, `single_step`,
`automatic` (0037: valid registrations approved at submission, ADR 0029) or `NULL` (unset:
approval refused), `account_activation` (0038: `email_confirmation` by default, or `immediate`,
ADR 0030), plus `updated_by` and `updated_at` (`NULL` after 0037 recorded the owner's
decision as a migration).

#### `private.membership_submission_attempts` (0025) and `private.membership_storage_deletions` (0026; key shapes widened 0032 and 0055)

The submission log `(ip_address, created_at)` is pruned after one day.

The deletion queue `(storage_bucket, storage_key, reason, requested_at, attempts,
last_attempt_at, completed_at)`:

- `reason` is `document_removed`, `upload_abandoned` or `record_deleted`;
- keys match the five object prefixes (`membership-id-cards/`, `squ-verification/` since 0033,
  `event-covers/`, `project-images/`, `member-photos/`), with the same extensions as the columns
  that hold them (`webp` images since 0055); the worker deletes an image's copies with it;
- `(bucket, key)` is unique.

#### `private.member_change_requests` (0031)

`id`, `member_id` (foreign key to `members`), `field` (`full_name` or `university_id`),
`requested_value` (1–200 characters), `status` (`pending`, `approved`, `rejected`),
`requested_at`, `decided_by` (foreign key to `auth.users`), `decided_at`, `decision_note`
(at most 500 characters). CHECKs tie `status = 'pending'` to an unset decision. A partial unique
index allows one pending request per member and field.

### Categories, SQU verification and leadership (0033, ADR 0025)

```mermaid
erDiagram
  members ||--o{ squ_verification_requests : "submits"
  squ_verification_requests ||--o| squ_verification_documents : "evidence"
  squ_verification_requests ||--o| squ_verifications : "approval"
  members ||--o{ squ_verifications : "verified"
  committees ||--o{ committee_teams : "teams"
  committee_teams ||--o{ leadership_appointments : "positions held"
  organizational_positions ||--o{ leadership_appointments : "position"
  members ||--o{ leadership_appointments : "holds"
  members ||--o{ leadership_requests : "requests"
  committee_teams ||--o{ leadership_requests : "for team"
  leadership_requests |o--o| leadership_appointments : "appointment_id when approved"
```

All ten tables are owned by `uc02_routine_owner`, with FORCE RLS and only the `routine_owner`
policy. Every other role has no table privileges.

| Table                                | Purpose and rules                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `private.membership_categories`      | `id` (stable slug), `label_en`, `label_ar`, `institution_mode` (`required`, `optional`, `none`), `academic_year_required`, `sort_order`, `active`. Seeded with `university_student`, `graduate`, `academic`, `industry_professional`, `other`.                                                                                                                           |
| `private.institutions`               | `id` (slug), `name_en`, `name_ar`, `country_code` (default `OM`), `sort_order`, `active`. Seeded with eleven Omani universities, starting with `squ`. "Other university" is not a row.                                                                                                                                                                                   |
| `private.squ_verification_requests`  | One row per submission: `member_id`, `student_number` (6–10 digits), `status` (`pending`, `approved`, `rejected`), decision fields, `rejection_reason` (member-facing, ≤ 500), `reviewer_note` (internal, ≤ 1,000), `document_deleted_at`, `revision`. One pending request per member (partial unique index). Never rewritten.                                           |
| `private.squ_verification_documents` | The evidence: `request_id` (PK, cascade), `media_type`, `byte_size` (≤ 4 MiB), `sha256`, and **either** `content` **or** `storage_bucket` + `storage_key` (`squ-verification/<uuid v4>.<ext>`). Trigger `squ_verification_document_removed` queues the Storage object when the row is deleted.                                                                           |
| `private.squ_verifications`          | A confirmed verification: `member_id`, `request_id` (unique), `student_number`, `verified_by`, `verified_at`, and revocation fields (`revoked_at`, `revoked_by`, member-facing `revocation_reason`, internal `revocation_note`). Partial unique indexes: one unrevoked verification per member and per student number.                                                   |
| `private.committee_teams`            | `committee_id`, `name_en` (2–80, required), `name_ar` (optional), descriptions (≤ 1,000 each), `status` (`active`, `inactive`, `archived`), `archived_at` set exactly when archived. Names are unique per committee, case-insensitively, among unarchived teams.                                                                                                         |
| `private.organizational_positions`   | `id`, `label_en`, `label_ar`, `rank`, `max_holders_per_team` (`NULL` = no limit), `requestable`, `active`. Seeded with `chief` and `assistant_chief`, one holder each.                                                                                                                                                                                                   |
| `private.leadership_appointments`    | `member_id`, `team_id`, `position_id`, `source` (`request` or `direct`), `appointed_by`, `appointed_at`, optional note, update fields, and end fields (`ended_at`, `ended_by`, member-facing `end_reason`, internal `end_note`). One active appointment per member and team. **Never** referenced by `administrative_access` or any authority check.                     |
| `private.leadership_requests`        | `member_id`, `committee_id` (as chosen), `team_id`, `position_id`, `status` (`pending`, `approved`, `rejected`, `cancelled`), decision fields, `rejection_reason`, `cancellation_reason` (`team_moved`, `team_inactive`, `team_archived`, `committee_archived`), `reviewer_note`, `appointment_id` (set exactly when approved). One pending request per member and team. |
| `private.verification_settings`      | One row: `squ_submissions_per_30_days` (default 3), `document_retention_days` (`NULL` = keep, cleanup off), `leadership_requests_per_30_days` (default 5), `max_active_appointments_per_member` (default `NULL` = no limit across teams; one position per team is a unique index), `updated_by`, `updated_at`.                                                           |

Foreign keys from these tables to `public.members` have no `ON DELETE` action: member deletion and
account erasure (ADR 0024, replaced in 0033) delete a person's verification and leadership rows
first, and refuse while the person decided someone else's request.

### Committee-level leadership and the request switch (0034, ADR 0026)

Additive; existing rows are unchanged.

| Change                                           | Rule                                                                                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `leadership_appointments.committee_id` (new)     | Set **only** for committee leadership (no team). A team appointment keeps `team_id` and reads its committee from the team. Check `leadership_appointments_scope`: exactly one of `team_id` and `committee_id`. |
| `leadership_appointments.team_id`                | Now nullable (committee leadership).                                                                                                                                                                           |
| `leadership_appointments_one_per_committee`      | Unique `(member_id, committee_id)` among active committee-level appointments; with 0033's `(member_id, team_id)` index, one active position per member per scope, also when the team is absent.                |
| `leadership_requests.team_id`                    | Now nullable: no team is a committee-level request (`committee_id` was always recorded).                                                                                                                       |
| `leadership_requests_one_pending_committee`      | Unique `(member_id, committee_id)` among pending committee-level requests.                                                                                                                                     |
| `verification_settings.leadership_requests_open` | Boolean, default `true`: whether members may send new requests. Changed by Board Administration or Technical (`set_leadership_requests_open`), audited.                                                        |
| `organizational_positions.max_holders_per_team`  | Now read as holders **per scope** (the committee itself or one team); still 1 each by default, enforced under the organization lock.                                                                           |

### Permissions (0035, ADR 0027)

Additive; existing rows are unchanged. Private tables under forced RLS, owned by
`uc02_routine_owner`.

| Table or change                                      | Rule                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.permission_catalog`                         | One row per permission: `key`, `area`, `label_en`, `description_en`, `scopable`, `sort_order`. 34 rows seeded by the migration; 0042 adds the nine `certificates.*` (43).                                                             |
| `private.access_level_permissions`                   | `(access_level, permission)` primary key, `scope` `all` or `own` (`own` only for `COMMITTEE_MANAGER`). The fixed meaning of each personal level.                                                                                      |
| `private.group_permissions`                          | A committee's (`committee_id`) or a team's (`team_id`, cascade on team deletion) configuration: one row per granted permission with `scope`, `granted_by`, `granted_at`. Exactly one of the two ids; unique per group and permission. |
| `organizational_positions.max_holders_per_committee` | New: holders per position at committee level, initialised from `max_holders_per_team`, which is now the per-team limit only. `NULL`: no limit.                                                                                        |
| Audit                                                | `permissions.changed` (group, previous and new permissions, full access flag, note); index on the group id for the history view.                                                                                                      |

### Email Centre (0036, ADR 0028)

Additive. Private tables under forced RLS.

| Table                        | Rule                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.email_preferences`  | `member_id` (cascade with the member), `announcements`, `source` (`member` or `unsubscribe_link`). No row: subscribed.                                                                                                                                                                                           |
| `private.email_suppressions` | Lower-cased address, `reason` (`bounced`, `complained`, `invalid`, `manual`), `detail`. Never emailed again.                                                                                                                                                                                                     |
| `private.email_templates`    | Name, English and Arabic subject and body, revision, archived time.                                                                                                                                                                                                                                              |
| `private.email_campaigns`    | A draft or a send: `status` (`draft`, `queued`, `sending`, `completed`, `cancelled`, `halted`), `language`, the English and Arabic content, the `audience` filters (JSON), who created and queued it, `recipient_count`, `halt_reason`.                                                                          |
| `private.email_deliveries`   | One per recipient per campaign (unique by campaign and address, and by campaign and member): the address and name snapshot, `status` (`pending`, `sending`, `accepted`, `delivered`, `failed`, `skipped`), attempts, next attempt, lease, provider message id, last error, skip reason. Cascade with the member. |

Indexes for the audience filters: `members (category, institution_id)`, `members (major)`, GIN on
`members.interests`, `membership_applications (member_id)` and active appointments by member.

### Public statistics (0049, ADR 0039)

| Object                                        | Rule                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.public_statistics_config`            | One row (`id = 1`): `draft` and `published` JSON documents (each statistic's mode, manual, historical value and cutoff, note; the home and About pages' sections, ordered items with visibility and English and Arabic labels, the chart; the record's foundation year and the years that differ from automatic), `draft_revision`, who and when for each. Validated by `statistics_config_problem`. |
| `private.site_visit_days`                     | Visits per day (Asia/Muscat). Only counts.                                                                                                                                                                                                                                                                                                                                                           |
| `private.site_visit_salts`, `site_visit_seen` | Today's and yesterday's salt and the salted hashes of visitors already counted; older rows deleted at every visit.                                                                                                                                                                                                                                                                                   |
| Permissions                                   | Area `statistics`: `statistics.view`, `statistics.manage` (Board Administration and Technical).                                                                                                                                                                                                                                                                                                      |
| Audit                                         | `statistics.draft_saved` (with the sections changed), `statistics.published`, `statistics.draft_discarded`.                                                                                                                                                                                                                                                                                          |

### Email provider delivery (0050, ADR 0040)

| Table                          | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.email_provider_sends` | One row per message a sender is about to hand, or handed, to the provider: `status` (`reserved`, then `accepted` with `source` (`campaign`, `certificate`, `notice`, `test`), `source_id`, the lower-cased `email`, the unique `provider_message_id` and `accepted_at`), and `delivered_at`, `bounced_at`, `complained_at`, `event_detail` from the webhook. Rows of the last 24 hours make the daily budget; rows older than 30 days are deleted. |
| `private.email_provider_state` | One row: `paused_until` and `pause_reason` after the provider reported its quota used up or refused the configuration.                                                                                                                                                                                                                                                                                                                             |

Both are owned by `uc02_routine_owner` with forced row-level security and no grants; only the
routines below read or write them.

### Registration forms (0056, 0057, ADR 0046)

Applied to staging on 2026-12-10; not applied to production. Every table below is owned by `uc02_routine_owner` with
forced row-level security, a `routine_owner` policy only and no grants: the runtime reaches them
through routines ([Database security](database-security.md)).

| Object                                                    | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.registration_forms`                              | One form: `committee_id` (the owner; NULL is the Society), `event_id` (unique: every event has exactly one form, created by the trigger `events_registration_form` and kept on the event's committee by `events_registration_form_committee`), `project_id` (not with an event), `status` (`draft`, `published`, `closed`, `archived`; an event's form is `published` or `closed`), `title_en`/`title_ar` (≤ 200; an event's form may leave them empty and use the event's title), `description_*` (≤ 5000), `opens_at` before `closes_at`, `capacity` (1–100,000; NULL for an event's form, which uses the event's), `waitlist`, `acceptance` (`automatic`, `manual`), `participation` (`individual`, `team`, `either`) with `team_min`/`team_max` (2–50, counting the registrant), `team_members` (`anyone`, `members`), `audience` (`anyone`, `members`), `phone_mode` (`hidden`, `optional`, `required`; NULL exactly for an event's form, which uses the event's `phone_required`), `allow_edit`, `allow_withdraw`, `confirmation_*` (≤ 2000), `draft` (the working structure, valid by `form_structure_valid`), `revision` (optimistic saves), `published_version` (set once published, kept when archived) |
| `private.registration_form_versions`                      | The published versions `(form_id, version)` with their `structure`, `published_by`, `published_at`. Never updated; registrations keep answering the version they were made with                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `private.registration_templates`                          | The library: `committee_id` (NULL: the Society), `name` (1–120), `description` (≤ 500), `category` (`general`, `workshop`, `competition`, `conference`, `training`, `volunteering`, `recruitment`, `project`, `other`), `status` (`draft`, `published`, `archived`), `structure`, `settings` (the behaviour settings, `form_template_settings_valid`), `built_in` (the eight Society starters), `revision`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `private.registration_answers`                            | One row per answered question: `(registration_id, question_id)`, `value` as JSON (`string`, `number`, `boolean` or `array`, ≤ 12,000 bytes). Answers to hidden questions are never stored                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `private.registration_teams`, `registration_team_members` | A team entry's `name` (1–120) and its other members by `position` (1–49): `name`, lower-cased `email` (unique per team), `member_id` when the email is a Society member's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `private.registration_uploads`                            | File answers: `form_id`, `question_id`, `registration_id` once attached, `status` (`uploading`, `ready`), `storage_bucket`, `storage_key` (`form-uploads/<uuid>.(pdf                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | jpg | png)`), `media_type`, `byte_size`(≤ 4 MB),`sha256`, `file_name`. Deleting a row queues its object (trigger `registration_uploads_removed`) |
| `private.form_upload_attempts`                            | The upload rate limit: 20 per address or member per 10 minutes; rows kept an hour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Permissions                                               | Area `forms`: `forms.view`, `.create`, `.edit`, `.publish`, `.responses`, `.export`, `.review`, `.templates` (sort 150–157, scopable), backfilled from the events and registrations permissions ([Roles and permissions](roles-and-permissions.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Audit                                                     | `form.created`, `form.saved`, `form.published`, `form.status_changed`, `form.duplicated`, `form.deleted`, `form.template_saved`, `form.template_status_changed`, `form.responses_exported`, `registration.submitted`, `registration.approved`, `registration.rejected`, `registration.withdrawn`, `registration.answers_edited`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The structure JSON is `{ "items": [...] }`: questions (`short_text`, `long_text`, `email`,
`phone`, `number`, `date`, `dropdown`, `single_choice`, `multiple_choice`, `yes_no`, `consent`,
`file`) and layout items (`section`, `description`, `page_break`), at most 150 items and 100
questions, ids `q_…` and option ids `o_…`, at most one condition per item on an earlier choice or
yes/no question or on `$participation`; a section's condition hides everything up to the next
section ([`lib/forms/structure.ts`](../../lib/forms/structure.ts) is the TypeScript copy).

### Registration form engines (0058, ADR 0047)

Applied to staging on 2026-12-10; not applied to production. Attendance, communications and certificates are keyed on the
registration form. Table names are historical. `event_id` stays where it was, derived: the trigger
`form_context_event` fills it from the form (and the form from the event for a caller that gives only
the event) and refuses any other value (`23514`).

| Object                                                         | Change                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.registration_forms`                                   | `activity_starts_at`, `activity_ends_at` (not before the start), `activity_location` (≤ 200), `attendance_enabled`. An event's form leaves the first three NULL and always takes attendance. `form_activity(form)` answers when, where and the title for both |
| `private.event_checkin_sessions`, `certificate_event_settings` | Primary key `form_id` (one row per form); `event_id` nullable and unique                                                                                                                                                                                      |
| `private.event_comm_settings`                                  | Primary key `(form_id, kind)`; kinds also `submission_received`, `accepted`, `rejected`; recipients also `all`, `pending`, `rejected`                                                                                                                         |
| `private.event_reminder_rules`, `email_campaigns`              | `form_id` (cascade); a campaign has a form exactly when it has an `event_kind` and an `origin`                                                                                                                                                                |
| `private.certificate_event_settings`                           | `rule` (`disabled`, `manual`, `on_acceptance`, `on_attendance`, `on_completion`); `enabled` only with an automatic rule; a template unless disabled                                                                                                           |
| `private.certificate_batches`, `issued_certificates`           | `form_id`; batch kind `form`. Certificates of a form without an event use the key `form:<form>:<role>:<person>`; an event's keep `event:…`                                                                                                                    |
| Email templates                                                | Three published Society templates, `0e000000-0000-4000-8000-000000000113` to `…115`                                                                                                                                                                           |
| Permissions                                                    | Area `attendance`: `attendance.view`, `.configure`, `.scan`, `.record`, `.export` (sort 160–164, scopable)                                                                                                                                                    |
| Audit                                                          | `registration.completed`, `registration.uncompleted`; rows about a form carry `changes.formId` (index for attendance history)                                                                                                                                 |

### Committee names from the database (0065, ADR 0054)

Not applied to any hosted database yet. No table, column or row changes: four readers also return a
committee's Arabic name (`public.committees.name_ar`, `null` without one) beside the English
`name`, read on every call.

| Routine                                | Change                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `private.public_leadership()`          | `nameAr` on each committee                                                            |
| `private.public_event_options(uuid[])` | New column `committee_name_ar` (created again: a new return type)                     |
| `private.leadership_scope_json`        | `nameAr` on `committee`, so `get_own_leadership`'s appointments and requests carry it |
| `private.get_leadership_options(uuid)` | `nameAr` on each committee                                                            |

### Event registration methods (0064, ADR 0053)

Applied to staging, the database the public sites use, on 2026-12-12. How people register for an
event, stored on the event; the event keeps its one registration form whatever the method.

| Object                       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.events`              | `registration_method` (`text NOT NULL DEFAULT 'internal'`: `internal`, `external`, `email`, `none`); `registration_url` (≤ 2000, `http`/`https` with a real host name, no credentials, required for `external`); `registration_email` (≤ 254, one address safe in a `mailto:` link, required for `email`). Constraints `events_registration_method_check`, `_url_check`, `_email_check`, `_target_check`. The link and the address are kept when the method changes. Every existing event became `internal` |
| `private.registration_forms` | No column change. Its `opens_at`, `closes_at` and `status` (`closed` by hand) now apply to the `external` and `email` methods too; `form_state` reports `method` (and `reason = 'method'`, not open) while the event registers elsewhere or not at all                                                                                                                                                                                                                                                      |
| Form structure               | A question may carry `teammate` (`true` or `false`): whether team leaders collect it from teammates. Without it, the dashboard decides from the wording ([`lib/forms/teammates.ts`](../../lib/forms/teammates.ts)). Not on layout items                                                                                                                                                                                                                                                                     |
| Audit                        | `event.registration_changed` (`before` and `after` method, link and address; `registrationsKept`); a save of the dates from the event editor writes `form.saved` with `via: 'event'`                                                                                                                                                                                                                                                                                                                        |

The public state is derived by `event_registration` and never stored: `none` for the `none` method
(also after the event has started); for `internal` the form's state (`open`, `waitlist`, `full`,
`not_open`, `closed`); for `external` and `email` `not_open` before the form's opening date,
`closed` after its closing date, when an organizer closed it or once the event has started, `full`
when an organizer marked the event full, otherwise `open`.

### Google Forms import (0063, ADR 0052)

Applied to staging on 2026-12-11; not applied to production. No table or column changes. Audit
action `form.imported`, with `changes`: `formId`, `revision`, `mode` (`new`, `append`, `replace`),
`created`, `source` (`kind` `google_api`, `google_public` or `json`, the Google form's ID and
title), `summary` (how many questions were imported, left out, partly supported, not imported and
already in the form), `questions` (in the working copy afterwards), `removedAnswered` (answered
questions removed with the explicit choice) and `detailsChanged`. Imported questions have IDs
`q_g` followed by 15 characters derived from the Google form and item, so importing the same form
again is recognised without recording imports anywhere else.

### Permanent certificate deletion (0059, ADR 0048)

Applied to staging on 2026-12-11; not applied to production. No table or column changes. Permission
`certificates.delete` (certificates, scopable, sort 170) for the levels holding `events.delete`;
audit action `certificate.deleted` (the number, status, source, role, batch, event, form or project,
and `bulk`). `cert_delete` deletes certificates and their `certificate_links` rows and clears
`replaces_id` and `replaced_by_id` pointing at them. `delete_event_permanently` deletes an event's
`certificate_batches` with it once no certificate is left.

### Media library, recipient selection, certificate email delivery (0053, ADR 0043)

Applied to staging on 2026-12-05; not applied to production. Since 0054 (ADR 0045, applied to staging on
2026-12-09) `url`, `web_url` and `thumb_url` may hold private Blob URLs
(`https://<store>.private.blob.vercel-storage.com/media/...`). They are storage addresses for
Core's reads and deletions: routines hand out delivery paths instead (`/v1/media/<id>/web`,
`/admin/media/<id>/<file>`), through `media_delivery_url` and `media_file`.

| Object                                           | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `private.media_assets`                           | One image of the shared library: `status` (`uploading` while its files are stored, counted in usage; `ready`), `storage` (`blob` Vercel Blob, `test` the local test storage, `supabase` an email image from before 0053), `name` (≤ 120), `category` (`logo`, `photo`, `background`, `frame`, `signature`, `graphic`, `header`, `other`), `alt_en` and `alt_ar` (≤ 300), `mime` (`image/png` or `image/jpeg`), `source_format` (`png`, `jpeg`, `webp`, `svg`), `width` and `height` (≤ 10,000), `bytes` (all its files together, ≤ 50 MB), `source_sha256` (duplicates), `url`, `pathname`, `web_url`, `web_pathname`, `thumb_url`, `thumb_pathname` (required when ready; a Blob URL must be `https://<store>.public.blob.vercel-storage.com/media/…`), `committee_id` (the owner; NULL is the Society), `uploaded_by`, `created_at`, `updated_by`, `updated_at`. Email images became assets with the same id and `/v1/email/images/<id>` URLs. |
| `private.media_settings`                         | One row: `storage_limit_bytes` (default 500 MB, 10 MB–100 GB), `max_upload_bytes` (default and maximum 3.5 MB, at least 100 kB), `warning_percent` (default 80, 50–99), `allowed_formats` (default PNG, JPEG, WebP, SVG), `uploads_enabled`, `updated_by`, `updated_at`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `private.media_deletions`                        | Storage objects still to delete: `storage`, `targets` (1–10 URLs or keys), `attempts`, `last_error`, `next_attempt_at`. Removed when deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `private.issued_certificates.email_delivered_at` | New: when the provider's webhook reported the certificate email delivered. A bounce or complaint sets `email_status` to `failed` with the reason.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Audience                                         | `selection`: `["all"]` (default: everyone matching, minus `exclude`) or `["chosen"]` (only `include`, at most 500).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Permissions                                      | Area `media`: `media.view`, `.upload`, `.edit`, `.delete` (sort 140–143, scopable) and `media.settings` (144, Society-wide); `certificates.email_send` (111, scopable). Backfilled from the design, publishing, managing and issuing permissions ([ADR 0043](../adr/0043-media-library-and-visual-studio.md#permissions-adr-0027-model-new-area-storage-and-media)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Audit                                            | `media.uploaded`, `media.updated`, `media.deleted`, `media.settings_changed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The three new tables are owned by `uc02_routine_owner` with forced row-level security, a
`routine_owner` policy only and no grants. `private.email_images` receives no new rows from Core:
its registration routine is revoked from the runtime.

### Event communications (0052, ADR 0042)

Applied to staging on 2026-12-05; not applied to production.

| Object                                  | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.email_campaigns` (new columns) | `event_id` (cascade with the event), `event_kind` (one of twelve kinds), `origin` (`manual`, `automatic`, `reminder_rule`), all three set or all null; `dedupe_key` (who already received "this" email: kind plus the event date or a location hash, once per event, or null for announcements); `send_after` (a scheduled send's time, required by status `scheduled`, or a rule's due time); `request_key` (unique: a repeated submission returns the first result); `reminder_rule_id` (set null when the rule is removed). Status gains `scheduled`; `halt_reason` gains `MISSED`, `EVENT_UNAVAILABLE`, `TEMPLATE_UNAVAILABLE`. Indexes on `(event_id, event_kind, created_at DESC)` and on scheduled `send_after`. |
| `private.email_deliveries` (changed)    | `member_id` nullable; new `registration_id` (cascade with the registration) and `round` (organizer retries, 0–50); a delivery names a member or a registration. `skip_reason` gains `registration_ended`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `private.event_comm_settings`           | Per event and kind: `enabled` (automatic kinds: send automatically; change kinds: notify by default), `template_id`, `language`, `recipients` (`confirmed`, `waitlisted`, `registered`, `attendees`, `absentees`), subjects (≤ 200), custom texts (≤ 2,000), `updated_by` (the sender of automatic emails). Primary key `(event_id, kind)`; cascade with the event.                                                                                                                                                                                                                                                                                                                                                     |
| `private.event_reminder_rules`          | `event_id` (cascade), `kind` (`reminder`, `attendance_reminder`, `post_event`), `offset_minutes` (minutes before the start, −20,160 to 86,400, never 0; negative is after), recipients, template, language, subjects, custom texts, `enabled`, `fired_for` (the event date it fired, or was passed, for), creator and last editor (its sender). At most ten per event (checked by the routine).                                                                                                                                                                                                                                                                                                                         |
| Seed                                    | Twelve published Society templates, purpose `event`, one per kind: templates `0e000000-0000-4000-8000-000000000101` to `…0112`, versions `…0201` to `…0212` (`lib/event-comms/defaults.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Trigger                                 | `registrations_event_comms` on `public.registrations` (after insert or update of `status`): automatic confirmation, waitlist and promotion emails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Permissions                             | Area `event_communications`: `events.comms_view`, `.comms_send`, `.comms_reminders`, `.comms_templates`, `.comms_history`, `.comms_retry` (sort 130–135, scopable), backfilled from `registrations.view` and `events.edit` with the same scope.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Audit                                   | `event.comm_queued`, `event.comm_scheduled`, `event.comm_drafted`, `event.comm_cancelled`, `event.comm_retried`, `event.comm_settings_changed`, `event.comm_failed`, `event.reminder_saved`, `event.reminder_deleted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

The two new tables are owned by `uc02_routine_owner` with forced row-level security, a
`routine_owner` policy only and no grants. `private.event_change_notices` (0044) receives no new
rows: `event_queue_change_notices` only supersedes waiting ones.

### Email Template Studio (0051, ADR 0041)

Applied to staging on 2026-12-04; not production.

| Object                                                  | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.email_templates` (new columns)                 | `committee_id` and `team_id` (the owner; NULL is the Society; a team needs its committee), `purpose` (`general`, `event`, `membership`, `project`, `certificate`, `other`, or `section` for a reusable header or footer, which needs a design), `description` (300), `design` (the block document, at most 300 kB; NULL for a plain Markdown template), `published_version_id`, `published_revision` (the draft revision last published). Existing templates became their published version 1. |
| `private.email_template_versions`                       | Immutable published versions: template, `version` (unique per template), name, purpose, subjects, bodies, design, `fields` (the dynamic fields used, at most 40), `published_by`, `published_at`. Campaigns and certificate batches always send a version.                                                                                                                                                                                                                                     |
| `private.email_images`                                  | Uploaded template images: `storage_key` (`email-images/<uuid>.(png                                                                                                                                                                                                                                                                                                                                                                                                                             | jpg)`, unique), `content_type`, `width`(≤ 1200),`height`(≤ 4000),`bytes`(≤ 2 MiB),`committee_id`, `uploaded_by`. |
| `private.email_campaigns` (new columns)                 | `template_version_id`, `custom_text_en` and `custom_text_ar` (2,000 each), `context` (what the committee, team and event fields resolve to, fixed when queued).                                                                                                                                                                                                                                                                                                                                |
| `private.certificate_batches.email_template_version_id` | New, nullable: the template a batch emails with; NULL uses the default certificate template.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Seed                                                    | The default certificate template, Society-owned, purpose `certificate`: template `0e000000-0000-4000-8000-000000000001`, version `0e000000-0000-4000-8000-000000000002`.                                                                                                                                                                                                                                                                                                                       |
| Audience                                                | `audience_member_ids` accepts `events` (up to 20) and `participation` (`all`, `registered`, `attended`, `registered_not_attended`, `open_attendance`); member registrations only, superseded ones never.                                                                                                                                                                                                                                                                                       |
| Permissions                                             | `email.templates`, `email.templates_publish`, `email.audience_society` (not scopable), `email.audience_events`, `email.history`, `certificates.email_templates`, `certificates.email_retry`, each backfilled with its scope from `email.manage`, `email.manage`, Society `email.compose`, `email.send`, `email.view`, `certificates.issue` and `certificates.revoke`. `email.manage` is relabelled "Society email templates".                                                                  |
| Audit                                                   | `email.template_created`, `email.template_published`, `email.template_restored` (with the existing `email.template_archived`), `certificate.email_retried`.                                                                                                                                                                                                                                                                                                                                    |

The two new tables are owned by `uc02_routine_owner` with forced row-level security, a
`routine_owner` policy only and no grants.

### Committee membership without approval (0048, ADR 0038)

| Object                                                    | Rule                                                                                                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `private.membership_applications.committee_id`, `team_id` | The committee (and team, set null if deleted) chosen at registration; a team needs a committee. The member joins that roster when the membership is activated. Indexed by committee. |
| `private.committee_join_requests`                         | Kept as history: no new rows; 0048 closed every pending one (accepted, or declined with a rejected application).                                                                     |
| `private.committee_members`                               | Also written by `membership_complete_activation` (`source: registration`) and by the member's own `set_own_committee` (`source: self`).                                              |
| Audit                                                     | `committee.join_skipped` (a chosen committee archived or removed before activation).                                                                                                 |

### Discipline optional in the profile (0047, ADR 0037)

No schema change. `public.members.major` (the discipline) was already nullable; since 0047 a
member may clear it in their profile (`update_own_profile_v2`), and no stored value changed.

### Technical Team committee removed, discipline optional (0046, ADR 0037)

| Object                                       | Rule                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.committees`                          | The row with slug `technical-team` deleted, after checking it owned no events, projects, certificates, email campaigns, manager grants, teams, roster places or leadership; its join requests and `group_permissions` rows deleted with it. |
| `private.uc02_audit.committee_id`            | No foreign key: audit rows keep a removed committee's id as a plain reference. New action `committee.deleted` (also in the administration activity).                                                                                        |
| `private.membership_applications.discipline` | Nullable: registration no longer asks for it. The shape check still applies to a value.                                                                                                                                                     |

### Committee enrollment at registration (0045, ADR 0036)

Additive.

| Object                                      | Rule                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.committees`                         | New `registration_open` (default true; `board-administration` false, also on insert by trigger), `name_ar` (2–80 characters) and `description_ar` (≤ 1,000). `description` is the English description, shown in the dashboard and to registrants. The routine owner may update the three new columns. |
| `private.committee_teams.registration_open` | New, default true. Independent of the committee's setting.                                                                                                                                                                                                                                            |
| `private.committee_members.team_id`         | New, nullable (set null when the team is deleted): the team a member joined through.                                                                                                                                                                                                                  |
| `private.committee_join_requests`           | The committee chosen at registration: `application_id` (unique, cascade with the application), `committee_id`, `team_id` (set null when the team is deleted), `status` (`pending`, `approved`, `declined`), decider, time, note (≤ 500), revision. Forced RLS, owner policy only, no grants.          |
| Audit                                       | `committee.join_requested`, `committee.join_approved`, `committee.join_declined`, `committee.registration_changed`, `team.registration_changed`; all shown in the committee's activity.                                                                                                               |

### Rescheduling and Email Centre scopes (0044, ADR 0035)

Additive.

| Object                                 | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.event_change_notices`         | One notice of a new event date per registration: `event_id` and `registration_id` (cascade), `change_id` (the move; its `event.rescheduled` audit row has the same `changeId`), the address and name snapshot, `previous_date` (what the participant last knew) and `new_date` (never equal), `status` (`pending`, `sending`, `sent`, `failed`, `superseded`, `skipped`), `skip_reason` (`suppressed`, `not_registered`, `event_closed`), attempts, next attempt, lease, last error, `sent_at`. At most one `pending` per event and registration. Forced RLS, owner policy only, no grants. |
| `private.email_campaigns.committee_id` | New, nullable: the message's scope. NULL is the Society; a committee's message reaches only that committee's members. Index `(committee_id, created_at DESC)`.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `private.permission_catalog`           | New `email.view` (90), `email.compose` (91), `email.manage` (93, not scopable); `email.send` is now scopable (92). Every level and group that held `email.send` received the other three with the same scope.                                                                                                                                                                                                                                                                                                                                                                               |
| Audit                                  | `event.rescheduled` (`changeId`, `from`, `to`, `registrations`, `notices`, `checkinSessionMoved`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Certificates (0042, ADR 0033)

Additive. Private tables under forced RLS with an owner-only policy and no grants; Core uses the
`private.cert_*` routines.

| Table                                       | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `private.certificate_settings`              | One row (`id = 1`): `number_prefix` (default `ES`, 1–10 capitals or digits, starting with a letter), `sequence_digits` (3–8, default 4), `default_delivery` (`profile` or `profile_email`), `external_link_days` (1–365, default 30), `allow_external` (default true), `signatory_name`, `signatory_title`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `private.certificate_sequences`             | `(year, last)`: the per-year sequence for numbers, taken under a row lock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `private.certificate_templates`             | `name`, `description`, `category` (`participation`, `attendance`, `completion`, `appreciation`, `achievement`, `recognition`, `other`), `committee_id` (NULL: a Society template), `team_id` (requires a committee), `status` (`draft`, `published`, `archived`), `draft` (jsonb, checked by `private.cert_design_valid`), `revision`, `published_version`, `draft_changed`, creator and editor.                                                                                                                                                                                                                                                                                                                                                      |
| `private.certificate_template_versions`     | `(template_id, version)` unique: the published design, name and category, who published it and when. Never updated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `private.certificate_batches`               | One issuing action: `kind` (`event`, `project`, `individual`, `bulk`, `automatic`), the template version, committee, event or project, `delivery`, `title`, `values` (jsonb, at most 8,000 bytes), `created_by` (NULL exactly for `automatic`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `private.issued_certificates`               | One certificate: `number` (unique, `PREFIX-YY-SEQ-XXXXX`), batch, template version, committee, event, project, registration, `member_id` and/or `recipient_email`, `recipient_name`, `role`, `fields` (the frozen values), `dedupe_key` (unique among `processing` and `issued`), `status` (`processing`, `issued`, `failed`, `revoked`), `attempts`, `lease_until`, `last_error`, `delivery`, `email_status` (`none`, `queued`, `sent`, `failed`, `skipped`), `email_attempts`, `email_round`, `email_lease_until`, `email_error`, `email_sent_at`, `issued_at`, `revoked_at`, `revoked_by`, `revocation_reason`, `replaces_id`, `replaced_by_id`. A certificate that is not revoked names a member or an email; only a revoked one can be replaced. |
| `private.certificate_links`                 | An external recipient's download link: `certificate_id`, `token_hash` (SHA-256 of a 256-bit token, unique), `expires_at`. The token itself is never stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `private.certificate_event_settings`        | Per event (cascade on event deletion): `template_id`, `enabled`, `delivery`, `title`, who changed it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `private.certificate_verification_attempts` | `(ip_address, created_at)` for the public verification limit; rows older than an hour are deleted on use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Trigger `registrations_certificate_after_attendance` (AFTER INSERT OR UPDATE OF `attended` on
`public.registrations`) calls `private.cert_after_attendance()`: when attendance becomes true for
an event whose automation is on, it creates an `automatic` batch and a `processing` certificate,
and catches any error (audited as `certificate.failed`). The deletion summaries of events and
projects report `CERTIFICATES_EXIST` for any certificate or batch (since 0059 an event's only for
certificates; its empty batches are deleted with it); `purge_member_data` revokes and
anonymizes the person's certificates and deletes their links.

### Projects (0029)

#### `private.projects`

| Column               | Type        | Null | Default             |
| -------------------- | ----------- | ---- | ------------------- |
| `id`                 | uuid        | no   | `gen_random_uuid()` |
| `member_id`          | uuid        | no   |                     |
| `committee_id`       | uuid        | no   |                     |
| `content`            | jsonb       | no   | `{}`                |
| `revision`           | integer     | no   | `1`                 |
| `status`             | text        | no   | `draft`             |
| `approved_revision`  | integer     | yes  |                     |
| `published_revision` | integer     | yes  |                     |
| `published_content`  | jsonb       | yes  |                     |
| `created_at`         | timestamptz | no   | `now()`             |
| `updated_at`         | timestamptz | no   | `now()`             |

- **Status:** `draft`, `submitted`, `under_review`, `approved`, `rejected` or
  `changes_requested`.
- **Content:** `content` and `published_content` are each at most 64 KiB of JSON.
- **Publication:** `published_revision` and `published_content` are set together.
- **Approval:** `approved_revision` requires `status = 'approved'` and equals `revision`.
- **Foreign keys:** `members` and `committees`.
- **Indexes:** `(member_id, updated_at DESC, id)` and `(status, updated_at DESC, id)`.

#### `private.project_media`, `private.project_history`

- **`project_media`:** `id`, `project_id` (foreign key), `object_key` (unique,
  `project-images/<uuid>.(jpg|png|webp)`, `webp` since 0055), `created_at`.
- **`project_history`:**
  - `id`, `project_id` (foreign key), `actor_id` (foreign key to `auth.users`), `revision`,
    `feedback` (at most 2,000 characters), `occurred_at`;
  - `action` is one of `created`, `saved`, `submitted`, `under_review`, `approved`, `rejected`,
    `changes_requested`, `published`, `unpublished`, `media_added`, `media_removed`.

### Audit and API clients

#### `private.uc02_audit` (0003; widened by most later migrations)

| Column            | Type        | Null | Default             |
| ----------------- | ----------- | ---- | ------------------- |
| `id`              | uuid        | no   | `gen_random_uuid()` |
| `occurred_at`     | timestamptz | no   | `now()`             |
| `committee_id`    | uuid        | yes  |                     |
| `event_id`        | uuid        | yes  |                     |
| `registration_id` | uuid        | yes  |                     |
| `actor_kind`      | text        | no   |                     |
| `actor_user_id`   | uuid        | yes  |                     |
| `action`          | text        | no   |                     |
| `changes`         | jsonb       | no   |                     |

- **`actor_kind`:** `anonymous`, `authenticated`, `maintenance`, `migration` or `erased`.
  `actor_user_id` is required exactly for `authenticated` and `maintenance`.
- **`action`** is a closed list:
  - events: `event.created`, `event.updated`, `event.published`, `event.held`,
    `event.reopened`, `event.archived`, `event.restored`, `event.review_flagged`,
    `event.review_unflagged`, `event.approved`, `event.review_rejected`;
  - registrations: `registration.created`, `registration.waitlisted`, `registration.promoted`,
    `registration.superseded`, `registration.member_linked`, `registrations.exported`;
  - access: `grant.activated`, `grant.revoked`, `access.granted`, `access.reassigned`,
    `access.revoked`, `access.technical_changed`, `access.suspended`, `access.reactivated`,
    `manager.assigned`, `manager.reassigned`, `manager.revoked`, `board_admin.granted`,
    `board_admin.revoked`, `technical.granted`, `technical.revoked`;
  - users: `user.created`, `user.invited`, `user.invitation_resent`,
    `user.password_reset_sent`, `user.password_admin_reset`;
  - membership: `membership.submitted`, `membership.verified`, `membership.approved`,
    `membership.rejected`, `membership.activated`, `membership.document_viewed`,
    `membership.policy_changed`, `membership.account_linked`;
  - attendance: `attendance.session_changed`, `attendance.confirmed`, `attendance.exported`,
    `attendance.manual_confirmed`, `attendance.manual_reverted`, and since 0041
    `attendance.settings_changed`, `attendance.walk_in`, `attendance.pass_scanned`;
  - members: `member.phone_updated`, `member.profile_updated`, `member.photo_changed`,
    `member.email_synced`, `member.change_requested`, `member.change_decided`;
  - committees: `committee.created`, `committee.updated`, `committee.archived`,
    `committee.restored`, `committee.member_added`, `committee.member_updated`,
    `committee.member_removed`;
  - deletions: `event.deleted`, `project.deleted`, `member.deleted`,
    `account.erasure_started`, `account.erased`;
  - other: `legacy.smoke_archived`, `history.imported`.
- **Append-only.** No role holds `DELETE`. The trigger `uc02_audit_update_guard`
  (`private.guard_audit_update`) refuses every update except the pseudonymization performed by
  account erasure.
- **Indexes:** `(event_id, occurred_at, id)`, `(committee_id, occurred_at, id)`, and an
  expression index on `changes->>'applicationId'` for membership actions.

#### `private.api_clients` (0024)

`id`, `name`, `key_prefix` (unique, `^[a-z0-9_]{8,40}$`), `key_hash` (64 hex: SHA-256 of the
full token), `environment` (`staging` or `production`), `scopes` (`text[]`), `active`,
`created_at`, `expires_at`, `revoked_at` (revoked implies inactive), `note`.

### Legacy tables with no application code

`public.archive_items` (foreign key `uploaded_by` → `members`) and
`public.mentorship_connections` (two foreign keys to `members`) come from the original data model
(0000). Nothing in `app/` or `lib/` reads or writes them. Their rows block permanent deletion of a
referenced member (ADR 0024).

## Authoritative sources and drift

| Source                                                             | Authority                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db/migrations/*.sql` with `meta/_journal.json`                    | **Authoritative** for tables, constraints, routines, policies and grants                                                                                                                                                                                                                                                                                                                                                                                          |
| [`db/schema.ts`](../../db/schema.ts)                               | Partial Drizzle model for typing and generated migrations. It models `auth.users` (stub), `committees`, `members`, `administrative_access`, `events`, `registrations`, `certificates`, `archive_items`, `mentorship_connections`, `registration_attempts`, `private.event_checkin_sessions`, `private.member_pass_keys`, `private.member_registration_attempts`, `private.projects`, `private.project_media`, `private.project_history` and `private.uc02_audit`. |
| [`docs/UC-02_Data_and_Security.md`](../UC-02_Data_and_Security.md) | The UC-02 target contract (events and registrations), now historical for later migrations                                                                                                                                                                                                                                                                                                                                                                         |

Observed drift (**Source**):

1. `db/schema.ts` does not model:
   - `private.api_clients`;
   - the five `private.membership_*` tables;
   - `private.member_change_requests`, `private.committee_members` and
     `private.account_erasures`;
   - the view `private.access_auth_users`.

   The application reaches them only through routines, so this is a documentation gap, not a
   runtime fault.

2. `db/schema.ts` still declares foreign keys from `uc02_audit.event_id` and `registration_id` to
   `events` and `registrations`. Migration 0032 dropped them. A future `drizzle-kit generate` could
   try to re-add them; review generated SQL carefully.
3. `members.id` is commented as "= auth.users.id" in `schema.ts`, but no foreign key exists in the
   migrations.
4. [`db/README.md`](../../db/README.md) says the historical staging-only 0002 is not in the Drizzle
   journal. It is in the journal (`idx 2`, `0002_staging_rls_anon_landing_page`).
