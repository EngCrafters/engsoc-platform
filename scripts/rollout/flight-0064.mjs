// Read-only pre-flight and post-flight checks for 0064 (event registration methods, ADR 0053).
// Counts and checksums only: never prints a row, a title or a secret. Exits non-zero when a check fails.
// The "unchanged" INFO line must be equal before and after: 0064 adds three columns (every existing
// event becomes internal) and replaces routines; it changes no stored value.
// The "availability" INFO line may differ for a full event without a waitlist (now closed) or with
// manual acceptance (now open); 0064 corrects both (migration header, item 2).
//
//   node scripts/rollout/flight-0064.mjs --environment staging --stage pre   (schema 63)
//   node scripts/rollout/flight-0064.mjs --environment staging --stage post  (after 0064)
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 63, post: 64 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0064_event_registration_methods";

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
        (SELECT count(*)::int FROM private.registration_forms) AS forms,
        (SELECT count(*)::int FROM private.registration_form_versions) AS versions,
        (SELECT count(*)::int FROM private.registration_answers) AS answers,
        (SELECT md5(coalesce(string_agg(concat_ws('|', id, title, description, event_date, ends_at,
            location, capacity, status, revision, archived_at, title_en, title_ar, description_en,
            description_ar), ',' ORDER BY id), '')) FROM public.events) AS events_state,
        (SELECT md5(coalesce(string_agg(concat_ws('|', id, revision, status, opens_at, closes_at,
            published_version, md5(draft::text)), ',' ORDER BY id), ''))
          FROM private.registration_forms) AS forms_state,
        (SELECT md5(coalesce(string_agg(concat_ws('|', id, status, form_id, attended), ',' ORDER BY id), ''))
          FROM public.registrations) AS registrations_state`;
    info(
      `unchanged: events ${c.events}; registrations ${c.registrations}; forms ${c.forms}; versions ${c.versions}; answers ${c.answers}; events ${c.events_state.slice(0, 12)}; forms ${c.forms_state.slice(0, 12)}; registrations ${c.registrations_state.slice(0, 12)}`
    );
    const availability =
      await tx`SELECT a AS state, count(*)::int AS n FROM public.events e,
          LATERAL private.public_event_availability(e.id) a
        WHERE e.status IN ('published', 'full') AND e.archived_at IS NULL
        GROUP BY a ORDER BY a`;
    info(
      `availability: ${availability.map((r) => `${r.state} ${r.n}`).join("; ") || "no public events"}`
    );

    const [{ columns }] =
      await tx`SELECT count(*)::int AS columns FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'events'
          AND column_name IN ('registration_method', 'registration_url', 'registration_email')`;
    if (stage === "pre") {
      check("0064 not applied yet", columns === 0);
      return;
    }
    check("three registration columns", columns === 3);
    const [e] = await tx`SELECT
        count(*) FILTER (WHERE registration_method <> 'internal')::int AS other,
        count(*) FILTER (WHERE registration_url IS NOT NULL OR registration_email IS NOT NULL)::int AS targets
      FROM public.events`;
    // Right after the apply; later, organizers choose other methods.
    check(
      "every event internal, with no link or address",
      e.other === 0 && e.targets === 0,
      `${e.other} other, ${e.targets} with a target`
    );
    const [{ constraints }] =
      await tx`SELECT count(*)::int AS constraints FROM pg_constraint
        WHERE conrelid = 'public.events'::regclass AND conname IN ('events_registration_method_check',
          'events_registration_url_check', 'events_registration_email_check', 'events_registration_target_check')`;
    check("four registration constraints", constraints === 4);
    const [{ anon }] = await tx`SELECT
        bool_or(has_column_privilege('anon', 'public.events', c, 'SELECT')
          OR has_column_privilege('anon', 'public.events', c, 'UPDATE')) AS anon
      FROM unnest(ARRAY['registration_method', 'registration_url', 'registration_email']) c`;
    check("anon can't read or write the columns", !anon);
    for (const signature of [
      "private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz,jsonb)",
      "private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz)",
      "private.public_event_options(uuid[])",
      "private.admin_event_options(uuid,uuid)",
      "private.event_form_summary(uuid)",
      "private.list_admin_events(uuid,uuid,text,timestamptz,uuid,integer)",
    ]) {
      const [g] = await tx`SELECT
          pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef AS owned,
          has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
          has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser
        FROM pg_proc p WHERE p.oid = to_regprocedure(${signature})`;
      check(
        `${signature.replace(/\(.*\)$/, "")}(${signature.split(",").length} args): owner and grants`,
        Boolean(g?.owned && g.runtime && !g.browser)
      );
    }
    for (const signature of [
      "private.event_registration(uuid)",
      "private.event_registration_spec(jsonb,text,text,text)",
    ]) {
      const [{ runtime }] =
        await tx`SELECT has_function_privilege('app_runtime', to_regprocedure(${signature}), 'EXECUTE') AS runtime`;
      check(`${signature.split("(")[0]} is internal`, !runtime);
    }
    const [{ audit }] =
      await tx`SELECT count(*)::int AS audit FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
        AND conname = 'uc02_audit_action_check' AND pg_get_constraintdef(oid) LIKE '%event.registration_changed%'`;
    check("audit action event.registration_changed", audit === 1);
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
