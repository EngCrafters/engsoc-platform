// A read-only backup before a migration: every row of public, private, supabase_migrations and
// storage.buckets in ONE repeatable-read, read-only snapshot; every function, constraint, column,
// index and policy in public and private; and a manifest with the SHA-256 of every file. Prints
// counts only. The output holds personal data: keep it outside the repository and delete it when
// the rollout no longer needs it.
//
//   node scripts/rollout/backup.mjs --environment staging --expect-version 55 --out <directory>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, option, redact } from "./connection.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const environment = option("environment");
const expected = Number(option("expect-version"));
const out = option("out") ? resolve(option("out")) : "";
if (!out) throw new Error("--out <directory outside the repository>");
if (!relative(root, out).startsWith(".."))
  throw new Error(
    "Refusing: the backup holds personal data; write it outside the repository."
  );
if (!Number.isInteger(expected)) throw new Error("--expect-version <schema>");
mkdirSync(join(out, "data"), { recursive: true });
const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

const sql = connect(environment);
const manifest = {
  environment,
  purpose: `before the migration after schema ${expected}`,
  takenAt: new Date().toISOString(),
  tables: {},
  files: {},
};
try {
  await sql.begin("isolation level repeatable read read only", async (tx) => {
    // If this client dies, the pooler keeps the server session: never leave its read locks held.
    await tx.unsafe("SET LOCAL idle_in_transaction_session_timeout = '2min'");
    const [info] =
      await tx`SELECT current_setting('server_version') AS server, private.core_schema_version() AS version, now() AS snapshot`;
    Object.assign(manifest, info);
    if (info.version !== expected)
      throw new Error(`expected schema ${expected}, found ${info.version}`);
    const tables =
      await tx`SELECT n.nspname AS s, c.relname AS t FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND (n.nspname IN ('public', 'private', 'supabase_migrations')
        OR (n.nspname = 'storage' AND c.relname = 'buckets'))
      ORDER BY 1, 2`;
    for (const { s, t } of tables) {
      const [{ rows, n }] = await tx.unsafe(
        `SELECT coalesce(json_agg(x), '[]'::json) AS rows, count(*)::int AS n FROM "${s}"."${t}" x`
      );
      writeFileSync(join(out, "data", `${s}.${t}.json`), JSON.stringify(rows));
      manifest.tables[`${s}.${t}`] = n;
    }
    const schema = {
      functions: await tx`SELECT n.nspname || '.' || p.proname AS name,
          pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS def,
          pg_get_userbyid(p.proowner) AS owner,
          coalesce((SELECT array_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END ORDER BY 1)
            FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            WHERE a.privilege_type = 'EXECUTE'), '{}') AS execute_grantees
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f' ORDER BY 1, 2`,
      constraints:
        await tx`SELECT n.nspname || '.' || c.relname AS "table", k.conname AS name,
          pg_get_constraintdef(k.oid) AS def
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'private') ORDER BY 1, 2`,
      columns:
        await tx`SELECT table_schema || '.' || table_name AS "table", column_name AS name,
          data_type, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema IN ('public', 'private')
        ORDER BY 1, ordinal_position`,
      indexes:
        await tx`SELECT schemaname || '.' || indexname AS name, indexdef AS def
        FROM pg_indexes WHERE schemaname IN ('public', 'private') ORDER BY 1`,
      policies:
        await tx`SELECT * FROM pg_policies WHERE schemaname IN ('public', 'private')
        ORDER BY schemaname, tablename, policyname`,
      enums:
        await tx`SELECT t.typname AS name, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
        FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY t.typname ORDER BY 1`,
    };
    writeFileSync(join(out, "schema.json"), JSON.stringify(schema, null, 1));
  });
  for (const f of [
    ...readdirSync(join(out, "data")).map((f) => join("data", f)),
    "schema.json",
  ])
    manifest.files[f] = sha(join(out, f));
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 1));
  const rows = Object.values(manifest.tables).reduce((a, n) => a + n, 0);
  console.log(
    `backup complete: ${Object.keys(manifest.tables).length} tables, ${rows} rows, schema ${manifest.version}`
  );
} catch (error) {
  console.log("backup FAILED:", error.code ?? "", redact(error.message));
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
