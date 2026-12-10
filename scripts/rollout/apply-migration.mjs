// Applies ONE journaled migration in one transaction with its history row: the expected schema
// version before, the unchanged file, a row in supabase_migrations.schema_migrations, the expected
// version after. Any error, including the migration's own self-check, rolls everything back.
//
//   node scripts/rollout/apply-migration.mjs --environment rehearsal \
//     --migration 0056_registration_review_statuses --from 55 --to 56
//   node scripts/rollout/apply-migration.mjs --environment staging \
//     --migration 0056_registration_review_statuses --from 55 --to 56 --i-am-authorized
//
// Staging needs --i-am-authorized, given only with the owner's approval for that migration.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, flag, option, redact } from "./connection.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const environment = option("environment");
const tag = option("migration") ?? "";
const from = Number(option("from"));
const to = Number(option("to"));

if (!/^\d{4}_[a-z0-9_]+$/.test(tag))
  throw new Error("--migration like 0056_registration_review_statuses");
if (!Number.isInteger(from) || !Number.isInteger(to) || to !== from + 1)
  throw new Error("--from and --to are consecutive schema versions");
if (environment === "staging" && !flag("i-am-authorized"))
  throw new Error(
    "Staging needs --i-am-authorized, given only with the owner's approval."
  );
const journal = JSON.parse(
  readFileSync(join(root, "db/migrations/meta/_journal.json"), "utf8")
);
if (!journal.entries.some((e) => e.tag === tag))
  throw new Error(`${tag} is not in db/migrations/meta/_journal.json`);

const text = readFileSync(join(root, `db/migrations/${tag}.sql`), "utf8");
const sha = createHash("sha256").update(text).digest("hex");
let stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

const sql = connect(environment);
try {
  if (environment === "rehearsal")
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS supabase_migrations;
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY,
        statements text[], name text, created_by text, idempotency_key text, rollback text[])`);
  console.log(
    `${environment}: ${tag}.sql sha256 ${sha} (${text.length} characters)`
  );
  const started = Date.now();
  await sql.begin(async (tx) => {
    await tx.unsafe(
      // A client that dies mid-transaction must not leave its locks held (the session pooler keeps
      // the server connection open), so an idle transaction ends itself after a minute.
      "SET LOCAL lock_timeout = '15s'; SET LOCAL statement_timeout = '5min'; SET LOCAL idle_in_transaction_session_timeout = '1min'"
    );
    const [{ before }] =
      await tx`SELECT private.core_schema_version() AS before`;
    if (before !== from)
      throw new Error(`expected schema ${from} before ${tag}, found ${before}`);
    if (
      (
        await tx`SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = ${tag}`
      ).length
    )
      throw new Error(`${tag} is already recorded in the history`);
    // History versions are timestamps to the second: never reuse one.
    const [{ latest }] =
      await tx`SELECT max(version) AS latest FROM supabase_migrations.schema_migrations`;
    if (latest && /^\d{14}$/.test(latest) && stamp <= latest)
      stamp = String(BigInt(latest) + 1n);
    await tx.unsafe(text);
    await tx`INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
      VALUES (${stamp}, ${tag}, ARRAY[${text}]::text[])`;
    const [{ after }] = await tx`SELECT private.core_schema_version() AS after`;
    if (after !== to)
      throw new Error(`schema version after ${tag} is ${after}, not ${to}`);
  });
  console.log(
    `COMMITTED ${tag} (history ${stamp}) in ${((Date.now() - started) / 1000).toFixed(1)} s`
  );
} catch (error) {
  console.log("ROLLED BACK:", error.code ?? "", redact(error.message));
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
