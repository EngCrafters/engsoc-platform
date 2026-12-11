-- 0060: events with past, present or future dates (owner request 2026-12-11, ADR 0049). Requires 0059.
--
-- 1. An event may be created, moved and published with any date from 1980 to 2100: a past date
--    records an event that already took place. Registration still closes when an event starts
--    (form_state, register_for_event_seat and public_event_availability are unchanged), so an
--    event dated in the past is never open for registration.
-- 2. Editing a past event's date or capacity is allowed, as is moving any event with registrations
--    into the past or the future; registrations, attendance and certificates are kept, capacity
--    never drops below the confirmed registrations, and every move is audited.
-- 3. Validation refusals name the field and the reason, so the dashboard can say what to correct.
-- 4. The dashboard's lists: a draft stays a draft whatever its date; "past" is a published or full
--    event whose date has passed. Each event is counted in exactly one bucket.
-- 5. event_add_participant: an organizer adds a participant to a published event that has already
--    started (attended or not), without any automatic email. Audit action registration.added.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 60 $$;

-- =============================================================================================
-- 1. Audit
-- =============================================================================================

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action IN (''registration.added''))';
END $$;

-- =============================================================================================
-- 2. Validation with the field and the reason
-- =============================================================================================

-- The first problem with an event's details, or NULL. Dates are any time from 1980 to 2100 (Muscat):
-- the window only catches mistyped years. A published or full event needs a description.
CREATE FUNCTION private.event_details_problem(p_title text, p_description text, p_date timestamptz,
  p_location text, p_capacity integer, p_needs_description boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_title IS NULL OR char_length(btrim(p_title)) = 0
      THEN jsonb_build_object('field', 'title', 'reason', 'required')
    WHEN char_length(btrim(p_title)) > 200
      THEN jsonb_build_object('field', 'title', 'reason', 'too_long', 'max', 200)
    WHEN p_description IS NOT NULL AND char_length(p_description) > 10000
      THEN jsonb_build_object('field', 'description', 'reason', 'too_long', 'max', 10000)
    WHEN p_needs_description AND (p_description IS NULL OR char_length(btrim(p_description)) = 0)
      THEN jsonb_build_object('field', 'description', 'reason', 'required_published')
    WHEN p_date IS NULL
      THEN jsonb_build_object('field', 'eventDate', 'reason', 'required')
    WHEN p_date < timestamptz '1980-01-01 00:00:00+04' OR p_date >= timestamptz '2101-01-01 00:00:00+04'
      THEN jsonb_build_object('field', 'eventDate', 'reason', 'out_of_range', 'min', '1980-01-01', 'max', '2100-12-31')
    WHEN p_location IS NOT NULL AND char_length(p_location) > 500
      THEN jsonb_build_object('field', 'location', 'reason', 'too_long', 'max', 500)
    WHEN p_capacity IS NOT NULL AND p_capacity < 1
      THEN jsonb_build_object('field', 'capacity', 'reason', 'min', 'min', 1)
  END
$$;

CREATE OR REPLACE FUNCTION private.create_event(p_actor uuid, p_committee_id uuid, p_title text,
  p_description text, p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event_id uuid;
  v_problem jsonb;
BEGIN
  -- Lock the live grant before changing the committee's data. A concurrent
  -- revocation waits for this short transaction and blocks later operations.
  IF NOT private.lock_committee_permission(p_actor, 'events.create', p_committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;

  -- Any date in the window: a past date records an event that already took place (ADR 0049).
  v_problem := private.event_details_problem(p_title, p_description, p_event_date, p_location, p_capacity, false);
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem;
  END IF;

  INSERT INTO public.events (
    id, title, description, event_date, location, committee_id, capacity, status
  ) VALUES (
    gen_random_uuid(), btrim(p_title), NULLIF(btrim(p_description), ''), p_event_date,
    NULLIF(btrim(p_location), ''), p_committee_id, p_capacity, 'draft'
  ) RETURNING id INTO v_event_id;

  INSERT INTO private.uc02_audit (
    committee_id, event_id, actor_kind, actor_user_id, action, changes
  ) VALUES (
    p_committee_id, v_event_id, 'authenticated', p_actor, 'event.created',
    jsonb_build_object(
      'after', jsonb_build_object(
        'title', btrim(p_title), 'description', NULLIF(btrim(p_description), ''),
        'eventDate', p_event_date, 'location', NULLIF(btrim(p_location), ''),
        'capacity', p_capacity, 'status', 'draft', 'revision', 1
      ),
      'past', p_event_date <= clock_timestamp()
    )
  );

  RETURN jsonb_build_object('code', 'SUCCESS', 'eventId', v_event_id, 'revision', 1);
END;
$function$;

CREATE OR REPLACE FUNCTION private.edit_event(p_actor uuid, p_event_id uuid, p_expected_revision integer,
  p_title text, p_description text, p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_confirmed_count integer;
  v_changed boolean;
  v_moved boolean;
  v_registrations integer := 0;
  v_notices integer := 0;
  v_session_moved boolean := false;
  v_change uuid;
  v_problem jsonb;
BEGIN
  SELECT committee_id INTO v_event.committee_id FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.edit', v_event.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF p_expected_revision IS NULL OR v_event.revision <> p_expected_revision THEN
    RETURN jsonb_build_object('code', 'CONFLICT', 'currentRevision', v_event.revision);
  END IF;
  IF v_event.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'archived');
  END IF;
  v_problem := private.event_details_problem(p_title, p_description, p_event_date, p_location, p_capacity,
    v_event.status <> 'draft');
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem;
  END IF;

  -- ADR 0049: the date may move into the past or the future, and a past event's capacity may
  -- change; registrations, attendance and certificates stay. Capacity never drops below the
  -- confirmed registrations.
  SELECT count(*) INTO v_confirmed_count
  FROM public.registrations WHERE event_id = p_event_id AND status = 'confirmed';
  IF p_capacity IS NOT NULL AND p_capacity < v_confirmed_count THEN
    RETURN jsonb_build_object('code', 'CAPACITY_BELOW_COUNT', 'field', 'capacity', 'confirmed', v_confirmed_count);
  END IF;

  v_moved := p_event_date IS DISTINCT FROM v_event.event_date;
  v_changed := btrim(p_title) IS DISTINCT FROM v_event.title
    OR NULLIF(btrim(p_description), '') IS DISTINCT FROM v_event.description
    OR v_moved
    OR NULLIF(p_location, '') IS DISTINCT FROM v_event.location
    OR p_capacity IS DISTINCT FROM v_event.capacity;
  IF NOT v_changed THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision, 'notices', 0);
  END IF;

  UPDATE public.events SET
    title = btrim(p_title), description = NULLIF(btrim(p_description), ''),
    event_date = p_event_date, location = NULLIF(btrim(p_location), ''), capacity = p_capacity,
    flagged_by = CASE WHEN review_required THEN p_actor ELSE flagged_by END,
    approved_by = CASE WHEN review_required THEN NULL ELSE approved_by END,
    approved_at = CASE WHEN review_required THEN NULL ELSE approved_at END,
    approved_revision = CASE WHEN review_required THEN NULL ELSE approved_revision END,
    revision = revision + 1
  WHERE id = p_event_id;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_event.committee_id, p_event_id, 'authenticated', p_actor, 'event.updated', jsonb_build_object(
    'before', jsonb_build_object('title', v_event.title, 'description', v_event.description,
      'eventDate', v_event.event_date, 'location', v_event.location, 'capacity', v_event.capacity,
      'revision', v_event.revision),
    'after', jsonb_build_object('title', btrim(p_title), 'description', NULLIF(btrim(p_description), ''),
      'eventDate', p_event_date, 'location', NULLIF(btrim(p_location), ''), 'capacity', p_capacity,
      'revision', v_event.revision + 1)));

  IF v_moved THEN
    -- A scheduled check-in session keeps its place relative to the event, unless that place has
    -- already passed (it would open at once): organizers then set its times again.
    UPDATE private.event_checkin_sessions
      SET opens_at = opens_at + (p_event_date - v_event.event_date),
          closes_at = closes_at + (p_event_date - v_event.event_date)
      WHERE event_id = p_event_id
        AND private.attendance_state(is_open, opens_at, closes_at, paused_at, clock_timestamp()) = 'scheduled'
        AND opens_at + (p_event_date - v_event.event_date) > clock_timestamp();
    v_session_moved := FOUND;
    v_change := gen_random_uuid();
    SELECT count(*) INTO v_registrations FROM public.registrations
      WHERE event_id = p_event_id AND status IN ('confirmed', 'waitlisted');
    IF v_registrations > 0 THEN
      v_notices := private.event_queue_change_notices(p_event_id, v_change, v_event.event_date, p_event_date, p_actor);
    END IF;
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_event.committee_id, p_event_id, 'authenticated', p_actor, 'event.rescheduled', jsonb_build_object(
      'changeId', v_change, 'from', v_event.event_date, 'to', p_event_date, 'registrations', v_registrations,
      'notices', v_notices, 'checkinSessionMoved', v_session_moved,
      'wasPast', v_event.event_date <= clock_timestamp(), 'nowPast', p_event_date <= clock_timestamp()));
  END IF;

  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision + 1, 'notices', v_notices,
    'rescheduled', v_moved);
END $function$;

-- Publishing a past event lists it under Past Events; its registration is closed by its date. An
-- event held full does not reopen registration once it has started.
CREATE OR REPLACE FUNCTION private.publish_event(p_actor uuid, p_event_id uuid, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_event record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = p_event_id
      AND private.lock_committee_permission(p_actor, 'events.publish', e.committee_id)
  ) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF v_event.archived_at IS NOT NULL OR v_event.status NOT IN ('draft', 'full') THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION');
  END IF;
  IF v_event.status = 'full' AND v_event.event_date <= clock_timestamp() THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'event_started');
  END IF;
  IF v_event.description IS NULL OR char_length(btrim(v_event.description)) = 0 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'description', 'reason', 'required_published');
  END IF;
  IF v_event.revision != p_expected_revision THEN
    RETURN jsonb_build_object('code', 'CONFLICT', 'currentRevision', v_event.revision);
  END IF;
  IF v_event.review_required AND (v_event.approved_by IS NULL OR v_event.approved_revision != v_event.revision) THEN
    RETURN jsonb_build_object('code', 'APPROVAL_REQUIRED');
  END IF;

  UPDATE public.events SET status = 'published', revision = revision + 1 WHERE id = p_event_id;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_event.committee_id, p_event_id, 'authenticated', p_actor, 'event.published',
    jsonb_build_object('fromStatus', v_event.status, 'past', v_event.event_date <= clock_timestamp()));

  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision + 1);
END;
$function$;

CREATE OR REPLACE FUNCTION private.save_event_details(p_actor uuid, p_event uuid, p_committee uuid,
  p_revision integer, p_title text, p_description text, p_date timestamp with time zone, p_location text,
  p_capacity integer, p_cover text, p_phone boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb; v_event public.events%ROWTYPE; v_id uuid;
  v_cover_changed boolean; v_phone_changed boolean; v_notices integer := 0;
BEGIN
  IF p_phone IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'phoneRequired', 'reason', 'required');
  END IF;
  IF p_cover IS NOT NULL AND p_cover !~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'cover', 'reason', 'invalid');
  END IF;
  IF p_event IS NULL THEN
    v_result := private.create_event(p_actor, p_committee, p_title, p_description, p_date, p_location, p_capacity);
    IF v_result->>'code' <> 'SUCCESS' THEN RETURN v_result; END IF;
    v_id := (v_result->>'eventId')::uuid;
    UPDATE public.events SET cover_image_key = p_cover, phone_required = p_phone WHERE id = v_id;
    v_cover_changed := p_cover IS NOT NULL;
    v_phone_changed := p_phone;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event
        AND private.lock_committee_permission(p_actor, 'events.edit', e.committee_id)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    SELECT * INTO v_event FROM public.events WHERE id = p_event FOR UPDATE;
    v_result := private.edit_event(p_actor, p_event, p_revision, p_title, p_description, p_date, p_location, p_capacity);
    IF v_result->>'code' <> 'SUCCESS' THEN RETURN v_result; END IF;
    v_notices := coalesce((v_result->>'notices')::integer, 0);
    v_id := p_event;
    v_cover_changed := v_event.cover_image_key IS DISTINCT FROM p_cover;
    v_phone_changed := v_event.phone_required IS DISTINCT FROM p_phone;
    IF v_cover_changed OR v_phone_changed THEN
      UPDATE public.events SET cover_image_key = p_cover, phone_required = p_phone,
        revision = CASE WHEN revision = v_event.revision THEN revision + 1 ELSE revision END,
        flagged_by = CASE WHEN review_required THEN p_actor ELSE flagged_by END,
        approved_by = CASE WHEN review_required THEN NULL ELSE approved_by END,
        approved_at = CASE WHEN review_required THEN NULL ELSE approved_at END,
        approved_revision = CASE WHEN review_required THEN NULL ELSE approved_revision END
      WHERE id = v_id;
    END IF;
  END IF;
  IF v_cover_changed OR v_phone_changed THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    SELECT committee_id, id, 'authenticated', p_actor, 'event.updated',
      jsonb_build_object('coverChanged', v_cover_changed, 'phoneRequiredChanged', v_phone_changed,
        'phoneRequired', p_phone)
    FROM public.events WHERE id = v_id;
  END IF;
  RETURN (SELECT jsonb_build_object('code', 'SUCCESS', 'eventId', id, 'revision', revision, 'notices', v_notices)
    FROM public.events WHERE id = v_id);
END $function$;

-- =============================================================================================
-- 3. The dashboard's lists: drafts stay drafts whatever their date
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.count_admin_events(p_actor uuid, p_committee_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(total_count integer, draft_count integer, review_count integer, approved_count integer,
   published_count integer, full_count integer, past_count integer, archived_count integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH scoped AS (
    SELECT e.status, e.event_date, e.archived_at, e.review_required, e.approved_by
    FROM public.events e
    WHERE (p_committee_id IS NULL OR e.committee_id = p_committee_id)
      AND e.committee_id = ANY ((SELECT private.permission_committees(p_actor, 'events.view'))::uuid[])
  ), classified AS (
    -- Every event lands in exactly one bucket (ADR 0049): archived; a draft (any date); past (published
    -- or full, started); or upcoming published or full.
    SELECT
      archived_at IS NOT NULL AS archived,
      archived_at IS NULL AND status <> 'draft' AND event_date <= statement_timestamp() AS past,
      archived_at IS NULL AND (status = 'draft' OR event_date > statement_timestamp()) AS current,
      status, review_required, approved_by
    FROM scoped
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE current AND status = 'draft' AND NOT review_required)::integer,
    count(*) FILTER (WHERE current AND status = 'draft' AND review_required AND approved_by IS NULL)::integer,
    count(*) FILTER (WHERE current AND status = 'draft' AND review_required AND approved_by IS NOT NULL)::integer,
    count(*) FILTER (WHERE current AND status = 'published')::integer,
    count(*) FILTER (WHERE current AND status = 'full')::integer,
    count(*) FILTER (WHERE past)::integer,
    count(*) FILTER (WHERE archived)::integer
  FROM classified;
$function$;

CREATE OR REPLACE FUNCTION private.list_admin_events(p_actor uuid, p_committee_id uuid DEFAULT NULL::uuid,
  p_status text DEFAULT 'all'::text, p_cursor_event_date timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_cursor_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 21)
 RETURNS TABLE(id uuid, title text, description text, event_date timestamp with time zone, location text,
   committee_id uuid, committee_name text, status event_status, capacity integer, revision integer,
   archived_at timestamp with time zone, review_required boolean, flagged_by uuid, approved_by uuid,
   confirmed_count integer, waitlisted_count integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH scoped_events AS (
    SELECT
      e.id,
      e.title,
      e.description,
      e.event_date,
      e.location,
      e.committee_id,
      c.name AS committee_name,
      e.status,
      e.capacity,
      e.revision,
      e.archived_at,
      e.review_required,
      e.flagged_by,
      e.approved_by
    FROM public.events e
    JOIN public.committees c ON c.id = e.committee_id
    WHERE e.committee_id = ANY ((SELECT private.permission_committees(p_actor, 'events.view'))::uuid[])
      AND (p_committee_id IS NULL OR e.committee_id = p_committee_id)
      AND (
        (p_status = 'all' AND e.archived_at IS NULL)
        OR (p_status = 'archived' AND e.archived_at IS NOT NULL)
        OR (p_status = 'past' AND e.archived_at IS NULL AND e.status <> 'draft' AND e.event_date <= statement_timestamp())
        OR (p_status = 'draft' AND e.archived_at IS NULL AND e.status = 'draft')
        OR (p_status = 'published' AND e.archived_at IS NULL AND e.event_date > statement_timestamp() AND e.status = 'published')
        OR (p_status = 'full' AND e.archived_at IS NULL AND e.event_date > statement_timestamp() AND e.status = 'full')
      )
      AND (
        p_cursor_event_date IS NULL
        OR p_cursor_id IS NULL
        OR (e.event_date, e.id) > (p_cursor_event_date, p_cursor_id)
      )
    ORDER BY e.event_date ASC, e.id ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 21), 1), 21)
  )
  SELECT
    e.*,
    (SELECT count(*)::integer FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'confirmed'),
    (SELECT count(*)::integer FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted')
  FROM scoped_events e
  ORDER BY e.event_date ASC, e.id ASC;
$function$;

-- =============================================================================================
-- 4. Adding a participant to an event that has already started
-- =============================================================================================

-- Organizer-added registrations queue no automatic email: the routine below sets this flag for
-- its own insert. Everything else is the 0058 definition.
CREATE OR REPLACE FUNCTION private.event_comm_on_registration()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_kind text; s private.event_comm_settings%ROWTYPE; v_committee uuid; v_content jsonb; r record; v_id uuid;
  v_last text;
BEGIN
  IF NEW.walk_in OR NEW.status IN ('superseded', 'withdrawn') OR NEW.form_id IS NULL
     OR current_setting('engsoc.organizer_added', true) = 'on' THEN RETURN NULL; END IF;
  v_kind := CASE
    WHEN TG_OP = 'INSERT' OR OLD.status = 'superseded' THEN
      CASE NEW.status WHEN 'confirmed' THEN 'registration_confirmation' WHEN 'waitlisted' THEN 'waitlist'
        WHEN 'pending' THEN 'submission_received' END
    WHEN OLD.status = 'waitlisted' AND NEW.status = 'confirmed' THEN 'promoted'
    WHEN OLD.status IN ('pending', 'rejected') AND NEW.status = 'confirmed' THEN 'accepted'
    WHEN OLD.status IN ('pending', 'rejected') AND NEW.status = 'waitlisted' THEN 'waitlist'
    WHEN OLD.status <> 'rejected' AND NEW.status = 'rejected' THEN 'rejected' END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM private.event_comm_settings WHERE form_id = NEW.form_id AND kind = v_kind AND enabled;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT committee_id INTO v_committee FROM private.registration_forms WHERE id = NEW.form_id;
  BEGIN
    -- The overview shows a sender without the permission and an unusable template.
    IF s.updated_by IS NULL OR NOT private.form_can(s.updated_by, 'events.comms_send', v_committee) THEN
      RETURN NULL; END IF;
    v_content := private.event_comm_content(jsonb_build_object('kind', v_kind,
      'templateId', coalesce(s.template_id, private.event_comm_default_template(v_kind)), 'language', s.language,
      'subjectEn', s.subject_en, 'subjectAr', s.subject_ar), v_committee, '{}'::jsonb);
    IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN NULL; END IF;
    SELECT * INTO r FROM private.form_comm_recipients(NEW.form_id, 'selected', ARRAY[NEW.id]);
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF private.form_comm_already_sent(NEW.form_id, v_kind, v_kind, r.email, NULL) THEN
      -- The same outcome is told once; an outcome reversed since the last review email is told again.
      IF v_kind NOT IN ('accepted', 'rejected') THEN RETURN NULL; END IF;
      SELECT c.event_kind INTO v_last FROM private.email_campaigns c JOIN private.email_deliveries d ON d.campaign_id = c.id
      WHERE c.form_id = NEW.form_id AND c.event_kind IN ('accepted', 'rejected') AND d.email = r.email
        AND d.status IN ('pending', 'sending', 'accepted', 'delivered')
      ORDER BY c.created_at DESC, c.id DESC LIMIT 1;
      IF v_last IS NOT DISTINCT FROM v_kind THEN RETURN NULL; END IF;
    END IF;
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, queued_by,
        queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context, form_id, event_id,
        event_kind, origin, dedupe_key, recipient_count)
    VALUES ('queued', s.language, v_content ->> 'subjectEn', v_content ->> 'subjectAr',
      jsonb_build_object('group', 'selected', 'registrations', jsonb_build_array(NEW.id)), s.updated_by, s.updated_by,
      clock_timestamp(), v_committee, (v_content ->> 'versionId')::uuid, s.custom_text_en, s.custom_text_ar,
      '{}'::jsonb, NEW.form_id, NEW.event_id, v_kind, 'automatic', v_kind, 1)
    RETURNING id INTO v_id;
    INSERT INTO private.email_deliveries (campaign_id, member_id, registration_id, email, name)
    VALUES (v_id, r.member_id, NEW.id, r.email, r.name);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_committee, NEW.event_id, NEW.id, 'migration', NULL, 'event.comm_failed', jsonb_build_object(
      'kind', v_kind, 'error', left(SQLERRM, 200), 'formId', NEW.form_id));
  END;
  RETURN NULL;
END $function$;

-- Adds a confirmed participant to a published or full event that has already started: public
-- registration is closed then, so this is how organizers record who took part in a past event.
-- Needs registrations.manage in the event's committee, and attendance.record to mark them as
-- attended (recorded as a manual check-in, as form_manual_attendance does). A member account with
-- the same email is linked. Capacity still applies. No automatic email is queued; an attended
-- participant may receive an automatic certificate when the event's form issues on attendance.
CREATE FUNCTION private.event_add_participant(p_actor uuid, p_event uuid, p_name text, p_email text,
  p_attended boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_form uuid; v_email text := lower(btrim(p_email)); v_name text := btrim(p_name);
  v_member uuid; v_id uuid; v_confirmed integer; v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR NOT private.lock_committee_permission(p_actor, 'registrations.manage', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'name',
      'reason', CASE WHEN coalesce(char_length(v_name), 0) = 0 THEN 'required' WHEN char_length(v_name) > 200 THEN 'too_long'
        ELSE 'invalid' END);
  END IF;
  IF v_email IS NULL OR v_email = '' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'email', 'reason', 'required');
  END IF;
  IF char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR v_email ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'email', 'reason', 'invalid');
  END IF;
  IF p_attended IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'attended', 'reason', 'required');
  END IF;
  IF p_attended AND NOT private.lock_committee_permission(p_actor, 'attendance.record', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'attended');
  END IF;

  -- Canonical lock order: event, form, then registrations.
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF e.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'archived');
  END IF;
  IF e.status NOT IN ('published', 'full') THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'not_published');
  END IF;
  IF e.event_date > v_now THEN
    -- Before the event starts, people register through the event's form.
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'not_started');
  END IF;
  SELECT id INTO v_form FROM private.registration_forms WHERE event_id = p_event FOR UPDATE;
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;

  SELECT count(*) INTO v_confirmed FROM public.registrations WHERE event_id = p_event AND status = 'confirmed';
  IF e.capacity IS NOT NULL AND v_confirmed >= e.capacity THEN
    RETURN jsonb_build_object('code', 'EVENT_FULL', 'field', 'capacity', 'capacity', e.capacity);
  END IF;
  SELECT id INTO v_member FROM public.members WHERE lower(email) = v_email;
  IF EXISTS (SELECT 1 FROM public.registrations WHERE form_id = v_form
      AND status IN ('pending', 'confirmed', 'waitlisted')
      AND (attendee_email = v_email OR (v_member IS NOT NULL AND member_id = v_member))) THEN
    RETURN jsonb_build_object('code', 'ALREADY_REGISTERED', 'field', 'email');
  END IF;

  BEGIN
    PERFORM set_config('engsoc.organizer_added', 'on', true);
    INSERT INTO public.registrations (form_id, event_id, member_id, attendee_name, attendee_email, status,
      attended, checked_in_at, checkin_method)
    VALUES (v_form, p_event, v_member, v_name, v_email, 'confirmed', p_attended,
      CASE WHEN p_attended THEN v_now END, CASE WHEN p_attended THEN 'manual' END)
    RETURNING id INTO v_id;
    PERFORM set_config('engsoc.organizer_added', 'off', true);
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('code', 'ALREADY_REGISTERED', 'field', 'email');
  END;

  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, p_event, v_id, 'authenticated', p_actor, 'registration.added',
    jsonb_build_object('attended', p_attended, 'memberLinked', v_member IS NOT NULL, 'formId', v_form));
  IF p_attended THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (e.committee_id, p_event, v_id, 'authenticated', p_actor, 'attendance.manual_confirmed',
      jsonb_build_object('reason', 'organizer_verified', 'previousMethod', NULL, 'added', true, 'formId', v_form));
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'registrationId', v_id, 'memberLinked', v_member IS NOT NULL,
    'attended', p_attended);
END $$;

-- =============================================================================================
-- 5. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname IN ('event_details_problem', 'event_add_participant') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.event_add_participant(uuid, uuid, text, text, boolean) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 60 THEN RAISE EXCEPTION '0060 self-check failed: version'; END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.event_add_participant(uuid,uuid,text,text,boolean)',
      'private.create_event(uuid,uuid,text,text,timestamptz,text,integer)',
      'private.edit_event(uuid,uuid,integer,text,text,timestamptz,text,integer)',
      'private.publish_event(uuid,uuid,integer)',
      'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)',
      'private.count_admin_events(uuid,uuid)',
      'private.list_admin_events(uuid,uuid,text,timestamptz,uuid,integer)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0060 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('app_runtime', 'private.event_details_problem(text,text,timestamptz,text,integer,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION '0060 self-check failed: internal routine';
  END IF;
  -- A past date is accepted; a mistyped year is not.
  IF private.event_details_problem('T', NULL, timestamptz '2026-09-28 10:00:00+04', NULL, NULL, false) IS NOT NULL
     OR private.event_details_problem('T', NULL, timestamptz '0026-09-28 10:00:00+04', NULL, NULL, false) ->> 'reason'
       IS DISTINCT FROM 'out_of_range' THEN
    RAISE EXCEPTION '0060 self-check failed: date window';
  END IF;
END $$;
