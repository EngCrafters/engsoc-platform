// Read-only pre-flight and post-flight checks for 0065 (committee names from the database, ADR 0054).
// Counts and checksums only: never prints a row, a name or a secret. Exits non-zero when a check fails.
// The "unchanged" INFO line must be equal before and after: 0065 replaces four readers only.
//
//   node scripts/rollout/flight-0065.mjs --environment staging --stage pre   (schema 64)
//   node scripts/rollout/flight-0065.mjs --environment staging --stage post  (after 0065)
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 64, post: 65 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0065_committee_names_from_database";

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

    // The names themselves are never printed: a checksum shows they did not change.
    const [c] = await tx`SELECT
        (SELECT count(*)::int FROM public.committees WHERE slug IS NOT NULL AND archived_at IS NULL) AS committees,
        (SELECT count(*)::int FROM public.committees WHERE slug IS NOT NULL AND archived_at IS NULL AND name_ar IS NOT NULL) AS arabic,
        (SELECT count(*)::int FROM private.committee_teams WHERE status = 'active') AS teams,
        (SELECT count(*)::int FROM public.events WHERE archived_at IS NULL AND status IN ('published', 'full')) AS events,
        (SELECT count(*)::int FROM private.leadership_appointments WHERE ended_at IS NULL) AS appointments,
        (SELECT md5(coalesce(string_agg(id::text || name || coalesce(name_ar, '') || coalesce(description, '')
            || coalesce(description_ar, ''), ',' ORDER BY id), '')) FROM public.committees) AS committees_state,
        (SELECT md5(coalesce(string_agg(id::text || name_en || coalesce(name_ar, ''), ',' ORDER BY id), ''))
          FROM private.committee_teams) AS teams_state`;
    info(
      `unchanged: live committees ${c.committees} (${c.arabic} with an Arabic name); active teams ${c.teams}; public events ${c.events}; appointments ${c.appointments}; committees ${c.committees_state.slice(0, 12)}; teams ${c.teams_state.slice(0, 12)}`
    );

    const [{ column }] = await tx`SELECT count(*)::int AS column
      FROM pg_proc p, unnest(p.proargnames) n
      WHERE p.oid = to_regprocedure('private.public_event_options(uuid[])') AND n = 'committee_name_ar'`;
    if (stage === "pre") {
      check("0065 not applied yet", column === 0);
      return;
    }
    check("public_event_options returns committee_name_ar", column === 1);
    for (const signature of [
      "private.public_leadership()",
      "private.public_event_options(uuid[])",
      "private.get_leadership_options(uuid)",
    ]) {
      const [g] = await tx`SELECT
          pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef AS owned,
          has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
          has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser
        FROM pg_proc p WHERE p.oid = to_regprocedure(${signature})`;
      check(
        `${signature.split("(")[0]}: owner and grants`,
        Boolean(g?.owned && g.runtime && !g.browser)
      );
    }
    const [{ internal }] =
      await tx`SELECT has_function_privilege('app_runtime', 'private.leadership_scope_json(uuid,private.committee_teams)', 'EXECUTE') AS internal`;
    check("leadership_scope_json is internal", !internal);
    // Every live committee in the tree, with both names exactly as stored.
    const [{ matching }] = await tx`SELECT count(*)::int AS matching
      FROM public.committees c JOIN jsonb_array_elements(private.public_leadership() -> 'committees') x
        ON x ->> 'id' = c.id::text
      WHERE x ->> 'name' = c.name AND x -> 'nameAr' = coalesce(to_jsonb(c.name_ar), 'null'::jsonb)`;
    check(
      "leadership tree names match the committees table",
      matching === c.committees,
      `${matching} of ${c.committees}`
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
