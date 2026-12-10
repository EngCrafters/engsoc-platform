// Read-only pre-flight and post-flight checks for 0058 (attendance, communications and certificates
// on registration forms, ADR 0047). Counts and checks only: never prints a row, a name or a secret.
// Exits non-zero when a check fails. Keep the pre-flight output: every INFO line of the post-flight
// must equal it, because the migration re-keys existing rows and changes none of them.
//
//   node scripts/rollout/flight-0058.mjs --environment staging --stage pre
//   node scripts/rollout/flight-0058.mjs --environment staging --stage post
import { connect, option, redact } from "./connection.mjs";

const STAGES = { pre: 57, post: 58 };
const environment = option("environment");
const stage = option("stage");
if (!(stage in STAGES)) throw new Error("--stage pre | post");
const NAME = "0058_registration_form_engines";

/** Entry points app_runtime calls (SECURITY DEFINER, owned by uc02_routine_owner). */
const ENTRY_POINTS = [
  "form_attendance_session",
  "form_member_attendance",
  "form_confirm_attendance",
  "form_scan_pass",
  "form_attendance_list",
  "form_attendance_history",
  "form_manual_attendance",
  "form_comm_overview",
  "form_comm_preview",
  "form_comm_send",
  "form_comm_deliveries",
  "form_comm_retry",
  "form_comm_settings_save",
  "form_reminder_save",
  "cert_form_settings_save",
  "cert_form_overview",
  "form_own_registrations",
  // The event contracts, kept as wrappers.
  "manage_attendance_session",
  "confirm_member_attendance",
  "get_member_event",
  "scan_member_pass",
  "list_event_attendance",
  "event_comm_overview",
  "event_comm_send",
  "cert_event_settings_save",
  "cert_event_recipients",
  "cert_issue_with_email",
];
const INTERNAL = [
  "cert_issue",
  "cert_issue_base",
  "cert_issue_form",
  "form_record_checkin",
  "form_comm_recipients",
  "form_link_member",
];
/** Which attendance keys each registrations key gives (the 0058 backfill). */
const BACKFILL = [
  ["registrations.view", "attendance.view"],
  ["registrations.view", "attendance.export"],
  ["registrations.manage", "attendance.view"],
  ["registrations.manage", "attendance.configure"],
  ["registrations.manage", "attendance.scan"],
  ["registrations.manage", "attendance.record"],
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
    const [{ hasHistory }] =
      await tx`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS "hasHistory"`;
    const [{ recorded }] = hasHistory
      ? await tx`SELECT count(*)::int AS recorded FROM supabase_migrations.schema_migrations WHERE name = ${NAME}`
      : [{ recorded: 0 }];
    check("migration history", recorded === (stage === "pre" ? 0 : 1));

    // What the migration must keep: compare the post-flight with the pre-flight.
    const [c] = await tx`SELECT
        (SELECT count(*)::int FROM public.events) AS events,
        (SELECT count(*)::int FROM private.registration_forms) AS forms,
        (SELECT count(*)::int FROM public.registrations) AS registrations,
        (SELECT count(*)::int FROM public.registrations WHERE attended) AS attended,
        (SELECT count(*)::int FROM private.event_checkin_sessions) AS sessions,
        (SELECT count(*)::int FROM private.event_checkin_sessions WHERE is_open) AS open_sessions,
        (SELECT count(*)::int FROM private.event_comm_settings) AS comm_settings,
        (SELECT count(*)::int FROM private.event_comm_settings WHERE enabled) AS comm_enabled,
        (SELECT count(*)::int FROM private.event_reminder_rules) AS reminder_rules,
        (SELECT count(*)::int FROM private.email_campaigns) AS campaigns,
        (SELECT count(*)::int FROM private.email_campaigns WHERE event_id IS NOT NULL) AS event_campaigns,
        (SELECT count(*)::int FROM private.email_deliveries) AS deliveries,
        (SELECT count(*)::int FROM private.certificate_event_settings) AS cert_settings,
        (SELECT count(*)::int FROM private.certificate_event_settings WHERE enabled) AS cert_automatic,
        (SELECT count(*)::int FROM private.certificate_batches) AS batches,
        (SELECT count(*)::int FROM private.issued_certificates) AS certificates,
        (SELECT md5(coalesce(string_agg(dedupe_key, ',' ORDER BY id), '')) FROM private.issued_certificates) AS cert_keys`;
    info(
      `events ${c.events}; forms ${c.forms}; registrations ${c.registrations} (${c.attended} attended)`
    );
    info(`check-in sessions ${c.sessions} (${c.open_sessions} open)`);
    info(
      `communication settings ${c.comm_settings} (${c.comm_enabled} on); reminder rules ${c.reminder_rules}; campaigns ${c.campaigns} (${c.event_campaigns} of events); deliveries ${c.deliveries}`
    );
    info(
      `certificate settings ${c.cert_settings} (${c.cert_automatic} automatic); batches ${c.batches}; certificates ${c.certificates}; their keys ${c.cert_keys.slice(0, 12)}`
    );
    const [{ missing }] =
      await tx`SELECT count(*)::int AS missing FROM public.events e
        WHERE NOT EXISTS (SELECT 1 FROM private.registration_forms f WHERE f.event_id = e.id)`;
    check("every event has its form", missing === 0, `${missing} without`);

    if (stage === "pre") {
      const [pre] = await tx`SELECT
          (SELECT count(*)::int FROM private.permission_catalog WHERE key LIKE 'attendance.%') AS keys,
          (SELECT count(*)::int FROM private.email_templates WHERE id::text IN
            ('0e000000-0000-4000-8000-000000000113', '0e000000-0000-4000-8000-000000000114',
             '0e000000-0000-4000-8000-000000000115')) AS templates,
          (SELECT count(*)::int FROM pg_constraint WHERE conname IN ('permission_catalog_area_check',
            'uc02_audit_action_check', 'event_checkin_sessions_pkey', 'event_comm_settings_pkey',
            'event_comm_settings_kind_check', 'event_comm_settings_recipients_check',
            'event_reminder_rules_recipients_check', 'email_campaigns_event_check',
            'email_campaigns_event_kind_check', 'certificate_event_settings_pkey',
            'certificate_batches_kind_check')) AS constraints`;
      check("attendance permissions not added yet", pre.keys === 0);
      check("review email templates not added yet", pre.templates === 0);
      check(
        "constraints 0058 replaces exist",
        pre.constraints === 11,
        `${pre.constraints} of 11`
      );
      return;
    }

    for (const table of [
      "event_checkin_sessions",
      "event_comm_settings",
      "event_reminder_rules",
      "certificate_event_settings",
    ]) {
      const [{ bad }] = await tx.unsafe(`SELECT count(*)::int AS bad
        FROM private.${table} t LEFT JOIN private.registration_forms f ON f.id = t.form_id
        WHERE f.id IS NULL OR f.event_id IS DISTINCT FROM t.event_id`);
      check(`${table}: every row on its event's form`, bad === 0, `${bad} bad`);
    }
    const [rows] = await tx`SELECT
        (SELECT count(*)::int FROM private.email_campaigns c LEFT JOIN private.registration_forms f ON f.id = c.form_id
          WHERE c.event_id IS NOT NULL AND f.event_id IS DISTINCT FROM c.event_id) AS campaigns,
        (SELECT count(*)::int FROM private.certificate_batches b LEFT JOIN private.registration_forms f ON f.id = b.form_id
          WHERE b.event_id IS NOT NULL AND f.event_id IS DISTINCT FROM b.event_id) AS batches,
        (SELECT count(*)::int FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
          WHERE c.form_id IS DISTINCT FROM b.form_id) AS certificates,
        (SELECT count(*)::int FROM private.certificate_event_settings
          WHERE rule <> CASE WHEN enabled THEN 'on_attendance' ELSE 'manual' END) AS rules,
        (SELECT count(*)::int FROM private.registration_forms WHERE attendance_enabled <> (event_id IS NOT NULL)) AS attendance,
        (SELECT count(*)::int FROM public.registrations WHERE completed_at IS NOT NULL) AS completed,
        (SELECT count(*)::int FROM private.event_comm_settings
          WHERE kind IN ('submission_received', 'accepted', 'rejected')) AS review_settings`;
    check(
      "campaigns, batches and certificates on their event's form",
      rows.campaigns + rows.batches + rows.certificates === 0
    );
    check(
      "automatic certificates still follow attendance; the others are manual",
      rows.rules === 0
    );
    check("only events' forms take attendance", rows.attendance === 0);
    check(
      "nothing completed and no review email turned on",
      rows.completed + rows.review_settings === 0
    );

    let lost = 0;
    for (const [from, to] of BACKFILL) {
      const [{ n }] = await tx`SELECT
          (SELECT count(*)::int FROM private.access_level_permissions a WHERE a.permission = ${from}
            AND NOT EXISTS (SELECT 1 FROM private.access_level_permissions b WHERE b.access_level = a.access_level
              AND b.permission = ${to} AND (b.scope = 'all' OR a.scope = 'own')))
          + (SELECT count(*)::int FROM private.group_permissions a WHERE a.permission = ${from}
            AND NOT EXISTS (SELECT 1 FROM private.group_permissions b WHERE b.permission = ${to}
              AND b.committee_id IS NOT DISTINCT FROM a.committee_id AND b.team_id IS NOT DISTINCT FROM a.team_id
              AND (b.scope = 'all' OR a.scope = 'own'))) AS n`;
      lost += n;
    }
    check(
      "every level and group keeps its attendance access and scope",
      lost === 0,
      `${lost} lost`
    );

    for (const [names, open] of [
      [ENTRY_POINTS, true],
      [INTERNAL, false],
    ]) {
      const found = await tx`SELECT p.proname AS name,
          pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AS owned, p.prosecdef AS definer,
          has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
          has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS browser
        FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = ANY (${names})`;
      const bad = names.filter((name) => {
        const own = found.filter((f) => f.name === name);
        return (
          !own.length ||
          own.some(
            (f) =>
              !f.owned ||
              f.browser ||
              f.runtime !== open ||
              (open && !f.definer)
          )
        );
      });
      check(
        open
          ? "entry points: owner, SECURITY DEFINER and grants"
          : "internal routines closed to the application",
        !bad.length,
        bad.join(", ") || `${names.length} checked`
      );
    }
    const [{ closed }] = await tx`SELECT bool_and(relforcerowsecurity
          AND NOT has_table_privilege('app_runtime', oid, 'SELECT')) AS closed
        FROM pg_class WHERE oid IN ('private.event_checkin_sessions'::regclass,
          'private.event_comm_settings'::regclass, 'private.event_reminder_rules'::regclass,
          'private.certificate_event_settings'::regclass, 'private.registration_forms'::regclass)`;
    check(
      "engine tables keep forced RLS and no runtime grant",
      closed === true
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
