// Read-only pre-flight and post-flight checks for 0056 (registration review statuses) and 0057
// (registration forms, ADR 0046). Counts and checks only: never prints a row, a name or a secret.
// Exits non-zero when a check fails. Keep the pre-flight output: the post-flight counts of events
// and registrations must equal it.
//
//   node scripts/rollout/flight-0056-0057.mjs --environment staging --stage pre-0056
//   node scripts/rollout/flight-0056-0057.mjs --environment staging --stage post-0056
//   node scripts/rollout/flight-0056-0057.mjs --environment staging --stage post-0057
import { connect, option, redact } from "./connection.mjs";

const STAGES = { "pre-0056": 55, "post-0056": 56, "post-0057": 57 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES))
  throw new Error("--stage pre-0056 | post-0056 | post-0057");

const M56 = "0056_registration_review_statuses";
const M57 = "0057_registration_forms";
const TABLES = [
  "registration_forms",
  "registration_form_versions",
  "registration_templates",
  "registration_answers",
  "registration_teams",
  "registration_team_members",
  "registration_uploads",
  "form_upload_attempts",
];
/** Entry points app_runtime calls (SECURITY DEFINER, owned by uc02_routine_owner). */
const ENTRY_POINTS = [
  "private.form_register(uuid,uuid,inet,jsonb)",
  "private.form_public(uuid)",
  "private.project_public_forms(uuid)",
  "private.event_form_summary(uuid)",
  "private.forms_list(uuid,jsonb)",
  "private.form_get(uuid,uuid)",
  "private.form_save(uuid,uuid,integer,jsonb)",
  "private.form_publish(uuid,uuid,integer)",
  "private.form_review(uuid,uuid,jsonb)",
  "private.form_promote(uuid,uuid,uuid,boolean)",
  "private.form_responses_export(uuid,uuid,jsonb)",
  "private.form_upload_begin(uuid,uuid,inet,jsonb)",
  "private.form_my_registration(uuid,uuid)",
  "private.form_withdraw(uuid,uuid)",
  "private.register_event_guest(uuid,text,text,text,inet,text)",
  "private.register_event_member(uuid,uuid,text,inet)",
];
/** Internal routines nobody outside the database may call. */
const INTERNAL = [
  "private.form_register_core(uuid,uuid,inet,jsonb,boolean)",
  "private.form_answers(jsonb,text,jsonb)",
  "private.form_check_submission(private.registration_forms,jsonb,jsonb,text,uuid)",
];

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
    // A fresh rehearsal database has no history table until its first apply.
    const [{ hasHistory }] =
      await tx`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS "hasHistory"`;
    const history = hasHistory
      ? (
          await tx`SELECT name FROM supabase_migrations.schema_migrations
            WHERE name IN (${M56}, ${M57}) ORDER BY name`
        ).map((h) => h.name)
      : [];
    const wanted = {
      "pre-0056": [],
      "post-0056": [M56],
      "post-0057": [M56, M57],
    }[stage];
    check(
      "migration history",
      JSON.stringify(history) === JSON.stringify(wanted),
      history.join(", ") || "neither recorded"
    );

    // Counts the migrations must keep (compare post-flight with pre-flight).
    const [counts] = await tx`SELECT
        (SELECT count(*)::int FROM public.events) AS events,
        (SELECT count(*)::int FROM public.events WHERE archived_at IS NOT NULL) AS archived_events,
        (SELECT count(*)::int FROM public.registrations) AS registrations,
        (SELECT count(*)::int FROM public.registrations WHERE member_id IS NOT NULL) AS member_registrations,
        (SELECT count(*)::int FROM public.registrations WHERE attended) AS attended,
        (SELECT count(*)::int FROM private.uc02_audit) AS audit_rows`;
    info(
      `events ${counts.events} (${counts.archived_events} archived); registrations ${counts.registrations} (${counts.member_registrations} by members, ${counts.attended} attended); audit rows ${counts.audit_rows}`
    );
    const byStatus = await tx`SELECT status::text AS status, count(*)::int AS n
      FROM public.registrations GROUP BY 1 ORDER BY 1`;
    info(
      `registrations by status: ${byStatus.map((r) => `${r.status} ${r.n}`).join(", ") || "none"}`
    );
    const labels = (
      await tx`SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'registration_status' ORDER BY e.enumsortorder`
    ).map((r) => r.label);
    const added = ["pending", "rejected", "withdrawn"];
    check(
      stage === "pre-0056"
        ? "registration_status without the new values"
        : "registration_status has pending, rejected, withdrawn",
      stage === "pre-0056"
        ? added.every((v) => !labels.includes(v))
        : added.every((v) => labels.includes(v)),
      labels.join(", ")
    );
    const [present] = await tx`SELECT
        to_regclass('private.registration_forms') IS NOT NULL AS forms,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uc02_routine_owner') AS owner_role,
        EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') AS runtime_role`;
    check(
      "roles uc02_routine_owner and app_runtime",
      present.owner_role && present.runtime_role
    );

    if (stage !== "post-0057") {
      check("registration forms not created yet", !present.forms);
      const [pre] = await tx`SELECT
          (SELECT count(*)::int FROM public.registrations WHERE event_id IS NULL) AS without_event,
          EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'permission_catalog_area_check') AS area_check,
          EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uc02_audit_action_check') AS audit_check,
          EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'membership_storage_deletion_key_shape') AS key_check,
          to_regprocedure('private.register_event_guest(uuid,text,text,text,inet,text)') IS NOT NULL AS guest,
          to_regprocedure('private.register_event_member(uuid,uuid,text,inet)') IS NOT NULL AS member,
          (SELECT count(*)::int FROM private.permission_catalog WHERE key LIKE 'forms.%') AS form_keys`;
      check(
        "every registration has an event (the backfill needs it)",
        pre.without_event === 0,
        `${pre.without_event} without`
      );
      check(
        "constraints 0057 replaces exist",
        pre.area_check && pre.audit_check && pre.key_check
      );
      check(
        "event registration routines 0057 rewrites exist",
        pre.guest && pre.member
      );
      check(
        "no forms permissions yet",
        pre.form_keys === 0,
        `${pre.form_keys}`
      );
      return;
    }

    // ---------------------------------------------------------------- after 0057
    check("registration forms created", present.forms);
    const [forms] = await tx`SELECT
        (SELECT count(*)::int FROM private.registration_forms) AS forms,
        (SELECT count(*)::int FROM private.registration_forms WHERE event_id IS NOT NULL) AS event_forms,
        (SELECT count(*)::int FROM private.registration_form_versions) AS versions,
        (SELECT count(*)::int FROM public.events e WHERE NOT EXISTS
          (SELECT 1 FROM private.registration_forms f WHERE f.event_id = e.id)) AS events_without_form,
        (SELECT count(*)::int FROM (SELECT event_id FROM private.registration_forms
          WHERE event_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x) AS events_with_two,
        (SELECT count(*)::int FROM public.registrations WHERE form_id IS NULL OR form_version IS NULL) AS unlinked,
        (SELECT count(*)::int FROM public.registrations r JOIN private.registration_forms f ON f.id = r.form_id
          WHERE f.event_id IS DISTINCT FROM r.event_id) AS mismatched,
        (SELECT count(*)::int FROM private.registration_templates WHERE built_in AND status = 'published') AS starters,
        (SELECT count(*)::int FROM private.permission_catalog WHERE key LIKE 'forms.%') AS form_keys,
        (SELECT count(*)::int FROM private.registration_answers) AS answers`;
    info(
      `forms ${forms.forms} (${forms.event_forms} event forms), versions ${forms.versions}, answers ${forms.answers}`
    );
    check(
      "every event has exactly one form",
      forms.events_without_form === 0 &&
        forms.events_with_two === 0 &&
        forms.event_forms === counts.events
    );
    check(
      "every registration belongs to a form version",
      forms.unlinked === 0,
      `${forms.unlinked} unlinked`
    );
    check(
      "registrations keep their event",
      forms.mismatched === 0,
      `${forms.mismatched} mismatched`
    );
    check("eight starter templates", forms.starters === 8, `${forms.starters}`);
    check(
      "eight forms permissions",
      forms.form_keys === 8,
      `${forms.form_keys}`
    );
    const [rls] =
      await tx`SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        bool_or(has_table_privilege('app_runtime', c.oid, 'SELECT')
          OR has_table_privilege('anon', c.oid, 'SELECT')
          OR has_table_privilege('authenticated', c.oid, 'SELECT')) AS readable
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'private' AND c.relname = ANY(${TABLES})`;
    check(
      "new tables force row-level security and grant no reads",
      rls.forced && !rls.readable
    );
    const triggers = (
      await tx`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN
        ('events_registration_form', 'events_registration_form_committee',
         'registrations_form_default', 'registration_uploads_removed') ORDER BY 1`
    ).map((t) => t.tgname);
    check("four triggers", triggers.length === 4, triggers.join(", "));
    for (const fn of ENTRY_POINTS) {
      const [r] =
        await tx`SELECT pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AS owner,
          p.prosecdef AS definer, p.proconfig = ARRAY['search_path=public, pg_temp'] AS path,
          has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
          has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS public
        FROM pg_proc p WHERE p.oid = to_regprocedure(${fn})`;
      check(
        `entry point ${fn}`,
        Boolean(r && r.owner && r.definer && r.path && r.runtime && !r.public)
      );
    }
    for (const fn of INTERNAL) {
      const [r] =
        await tx`SELECT has_function_privilege('app_runtime', to_regprocedure(${fn}), 'EXECUTE') AS runtime`;
      check(`internal ${fn} not callable by the runtime`, r.runtime === false);
    }
    // A read-only smoke test: a public event's form reads through the public routine.
    const [sample] =
      await tx`SELECT f.id FROM private.registration_forms f JOIN public.events e ON e.id = f.event_id
      WHERE e.status IN ('published', 'full') AND e.archived_at IS NULL LIMIT 1`;
    if (sample) {
      const [{ result }] =
        await tx`SELECT private.form_public(${sample.id}::uuid) AS result`;
      check(
        "a public event's form reads",
        result.code === "SUCCESS" && result.form?.version >= 1
      );
    } else info("no public event to read a form from");
  });
} catch (error) {
  failed++;
  console.log("ERROR", error.code ?? "", redact(error.message));
} finally {
  await sql.end({ timeout: 5 });
}
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exitCode = failed ? 1 : 0;
