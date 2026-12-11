// Read-only checks around 0060 (events with past dates, ADR 0049) and 0061 (bilingual event content,
// ADR 0050). Counts and checksums only: never prints a row, a title or a secret. Exits non-zero when a
// check fails. The INFO lines marked "unchanged" must be equal at every stage: neither migration
// changes a registration, an attendance record, a certificate or an event's display text.
//
//   node scripts/rollout/flight-0060-0061.mjs --environment staging --stage pre   (schema 59)
//   node scripts/rollout/flight-0060-0061.mjs --environment staging --stage mid   (after 0060)
//   node scripts/rollout/flight-0060-0061.mjs --environment staging --stage post  (after 0061)
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 59, mid: 60, post: 61 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | mid | post");
const HISTORY = {
  "0060_past_events": stage === "pre" ? 0 : 1,
  "0061_bilingual_event_content": stage === "post" ? 1 : 0,
};

const sql = connect(environment);
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`
  );
};
const info = (text) => console.log(`INFO  ${text}`);
const routine = (tx, signature) =>
  tx`SELECT
      pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef AS owned,
      has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
      has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser
    FROM pg_proc p WHERE p.oid = to_regprocedure(${signature})`;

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
    for (const [name, expected] of Object.entries(HISTORY)) {
      const [{ recorded }] = hasHistory
        ? await tx`SELECT count(*)::int AS recorded FROM supabase_migrations.schema_migrations WHERE name = ${name}`
        : [{ recorded: 0 }];
      check(`migration history ${name}`, recorded === expected);
    }

    const [c] = await tx`SELECT
        (SELECT count(*)::int FROM public.events) AS events,
        (SELECT count(*)::int FROM public.events WHERE status IN ('published', 'full') AND event_date <= now()) AS past,
        (SELECT count(*)::int FROM public.registrations) AS registrations,
        (SELECT count(*)::int FROM public.registrations WHERE attended) AS attended,
        (SELECT count(*)::int FROM private.issued_certificates) AS certificates,
        (SELECT md5(coalesce(string_agg(id::text || title || coalesce(description, '') || revision, ',' ORDER BY id), ''))
          FROM public.events) AS text`;
    info(
      `unchanged: events ${c.events}; registrations ${c.registrations}; attended ${c.attended}; certificates ${c.certificates}; display text ${c.text.slice(0, 12)}`
    );
    info(`published or full events that have started: ${c.past}`);

    const [{ languages }] =
      await tx`SELECT count(*)::int AS languages FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'events'
          AND column_name IN ('title_en', 'title_ar', 'description_en', 'description_ar')`;
    const [add] = await routine(
      tx,
      "private.event_add_participant(uuid,uuid,text,text,boolean)"
    );
    if (stage === "pre") {
      check("0060 not applied yet", !add);
      check("0061 not applied yet", languages === 0);
      return;
    }
    check(
      "event_add_participant: owner, SECURITY DEFINER and grants",
      Boolean(add?.owned && add.runtime && !add.browser)
    );
    const [{ action }] =
      await tx`SELECT pg_get_constraintdef(oid) LIKE '%registration.added%' AS action FROM pg_constraint
        WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check'`;
    check("audit action registration.added allowed", action);
    if (stage === "mid") {
      check("0061 not applied yet", languages === 0);
      return;
    }

    check("four language columns", languages === 4);
    const [l] = await tx`SELECT
        count(*) FILTER (WHERE title_en IS NULL AND title_ar IS NULL)::int AS none,
        count(*) FILTER (WHERE title IS DISTINCT FROM coalesce(title_en, title_ar)
          OR description IS DISTINCT FROM coalesce(description_en, description_ar))::int AS drift,
        count(*) FILTER (WHERE title_en IS NOT NULL AND title_ar IS NULL)::int AS english,
        count(*) FILTER (WHERE title_ar IS NOT NULL AND title_en IS NULL)::int AS arabic
      FROM public.events`;
    check("every event has its title in a language column", l.none === 0);
    check("display text equals the language columns", l.drift === 0);
    info(`titles moved to English ${l.english}, to Arabic ${l.arabic}`);
    for (const signature of [
      "private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean)",
      "private.event_create(uuid,uuid,jsonb,timestamptz,text,integer)",
      "private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer)",
      "private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)",
      "private.public_event_options(uuid[])",
    ]) {
      const [g] = await routine(tx, signature);
      check(
        `${signature.split("(")[0]}: owner and grants`,
        Boolean(g?.owned && g.runtime && !g.browser)
      );
    }
    const [{ anon }] =
      await tx`SELECT has_column_privilege('anon', 'public.events', 'title_ar', 'SELECT') AS anon`;
    check("anon reads the language columns of published events", anon);
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
