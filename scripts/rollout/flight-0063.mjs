// Read-only pre-flight and post-flight checks for 0063 (Google Forms import, ADR 0052).
// Counts and checksums only: never prints a row, a title or a secret. Exits non-zero when a check fails.
// The "unchanged" INFO line must be equal before and after: 0063 adds routines and an audit action only.
//
//   node scripts/rollout/flight-0063.mjs --environment staging --stage pre   (schema 62)
//   node scripts/rollout/flight-0063.mjs --environment staging --stage post  (after 0063)
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 62, post: 63 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0063_form_import";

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
        (SELECT count(*)::int FROM private.registration_forms) AS forms,
        (SELECT count(*)::int FROM private.registration_form_versions) AS versions,
        (SELECT count(*)::int FROM public.registrations) AS registrations,
        (SELECT count(*)::int FROM private.registration_answers) AS answers,
        (SELECT md5(coalesce(string_agg(id::text || revision || status || md5(draft::text), ',' ORDER BY id), ''))
          FROM private.registration_forms) AS forms_state`;
    info(
      `unchanged: forms ${c.forms}; versions ${c.versions}; registrations ${c.registrations}; answers ${c.answers}; forms ${c.forms_state.slice(0, 12)}`
    );

    const [{ routine }] =
      await tx`SELECT to_regprocedure('private.form_import(uuid,uuid,integer,jsonb)') IS NOT NULL AS routine`;
    if (stage === "pre") {
      check("0063 not applied yet", !routine);
      return;
    }
    for (const signature of [
      "private.form_import(uuid,uuid,integer,jsonb)",
      "private.form_import_context(uuid,uuid)",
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
      await tx`SELECT has_function_privilege('app_runtime', 'private.form_answered_questions(uuid)', 'EXECUTE') AS internal`;
    check("form_answered_questions is internal", !internal);
    const [{ audit }] =
      await tx`SELECT count(*)::int AS audit FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
        AND conname = 'uc02_audit_action_check' AND pg_get_constraintdef(oid) LIKE '%form.imported%'`;
    check("audit action form.imported", audit === 1);
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
