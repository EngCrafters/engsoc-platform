-- 0049: public statistics, the annual record, and website visits (owner request 2026-12-01,
-- ADR 0039). Requires 0048.
--
-- 1. One configuration document, drafted and published (private.public_statistics_config): each
--    statistic's mode (automatic, manual, combined, hidden), the home and About pages' display
--    (sections, order, visibility, labels, the chart) and the annual record's history. Validated
--    here; the public view is computed from the published copy and live records.
-- 2. Website visits: a count per day, a visitor recognised for that day by a salted hash that is
--    deleted after two days. No address, cookie or personal data is kept.
-- 3. statistics.view and statistics.manage (a new Public statistics area), held by Board
--    Administration and Technical and assignable to committees and teams; every change audited.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 49 $$;

-- =============================================================================================
-- 1. Tables
-- =============================================================================================
CREATE TABLE private.public_statistics_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  draft jsonb NOT NULL,
  published jsonb NOT NULL,
  draft_revision integer NOT NULL DEFAULT 1 CHECK (draft_revision > 0),
  draft_updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  draft_updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE private.public_statistics_config IS
  'The public statistics configuration (ADR 0039): a draft edited in the dashboard and the published copy the website shows.';

CREATE TABLE private.site_visit_days (
  day date PRIMARY KEY,
  visits integer NOT NULL DEFAULT 0 CHECK (visits >= 0)
);
COMMENT ON TABLE private.site_visit_days IS
  'Website visits per day (Asia/Muscat), each browser counted once a day (ADR 0039). Only counts.';
CREATE TABLE private.site_visit_salts (
  day date PRIMARY KEY,
  salt bytea NOT NULL
);
CREATE TABLE private.site_visit_seen (
  day date NOT NULL,
  visitor bytea NOT NULL,
  PRIMARY KEY (day, visitor)
);
COMMENT ON TABLE private.site_visit_seen IS
  'Salted hashes of the visitors already counted today and yesterday; deleted after two days with their salt.';

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.public_statistics_config', 'private.site_visit_days',
    'private.site_visit_salts', 'private.site_visit_seen'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- =============================================================================================
-- 2. Permissions and audit
-- =============================================================================================
ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates', 'statistics'));
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('statistics.view', 'statistics', 'View public statistics',
    'See Statistics Management: each statistic''s calculated, historical and public value, the annual record and the preview.', false, 120),
  ('statistics.manage', 'statistics', 'Manage public statistics',
    'Change modes, historical figures, the annual record and what the home and About pages show; publish or discard the draft.', false, 121);
INSERT INTO private.access_level_permissions (access_level, permission, scope) VALUES
  ('BOARD_ADMIN', 'statistics.view', 'all'), ('BOARD_ADMIN', 'statistics.manage', 'all'),
  ('TECHNICAL', 'statistics.view', 'all'), ('TECHNICAL', 'statistics.manage', 'all');

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''statistics.draft_saved'', ''statistics.published'', ''statistics.draft_discarded''))';
END $$;

CREATE OR REPLACE FUNCTION private.admin_activity_actions() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['committee.created', 'committee.updated', 'committee.archived', 'committee.restored',
    'committee.member_added', 'committee.member_updated', 'committee.member_removed',
    'manager.assigned', 'manager.reassigned', 'manager.revoked', 'board_admin.granted',
    'board_admin.revoked', 'technical.granted', 'technical.revoked', 'access.suspended',
    'access.reactivated', 'user.created', 'user.invited', 'event.deleted', 'project.deleted',
    'member.deleted', 'account.erasure_started', 'account.erased',
    'team.created', 'team.updated', 'team.moved', 'team.status_changed', 'team.deleted',
    'leadership.approved', 'appointment.created', 'appointment.updated', 'appointment.revoked',
    'leadership.requests_opened', 'leadership.requests_closed',
    'committee.join_requested', 'committee.join_approved', 'committee.join_declined',
    'committee.registration_changed', 'team.registration_changed', 'committee.deleted',
    'committee.join_skipped', 'statistics.draft_saved', 'statistics.published', 'statistics.draft_discarded']
$$;

-- =============================================================================================
-- 3. The configuration: default, validation
-- =============================================================================================
CREATE FUNCTION private.statistics_keys() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['members', 'visitors', 'projects', 'events', 'leaders']
$$;

-- Every statistic automatic; the home page shows members, visitors, projects and events; About
-- shows events, projects, members and leaders, and the chart; the record starts in 2000.
CREATE FUNCTION private.statistics_default_config() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'statistics', (SELECT jsonb_object_agg(k, jsonb_build_object('mode', 'automatic', 'manual', NULL,
        'historical', NULL, 'historicalUntil', NULL, 'note', NULL)) FROM unnest(private.statistics_keys()) k),
    'pages', jsonb_build_object(
      'home', jsonb_build_object('enabled', true, 'items', (SELECT jsonb_agg(jsonb_build_object('key', k,
          'visible', k <> 'leaders', 'label', jsonb_build_object('en', NULL, 'ar', NULL)) ORDER BY n)
        FROM unnest(ARRAY['members', 'visitors', 'projects', 'events', 'leaders']) WITH ORDINALITY u(k, n))),
      'about', jsonb_build_object('enabled', true, 'chart', true, 'items', (SELECT jsonb_agg(jsonb_build_object('key', k,
          'visible', k <> 'visitors', 'label', jsonb_build_object('en', NULL, 'ar', NULL)) ORDER BY n)
        FROM unnest(ARRAY['events', 'projects', 'members', 'leaders', 'visitors']) WITH ORDINALITY u(k, n)))),
    'history', jsonb_build_object('foundationYear', 2000, 'years', '{}'::jsonb))
$$;

CREATE FUNCTION private.statistics_today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Muscat')::date
$$;

-- A whole number from 0 to p_max, or JSON null when p_nullable.
CREATE FUNCTION private.statistics_number_ok(p jsonb, p_max bigint, p_nullable boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE jsonb_typeof(p)
    WHEN 'null' THEN p_nullable
    WHEN 'number' THEN p::numeric = trunc(p::numeric) AND p::numeric BETWEEN 0 AND p_max
    ELSE false END
$$;

-- A text value: JSON null, or a trimmed string of 1..p_max characters without control characters
-- (line breaks allowed when p_lines).
CREATE FUNCTION private.statistics_text_ok(p jsonb, p_max integer, p_lines boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE jsonb_typeof(p)
    WHEN 'null' THEN true
    WHEN 'string' THEN char_length(p #>> '{}') BETWEEN 1 AND p_max AND p #>> '{}' = btrim(p #>> '{}')
      AND (p #>> '{}') !~ CASE WHEN p_lines THEN '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f]' ELSE '[[:cntrl:]]' END
    ELSE false END
$$;

CREATE FUNCTION private.statistics_date(p text) RETURNS date LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p IS NULL OR p !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN NULL; END IF;
  RETURN CASE WHEN to_char(p::date, 'YYYY-MM-DD') = p THEN p::date END;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- NULL when the document is valid; otherwise the path of the first problem.
CREATE FUNCTION private.statistics_config_problem(p jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE k text; s jsonb; v_page text; i jsonb; v_year text; y jsonb; v_kind text; e jsonb;
  v_now integer := extract(year FROM private.statistics_today())::integer; v_from integer; v_until date;
  v_keys text[];
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object'
     OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x) IS DISTINCT FROM ARRAY['history', 'pages', 'statistics'] THEN
    RETURN 'config'; END IF;

  -- Statistics: each mode with what it needs.
  IF jsonb_typeof(p -> 'statistics') <> 'object'
     OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p -> 'statistics') x)
        IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(private.statistics_keys()) x) THEN
    RETURN 'statistics'; END IF;
  FOREACH k IN ARRAY private.statistics_keys() LOOP
    s := p -> 'statistics' -> k;
    IF jsonb_typeof(s) <> 'object'
       OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(s) x)
          IS DISTINCT FROM ARRAY['historical', 'historicalUntil', 'manual', 'mode', 'note']
       OR coalesce(s ->> 'mode', '') NOT IN ('automatic', 'manual', 'combined', 'hidden') THEN
      RETURN 'statistics.' || k; END IF;
    IF NOT private.statistics_number_ok(s -> 'manual', 1000000000, true) OR
       (s ->> 'mode' = 'manual' AND jsonb_typeof(s -> 'manual') <> 'number') THEN
      RETURN 'statistics.' || k || '.manual'; END IF;
    IF NOT private.statistics_number_ok(s -> 'historical', 1000000000, true) OR
       (s ->> 'mode' = 'combined' AND jsonb_typeof(s -> 'historical') <> 'number') THEN
      RETURN 'statistics.' || k || '.historical'; END IF;
    v_until := private.statistics_date(s ->> 'historicalUntil');
    IF jsonb_typeof(s -> 'historicalUntil') NOT IN ('null', 'string')
       OR (jsonb_typeof(s -> 'historicalUntil') = 'string' AND (v_until IS NULL OR v_until > private.statistics_today()))
       OR (s ->> 'mode' = 'combined' AND v_until IS NULL) THEN
      RETURN 'statistics.' || k || '.historicalUntil'; END IF;
    IF NOT private.statistics_text_ok(s -> 'note', 500, true) THEN RETURN 'statistics.' || k || '.note'; END IF;
  END LOOP;

  -- Pages: every statistic listed once, in the order shown.
  IF jsonb_typeof(p -> 'pages') <> 'object'
     OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p -> 'pages') x) IS DISTINCT FROM ARRAY['about', 'home'] THEN
    RETURN 'pages'; END IF;
  FOREACH v_page IN ARRAY ARRAY['home', 'about'] LOOP
    IF jsonb_typeof(p -> 'pages' -> v_page) <> 'object'
       OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p -> 'pages' -> v_page) x) IS DISTINCT FROM
          (CASE v_page WHEN 'home' THEN ARRAY['enabled', 'items'] ELSE ARRAY['chart', 'enabled', 'items'] END)
       OR jsonb_typeof(p -> 'pages' -> v_page -> 'enabled') <> 'boolean'
       OR (v_page = 'about' AND jsonb_typeof(p -> 'pages' -> v_page -> 'chart') <> 'boolean')
       OR jsonb_typeof(p -> 'pages' -> v_page -> 'items') <> 'array' THEN
      RETURN 'pages.' || v_page; END IF;
    v_keys := '{}';
    FOR i IN SELECT * FROM jsonb_array_elements(p -> 'pages' -> v_page -> 'items') LOOP
      IF jsonb_typeof(i) <> 'object'
         OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(i) x) IS DISTINCT FROM ARRAY['key', 'label', 'visible']
         OR NOT (coalesce(i ->> 'key', '') = ANY (private.statistics_keys())) OR (i ->> 'key') = ANY (v_keys)
         OR jsonb_typeof(i -> 'visible') <> 'boolean'
         OR jsonb_typeof(i -> 'label') <> 'object'
         OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(i -> 'label') x) IS DISTINCT FROM ARRAY['ar', 'en']
         OR NOT private.statistics_text_ok(i -> 'label' -> 'en', 60, false)
         OR NOT private.statistics_text_ok(i -> 'label' -> 'ar', 60, false) THEN
        RETURN 'pages.' || v_page || '.items'; END IF;
      v_keys := v_keys || (i ->> 'key');
    END LOOP;
    IF cardinality(v_keys) <> cardinality(private.statistics_keys()) THEN RETURN 'pages.' || v_page || '.items'; END IF;
  END LOOP;

  -- History: years from the foundation to the current one, each differing from automatic.
  IF jsonb_typeof(p -> 'history') <> 'object'
     OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p -> 'history') x) IS DISTINCT FROM ARRAY['foundationYear', 'years'] THEN
    RETURN 'history'; END IF;
  -- Casts only after the shape is known (SQL does not promise to stop an OR at its first true test).
  IF NOT private.statistics_number_ok(p -> 'history' -> 'foundationYear', 9999, false) THEN
    RETURN 'history.foundationYear'; END IF;
  v_from := (p -> 'history' ->> 'foundationYear')::numeric::integer;
  IF v_from NOT BETWEEN 1950 AND v_now THEN RETURN 'history.foundationYear'; END IF;
  IF jsonb_typeof(p -> 'history' -> 'years') <> 'object' THEN RETURN 'history.years'; END IF;
  FOR v_year, y IN SELECT * FROM jsonb_each(p -> 'history' -> 'years') LOOP
    IF v_year !~ '^\d{4}$' THEN RETURN 'history.years.' || v_year; END IF;
    IF v_year::integer NOT BETWEEN v_from AND v_now
       OR jsonb_typeof(y) <> 'object'
       OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(y) x) IS DISTINCT FROM ARRAY['events', 'hidden', 'note', 'projects']
       OR jsonb_typeof(y -> 'hidden') <> 'boolean'
       OR NOT private.statistics_text_ok(y -> 'note', 500, true) THEN
      RETURN 'history.years.' || v_year; END IF;
    FOREACH v_kind IN ARRAY ARRAY['events', 'projects'] LOOP
      e := y -> v_kind;
      IF jsonb_typeof(e) <> 'object'
         OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(e) x) IS DISTINCT FROM ARRAY['hidden', 'status', 'value']
         OR coalesce(e ->> 'status', '') NOT IN ('auto', 'manual', 'unknown')
         OR jsonb_typeof(e -> 'hidden') <> 'boolean'
         OR (e ->> 'status' = 'manual' AND NOT private.statistics_number_ok(e -> 'value', 100000, false))
         OR (e ->> 'status' <> 'manual' AND jsonb_typeof(e -> 'value') <> 'null') THEN
        RETURN 'history.years.' || v_year || '.' || v_kind; END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

-- =============================================================================================
-- 4. Calculation
-- =============================================================================================

-- A statistic's platform count; with p_after, only records dated after that day (Asia/Muscat).
CREATE FUNCTION private.statistics_automatic(p_key text, p_after date) RETURNS bigint
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE p_key
    WHEN 'members' THEN (SELECT count(*) FROM public.members m
      WHERE p_after IS NULL OR (m.created_at AT TIME ZONE 'Asia/Muscat')::date > p_after)
    WHEN 'events' THEN (SELECT count(*) FROM public.events e WHERE e.status IN ('published', 'full')
      AND (p_after IS NULL OR (e.event_date AT TIME ZONE 'Asia/Muscat')::date > p_after))
    WHEN 'projects' THEN (SELECT count(*) FROM private.projects p WHERE p.published_revision IS NOT NULL
      AND (p_after IS NULL OR (p.created_at AT TIME ZONE 'Asia/Muscat')::date > p_after))
    WHEN 'leaders' THEN (SELECT count(DISTINCT la.member_id) FROM private.leadership_appointments la
      JOIN private.organizational_positions op ON op.id = la.position_id AND op.active
      LEFT JOIN private.committee_teams t ON t.id = la.team_id
      JOIN public.committees c ON c.id = coalesce(la.committee_id, t.committee_id)
      WHERE la.ended_at IS NULL AND c.slug IS NOT NULL AND c.archived_at IS NULL
        AND (la.team_id IS NULL OR t.status = 'active')
        AND (p_after IS NULL OR (la.appointed_at AT TIME ZONE 'Asia/Muscat')::date > p_after))
    WHEN 'visitors' THEN (SELECT coalesce(sum(d.visits), 0)::bigint FROM private.site_visit_days d
      WHERE p_after IS NULL OR d.day > p_after)
  END
$$;

-- The platform's events and projects in each year: events by their date, projects by the year their
-- published content states (else the year they were created).
CREATE FUNCTION private.statistics_year_counts(p_from integer, p_to integer)
RETURNS TABLE (year integer, events bigint, projects bigint)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT y,
    (SELECT count(*) FROM public.events e WHERE e.status IN ('published', 'full')
      AND extract(year FROM e.event_date AT TIME ZONE 'Asia/Muscat')::integer = y),
    (SELECT count(*) FROM private.projects p WHERE p.published_revision IS NOT NULL
      AND CASE WHEN coalesce(p.published_content ->> 'year', '') ~ '^\d{4}$' THEN (p.published_content ->> 'year')::integer
               ELSE extract(year FROM p.created_at AT TIME ZONE 'Asia/Muscat')::integer END = y)
  FROM generate_series(p_from, p_to) AS g (y)
$$;

-- A valid document's figures: each statistic's platform count, the part counted after a combined
-- statistic's cutoff, and the value it publishes; and every year of the record with its platform
-- counts and what the chart shows (a number, "unknown", or nothing when hidden).
CREATE FUNCTION private.statistics_evaluate(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE k text; s jsonb; v_auto bigint; v_part bigint; v_stats jsonb := '{}'; v_years jsonb;
  v_now integer := extract(year FROM private.statistics_today())::integer;
BEGIN
  FOREACH k IN ARRAY private.statistics_keys() LOOP
    s := p -> 'statistics' -> k;
    v_auto := private.statistics_automatic(k, NULL);
    v_part := CASE WHEN s ->> 'mode' = 'combined'
      THEN private.statistics_automatic(k, private.statistics_date(s ->> 'historicalUntil')) END;
    v_stats := v_stats || jsonb_build_object(k, jsonb_build_object(
      'mode', s ->> 'mode', 'automatic', v_auto, 'platformPart', v_part,
      'historical', s -> 'historical', 'historicalUntil', s -> 'historicalUntil', 'manual', s -> 'manual',
      'note', s -> 'note',
      'value', CASE s ->> 'mode' WHEN 'automatic' THEN v_auto WHEN 'manual' THEN (s ->> 'manual')::numeric::bigint
        WHEN 'combined' THEN (s ->> 'historical')::numeric::bigint + v_part END));
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('year', c.year,
      'automatic', jsonb_build_object('events', c.events, 'projects', c.projects),
      'events', coalesce(y -> 'events', '{"status": "auto", "value": null, "hidden": false}'::jsonb),
      'projects', coalesce(y -> 'projects', '{"status": "auto", "value": null, "hidden": false}'::jsonb),
      'hidden', coalesce((y ->> 'hidden')::boolean, false), 'note', y -> 'note',
      'shown', jsonb_build_object(
        'events', CASE coalesce(y -> 'events' ->> 'status', 'auto') WHEN 'auto' THEN to_jsonb(c.events)
          WHEN 'manual' THEN y -> 'events' -> 'value' ELSE '"unknown"'::jsonb END,
        'projects', CASE coalesce(y -> 'projects' ->> 'status', 'auto') WHEN 'auto' THEN to_jsonb(c.projects)
          WHEN 'manual' THEN y -> 'projects' -> 'value' ELSE '"unknown"'::jsonb END)) ORDER BY c.year), '[]'::jsonb)
  INTO v_years
  FROM private.statistics_year_counts((p -> 'history' ->> 'foundationYear')::numeric::integer, v_now) c
  LEFT JOIN LATERAL (SELECT p -> 'history' -> 'years' -> c.year::text AS y) h ON true;
  RETURN jsonb_build_object('statistics', v_stats, 'years', v_years);
END $$;

-- What the website shows for a document: per page, whether the section shows and its statistics
-- in order (hidden statistics and hidden items left out, so no empty card), and About's chart (the
-- visible years; a hidden statistic in a year is null, an unknown one "unknown").
CREATE FUNCTION private.statistics_public_view(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE e jsonb := private.statistics_evaluate(p); v_page text; v_items jsonb; v_pages jsonb := '{}'; v_chart jsonb;
BEGIN
  FOREACH v_page IN ARRAY ARRAY['home', 'about'] LOOP
    SELECT coalesce(jsonb_agg(jsonb_build_object('key', x.i ->> 'key', 'label', x.i -> 'label',
        'value', e -> 'statistics' -> (x.i ->> 'key') -> 'value') ORDER BY x.n), '[]'::jsonb)
    INTO v_items
    FROM jsonb_array_elements(p -> 'pages' -> v_page -> 'items') WITH ORDINALITY AS x (i, n)
    WHERE (p -> 'pages' -> v_page ->> 'enabled')::boolean AND (x.i ->> 'visible')::boolean
      AND p -> 'statistics' -> (x.i ->> 'key') ->> 'mode' <> 'hidden';
    v_pages := v_pages || jsonb_build_object(v_page, jsonb_build_object(
      'enabled', jsonb_array_length(v_items) > 0, 'items', v_items));
  END LOOP;
  IF (p -> 'pages' -> 'about' ->> 'chart')::boolean THEN
    SELECT jsonb_agg(jsonb_build_object('year', (y ->> 'year')::integer,
        'events', CASE WHEN (y -> 'events' ->> 'hidden')::boolean THEN NULL ELSE y -> 'shown' -> 'events' END,
        'projects', CASE WHEN (y -> 'projects' ->> 'hidden')::boolean THEN NULL ELSE y -> 'shown' -> 'projects' END)
        ORDER BY (y ->> 'year')::integer)
    INTO v_chart
    FROM jsonb_array_elements(e -> 'years') y WHERE NOT (y ->> 'hidden')::boolean;
  END IF;
  RETURN jsonb_build_object('pages', v_pages,
    'chart', CASE WHEN v_chart IS NULL THEN NULL ELSE jsonb_build_object(
      'foundationYear', (p -> 'history' ->> 'foundationYear')::numeric::integer, 'years', v_chart) END);
END $$;

INSERT INTO private.public_statistics_config (id, draft, published)
VALUES (1, private.statistics_default_config(), private.statistics_default_config());

-- =============================================================================================
-- 5. Routines Core calls
-- =============================================================================================

-- The published statistics, for the website (no actor: public figures only).
CREATE FUNCTION private.public_statistics() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('code', 'SUCCESS', 'publishedAt', c.published_at)
    || private.statistics_public_view(c.published)
  FROM private.public_statistics_config c WHERE c.id = 1
$$;

-- Statistics Management (statistics.view): the draft and its figures, a preview of both pages,
-- what is published, and who changed what when.
CREATE FUNCTION private.admin_statistics(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.public_statistics_config%ROWTYPE;
BEGIN
  IF NOT (private.has_permission(p_actor, 'statistics.view') OR private.has_permission(p_actor, 'statistics.manage')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.public_statistics_config WHERE id = 1;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'canManage', private.has_permission(p_actor, 'statistics.manage'),
    'draft', c.draft, 'draftRevision', c.draft_revision,
    'draftUpdatedAt', c.draft_updated_at, 'draftUpdatedBy', private.membership_actor_email(c.draft_updated_by),
    'publishedAt', c.published_at, 'publishedBy', private.membership_actor_email(c.published_by),
    'unpublished', c.draft IS DISTINCT FROM c.published,
    'evaluation', private.statistics_evaluate(c.draft),
    'preview', private.statistics_public_view(c.draft),
    'published', private.statistics_public_view(c.published),
    'computedAt', clock_timestamp());
END $$;

-- The parts of the document that differ, for the audit.
CREATE FUNCTION private.statistics_changed_sections(p_old jsonb, p_new jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM (
    SELECT 'statistics.' || k AS x FROM unnest(private.statistics_keys()) k
      WHERE p_old -> 'statistics' -> k IS DISTINCT FROM p_new -> 'statistics' -> k
    UNION ALL SELECT 'pages.' || g FROM unnest(ARRAY['home', 'about']) g
      WHERE p_old -> 'pages' -> g IS DISTINCT FROM p_new -> 'pages' -> g
    UNION ALL SELECT 'history.foundationYear'
      WHERE p_old -> 'history' -> 'foundationYear' IS DISTINCT FROM p_new -> 'history' -> 'foundationYear'
    UNION ALL SELECT 'history.' || y FROM (
      SELECT jsonb_object_keys(coalesce(p_old -> 'history' -> 'years', '{}')) y
      UNION SELECT jsonb_object_keys(coalesce(p_new -> 'history' -> 'years', '{}'))) ys
      WHERE p_old -> 'history' -> 'years' -> y IS DISTINCT FROM p_new -> 'history' -> 'years' -> y) d
$$;

-- Save the draft (statistics.manage), validated, against the revision the editor holds.
CREATE FUNCTION private.admin_save_statistics_draft(p_actor uuid, p_revision integer, p_draft jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.public_statistics_config%ROWTYPE; v_problem text; v_sections text[];
BEGIN
  IF NOT private.lock_permission(p_actor, 'statistics.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_problem := private.statistics_config_problem(p_draft);
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  SELECT * INTO c FROM private.public_statistics_config WHERE id = 1 FOR UPDATE;
  IF c.draft_revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  v_sections := private.statistics_changed_sections(c.draft, p_draft);
  IF cardinality(v_sections) = 0 THEN RETURN private.admin_statistics(p_actor); END IF;
  UPDATE private.public_statistics_config SET draft = p_draft, draft_revision = draft_revision + 1,
    draft_updated_by = p_actor, draft_updated_at = clock_timestamp() WHERE id = 1;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'statistics.draft_saved', jsonb_build_object(
    'name', 'Public statistics', 'sections', to_jsonb(v_sections), 'revision', c.draft_revision + 1));
  RETURN private.admin_statistics(p_actor);
END $$;

-- Publish the draft as it is (statistics.manage).
CREATE FUNCTION private.admin_publish_statistics(p_actor uuid, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.public_statistics_config%ROWTYPE;
BEGIN
  IF NOT private.lock_permission(p_actor, 'statistics.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.public_statistics_config WHERE id = 1 FOR UPDATE;
  IF c.draft_revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF c.draft IS NOT DISTINCT FROM c.published THEN RETURN private.admin_statistics(p_actor); END IF;
  UPDATE private.public_statistics_config SET published = draft, published_by = p_actor,
    published_at = clock_timestamp() WHERE id = 1;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'statistics.published', jsonb_build_object(
    'name', 'Public statistics', 'sections', to_jsonb(private.statistics_changed_sections(c.published, c.draft)),
    'revision', c.draft_revision));
  RETURN private.admin_statistics(p_actor);
END $$;

-- Return the draft to what is published (statistics.manage).
CREATE FUNCTION private.admin_discard_statistics_draft(p_actor uuid, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.public_statistics_config%ROWTYPE;
BEGIN
  IF NOT private.lock_permission(p_actor, 'statistics.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.public_statistics_config WHERE id = 1 FOR UPDATE;
  IF c.draft_revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF c.draft IS NOT DISTINCT FROM c.published THEN RETURN private.admin_statistics(p_actor); END IF;
  UPDATE private.public_statistics_config SET draft = published, draft_revision = draft_revision + 1,
    draft_updated_by = p_actor, draft_updated_at = clock_timestamp() WHERE id = 1;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'statistics.draft_discarded', jsonb_build_object(
    'name', 'Public statistics', 'sections', to_jsonb(private.statistics_changed_sections(c.published, c.draft)),
    'revision', c.draft_revision + 1));
  RETURN private.admin_statistics(p_actor);
END $$;

-- One website visit: counted once per visitor per day. The visitor is a hash of the address and
-- browser with today's salt; yesterday's hashes stay so a visit near midnight is not lost, and
-- older hashes and salts are deleted. Nothing else is kept.
CREATE FUNCTION private.record_site_visit(p_ip inet, p_agent text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_day date := private.statistics_today(); v_salt bytea; v_counted boolean := false;
BEGIN
  IF p_ip IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_IP'); END IF;
  INSERT INTO private.site_visit_salts (day, salt)
  VALUES (v_day, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'))
  ON CONFLICT (day) DO NOTHING;
  SELECT salt INTO v_salt FROM private.site_visit_salts WHERE day = v_day;
  INSERT INTO private.site_visit_seen (day, visitor)
  VALUES (v_day, sha256(v_salt || convert_to(host(p_ip) || '|' || left(coalesce(p_agent, ''), 300), 'UTF8')))
  ON CONFLICT DO NOTHING
  RETURNING true INTO v_counted;
  IF coalesce(v_counted, false) THEN
    INSERT INTO private.site_visit_days (day, visits) VALUES (v_day, 1)
    ON CONFLICT (day) DO UPDATE SET visits = private.site_visit_days.visits + 1;
  END IF;
  DELETE FROM private.site_visit_seen WHERE day < v_day - 1;
  DELETE FROM private.site_visit_salts WHERE day < v_day - 1;
  RETURN jsonb_build_object('code', 'SUCCESS', 'counted', coalesce(v_counted, false));
END $$;

-- =============================================================================================
-- Ownership, grants and self-check
-- =============================================================================================
DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.statistics_keys()', 'private.statistics_default_config()', 'private.statistics_today()',
    'private.statistics_number_ok(jsonb,bigint,boolean)', 'private.statistics_text_ok(jsonb,integer,boolean)',
    'private.statistics_date(text)', 'private.statistics_config_problem(jsonb)',
    'private.statistics_automatic(text,date)', 'private.statistics_year_counts(integer,integer)',
    'private.statistics_evaluate(jsonb)', 'private.statistics_public_view(jsonb)',
    'private.statistics_changed_sections(jsonb,jsonb)',
    'private.public_statistics()', 'private.admin_statistics(uuid)',
    'private.admin_save_statistics_draft(uuid,integer,jsonb)', 'private.admin_publish_statistics(uuid,integer)',
    'private.admin_discard_statistics_draft(uuid,integer)', 'private.record_site_visit(inet,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.public_statistics()', 'private.admin_statistics(uuid)',
    'private.admin_save_statistics_draft(uuid,integer,jsonb)', 'private.admin_publish_statistics(uuid,integer)',
    'private.admin_discard_statistics_draft(uuid,integer)', 'private.record_site_visit(inet,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 49
     OR private.statistics_config_problem(private.statistics_default_config()) IS NOT NULL
     OR (SELECT count(*) FROM private.public_statistics_config) <> 1
     OR (SELECT count(*) FROM private.permission_catalog WHERE key IN ('statistics.view', 'statistics.manage')) <> 2
     OR (SELECT count(*) FROM private.access_level_permissions WHERE permission LIKE 'statistics.%') <> 4
     OR NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN ('private.public_statistics_config'::regclass,
          'private.site_visit_days'::regclass, 'private.site_visit_salts'::regclass, 'private.site_visit_seen'::regclass))
     OR has_table_privilege('app_runtime', 'private.public_statistics_config', 'SELECT')
     OR has_table_privilege('app_runtime', 'private.site_visit_seen', 'SELECT')
     OR has_function_privilege('app_runtime', 'private.statistics_evaluate(jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.public_statistics()', 'EXECUTE')
     OR has_function_privilege('anon', 'private.record_site_visit(inet,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.public_statistics()', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.record_site_visit(inet,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_save_statistics_draft(uuid,integer,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '0049 self-check failed';
  END IF;
END $$;
