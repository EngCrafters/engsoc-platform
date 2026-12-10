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
