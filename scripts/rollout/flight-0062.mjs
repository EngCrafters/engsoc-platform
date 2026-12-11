// Read-only pre-flight and post-flight checks for 0062 (event end time and schedule changes, ADR 0051).
// Counts and checksums only: never prints a row, a title or a secret. Exits non-zero when a check fails.
// The "unchanged" INFO line must be equal before and after: 0062 adds an empty column and routines.
//
//   node scripts/rollout/flight-0062.mjs --environment staging --stage pre   (schema 61)
//   node scripts/rollout/flight-0062.mjs --environment staging --stage post  (after 0062)
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 61, post: 62 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0062_event_end_time";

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
        (SELECT count(*)::int FROM public.registrations) AS registrations,
        (SELECT count(*)::int FROM public.registrations WHERE attended) AS attended,
        (SELECT count(*)::int FROM private.event_checkin_sessions) AS sessions,
        (SELECT md5(coalesce(string_agg(id::text || event_date::text || title || revision, ',' ORDER BY id), ''))
          FROM public.events) AS events_state,
        (SELECT md5(coalesce(string_agg(id::text || coalesce(closes_at::text, '-'), ',' ORDER BY id), ''))
          FROM private.registration_forms) AS forms_state`;
    info(
      `unchanged: events ${c.events}; registrations ${c.registrations}; attended ${c.attended}; check-in sessions ${c.sessions}; events ${c.events_state.slice(0, 12)}; form closing ${c.forms_state.slice(0, 12)}`
    );

    const [{ column }] =
      await tx`SELECT count(*)::int AS column FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'ends_at'`;
    if (stage === "pre") {
      check("0062 not applied yet", column === 0);
      return;
    }
    check("events.ends_at exists", column === 1);
    const [{ ended }] =
      await tx`SELECT count(*)::int AS ended FROM public.events WHERE ends_at IS NOT NULL`;
    check("no event has an end yet", ended === 0);
    const [{ constraint }] =
      await tx`SELECT count(*)::int AS constraint FROM pg_constraint
        WHERE conrelid = 'public.events'::regclass AND conname = 'events_end_after_start'`;
    check("end-after-start constraint", constraint === 1);
    for (const signature of [
      "private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz)",
      "private.event_create(uuid,uuid,jsonb,timestamptz,text,integer,timestamptz)",
      "private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer,timestamptz)",
      "private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean)",
      "private.public_event_options(uuid[])",
    ]) {
      const [g] = await tx`SELECT
          pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef AS owned,
          has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
          has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser
        FROM pg_proc p WHERE p.oid = to_regprocedure(${signature})`;
      check(
        `${signature.split("(")[0]} (${signature.split(",").length} arguments): owner and grants`,
        Boolean(g?.owned && g.runtime && !g.browser)
      );
    }
    const [{ anon }] =
      await tx`SELECT has_column_privilege('anon', 'public.events', 'ends_at', 'SELECT') AS anon`;
    check("anon reads the end of published events", anon);
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
