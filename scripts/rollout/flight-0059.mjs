// Read-only pre-flight and post-flight checks for 0059 (permanent certificate deletion, ADR 0048).
// Counts and checks only: never prints a row, a name or a secret. Exits non-zero when a check fails.
// The INFO lines of the post-flight must equal the pre-flight's: 0059 changes no certificate.
//
//   node scripts/rollout/flight-0059.mjs --environment staging --stage pre
//   node scripts/rollout/flight-0059.mjs --environment staging --stage post
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 58, post: 59 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0059_certificate_deletion";

const sql = connect(environment);
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`
  );
};
const info = (text) => console.log(`INFO  ${text}`);

try {
  await sql.begin("read only", async (tx) => {
    await tx.unsafe("SET LOCAL idle_in_transaction_session_timeout = '2min'");
    const [{ version }] =
      await tx`SELECT private.core_schema_version() AS version`;
    check(
      `schema version ${STAGES[stage]}`,
      version === STAGES[stage],
      `got ${version}`
    );
    const [{ hasHistory }] =
      await tx`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS "hasHistory"`;
    const [{ recorded }] = hasHistory
      ? await tx`SELECT count(*)::int AS recorded FROM supabase_migrations.schema_migrations WHERE name = ${NAME}`
      : [{ recorded: 0 }];
    check("migration history", recorded === (stage === "pre" ? 0 : 1));
    const [c] = await tx`SELECT
        (SELECT count(*)::int FROM public.events) AS events,
        (SELECT count(*)::int FROM private.issued_certificates) AS certificates,
        (SELECT count(*)::int FROM private.certificate_batches) AS batches,
        (SELECT count(*)::int FROM private.certificate_links) AS links,
        (SELECT md5(coalesce(string_agg(number || status, ',' ORDER BY id), '')) FROM private.issued_certificates) AS state,
        (SELECT count(*)::int FROM private.access_level_permissions WHERE permission = 'events.delete') AS event_deleters`;
    info(
      `events ${c.events}; certificates ${c.certificates} (${c.state.slice(0, 12)}); batches ${c.batches}; links ${c.links}`
    );
    info(`levels holding events.delete ${c.event_deleters}`);
    const [p] = await tx`SELECT
        (SELECT count(*)::int FROM private.permission_catalog WHERE key = 'certificates.delete') AS catalog,
        (SELECT count(*)::int FROM private.access_level_permissions WHERE permission = 'certificates.delete') AS levels,
        (SELECT count(*)::int FROM private.group_permissions WHERE permission = 'certificates.delete') AS groups,
        to_regprocedure('private.cert_delete(uuid,jsonb)') IS NOT NULL AS routine`;
    if (stage === "pre") {
      check(
        "certificates.delete not added yet",
        p.catalog + p.levels + p.groups === 0 && !p.routine
      );
      return;
    }
    check("certificates.delete in the catalog", p.catalog === 1);
    const [{ mismatched }] = await tx`SELECT count(*)::int AS mismatched FROM (
        SELECT access_level, scope FROM private.access_level_permissions WHERE permission = 'events.delete'
        EXCEPT SELECT access_level, scope FROM private.access_level_permissions WHERE permission = 'certificates.delete') x`;
    check(
      "given to exactly the levels holding events.delete, same scope",
      mismatched === 0 && p.levels === c.event_deleters,
      `${p.levels} levels`
    );
    check("no group holds it until granted", p.groups === 0);
    const [g] = await tx`SELECT
        pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef AS owned,
        has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
        has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser,
        has_function_privilege('app_runtime', 'private.cert_filtered_ids(uuid,text,text,text,uuid,uuid)', 'EXECUTE') AS helper
      FROM pg_proc p WHERE p.oid = 'private.cert_delete(uuid,jsonb)'::regprocedure`;
    check(
      "cert_delete: owner, SECURITY DEFINER and grants",
      g.owned && g.runtime && !g.browser && !g.helper
    );
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
