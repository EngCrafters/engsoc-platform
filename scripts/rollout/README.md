# Rollout scripts

Scripts for applying a migration to a shared database the way the staging rollouts since 0027
were done: a read-only backup, a read-only pre-flight, the migration in one transaction with its
history row, and a read-only post-flight. They replace the copies previously kept outside the
repository.

Every script reads its connection from `ROLLOUT_DATABASE_URL` and never prints it. Set it in the
shell for one run; never commit it or write it to a file in the repository.

| Script                 | What it does                                                                                                          | Writes                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `connection.mjs`       | Checks the target: a loopback `uc02_test`/`rehearsal` database, or the staging project `ROLLOUT_EXPECTED_PROJECT_REF` | Nothing                               |
| `replay.mjs`           | Replays migrations up to one into an empty rehearsal database; `--sample` adds synthetic events and registrations     | The rehearsal database only           |
| `backup.mjs`           | Every row of `public`, `private`, `supabase_migrations` and `storage.buckets`, the schema, and a SHA-256 manifest     | Files outside the repository only     |
| `flight-0056-0057.mjs` | Pre-flight and post-flight checks for 0056 and 0057; counts only                                                      | Nothing (read-only transaction)       |
| `flight-0058.mjs`      | Pre-flight and post-flight checks for 0058; counts only                                                               | Nothing (read-only transaction)       |
| `flight-0059.mjs`      | Pre-flight and post-flight checks for 0059; counts only                                                               | Nothing (read-only transaction)       |
| `flight-0060-0061.mjs` | Checks before 0060, between the two and after 0061; counts and checksums only                                         | Nothing (read-only transaction)       |
| `flight-0062.mjs`      | Pre-flight and post-flight checks for 0062; counts and checksums only                                                 | Nothing (read-only transaction)       |
| `flight-0063.mjs`      | Pre-flight and post-flight checks for 0063; counts and checksums only                                                 | Nothing (read-only transaction)       |
| `flight-0064.mjs`      | Pre-flight and post-flight checks for 0064; counts and checksums only                                                 | Nothing (read-only transaction)       |
| `flight-0065.mjs`      | Pre-flight and post-flight checks for 0065; counts and checksums only                                                 | Nothing (read-only transaction)       |
| `apply-migration.mjs`  | One journaled migration in one transaction with its history row, checking the schema version before and after         | The target database, when not refused |

Environments:

- `--environment rehearsal`: `ROLLOUT_DATABASE_URL` must be a loopback database whose name
  contains `uc02_test` or `rehearsal`.
- `--environment staging`: set `ROLLOUT_EXPECTED_PROJECT_REF` to the staging project's reference
  (and, as a guard, `ROLLOUT_PRODUCTION_PROJECT_REF` to production's). The URL must be that
  project's owner connection over the session pooler (port 5432) or a direct connection. Applying
  needs `--i-am-authorized`, given only with the owner's approval for the named migration.

Production has no environment here: its rollout needs its own plan and the owner's approval.

## 0056 and 0057 (registration forms, ADR 0046)

0056 adds enum values, which PostgreSQL can't use in the transaction that adds them, so 0056 and
0057 are applied in **two transactions**, in order. **Both were applied to staging on 2026-12-10**
with these scripts (staging is at schema 57); production is not.

### Rehearsal (local, no approval needed)

```sh
# An empty loopback database, e.g. created with: CREATE DATABASE uc02_test_rehearsal;
export ROLLOUT_DATABASE_URL='postgres://postgres:<password>@127.0.0.1:<port>/uc02_test_rehearsal'
node scripts/rollout/replay.mjs --environment rehearsal --through 0055 --sample
node scripts/rollout/flight-0056-0057.mjs --environment rehearsal --stage pre-0056
node scripts/rollout/apply-migration.mjs --environment rehearsal --migration 0056_registration_review_statuses --from 55 --to 56
node scripts/rollout/flight-0056-0057.mjs --environment rehearsal --stage post-0056
node scripts/rollout/apply-migration.mjs --environment rehearsal --migration 0057_registration_forms --from 56 --to 57
node scripts/rollout/flight-0056-0057.mjs --environment rehearsal --stage post-0057
```

### Staging (only with the owner's approval of 0056 and 0057)

```sh
export ROLLOUT_EXPECTED_PROJECT_REF='<staging project ref>'
export ROLLOUT_PRODUCTION_PROJECT_REF='<production project ref>'
export ROLLOUT_DATABASE_URL='<staging owner connection, session pooler, port 5432>'

node scripts/rollout/backup.mjs --environment staging --expect-version 55 --out <directory outside the repository>
node scripts/rollout/flight-0056-0057.mjs --environment staging --stage pre-0056 | tee <outside>/pre-0056.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0056_registration_review_statuses --from 55 --to 56 --i-am-authorized
node scripts/rollout/flight-0056-0057.mjs --environment staging --stage post-0056
node scripts/rollout/apply-migration.mjs --environment staging --migration 0057_registration_forms --from 56 --to 57 --i-am-authorized
node scripts/rollout/flight-0056-0057.mjs --environment staging --stage post-0057 | tee <outside>/post-0057.txt
```

Then compare the event and registration counts of `pre-0056.txt` and `post-0057.txt`: they must be
equal. Stop at the first failure: a failed apply has rolled back and leaves the previous schema.

**A lock timeout** (`55P03`) means another session holds a lock on a table the migration
changes; nothing was applied. Look for it read-only in `pg_stat_activity` (`state = 'idle in
transaction'`, an old `xact_start`) and `pg_locks`. The session pooler keeps a server session open
when a client dies, so a crashed script could hold its locks indefinitely (staging sets no
`idle_in_transaction_session_timeout`); the scripts now set that timeout on their own
transactions. End a stuck session only after confirming whose it is, then apply again.

**Rollback.** Each apply is all or nothing. After a committed 0057, the safe way back is restoring
from the backup; 0057 has no down migration (it moves registrations onto forms and rewrites the
event registration routines). 0056 alone is harmless to keep: the old routines never write the new
statuses.

**Release order.** Apply 0056 and 0057 before deploying the Core release that contains them (its
schema check requires schema 57). The website release with the form pages may deploy before or
after: without Core's `registrationForm` field the event pages keep the plain registration.

## 0058 (attendance, communications and certificates on forms, ADR 0047)

One transaction, after 0057. **Applied to staging on 2026-12-10** with these scripts (staging is at
schema 58); production is not. Rehearse on a loopback
database replayed with `--through 0057 --sample`, then, only with the owner's approval of 0058:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 57 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0058.mjs --environment staging --stage pre | tee <outside>/pre-0058.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0058_registration_form_engines --from 57 --to 58 --i-am-authorized
node scripts/rollout/flight-0058.mjs --environment staging --stage post | tee <outside>/post-0058.txt
```

Every `INFO` line of the two files must be equal unless people used the site in between: 0058 re-keys
existing sessions, settings, rules, campaigns and certificates and changes none. Apply it when no
check-in is running: it takes brief exclusive locks on those tables and on registrations. The
running Core keeps working on it; deploy this release of Core (it requires schema 58) and then the
website. No down migration: the way back is the backup.

## 0059 (permanent certificate deletion, ADR 0048)

One transaction, after 0058, changing no rows except the permission and its level rows. **Applied
to staging on 2026-12-11** with these scripts (staging was then at schema 59); production is not. With the owner's approval of 0059:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 58 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0059.mjs --environment staging --stage pre | tee <outside>/pre-0059.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0059_certificate_deletion --from 58 --to 59 --i-am-authorized
node scripts/rollout/flight-0059.mjs --environment staging --stage post | tee <outside>/post-0059.txt
```

The counts must be equal. The running Core keeps working on 0059; deploy this release of Core after
it (its schema check requires 59).

## 0060 and 0061 (events with past dates, ADR 0049; bilingual event content, ADR 0050)

Two transactions, in order (0061 requires 0060). 0060 changes no rows (routines, an audit action and
a new routine). 0061 adds four nullable columns to `public.events` and fills them from each event's
existing title and description, without changing either or any revision; on a large table it holds
a brief exclusive lock on `events` while it adds the constraints. **Applied to staging on 2026-12-11** with these scripts (staging was then at schema 61); production is not.
Rehearsed locally on 2026-12-11 (schema 59 with synthetic and Arabic events: every check passed and
the unchanged counts and display-text checksum were equal at each stage). With the owner's approval:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 59 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0060-0061.mjs --environment staging --stage pre | tee <outside>/pre-0060.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0060_past_events --from 59 --to 60 --i-am-authorized
node scripts/rollout/flight-0060-0061.mjs --environment staging --stage mid | tee <outside>/mid-0060.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0061_bilingual_event_content --from 60 --to 61 --i-am-authorized
node scripts/rollout/flight-0060-0061.mjs --environment staging --stage post | tee <outside>/post-0061.txt
```

The "unchanged" INFO lines must be equal. The running Core keeps working on both (it saves through
`save_event_details`, kept as a wrapper); deploy this release of Core after them (its schema check
requires 61), then the website (or the website first: it accepts a Core without the language
fields). No down migration: the way back is the backup.

## 0062 (event end time and schedule changes, ADR 0051)

One transaction, after 0061. It adds an empty `ends_at` column with its constraint, new routine
signatures with the end time and replaced readers; no row changes. **Applied to staging on 2026-12-11** with these scripts (staging is at schema 62), after a local rehearsal; production is not. With the owner's approval:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 61 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0062.mjs --environment staging --stage pre | tee <outside>/pre-0062.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0062_event_end_time --from 61 --to 62 --i-am-authorized
node scripts/rollout/flight-0062.mjs --environment staging --stage post | tee <outside>/post-0062.txt
```

The "unchanged" INFO lines must be equal. The running Core keeps working on 0062 (its saves keep each
event's duration); deploy this release of Core after it (its schema check requires 62), then the
website. No down migration: the way back is the backup.

## 0063 (Google Forms import, ADR 0052)

One transaction, after 0062. It adds the routines `form_import_context` and `form_import` and the
audit action `form.imported`; no table, column or row changes. **Applied to staging on 2026-12-11** with these scripts (staging is
at schema 63), after a local rehearsal; production is not. With the owner's approval:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 62 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0063.mjs --environment staging --stage pre | tee <outside>/pre-0063.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0063_form_import --from 62 --to 63 --i-am-authorized
node scripts/rollout/flight-0063.mjs --environment staging --stage post | tee <outside>/post-0063.txt
```

The "unchanged" INFO lines must be equal. The running Core keeps working on 0063 (nothing it calls
changes); deploy this release of Core after it (its schema check requires 63). The website needs no
change. Connecting Google accounts also needs the OAuth client and its three variables
([Configuration](../../docs/reference/configuration.md#google-forms-import-adr-0052)). No down
migration: the way back is the backup.

## 0064 (event registration methods, ADR 0053)

One transaction, after 0063. It adds `registration_method` (default `internal`, so every existing
event keeps registering on its ESSQU form), `registration_url` and `registration_email` to
`public.events` with their constraints, the audit action `event.registration_changed`, a new
`save_event` signature (the previous one stays as a wrapper) and replaced readers; it changes no
stored value. While it adds the columns it holds a brief exclusive lock on `events`. Rehearsed
locally on 2026-12-12 (schema 63 with synthetic events and registrations: every check passed; the
unchanged and availability lines were equal). **Applied to staging, the database the public sites
use, on 2026-12-12** with these scripts and the owner's authorization (backup `staging-pre-0064-20261212-145342`,
77 tables, 1,368 rows, checksums verified; committed in 10.8 s; every pre-flight and post-flight
check passed with equal unchanged and availability lines; a read-only smoke test and the live sites
answered); Core and the website are not deployed. The commands:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 63 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0064.mjs --environment staging --stage pre | tee <outside>/pre-0064.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0064_event_registration_methods --from 63 --to 64 --i-am-authorized
node scripts/rollout/flight-0064.mjs --environment staging --stage post | tee <outside>/post-0064.txt
```

The "unchanged" INFO lines must be equal. The "availability" line may change only for a full event
without a waitlist (now `closed`, as its form already said) or a full event whose form reviews each
registration (now `open`). The running Core keeps working on 0064 (it saves through the earlier
`save_event`, which keeps each event's method); deploy this release of Core after it (its schema
check requires 64), then the website, which reads the new `registration` object and falls back to
`availability` without it. No down migration: the way back is the backup. As recorded in
[Known gaps](../../docs/known-gaps.md), the project called staging here serves the public sites, so
this rollout reaches live data.

## 0065 (committee names from the database, ADR 0054)

One transaction, after 0064. It replaces four readers so that each also returns a committee's Arabic
name (`public_leadership`, `public_event_options`, `leadership_scope_json`, `get_leadership_options`);
it changes no table, column, row or grant. Rehearsed locally on 2026-12-14 (schema 64 with synthetic
events: every check passed; the unchanged lines were equal). Not applied to any hosted database yet.
The commands, with the owner's authorization:

```sh
node scripts/rollout/backup.mjs --environment staging --expect-version 64 --out <a new, empty directory outside the repository>
node scripts/rollout/flight-0065.mjs --environment staging --stage pre | tee <outside>/pre-0065.txt
node scripts/rollout/apply-migration.mjs --environment staging --migration 0065_committee_names_from_database --from 64 --to 65 --i-am-authorized
node scripts/rollout/flight-0065.mjs --environment staging --stage post | tee <outside>/post-0065.txt
```

The "unchanged" INFO lines must be equal. **Order:** the website first: its `/v1/leadership`
parser refuses unknown keys, so a website from before ADR 0054 would show the leadership tree as
unavailable once 0065 adds `nameAr`. Then 0065 (the readers change at once; the running Core keeps
working, it ignores the new column), then this release of Core (its schema check requires 65; it
adds `committeeNameAr` to events). No down migration: the way back is the backup, or re-creating
the four readers from 0064's definitions. As recorded in [Known gaps](../../docs/known-gaps.md), the
project called staging here serves the public sites, so this rollout reaches live data.
