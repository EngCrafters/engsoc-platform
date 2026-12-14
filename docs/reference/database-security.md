# Database security

How the database itself enforces access: roles, grants, row-level security (RLS), the routine
boundary, triggers and the Supabase Auth relationship. Source: the migrations, cross-checked
read-only against a local replay database (see [Database schema](database-schema.md)). Hosted
role passwords, Supabase dashboard settings and live grants were **not** inspected.

## The model in one paragraph

The Next.js server connects as the restricted login role `app_runtime`:

- it has **no table privileges** at all;
- it may execute only an explicit list of `private.*` routines;
- those routines are `SECURITY DEFINER`, owned by the non-login role `uc02_routine_owner`, and run
  with `search_path = public, pg_temp`;
- each routine receives the verified actor's user ID (`p_actor`) from the server, re-checks that
  actor's live access, locks the rows it changes, writes its audit row in the same transaction,
  and returns `jsonb` with a `code`.

Every application table has RLS **enabled and forced**, with policies that admit the routine owner
(and, narrowly, the dashboard's authenticated reads). The browser-facing Supabase roles see almost
nothing directly. ADR 0015 explains why the server, not the database session, supplies the actor.

```mermaid
flowchart LR
  S["Next.js server<br/>APP_RUNTIME_DATABASE_URL"] -->|"login: app_runtime<br/>EXECUTE only"| R["private.* routines<br/>SECURITY DEFINER<br/>owner: uc02_routine_owner"]
  R -->|"table grants + RLS policy<br/>routine_owner_full_access"| T[("public.* / private.* tables<br/>FORCE ROW LEVEL SECURITY")]
  D["Dashboard Supabase client<br/>(authenticated JWT)"] -->|"SELECT under RLS:<br/>own grant, scoped committees,<br/>events, registrations"| T
  A["anon"] -->|"column SELECT on published events"| T
  M["app_maintenance<br/>(operator, outside the app)"] -->|"set_technical_access,<br/>audit SELECT"| T
```

## Roles

| Role                 | Login | Bypass RLS | Purpose                                                                                                                                                     |
| -------------------- | ----- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_runtime`        | yes   | no         | The application's only runtime connection. `EXECUTE` on approved routines; no table, sequence or schema-DDL privilege.                                      |
| `uc02_routine_owner` | no    | no         | Owns the routines and holds the table grants they need. Admitted through forced RLS by owner policies.                                                      |
| `app_maintenance`    | yes   | no         | Operator role used outside the app: Technical bootstrap or recovery (`private.set_technical_access`), audit and grant reads, purging registration attempts. |
| `authenticated`      | no    | no         | Supabase role of a signed-in browser session. Used by the dashboard's `getManagerContext()` reads.                                                          |
| `anon`               | no    | no         | Supabase anonymous role                                                                                                                                     |
| `service_role`       | no    | yes        | Supabase's privileged role. **Not used for data.** The application uses the service-role key only with the Auth Admin API (`lib/auth/admin.ts`).            |
| `postgres`           | yes   | yes        | Owner and superuser. Migrations and Supabase administration only, never the runtime.                                                                        |

0004 creates the two login roles with a placeholder password, which must be rotated
(`ALTER ROLE … PASSWORD`) on every real project ([`db/README.md`](../../db/README.md)). The
release gate ([`scripts/check-schema-compat.mjs`](../../scripts/check-schema-compat.mjs)) fails a
Vercel production build if the runtime URL logs in as a superuser or a role that bypasses RLS, and
warns if the role is not `app_runtime`.

## Grants

Table privileges (`information_schema`), excluding the owner's implicit rights:

| Object                                                                  | Grantee                                 | Privileges                                                                                                                 |
| ----------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `public.events`                                                         | `anon`                                  | `SELECT (id, title, description, event_date, location)` only                                                               |
| `public.events`, `registrations`, `committees`, `administrative_access` | `authenticated`                         | `SELECT` (rows limited by RLS)                                                                                             |
| `public.events`, `registrations`, `administrative_access`               | `uc02_routine_owner`                    | `SELECT, INSERT, UPDATE, DELETE`                                                                                           |
| `public.committees`                                                     | `uc02_routine_owner`                    | `SELECT, INSERT`; `UPDATE (name, description, archived_at, updated_at)`                                                    |
| `public.members`                                                        | `uc02_routine_owner`                    | `SELECT, INSERT, DELETE`; `UPDATE` of the profile columns                                                                  |
| `public.registration_attempts`                                          | `uc02_routine_owner`; `app_maintenance` | `SELECT, INSERT, DELETE`; `SELECT, DELETE`                                                                                 |
| `public.certificates`, `archive_items`, `mentorship_connections`        | `uc02_routine_owner`                    | `SELECT`                                                                                                                   |
| `private.uc02_audit`                                                    | `uc02_routine_owner`                    | `SELECT, INSERT`; `UPDATE (actor_kind, actor_user_id, changes)` for erasure pseudonymization; **no `DELETE` for any role** |
| `private.uc02_audit`, `public.administrative_access`                    | `app_maintenance`                       | `SELECT`                                                                                                                   |
| Other `private.*` tables                                                | `uc02_routine_owner`                    | Full table privileges (owner-equivalent)                                                                                   |
| `private.access_auth_users` (view on `auth.users`)                      | `uc02_routine_owner`                    | `SELECT`                                                                                                                   |
| Schema `private`                                                        | `anon`, `authenticated`, `PUBLIC`       | none (0004 revokes all)                                                                                                    |

Default privileges in `public` revoke table and function rights from `anon`, `authenticated` and
`PUBLIC`. Every routine revokes `EXECUTE` from `PUBLIC` and grants it to `app_runtime` only when
the application needs it.

## Row-level security

Every `public` and `private` table has `relrowsecurity` and `relforcerowsecurity` set. Policies:

| Table                                                                                | Policy                                              | Command         | Role(s)              | Condition                                                   |
| ------------------------------------------------------------------------------------ | --------------------------------------------------- | --------------- | -------------------- | ----------------------------------------------------------- |
| `public.events`                                                                      | `anon_select_visible_events`                        | SELECT          | `anon`               | `status IN ('published','full') AND archived_at IS NULL`    |
| `public.events`                                                                      | `authenticated_select_admin_events`                 | SELECT          | `authenticated`      | `private.can_access_own_committee(committee_id)`            |
| `public.registrations`                                                               | `authenticated_select_admin_registrations`          | SELECT          | `authenticated`      | the event's committee is in scope                           |
| `public.committees`                                                                  | `authenticated_select_admin_committees`             | SELECT          | `authenticated`      | `slug IS NOT NULL AND private.can_access_own_committee(id)` |
| `public.administrative_access`                                                       | `authenticated_select_own_grants`                   | SELECT          | `authenticated`      | `user_id = auth.uid()`                                      |
| `public.administrative_access`, `private.uc02_audit`, `public.registration_attempts` | `maintenance_full_access`                           | ALL             | `app_maintenance`    | `true` (bounded by the table grants above)                  |
| Every table above and every `private.*` table                                        | `routine_owner*`                                    | ALL or narrower | `uc02_routine_owner` | `true`                                                      |
| `public.members`                                                                     | `routine_owner_select/insert/update/delete_members` | per command     | `uc02_routine_owner` | `true`                                                      |

`private.can_access_own_committee` reads the caller's user ID from `request.jwt.claims` (with a
fallback to the legacy `request.jwt.claim.sub`; fixed in 0022) and applies
`private.can_access_committee`. Active Board and Technical grants see every slugged committee; a
Committee Manager sees exactly one. Revocation takes effect on the next query. Tables with no
browser policy (members, applications, documents, projects, audit and the rest) are default-deny
to `anon` and `authenticated`.

**Tests:** `tests/db/app-runtime-security.test.ts`, `routines-and-authorization.test.ts`,
`jwt-claims-policy.test.ts`; the live staging anon check is `tests/integration/` (opt-in).

## Triggers

| Trigger                                             | Table                                                                                                                                                                                                                   | Function                                    | Effect                                                                                                                                                                                                                    |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events_committee_not_archived`                     | `public.events` (insert, update of `committee_id`)                                                                                                                                                                      | `private.reject_archived_committee`         | Refuses events in an archived committee                                                                                                                                                                                   |
| `administrative_access_revocation_kind`             | `public.administrative_access` (update)                                                                                                                                                                                 | `private.keep_revocation_kind`              | Keeps `revocation_kind` consistent with `revoked_at`                                                                                                                                                                      |
| `membership_document_removed`                       | `private.membership_documents` (after delete)                                                                                                                                                                           | `private.queue_removed_membership_document` | Queues the Storage object in `membership_storage_deletions` in the same transaction                                                                                                                                       |
| `squ_verification_document_removed` (0033)          | `private.squ_verification_documents` (after delete)                                                                                                                                                                     | `private.queue_removed_membership_document` | The same, for SQU verification evidence                                                                                                                                                                                   |
| `registrations_certificate_after_attendance` (0042) | `public.registrations` (after insert, update of `attended`)                                                                                                                                                             | `private.cert_after_attendance`             | When attendance becomes true for an event with automatic certificates on, creates a `processing` certificate; errors are caught and audited, never raised                                                                 |
| `registrations_event_comms` (0052)                  | `public.registrations` (after insert, update of `status`)                                                                                                                                                               | `private.event_comm_on_registration`        | While an event's confirmation, waitlist or promotion email is turned on, queues it for a new or promoted registration (not walk-ins), once per address; errors are caught and audited (`event.comm_failed`), never raised |
| `events_registration_form` (0057)                   | `public.events` (after insert)                                                                                                                                                                                          | `private.event_create_form`                 | Creates and publishes the new event's registration form (version 1), so every event has exactly one                                                                                                                       |
| `events_registration_form_committee` (0057)         | `public.events` (after update of `committee_id`)                                                                                                                                                                        | `private.event_sync_form_committee`         | Moves the event's form to the event's committee                                                                                                                                                                           |
| `registrations_form_default` (0057)                 | `public.registrations` (before insert, update of `form_id`, `event_id`)                                                                                                                                                 | `private.registration_form_default`         | Fills `form_id` and `form_version` from the event's form when a caller gives only the event, and refuses an `event_id` that isn't the form's event                                                                        |
| `registration_uploads_removed` (0057)               | `private.registration_uploads` (after delete)                                                                                                                                                                           | `private.registration_upload_removed`       | Queues the file in `membership_storage_deletions` (`upload_abandoned` or `record_deleted`)                                                                                                                                |
| `*_form` (0058)                                     | `event_checkin_sessions`, `event_comm_settings`, `event_reminder_rules`, `email_campaigns`, `certificate_event_settings`, `certificate_batches`, `issued_certificates` (before insert, update of `form_id`, `event_id`) | `private.form_context_event`                | Derives `event_id` from the form (or the form from the event) and refuses a mismatch                                                                                                                                      |
| `issued_certificates_form_from_batch` (0058)        | `private.issued_certificates` (before insert)                                                                                                                                                                           | `private.cert_context_form`                 | Takes the certificate's form from its batch                                                                                                                                                                               |
| `uc02_audit_update_guard`                           | `private.uc02_audit` (update)                                                                                                                                                                                           | `private.guard_audit_update`                | Allows only the erasure pseudonymization; refuses every other update                                                                                                                                                      |

## Supabase Auth relationships

- **Identity.** `auth.users.id` is the user ID everywhere:
  - `administrative_access.user_id`, `granted_by`, `revoked_by` (foreign keys);
  - `events.flagged_by` and `approved_by`;
  - `membership_applications.auth_user_id`, `verified_by` and `decided_by`;
  - `member_change_requests.decided_by`, `membership_settings.updated_by`;
  - `project_history.actor_id`, `uc02_audit.actor_user_id`.

  `members.id` carries the same value by convention, without a foreign key.

- **Reading Auth.** Supabase restricts custom roles' use of the `auth` schema, so 0017 added the
  view `private.access_auth_users` (owned by `postgres`, selectable only by
  `uc02_routine_owner`). Routines use it to check email confirmation, invitation and to resolve
  email addresses.
- **Writing Auth.** The database never writes to `auth.*`. Account creation, invitations,
  password changes and deletion go through the Supabase Auth Admin API with
  `SUPABASE_SERVICE_ROLE_KEY` in [`lib/auth/admin.ts`](../../lib/auth/admin.ts). Erasure records
  the pending Auth deletion in `private.account_erasures` and confirms it with
  `private.complete_account_erasure` once the identity is gone.
- **Linking.** An application links to an Auth identity only through a **confirmed** email (or an
  invitation). Signing in never grants membership or access.

## Routine catalog

Generated from the replay database's catalog and an application-wide search for `private.<name>(`
calls. "Internal" routines are called by other routines, policies or triggers only.
`register_for_event` (the original guest routine) remains executable by the runtime but is no
longer called by the application, which uses `register_event_guest`.

### Platform and API clients

| Routine               | Security definer | `app_runtime` may execute | Called from                                                   |
| --------------------- | ---------------- | ------------------------- | ------------------------------------------------------------- |
| `core_schema_version` | no               | yes                       | `lib/db/schema-version.ts`, `scripts/check-schema-compat.mjs` |
| `verify_api_client`   | yes              | yes                       | `lib/api/auth.ts`                                             |

### Public event reads

| Routine                     | Security definer | `app_runtime` may execute | Called from                                          |
| --------------------------- | ---------------- | ------------------------- | ---------------------------------------------------- |
| `get_public_event`          | yes              | yes                       | `lib/events/db.ts`                                   |
| `list_public_events`        | yes              | yes                       | `lib/events/db.ts`                                   |
| `public_event_availability` | yes              | no (internal)             | other routines, triggers or policies                 |
| `public_event_options`      | yes              | yes                       | `lib/event-management/server.ts`, `lib/events/db.ts` |

### Event administration

| Routine                 | Security definer | `app_runtime` may execute | Called from                                                                                               |
| ----------------------- | ---------------- | ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `admin_event_options`   | yes              | yes                       | `lib/admin-events/server.ts`, `lib/event-management/server.ts`                                            |
| `approve_event`         | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `archive_event`         | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `can_review_event`      | yes              | no (internal)             | other routines, triggers or policies                                                                      |
| `count_admin_events`    | yes              | yes                       | `lib/admin-events/server.ts`, `scripts/m8-production-role-check.mjs`, `scripts/m8-staging-role-check.mjs` |
| `create_event`          | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `edit_event`            | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `flag_review`           | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `get_admin_event`       | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `hold_event_full`       | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `list_admin_events`     | yes              | yes                       | `lib/admin-events/server.ts`, `scripts/m6-local-review.ts`                                                |
| `publish_event`         | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `reject_review`         | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `restore_event`         | yes              | yes                       | `lib/admin-events/server.ts`                                                                              |
| `save_event_details`    | yes              | yes                       | single-language wrapper of `save_event` since 0061 (earlier Core releases)                                |
| `save_event`            | yes              | yes                       | `lib/event-management/server.ts` (0061; with the end time 0062)                                           |
| `event_create`          | yes              | yes                       | `save_event`, tests (0061; with the end time 0062)                                                        |
| `event_edit`            | yes              | yes                       | `save_event`, tests (0061; with the end time 0062)                                                        |
| `event_add_participant` | yes              | yes                       | `lib/admin-registrations/server.ts` (0060)                                                                |

### Registrations and rate limits

| Routine                      | Security definer | `app_runtime` may execute | Called from                          |
| ---------------------------- | ---------------- | ------------------------- | ------------------------------------ |
| `count_admin_registrations`  | yes              | yes                       | `lib/admin-registrations/server.ts`  |
| `export_admin_registrations` | yes              | yes                       | `lib/admin-registrations/server.ts`  |
| `guest_registration_limit`   | no               | no (internal)             | other routines, triggers or policies |
| `link_member_registration`   | yes              | no (internal)             | other routines, triggers or policies |
| `list_admin_registrations`   | yes              | yes                       | `lib/admin-registrations/server.ts`  |
| `member_registration_limit`  | no               | no (internal)             | other routines, triggers or policies |
| `promote_waitlist`           | yes              | yes                       | `lib/admin-registrations/server.ts`  |
| `purge_rate_limit_attempts`  | yes              | no (internal)             | other routines, triggers or policies |
| `register_event_guest`       | yes              | yes                       | `lib/registrations/db.ts`            |
| `register_event_member`      | yes              | yes                       | `lib/event-management/server.ts`     |
| `register_for_event`         | yes              | yes                       | not called by the application        |
| `register_for_event_base`    | yes              | no (internal)             | other routines, triggers or policies |
| `register_for_event_seat`    | yes              | no (internal)             | other routines, triggers or policies |

### Attendance

| Routine                     | Security definer | `app_runtime` may execute | Called from                           |
| --------------------------- | ---------------- | ------------------------- | ------------------------------------- |
| `attendance_row_matches`    | no               | no (internal)             | other routines, triggers or policies  |
| `attendance_state`          | no               | no (internal)             | other routines, triggers or policies  |
| `checkin_code`              | no               | no (internal)             | other routines, triggers or policies  |
| `checkin_window`            | no               | no (internal)             | other routines, triggers or policies  |
| `confirm_member_attendance` | yes              | yes                       | `lib/event-management/server.ts`      |
| `get_member_event`          | yes              | yes                       | `lib/event-management/server.ts`      |
| `issue_member_pass`         | yes              | yes                       | `lib/event-management/server.ts`      |
| `list_attendance_history`   | yes              | yes                       | `lib/event-management/server.ts`      |
| `list_event_attendance`     | yes              | yes                       | `lib/event-management/server.ts`      |
| `manage_attendance_session` | yes              | yes                       | `lib/event-management/server.ts`      |
| `manage_event_checkin`      | yes              | yes                       | previous Core release (0030 contract) |
| `member_pass_code`          | yes              | no (internal)             | other routines, triggers or policies  |
| `record_manual_attendance`  | yes              | yes                       | `lib/event-management/server.ts`      |
| `record_member_checkin`     | yes              | no (internal)             | other routines, triggers or policies  |
| `scan_member_pass`          | yes              | yes                       | `lib/event-management/server.ts`      |

Since 0041 (ADR 0032), `private.member_pass_keys` holds the pass key: forced RLS, owner policy
only, no grants to any API role.

### Member profile

| Routine                        | Security definer | `app_runtime` may execute | Called from                          |
| ------------------------------ | ---------------- | ------------------------- | ------------------------------------ |
| `decide_profile_change`        | yes              | yes                       | `lib/members/profile.ts`             |
| `get_member_profile`           | yes              | yes                       | `lib/event-management/server.ts`     |
| `get_own_photo_key`            | yes              | yes                       | `lib/members/profile.ts`             |
| `get_own_profile`              | yes              | yes                       | `lib/members/profile.ts`             |
| `list_own_registrations`       | yes              | yes                       | `lib/members/profile.ts`             |
| `list_profile_change_requests` | yes              | yes                       | `lib/members/profile.ts`             |
| `member_discipline_ids`        | no               | no (internal)             | other routines, triggers or policies |
| `member_interest_ids`          | no               | no (internal)             | other routines, triggers or policies |
| `request_profile_change`       | yes              | yes                       | `lib/members/profile.ts`             |
| `set_own_photo`                | yes              | yes                       | `lib/members/profile.ts`             |
| `update_member_phone`          | yes              | yes                       | `lib/event-management/server.ts`     |
| `update_own_profile`           | yes              | yes                       | `lib/members/profile.ts`             |

### Membership applications

| Routine                                | Security definer | `app_runtime` may execute | Called from                          |
| -------------------------------------- | ---------------- | ------------------------- | ------------------------------------ |
| `activate_membership`                  | yes              | yes                       | `lib/membership/server.ts`           |
| `begin_membership_submission`          | yes              | yes                       | `lib/membership/db.ts`               |
| `can_review_membership`                | yes              | yes                       | `lib/membership/server.ts`           |
| `claim_membership_storage_deletions`   | yes              | yes                       | `lib/membership/db.ts`               |
| `complete_membership_storage_deletion` | yes              | yes                       | `lib/membership/db.ts`               |
| `get_membership_application`           | yes              | yes                       | `lib/membership/server.ts`           |
| `get_membership_application_status`    | yes              | yes                       | `lib/membership/db.ts`               |
| `get_membership_document`              | yes              | yes                       | `lib/membership/server.ts`           |
| `get_membership_review_overview`       | yes              | yes                       | `lib/membership/server.ts`           |
| `get_my_membership`                    | yes              | yes                       | `lib/membership/db.ts`               |
| `list_membership_application_history`  | yes              | yes                       | `lib/membership/server.ts`           |
| `list_membership_applications`         | yes              | yes                       | `lib/membership/server.ts`           |
| `membership_actor_email`               | yes              | no (internal)             | other routines, triggers or policies |
| `membership_complete_activation`       | yes              | no (internal)             | other routines, triggers or policies |
| `membership_invalid_field`             | no               | no (internal)             | other routines, triggers or policies |
| `membership_reviewer_kind`             | yes              | no (internal)             | other routines, triggers or policies |
| `membership_submission_limit`          | no               | no (internal)             | other routines, triggers or policies |
| `queue_abandoned_membership_upload`    | yes              | yes                       | `lib/membership/db.ts`               |
| `queue_removed_membership_document`    | no               | no (internal)             | other routines, triggers or policies |
| `review_membership_application`        | yes              | yes                       | `lib/membership/server.ts`           |
| `set_membership_approval_policy`       | yes              | yes                       | `lib/membership/server.ts`           |
| `submit_membership_application`        | yes              | yes                       | `lib/membership/db.ts`               |
| `submit_stored_membership_application` | yes              | yes                       | `lib/membership/db.ts`               |

**Since 0033** the current Core submits through `submit_membership_application_v2` (next
section). `begin_membership_submission`, `submit_membership_application`,
`submit_stored_membership_application` and `queue_abandoned_membership_upload` stay executable
for one release so the previous Core keeps working. The current Core no longer calls them.

### Categories, SQU verification and leadership (0033, ADR 0025)

Read from the local replay database's catalog on 2026-11-18. Every entry point is SECURITY
DEFINER, owned by `uc02_routine_owner`, executable by `app_runtime` only, and takes the actor
from Core's verified identity. Every helper is internal.

| Routine                                                                                                                                                                                                                                                                                                                                                    | `app_runtime` may execute | Called from                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------- |
| `get_membership_options`, `submit_membership_application_v2`                                                                                                                                                                                                                                                                                               | yes                       | `lib/membership/db.ts`                                           |
| `update_own_profile_v2`                                                                                                                                                                                                                                                                                                                                    | yes                       | `lib/members/profile.ts`                                         |
| `get_own_squ_verification`, `get_own_leadership`, `begin_squ_verification`, `submit_squ_verification`, `queue_abandoned_verification_upload`, `get_leadership_options`, `request_leadership`                                                                                                                                                               | yes                       | `lib/verification/db.ts`                                         |
| `list_squ_verifications`, `get_squ_verification`, `get_squ_verification_document`, `decide_squ_verification`, `revoke_squ_verification`, `purge_expired_verification_documents`                                                                                                                                                                            | yes                       | `lib/verification/db.ts`                                         |
| `list_leadership_requests`, `leadership_filter_options`, `get_leadership_request`, `decide_leadership_request`, `assign_leadership`, `update_leadership_appointment`, `revoke_leadership_appointment`                                                                                                                                                      | yes                       | `lib/verification/db.ts`                                         |
| `admin_list_committee_teams`, `admin_create_team`, `admin_update_team`, `admin_move_team`, `admin_set_team_status`, `admin_delete_team`                                                                                                                                                                                                                    | yes                       | `lib/verification/db.ts` (through `lib/administration/teams.ts`) |
| `get_verification_settings`, `set_verification_settings`, `set_position_limit`                                                                                                                                                                                                                                                                             | yes                       | `lib/verification/db.ts`                                         |
| `verification_reviewer_kind` and `leadership_reviewer_kind` (SECURITY DEFINER), `leadership_appoint`, `leadership_recent_requests`, `cancel_team_requests`, `lock_organization`, `squ_state`, `squ_submission_block`, `team_json`, `position_json`, `team_names_invalid`, `note_text_valid`, `membership_details_json`, `membership_details_invalid_field` | no (internal)             | other routines                                                   |

Replaced in place (same signatures): `get_own_profile`, `get_membership_application`,
`get_membership_review_overview`, `list_membership_applications` (recreated, three columns
appended), `admin_get_member`, `admin_set_committee_archived`, `admin_activity_actions`,
`member_deletion_summary`, `purge_member_data`, `membership_complete_activation`,
`claim_membership_storage_deletions` and `core_schema_version` (33). The one-time
`backfill_0033` is dropped by the migration.

**Authority:**

- `verification_reviewer_kind` decides the SQU verification routines: Board Administration
  (`senior`) and the Society Affairs Committee Manager. Technical access alone does **not** qualify,
  unlike `membership_reviewer_kind` for applications.
- `leadership_reviewer_kind` delegates to the same rule. It decides leadership requests, direct
  appointments, position changes and revocations.
- `senior_admin_level` (Board or Technical) decides teams: create, edit, move, deactivate, archive,
  delete.
- Technical alone changes settings and position limits.
- Every decision, revocation and appointment change refuses the actor's own record
  (`SELF_REVIEW`).
- No 0033 routine writes or reads `public.administrative_access` to decide what an appointment
  allows.

**Concurrency:** transaction-scoped advisory locks.

- `organization-structure` is exclusive for team changes, approvals, direct assignments and
  position changes, and shared for requests. Occupancy checks and structure changes therefore
  serialize, and a position cannot exceed its limit.
- `leadership-member:<id>` serializes one member's leadership requests and limits.
- `squ-verification:<id>` serializes one member's submissions.

Decisions also check a `revision`, so a stale screen gets `STALE_REVISION`.

**Member-facing output:** `get_own_squ_verification`, `get_own_leadership` and `squ_state` never
return:

- reviewer notes;
- reviewer identities;
- document keys;
- the full student number, which is masked to its last three digits.

**Audit:** every submission, decision, view of evidence, revocation, appointment change, team
change and settings change writes `private.uc02_audit` in the same transaction. The member is
identified by `memberId` only, so erasure pseudonymizes it.

**0034 (ADR 0026, committee-level leadership).** New entry points for `app_runtime`:
`assign_leadership(uuid, uuid, uuid, uuid, text, text)` (committee as well as team; the 0033
five-argument form remains and delegates) and `set_leadership_requests_open(uuid, boolean)`
(Board Administration or Technical, through `senior_admin_level`; audited as
`leadership.requests_opened` or `leadership.requests_closed`). Internal, not executable by any login
role: `leadership_appoint_scoped` (occupancy per scope under the exclusive organization lock),
`cancel_committee_requests` and `leadership_scope_json`. The member, reviewer and committee
routines were replaced with the same signatures; they read the scope as "committee" when
`team_id` is null. `request_leadership` refuses with `REQUESTS_CLOSED` while requests are closed;
decisions and revocations are unaffected by the switch.

### Permissions (0035, ADR 0027)

Internal (no grant to `app_runtime`): `actor_permission_grants` (plain SQL, inlined), the
PL/pgSQL predicates `has_permission`, `has_any_permission`, `can_in_committee`,
`can_record_permission`, `can_view_committee`, `can_view_any_committee`, `permission_committees`,
the locking forms `lock_permission`, `lock_committee_permission`, `lock_record_permission`
(shared or exclusive organization lock plus `FOR SHARE` on the actor's access row),
`account_admin_kind`, `recovery_account_count`, `recovery_guard_begin`, `recovery_guard_end`,
`permission_set_json`, `group_permissions_json`, `is_full_access`, `permission_catalog_json`. They
have no `SECURITY DEFINER` and no `SET` so the planner can inline or cache them; only routines
owned by `uc02_routine_owner` call them, and every name is schema-qualified.

Runtime: `get_dashboard_access`, `list_permission_groups`, `get_permission_group`,
`set_group_permissions`, `preview_retention_impact`, `set_verification_settings` (5 and 6
arguments), `set_position_limit` (3 and 4 arguments).

Redefined on the permission model: `can_access_committee` (`events.view`), `lock_committee_access`
(unused, `events.edit`), `can_review_event` (`events.approve`), `membership_reviewer_kind`,
`verification_reviewer_kind`, `leadership_reviewer_kind`, `project_reviewer`. 65 existing routines
name their permission instead of a level; the migration's self-check fails if any routine other
than `senior_admin_level` still checks a level directly.

### Email Centre (0036, ADR 0028)

Internal: `email_audience_members` (the audience query), `email_audience_valid`,
`email_uuid_list`, `email_text_list`, `email_campaign_counts`, `email_finish_campaigns`.

Runtime, each checking `email.send` (split into four permissions by 0044, below): `email_filter_options`, `email_audience_preview`,
`email_search_members`, `email_member_names`, `email_save_campaign`, `email_list_campaigns`,
`email_get_campaign`, `email_queue_campaign`, `email_cancel_campaign`, `email_record_test`,
`email_save_template`, `email_list_templates`, `email_archive_template`. Runtime without an actor,
called only after Core authorized the caller: `email_claim_deliveries` (rechecks the sender's
`email.send` and each recipient's eligibility, leases with `FOR UPDATE SKIP LOCKED`),
`email_complete_delivery`, `email_record_event`, `email_unsubscribe`. The member's own:
`get_own_email_preferences`, `set_own_email_preferences`.

### Certificates (0042, ADR 0033)

Every `cert_*` routine is owned by `uc02_routine_owner`, and `EXECUTE` is revoked from `PUBLIC`,
`anon`, `authenticated`, `app_runtime`, `app_maintenance` and `service_role` before the runtime
entry points are granted to `app_runtime` again. The tables have forced RLS, an owner-only policy
and no grants; the migration's self-check fails if `app_runtime` can read
`private.issued_certificates`, if `anon` or `authenticated` can execute a certificate routine, or
if the attendance trigger is missing.

Internal: `cert_can`, `cert_template_can`, `cert_visible` (permission predicates),
`cert_category_label`, `cert_random_suffix`, `cert_next_number`, `cert_build_fields`,
`cert_create`, `cert_template_json`, `cert_row_json`, `cert_render_json`, `cert_audit`,
`cert_design_valid` (also a check constraint), and the trigger function `cert_after_attendance`.

Runtime with an actor, each checking its `certificates.*` permission for the committee concerned:
`cert_settings_get`, `cert_settings_save`, `cert_overview`, `cert_history`,
`cert_templates_list`, `cert_template_get`, `cert_template_version_design`,
`cert_template_create`, `cert_template_save`, `cert_template_publish`, `cert_template_archive`,
`cert_template_duplicate`, `cert_template_load_version`, `cert_issue_options`,
`cert_event_recipients`, `cert_project_recipients`, `cert_member_search`, `cert_issue` (revoked
from the runtime by 0053),
`cert_batch_progress`, `cert_list`, `cert_get`, `cert_revoke`, `cert_reissue`, `cert_retry`,
`cert_resend`, `cert_event_settings_save` (all from [`lib/certificates/server.ts`](../../lib/certificates/server.ts)).
The member's own: `cert_member_list` (also links certificates sent to the confirmed sign-in
email), `cert_member_render`. Without an actor, called only after Core authorized the request:
`cert_process_claim` and `cert_process_complete` (rendering leases, `FOR UPDATE SKIP LOCKED`),
`cert_email_claim` and `cert_email_complete`, `cert_link_create` and `cert_link_resolve` (a
token's SHA-256 only), and the public `cert_verify` (number and client address; 60 per address per
ten minutes, serialized per address with an advisory lock).

Replaced: `purge_member_data` (also revokes and anonymizes certificates and deletes their links),
`event_deletion_summary` and `project_deletion_summary` (`CERTIFICATES_EXIST`).

### Member filters and public leadership (0043, ADR 0034)

Internal: `audience_member_ids` (the members an audience's filters select, before email
eligibility) and `audience_filter_options` (the filters' values), used by
`email_audience_members` and `email_filter_options` (replaced with the same output) and by the new
routines. Runtime: `cert_member_filter_options` and `cert_member_audience` (each checking
`certificates.issue` in any scope), and, without an actor, `public_leadership` (names, positions
and photo versions of current leaders in live committees and active teams) and
`public_leader_photo_key` (a photo key only while the member leads). The migration's self-check fails
if the runtime can call the internal ones or `anon`/`authenticated` can call the public ones.

### Public statistics (0049, ADR 0039)

The four tables have forced RLS, an owner-only policy and no grants. Internal (no grants):
`statistics_keys`, `statistics_default_config`, `statistics_today`, `statistics_number_ok`,
`statistics_text_ok`, `statistics_date`, `statistics_config_problem`, `statistics_automatic`,
`statistics_year_counts`, `statistics_evaluate`, `statistics_public_view`,
`statistics_changed_sections`. Runtime without an actor: `public_statistics` (published figures
only) and `record_site_visit` (a count per day; the hash and salt never leave the database).
Runtime with an actor: `admin_statistics` (`statistics.view` or `statistics.manage`) and
`admin_save_statistics_draft`, `admin_publish_statistics`, `admin_discard_statistics_draft`
(`statistics.manage`, taken with `lock_permission`; the draft revision guards concurrent
editors). The self-check fails if the default document is invalid, if a table lost forced RLS or
the runtime can read one, if the runtime can call an internal routine, or if `anon` can call a
public one.

### Email provider delivery (0050, ADR 0040)

`private.email_provider_sends` and `private.email_provider_state`: forced row-level security, a
`routine_owner` policy only, no grants. Runtime without an actor, called only after Core
authorized the sender or verified the webhook signature: `email_reserve_sends` (one reservation at
a time under an advisory lock), `email_settle_send`, `email_release_sends`, `email_pause_sending`,
`email_record_provider_event` (calls `email_record_event` for campaign deliveries). With an actor:
`email_provider_status` (any Email Centre permission; counts only, never addresses).

### Registration forms (0056, 0057, ADR 0046)

Applied to staging on 2026-12-10; not applied to production. The eight new tables have forced RLS, a `routine_owner` policy
only and no grants (`app_runtime` can't read `registration_answers` or `registration_forms`; the
self-check verifies both). Every routine below is owned by `uc02_routine_owner`, runs as
`SECURITY DEFINER` with `search_path = public, pg_temp`, and is revoked from `PUBLIC`, `anon`,
`authenticated`, `service_role` and `app_maintenance`.

- **Runtime (`EXECUTE` for `app_runtime` only):** dashboard `forms_list`, `form_get`,
  `form_for_event`, `form_create`, `form_save`, `form_publish`, `form_set_status`,
  `form_duplicate`, `form_delete`, `form_templates_list`, `form_template_get`,
  `form_template_save`, `form_template_set_status`, `form_template_duplicate`,
  `form_template_from_form`, `form_responses`, `form_response`, `form_responses_export`,
  `form_review`, `form_promote`, `form_upload_file`, each checking the actor's `forms.*`
  permission for the form's committee (`form_can`, `form_lock`); public `form_public`,
  `project_public_forms`, `event_form_summary`, `form_register` (a guest with an address, or a
  member actor), `form_upload_begin`, `form_upload_ready`; member `form_my_registration`,
  `form_update_answers`, `form_withdraw`.
- **Rewritten:** `register_event_guest` and `register_event_member` keep their arguments, grants
  and answers and call `form_register_core` with the event's form (`FORM_REQUIRED` when it asks
  more); `purge_member_data` also deletes the erased person's answers, team rows and files.
- **Internal (no grants):** `form_register_core` (the one engine: locks the event and the form,
  checks state, audience, duplicates, team members, answers and files, seats or waitlists or
  holds for review, stores answers, team and files, audits), `form_check_submission`,
  `form_store_submission`, `form_answers`, `form_condition_holds`, `form_structure_valid`,
  `form_structure_problems`, `form_template_settings_valid`, `form_state`, `form_context`,
  `form_title`, the JSON builders and `form_legacy_result`. The self-check fails the migration if
  the runtime can execute `form_register_core` or `form_answers`.

### Registration form engines (0058, ADR 0047)

Runtime entry points, each checking its permission in the form's committee (the Society's scope for a
Society form) and all `SECURITY DEFINER`:

- attendance: `form_attendance_session` (`attendance.view` or `.configure` to read, `.configure` to
  act; the live code only for `.configure`), `form_attendance_list` (`.view`; `.export` when
  exporting), `form_attendance_history` (`.view`), `form_scan_pass` (`.scan`),
  `form_manual_attendance` (`.record`); for the signed-in member `form_member_attendance`,
  `form_confirm_attendance` and `form_own_registrations`;
- communications (`events.comms_*`, as 0052): `form_comm_overview`, `form_comm_preview`,
  `form_comm_send`, `form_comm_deliveries`, `form_comm_retry`, `form_comm_settings_save`,
  `form_reminder_save`. A selection may name only the form's own responses;
- certificates: `cert_form_overview` (`certificates.view`, `.issue_linked` or `.automation`; the
  form's people only for the last two), `cert_form_settings_save` (`certificates.automation`, and
  `certificates.email_send` for automatic email delivery). Form batches are issued through
  `cert_issue_with_email` (`certificates.issue_linked`).

Internal: `form_activity`, `form_attendance_live`, `form_link_member`, `form_record_checkin`,
`event_form_id`, the `form_comm_*` helpers, `cert_form_rule`, `cert_form_values`,
`cert_issue_form`, `cert_issue` (now a dispatcher) and `cert_issue_base` (0042's `cert_issue`). The
event routines of 0041, 0042 and 0052 keep their names, signatures and grants and call the form
engines for the event's form; their attendance checks use the `attendance.*` keys.

### Committee names from the database (0065, ADR 0054)

Not applied to any hosted database yet. No table, policy or grant changes. `public_leadership`,
`get_leadership_options` and the internal `leadership_scope_json` are replaced with their previous
bodies plus each committee's Arabic name; `public_event_options` is created again with
`committee_name_ar`, owned by `uc02_routine_owner`, `SECURITY DEFINER`,
`search_path = public, pg_temp`, `EXECUTE` for `app_runtime` only. The migration's self-check
verifies these, that `leadership_scope_json` stays internal, and that every live committee's names
reach the leadership tree as stored.

### Event registration methods (0064, ADR 0053)

`anon` has no grant on `registration_method`, `registration_url` or `registration_email`; the public
reads them only through Core, which gives out the link or the address only while registration is
open. `SECURITY DEFINER` routines owned by `uc02_routine_owner`, `EXECUTE` for `app_runtime` only:

- `save_event(actor, event, committee, revision, content, start, location, capacity, cover, phone,
end, registration)` (12 arguments, new): `events.edit` for the event's committee (`events.create`
  through `event_create` for a new one). The method, link and address are part of editing the event;
  changing the form's opening or closing date also needs `forms.edit` for the committee
  (`FORBIDDEN`, reason `forms_edit`). The settings are checked before anything is written, with the
  same expressions as the table's constraints (`VALIDATION_ERROR` naming `registrationMethod`,
  `registrationUrl`, `registrationEmail`, `registrationOpensAt` or `registrationClosesAt`).
  Changing the method of an event with pending, confirmed or waitlisted registrations returns
  `METHOD_CHANGE_UNCONFIRMED` with the counts until the caller sends `acknowledged`; the form, its
  versions and its registrations are never changed by it. Audited `event.registration_changed`.
  The 11-argument `save_event` of 0062 stays, as a wrapper that keeps the settings.
- Replaced readers: `public_event_options` (created again with `registration`, the derived state
  with the link or address only while open), `admin_event_options` (the settings, the form's dates
  and status, and the counts a change of method keeps), `list_admin_events` (created again with
  `registration_method`), `event_form_summary` (`NOT_FOUND` while the event registers elsewhere;
  `custom` also for a form's own title, introduction, confirmation and member options) and
  `public_event_availability` (follows `event_registration`; a full event without a waitlist is
  `closed`, a full event whose form reviews each registration is `open`).
- `form_register_core` refuses every registration while the event's method is not `internal`
  (`REGISTRATION_CLOSED`); uploads and answer editing refuse through the form's closed state.
  `event_add_participant` (0060) is unchanged: organizers still record people for a started event
  whatever its method.
- `form_structure_valid` accepts the boolean `teammate` on questions only.

Internal (no grants): `event_registration(event)` and `event_registration_spec(spec, method, url,
email)`.

### Google Forms import (0063, ADR 0052)

Two `SECURITY DEFINER` routines owned by `uc02_routine_owner`, `EXECUTE` for `app_runtime` only:

- `form_import_context(actor, form)`: `forms.view` (otherwise `NOT_FOUND`) and `forms.edit`
  (otherwise `FORBIDDEN`) for the form's committee; returns the form (`form_json`) and its answered
  questions with how many answers each has.
- `form_import(actor, form, revision, spec)`: with no form, creates one through `form_create`
  (`forms.create` for the owner, its checks and its `form.created` audit) and saves the imported
  working copy; otherwise `forms.edit` locked (`form_lock`), the event row locked for an event's
  form, the revision the page read (`STALE_REVISION`), and refused for an archived form. The
  structure must pass `form_structure_valid`. A question that has answers leaves the working copy
  only with `removeAnswered` (`ANSWERED_QUESTIONS` lists them otherwise) and is never changed or
  given back under its ID (`VALIDATION_ERROR`, reason `answered_question_changed`). It never
  publishes. One transaction: a refused step leaves nothing behind. Audited `form.imported`.

Internal (no grants): `form_answered_questions(form)`.

### Event end time and schedule changes (0062, ADR 0051)

New `SECURITY DEFINER` signatures for `app_runtime`: `event_create` (7 arguments), `event_edit` (8)
and `save_event` (11), each with the optional end time; the 0061 signatures become wrappers that keep
the event's duration when its start moves (`event_shifted_end`, internal). `event_edit` keeps an
archived event read-only, never changes a live, paused or closed check-in window, and, when a
published or full event that has started moves to a future start, sets its registration form's
`closes_at` (and revision) so registration stays closed; `event.rescheduled` records the previous and
new start and end, `wasPast`, `nowPast` and `registrationKeptClosed`. Internal:
`event_schedule_problem`. Replaced readers: `public_event_availability` (also `closed` while the
event's form is not open), `form_activity` (an event form's activity ends at `ends_at`),
`public_event_options` (created again with `ends_at`, `app_runtime` only) and `admin_event_options`
(end, attendance and certificate counts, form id and state). Grant: `anon` column `SELECT` on
`ends_at`.

### Past dates and bilingual event content (0060, 0061; ADR 0049, 0050)

0060 lets `create_event`, `edit_event` and `publish_event` accept any date from 1980 to 2100 (a
started event may move, change capacity and be published; registration of an event held full is not
reopened once it has started), names the field of each refusal (`event_details_problem`, internal),
keeps drafts out of the "past" bucket in `count_admin_events` and `list_admin_events`, and adds
`event_add_participant` (`SECURITY DEFINER`): `registrations.manage` in the event's committee
(locked), `attendance.record` to mark attended, a published or full event that has started. Its
insert sets the transaction-local flag `engsoc.organizer_added`, which
`event_comm_on_registration` reads to queue no automatic email. Audit action
`registration.added`.

0061 adds `event_create`, `event_edit` and `save_event` (`SECURITY DEFINER`, `app_runtime`)
taking the English and Arabic texts as one content object; `create_event`, `edit_event` and
`save_event_details` become single-language wrappers through `event_legacy_content`. Internal
helpers, owned by `uc02_routine_owner` and executable by nobody else: `event_text`,
`event_titles`, `event_content`, `event_content_problem`, `event_legacy_content`,
`form_activity_names`. `public_event_options` is created again with the four texts (granted to
`app_runtime` only, as before). Replaced readers: `admin_event_options`, `form_context`,
`form_title`, `list_own_registrations`, `form_comm_preview`, `email_claim_deliveries` and
`email_queue_campaign_base` (`eventNameEn`, `eventNameAr` in the email context). Grants:
`anon` column `SELECT` on `title_en`, `title_ar`, `description_en`, `description_ar`.

### Permanent certificate deletion (0059, ADR 0048)

Runtime entry point `cert_delete` (`SECURITY DEFINER`): needs `certificates.delete` in some scope,
locks the actor's grants, then checks each certificate: `cert_visible` (else `NOT_FOUND`) and
`cert_can(… 'certificates.delete' …)` (else `FORBIDDEN`); by filter only the set `cert_list` shows,
refused when its size differs from the confirmed one. Internal: `cert_filtered_ids`, shared by
`cert_list` and `cert_delete`. Replaced: `cert_list` (source `form`), `cert_get` (`canDelete`),
`event_deletion_summary` and `delete_event_permanently` (batches locked and deleted with the event).

### Media library on a private Blob store (0054, ADR 0045)

Applied to staging on 2026-12-09; not applied to production. No table, policy or grant changes on tables.

- **Internal (no grants):** `media_delivery_url` (an asset's delivery path for one file:
  `/v1/media/<id>/web` or `/admin/media/<id>/<file>`; email images from before 0053 keep their
  own); `media_url_valid` now accepts private as well as public Blob URLs; `media_json` hands out
  delivery paths instead of storage URLs.
- **Runtime:** `media_resolve` (unchanged checks) hands out delivery paths; new `media_file(actor,
asset, file)` gives Core one ready Blob or test file's storage URL and type. Without an actor it
  is Core's own read (the public route asks only for web copies, the certificate renderer for
  originals); with one, the actor must hold a `media.*` permission, `email.templates`,
  `email.manage`, or `certificates.view`, `.design`, `.global`, `.issue` or `.issue_linked`
  (`FORBIDDEN` otherwise). Owner `uc02_routine_owner`, `SECURITY DEFINER`,
  `search_path = public, pg_temp`, `EXECUTE` for `app_runtime` only; the migration's self-check
  verifies these and the URL rule.

### Image pipeline (0055, ADR 0044)

Applied to staging on 2026-12-09; not applied to production. No table, policy or grant changes. `save_event_details`,
`project_media_change`, `set_own_photo` and `public_leadership` are replaced with their previous
bodies and only their key patterns widened to accept `.webp`; each keeps its owner
(`uc02_routine_owner`), `SECURITY DEFINER`, `search_path = public, pg_temp`, and `EXECUTE` for
`app_runtime` only, which the migration's self-check verifies.

### Media library, recipient selection, certificate email delivery (0053, ADR 0043)

Applied to staging on 2026-12-05; not applied to production. `private.media_assets`, `private.media_settings` and
`private.media_deletions`: forced row-level security, a `routine_owner` policy only, no grants.

- **Internal (no grants):** `media_can` (a permission for the Society, or in a committee),
  `media_lock` (the same, locking the actor's permission sources), `media_reader` (any
  `media.*` permission), `media_usage` (templates, certificate versions with issued certificates
  and waiting emails that contain the asset's id), `media_json`, `media_used_bytes`,
  `media_url_valid` (Blob or test URLs only), `media_sweep` (removes reservations older than an
  hour and queues their files).
- **Runtime, with an actor:** `media_overview`, `media_list` and `media_get` (any `media.*`
  permission: the library is shared, so every image can be seen and chosen);
  `media_begin_upload` (`media.upload` for the Society or the committee, locked; checks the
  switch, the format, the size, duplicates and the storage limit, then reserves the space),
  `media_finish_upload` and `media_abort_upload` (the uploader's own reservation);
  `media_update` (`media.edit` in the asset's owner, locked); `media_delete` (`media.delete` in
  the asset's owner, locked; `IN_USE` with the uses); `media_settings_save` (`media.settings`,
  locked); `media_resolve` (the images a design names, for saving templates: any `media.*`
  permission or a template design permission). Out of reach is `NOT_FOUND` or `FORBIDDEN`.
- **Runtime, worker:** `media_deletions_due` and `media_deletion_done` (the deletion queue).
- **Replaced:** `email_audience_valid` and `audience_member_ids` (the `selection` key);
  `email_audience_preview` (dropped and recreated with `p_show`; lists every match with
  `selected`); `email_record_provider_event` (certificate deliveries and failures);
  `cert_row_json` (`emailDeliveredAt`); `cert_issue_with_email` ("Profile and email" needs
  `certificates.email_send`, locked; refused as `FORBIDDEN` with field `delivery`). Each keeps
  its owner and grants.
- **Revoked from `app_runtime`:** `cert_issue` (issuing goes through `cert_issue_with_email`),
  `email_image_register` and `email_images_list` (new images go through the library;
  `email_image_get` still serves the old ones).

The self-check fails unless the six permissions and the settings row exist, every email image is
in the library, the three tables force row-level security, the runtime cannot read the assets or
call `media_usage`, `cert_issue` or the two image routines, and it can call
`cert_issue_with_email`, `media_begin_upload`, `email_image_get` and the new preview.

### Event communications (0052, ADR 0042)

Applied to staging on 2026-12-05; not applied to production. `private.event_comm_settings` and
`private.event_reminder_rules`: forced row-level security, a `routine_owner` policy only, no
grants.

- **Internal (no grants):** `event_comm_kinds`, `event_comm_default_recipients`,
  `event_comm_default_template`, `event_comm_fields`, `event_comm_previous` (the latest date and
  location change from `event.updated`), `event_comm_recipients` (current registrations, one per
  address), `event_comm_template` (a published designed template of the Society or the event's
  committee, not a section or certificate template), `event_comm_text_fields`,
  `event_comm_already_sent`, `event_comm_dedupe_key`, `event_comm_selected`,
  `event_comm_spec_problem`, `event_comm_content`, `event_comm_fill`, `event_comm_json`,
  `event_comm_targets`, `event_comm_materialize` (due scheduled sends and reminder rules, at most
  20 of each per call), `email_is_event_campaign`, the trigger function
  `event_comm_on_registration`, and the renamed `email_get_campaign_base`,
  `email_save_campaign_base`, `email_queue_campaign_base`, `email_cancel_campaign_base`,
  `email_record_test_base` (their app_runtime grant removed).
- **Runtime, with an actor (permission in the event's committee):** `event_comm_overview` and
  `event_comm_preview` (`events.comms_view`), `event_comm_send` and `event_comm_cancel`
  (`events.comms_send`, locked), `event_comm_deliveries` (`events.comms_history`),
  `event_comm_retry` (`events.comms_retry`, locked, and `events.comms_send`),
  `event_comm_settings_save` (`events.comms_templates`, locked; turning automatic emails on also
  needs `events.comms_send`), `event_reminder_save` (`events.comms_reminders`, locked, and
  `events.comms_send`), `event_reminder_delete` (`events.comms_reminders`). Out of scope is
  `NOT_FOUND`.
- **Wrappers:** `email_get_campaign`, `email_save_campaign`, `email_queue_campaign`,
  `email_cancel_campaign`, `email_record_test` return `NOT_FOUND` for an event email, then call
  the base routine; `email_list_campaigns` leaves event emails out.
- **Replaced:** `email_claim_deliveries` (queues what came due first; an event email's sender needs
  `events.comms_send` in the event's committee; event emails skip ended registrations, archived or
  unpublished events and suppressed addresses but not the announcements preference; the claim
  carries the event's current values, the registration's status, `round` and `eventKind`) and
  `event_queue_change_notices` (supersedes waiting notices, queues none). Each keeps its owner and
  grants.

The self-check fails unless the six permissions and the twelve templates exist, both tables force
row-level security and the runtime cannot read them or call `event_comm_fill`, the base routines or
the trigger function, the runtime can call `event_comm_send`, the `email_get_campaign` wrapper and
the claim, and the trigger is installed.

### Email Template Studio (0051, ADR 0041)

Applied to staging on 2026-12-04; not production. `private.email_template_versions` and
`private.email_images`: forced row-level security, a `routine_owner` policy only, no grants.

- **Internal (no grants):** `email_template_can` and `email_template_lock` (a Society template
  needs `email.manage`; a committee's or team's needs the permission in that committee, or
  `email.manage`), `email_template_visible`, `email_template_json`, `email_template_content`,
  `email_version_json`, `email_audience_allowed` (event filters need `email.audience_events` in
  the scope, a committee's own events only; writing a Society campaign needs
  `email.audience_society`), `email_campaign_fields`, `email_campaign_used_fields`,
  `cert_email_fields`.
- **Runtime, with an actor:** `email_templates_list`, `email_template_get`,
  `email_template_published` (visible templates), `email_template_create`, `email_template_save`,
  `email_template_duplicate`, `email_template_restore_version` (`email.templates`),
  `email_template_publish`, `email_template_set_archived` (`email.templates_publish`),
  `email_image_register`, `email_images_list` (`email.templates`; revoked from the runtime by
  0053), `email_event_options`
  (`email.audience_events`), `cert_issue_with_email` (`cert_issue`, then the template under
  `certificates.email_templates` in the batch's scope, Profile and email delivery and fields the
  batch can supply, in one subtransaction: a refusal issues nothing), `cert_email_retry`
  (`certificates.email_retry` for each certificate; failed emails only).
- **Runtime, without an actor:** `email_template_version_for_send` and `email_shared_sections`
  (the worker and the preview read published versions), `email_image_get` (the public image route;
  registered images only).
- **Replaced:** `email_any` (adds the three new keys), `audience_member_ids`,
  `email_audience_valid`, `email_audience_preview` (event rules only; reading a Society audience
  stays with `email.view`), `email_save_campaign` and `email_queue_campaign` (audience rules,
  template, custom text; queuing refuses `FIELDS_UNAVAILABLE` and stores the context),
  `email_claim_deliveries`, `email_get_campaign` (template, fields, abilities; the failed
  recipients need `email.history`), `cert_email_claim` (the certificate's fields and template
  version). Each keeps its owner and grants.

The self-check fails unless the seven permissions and the default template exist, the new tables
force row-level security and the runtime cannot read them, `anon` cannot call `email_image_get`,
and the runtime can call the entry points but not `email_template_can`.

### Committee membership without approval (0048, ADR 0038)

Internal (no grants): `member_leads_in`, `registration_roster_join`, `application_enrollment_json`,
`own_committee_problem`. Runtime with the member's verified identity: `get_own_committees` and
`set_own_committee` (members only; the member's row is locked first; every choice re-checked with
`enrollment_problem`; refused while the member leads there). Replaced with their signatures, owner
and grants: `submit_membership_application_v3`, `membership_complete_activation` (still internal),
`get_membership_application_status`, `get_membership_application`, `admin_committee_enrollment`,
`audience_member_ids` and `admin_get_member`. The self-check fails if a join request is left
pending, if the runtime can call an internal routine or lost a grant, if `anon` or
`authenticated` can call `set_own_committee`, if a routine changed owner, or if submission still
writes join requests.

### Discipline optional in the profile (0047, ADR 0037)

No grant changes. `update_own_profile_v2` is replaced with the same signature, owner and grants
(runtime only): no discipline clears it, a value must be one of the seven. The self-check fails if
it lost its owner or runtime grant, if `anon` or `authenticated` can call it, or if
`members.major` became `NOT NULL`.

### Technical Team committee removed, discipline optional (0046, ADR 0037)

No grant changes. `admin_list_committees`, `admin_get_committee` and
`admin_set_committee_archived` are rewritten from their own definitions (owner and grants kept)
so that only `society-affairs` is protected from archiving. `submit_membership_application_v3`
is replaced with the same signature, owner and grants, accepting no discipline. The migration's
self-check fails if the committee remains, if the audit still has a foreign key to committees, if
a rewritten routine still names `technical-team` or lost its owner or runtime grant, or if
`anon` can submit.

### Committee enrollment at registration (0045, ADR 0036)

`private.committee_join_requests` has forced RLS, an owner-only policy and no grants.

Internal: `enrollment_problem` (whether a committee and team may be chosen now, with the rows
locked `FOR SHARE`), `registration_committees`, `enrollment_json` and the trigger function
`committee_registration_default`. Runtime without an actor: `submit_membership_application_v3`
(0038's checks plus the committee choice; v2 stays granted for the previous release). Replaced
with their signatures and extra fields: `get_membership_options` (the committees),
`get_membership_application_status` (the activation mode and the request) and
`get_membership_application` (the request). Runtime with an actor:
`admin_set_registration_open` (committees.manage for a committee, teams.manage for a team's
committee), the six-argument `admin_update_committee` (committees.manage),
`admin_committee_enrollment` (`can_view_committee`) and `decide_committee_join_request`
(committees.manage; approval needs a member, writes the roster). The migration's self-check fails
if Board Administration is open, if the runtime can read the requests table or call the
internal routines, if `anon` can submit, or if a routine lost its grant.

### Rescheduling and Email Centre scopes (0044, ADR 0035)

`private.event_change_notices` has forced RLS, an owner-only policy and no grants.

Rescheduling. Replaced with the same signatures: `edit_event` (no registrations lock on the date;
a started event keeps its date and capacity) and `save_event_details` (both answer `notices`).
Internal: `event_queue_change_notices` (called inside the move's transaction). Runtime:
`event_change_notice_summary` (`events.view` for the event's committee) and, without an actor,
called only after Core authorized the worker, `event_change_notice_claim` (skips ended
registrations, archived events, suppressed addresses and stale dates; leases with
`FOR UPDATE SKIP LOCKED`) and `event_change_notice_complete` (lease holder only).

Email Centre. Internal: `email_can`, `email_visible`, `email_any` (permission predicates for a
message's scope), `email_committees`, `email_in_committees`, `email_scope_members` (a committee's
message reaches its roster and current leaders only) and `email_abilities`. Every runtime
`email_*` routine is replaced with its signature, each checking its permission for the message's
scope: `email.view` (any of view, compose or send) to list, read and preview; `email.compose` to
save drafts, search members and record a test; `email.send` to queue and cancel; `email.manage`
(society-wide) for templates. New runtime: the five-argument `email_audience_preview` (with the
scope). `email_claim_deliveries` rechecks the sender's `email.send` for the message's scope and,
for a committee's message, that each recipient is still one of its members. The migration's
self-check fails if a holder of `email.send` lacks `email.compose`, if the runtime can read the
notices table or call the internal routines, or if `anon` can claim notices.

### Projects

| Routine                    | Security definer | `app_runtime` may execute | Called from                          |
| -------------------------- | ---------------- | ------------------------- | ------------------------------------ |
| `project_content_valid`    | no               | no (internal)             | other routines, triggers or policies |
| `project_deletion_summary` | no               | no (internal)             | other routines, triggers or policies |
| `project_label`            | no               | no (internal)             | other routines, triggers or policies |
| `project_media_change`     | yes              | yes                       | `lib/projects/server.ts`             |
| `project_media_key`        | yes              | yes                       | `lib/projects/server.ts`             |
| `project_member`           | yes              | no (internal)             | other routines, triggers or policies |
| `project_read`             | yes              | yes                       | `lib/projects/server.ts`             |
| `project_reviewer`         | yes              | no (internal)             | other routines, triggers or policies |
| `project_write`            | yes              | yes                       | `lib/projects/server.ts`             |
| `public_projects`          | yes              | yes                       | `lib/projects/server.ts`             |

### Access and accounts

| Routine                        | Security definer | `app_runtime` may execute        | Called from                          |
| ------------------------------ | ---------------- | -------------------------------- | ------------------------------------ |
| `can_access_committee`         | yes              | no (internal)                    | other routines, triggers or policies |
| `can_access_own_committee`     | yes              | no (`authenticated`, RLS helper) | other routines, triggers or policies |
| `change_administrative_access` | yes              | yes                              | `lib/access/server.ts`               |
| `change_technical_access`      | yes              | yes                              | `lib/access/server.ts`               |
| `keep_revocation_kind`         | no               | no (internal)                    | other routines, triggers or policies |
| `list_access_audit`            | yes              | yes                              | `lib/access/server.ts`               |
| `list_administrative_access`   | yes              | yes                              | `lib/access/server.ts`               |
| `list_auth_directory`          | yes              | yes                              | `lib/access/server.ts`               |
| `list_auth_users_for_access`   | yes              | yes                              | `lib/access/server.ts`               |
| `list_user_audit`              | yes              | yes                              | `lib/access/server.ts`               |
| `lock_committee_access`        | yes              | no (internal)                    | other routines, triggers or policies |
| `record_auth_admin_action`     | yes              | yes                              | `lib/access/server.ts`               |
| `replace_committee_manager`    | yes              | yes                              | `lib/access/server.ts`               |
| `senior_admin_level`           | yes              | no (internal)                    | other routines, triggers or policies |
| `set_access_suspension`        | yes              | yes                              | `lib/administration/server.ts`       |
| `set_technical_access`         | yes              | no (`app_maintenance` only)      | other routines, triggers or policies |

### Administration, deletion and audit

| Routine                         | Security definer | `app_runtime` may execute | Called from                          |
| ------------------------------- | ---------------- | ------------------------- | ------------------------------------ |
| `admin_activity_actions`        | no               | no (internal)             | other routines, triggers or policies |
| `admin_activity_row`            | no               | no (internal)             | other routines, triggers or policies |
| `admin_change_committee_member` | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_create_committee`        | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_get_committee`           | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_get_member`              | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_list_committees`         | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_list_members`            | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_overview`                | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_set_committee_archived`  | yes              | yes                       | `lib/administration/server.ts`       |
| `admin_update_committee`        | yes              | yes                       | `lib/administration/server.ts`       |
| `audit_identity_keys`           | no               | no (internal)             | other routines, triggers or policies |
| `audit_without_identity`        | no               | no (internal)             | other routines, triggers or policies |
| `committee_description_valid`   | no               | no (internal)             | other routines, triggers or policies |
| `committee_name_valid`          | no               | no (internal)             | other routines, triggers or policies |
| `complete_account_erasure`      | yes              | yes                       | `lib/administration/server.ts`       |
| `delete_event_permanently`      | yes              | yes                       | `lib/administration/server.ts`       |
| `delete_member_record`          | yes              | yes                       | `lib/administration/server.ts`       |
| `delete_project_permanently`    | yes              | yes                       | `lib/administration/server.ts`       |
| `erase_account`                 | yes              | yes                       | `lib/administration/server.ts`       |
| `event_deletion_summary`        | no               | no (internal)             | other routines, triggers or policies |
| `guard_audit_update`            | no               | no (internal)             | other routines, triggers or policies |
| `list_account_erasures`         | yes              | yes                       | `lib/administration/server.ts`       |
| `member_deletion_summary`       | no               | no (internal)             | other routines, triggers or policies |
| `person_emails`                 | no               | no (internal)             | other routines, triggers or policies |
| `preview_event_deletion`        | yes              | yes                       | `lib/administration/server.ts`       |
| `preview_member_deletion`       | yes              | yes                       | `lib/administration/server.ts`       |
| `preview_project_deletion`      | yes              | yes                       | `lib/administration/server.ts`       |
| `purge_member_data`             | no               | no (internal)             | other routines, triggers or policies |
| `reject_archived_committee`     | no               | no (internal)             | other routines, triggers or policies |
| `storage_bucket_valid`          | no               | no (internal)             | other routines, triggers or policies |
