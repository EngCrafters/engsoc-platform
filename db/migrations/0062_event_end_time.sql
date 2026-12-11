-- 0062: an optional end time, and schedule changes whatever the event's state (owner request
-- 2026-12-11, ADR 0051). Requires 0061.
--
-- 1. public.events.ends_at: optional, after the start; public like the start.
-- 2. event_create, event_edit and save_event gain the end time (new signatures); the earlier ones
--    stay as wrappers that keep the event's duration when its start moves.
-- 3. Moving a published or full event that has started to a future start keeps its registration
--    closed (the form's closing time is set to the moment of the change); check-in windows are only
--    moved while still scheduled ahead (unchanged), so nothing expired is revived.
-- 4. Public availability follows the event's registration form (closed when the form is not open);
--    a form's activity ends at the event's end; the dashboard's options carry the end, the
--    attendance and certificate counts and the registration state.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 62 $$;

-- =============================================================================================
-- 1. The end time
-- =============================================================================================

ALTER TABLE public.events
  ADD COLUMN ends_at timestamptz,
  ADD CONSTRAINT events_end_after_start CHECK (ends_at IS NULL OR ends_at > event_date);

-- Public like the start: anon reads it on published events through the existing row policy.
GRANT SELECT (ends_at) ON public.events TO anon;

COMMENT ON COLUMN public.events.ends_at IS
  'Optional end time (ADR 0051), after event_date; NULL when the event is described by its start.';

-- The end's problem, or NULL: after the start and within the 1980-2100 window.
CREATE FUNCTION private.event_schedule_problem(p_start timestamptz, p_end timestamptz) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_end IS NULL THEN NULL
    WHEN p_start IS NOT NULL AND p_end <= p_start
      THEN jsonb_build_object('field', 'endsAt', 'reason', 'before_start')
    WHEN p_end >= timestamptz '2101-01-01 00:00:00+04'
      THEN jsonb_build_object('field', 'endsAt', 'reason', 'out_of_range', 'max', '2100-12-31')
  END
$$;

-- =============================================================================================
-- 2. Saving with the end time
-- =============================================================================================

CREATE FUNCTION private.event_create(p_actor uuid, p_committee_id uuid, p_content jsonb,
  p_event_date timestamp with time zone, p_location text, p_capacity integer,
  p_ends_at timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event_id uuid; v_problem jsonb; c jsonb; v_title text; v_description text;
BEGIN
  -- Lock the live grant before changing the committee's data. A concurrent
  -- revocation waits for this short transaction and blocks later operations.
  IF NOT private.lock_committee_permission(p_actor, 'events.create', p_committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  c := private.event_content(p_content);
  IF c ? 'code' THEN RETURN c; END IF;
  v_title := coalesce(c ->> 'titleEn', c ->> 'titleAr');
  v_description := coalesce(c ->> 'descriptionEn', c ->> 'descriptionAr');
  -- Any date in the window (ADR 0049); at least one title (ADR 0050); the end after the start (ADR 0051).
  v_problem := coalesce(private.event_content_problem(c),
    private.event_details_problem(v_title, v_description, p_event_date, p_location, p_capacity, false),
    private.event_schedule_problem(p_event_date, p_ends_at));
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem;
  END IF;

  INSERT INTO public.events (
    id, title, title_en, title_ar, description, description_en, description_ar, event_date, ends_at,
    location, committee_id, capacity, status
  ) VALUES (
    gen_random_uuid(), v_title, c ->> 'titleEn', c ->> 'titleAr', v_description, c ->> 'descriptionEn',
    c ->> 'descriptionAr', p_event_date, p_ends_at, NULLIF(btrim(p_location), ''), p_committee_id, p_capacity,
    'draft'
  ) RETURNING id INTO v_event_id;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (p_committee_id, v_event_id, 'authenticated', p_actor, 'event.created', jsonb_build_object(
    'after', jsonb_build_object(
      'title', v_title, 'description', v_description, 'eventDate', p_event_date, 'endsAt', p_ends_at,
      'location', NULLIF(btrim(p_location), ''), 'capacity', p_capacity, 'status', 'draft', 'revision', 1) || c,
    'past', p_event_date <= clock_timestamp()));

  RETURN jsonb_build_object('code', 'SUCCESS', 'eventId', v_event_id, 'revision', 1);
END $$;

CREATE FUNCTION private.event_edit(p_actor uuid, p_event_id uuid, p_expected_revision integer, p_content jsonb,
  p_event_date timestamp with time zone, p_location text, p_capacity integer,
  p_ends_at timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_confirmed_count integer;
  v_changed boolean;
  v_start_moved boolean;
  v_end_moved boolean;
  v_registrations integer := 0;
  v_notices integer := 0;
  v_session_moved boolean := false;
  v_kept_closed boolean := false;
  v_change uuid;
  v_problem jsonb;
  c jsonb;
  v_title text;
  v_description text;
  v_now timestamptz := clock_timestamp();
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
  -- Archived events stay read-only until restored (ADR 0051 keeps this rule).
  IF v_event.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'reason', 'archived');
  END IF;
  c := private.event_content(p_content);
  IF c ? 'code' THEN RETURN c; END IF;
  v_title := coalesce(c ->> 'titleEn', c ->> 'titleAr');
  v_description := coalesce(c ->> 'descriptionEn', c ->> 'descriptionAr');
  v_problem := coalesce(private.event_content_problem(c),
    private.event_details_problem(v_title, v_description, p_event_date, p_location, p_capacity,
      v_event.status <> 'draft'),
    private.event_schedule_problem(p_event_date, p_ends_at));
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem;
  END IF;

  -- ADR 0049, 0051: the schedule may change before, during or after the event, with registrations,
  -- attendance and certificates, which all stay. Capacity never drops below the confirmed
  -- registrations.
  SELECT count(*) INTO v_confirmed_count
  FROM public.registrations WHERE event_id = p_event_id AND status = 'confirmed';
  IF p_capacity IS NOT NULL AND p_capacity < v_confirmed_count THEN
    RETURN jsonb_build_object('code', 'CAPACITY_BELOW_COUNT', 'field', 'capacity', 'confirmed', v_confirmed_count);
  END IF;

  v_start_moved := p_event_date IS DISTINCT FROM v_event.event_date;
  v_end_moved := p_ends_at IS DISTINCT FROM v_event.ends_at;
  v_changed := v_title IS DISTINCT FROM v_event.title
    OR v_description IS DISTINCT FROM v_event.description
    OR c IS DISTINCT FROM private.event_text(v_event)
    OR v_start_moved OR v_end_moved
    OR NULLIF(btrim(p_location), '') IS DISTINCT FROM v_event.location
    OR p_capacity IS DISTINCT FROM v_event.capacity;
  IF NOT v_changed THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision, 'notices', 0);
  END IF;

  UPDATE public.events SET
    title = v_title, title_en = c ->> 'titleEn', title_ar = c ->> 'titleAr',
    description = v_description, description_en = c ->> 'descriptionEn', description_ar = c ->> 'descriptionAr',
    event_date = p_event_date, ends_at = p_ends_at, location = NULLIF(btrim(p_location), ''), capacity = p_capacity,
    flagged_by = CASE WHEN review_required THEN p_actor ELSE flagged_by END,
    approved_by = CASE WHEN review_required THEN NULL ELSE approved_by END,
    approved_at = CASE WHEN review_required THEN NULL ELSE approved_at END,
    approved_revision = CASE WHEN review_required THEN NULL ELSE approved_revision END,
    revision = revision + 1
  WHERE id = p_event_id;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_event.committee_id, p_event_id, 'authenticated', p_actor, 'event.updated', jsonb_build_object(
    'before', jsonb_build_object('title', v_event.title, 'description', v_event.description,
      'eventDate', v_event.event_date, 'endsAt', v_event.ends_at, 'location', v_event.location,
      'capacity', v_event.capacity, 'revision', v_event.revision) || private.event_text(v_event),
    'after', jsonb_build_object('title', v_title, 'description', v_description,
      'eventDate', p_event_date, 'endsAt', p_ends_at, 'location', NULLIF(btrim(p_location), ''),
      'capacity', p_capacity, 'revision', v_event.revision + 1) || c));

  IF v_start_moved OR v_end_moved THEN
    IF v_start_moved THEN
      -- A scheduled check-in session keeps its place relative to the event, unless that place has
      -- already passed (it would open at once): organizers then set its times again. A live, paused
      -- or closed session is never changed, so nothing expired comes back.
      UPDATE private.event_checkin_sessions
        SET opens_at = opens_at + (p_event_date - v_event.event_date),
            closes_at = closes_at + (p_event_date - v_event.event_date)
        WHERE event_id = p_event_id
          AND private.attendance_state(is_open, opens_at, closes_at, paused_at, v_now) = 'scheduled'
          AND opens_at + (p_event_date - v_event.event_date) > v_now;
      v_session_moved := FOUND;
      -- Registration never reopens by itself: an event that had started keeps it closed when it
      -- moves to a future start (ADR 0051); organizers reopen it in the form's settings.
      IF v_event.status IN ('published', 'full') AND v_event.event_date <= v_now AND p_event_date > v_now THEN
        UPDATE private.registration_forms SET closes_at = v_now, revision = revision + 1,
            updated_by = p_actor, updated_at = v_now
          WHERE event_id = p_event_id AND (closes_at IS NULL OR closes_at > v_now);
        v_kept_closed := true;
      END IF;
    END IF;
    v_change := gen_random_uuid();
    SELECT count(*) INTO v_registrations FROM public.registrations
      WHERE event_id = p_event_id AND status IN ('confirmed', 'waitlisted');
    IF v_start_moved AND v_registrations > 0 THEN
      v_notices := private.event_queue_change_notices(p_event_id, v_change, v_event.event_date, p_event_date, p_actor);
    END IF;
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_event.committee_id, p_event_id, 'authenticated', p_actor, 'event.rescheduled', jsonb_build_object(
      'changeId', v_change, 'from', v_event.event_date, 'to', p_event_date,
      'fromEnd', v_event.ends_at, 'toEnd', p_ends_at, 'registrations', v_registrations,
      'notices', v_notices, 'checkinSessionMoved', v_session_moved,
      'wasPast', v_event.event_date <= v_now, 'nowPast', p_event_date <= v_now,
      'registrationKeptClosed', v_kept_closed));
  END IF;

  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision + 1, 'notices', v_notices,
    'rescheduled', v_start_moved OR v_end_moved, 'registrationKeptClosed', v_kept_closed);
END $$;

CREATE FUNCTION private.save_event(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_content jsonb, p_date timestamp with time zone, p_location text, p_capacity integer, p_cover text,
  p_phone boolean, p_ends_at timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
    v_result := private.event_create(p_actor, p_committee, p_content, p_date, p_location, p_capacity, p_ends_at);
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
    v_result := private.event_edit(p_actor, p_event, p_revision, p_content, p_date, p_location, p_capacity, p_ends_at);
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
  RETURN (SELECT jsonb_build_object('code', 'SUCCESS', 'eventId', id, 'revision', revision, 'notices', v_notices,
      'registrationKeptClosed', coalesce((v_result ->> 'registrationKeptClosed')::boolean, false))
    FROM public.events WHERE id = v_id);
END $$;

-- The 0061 routines without an end time, kept for their callers: a new event has none, and when an
-- event's start moves its end moves with it (the duration is kept).
CREATE OR REPLACE FUNCTION private.event_create(p_actor uuid, p_committee_id uuid, p_content jsonb,
  p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.event_create(p_actor, p_committee_id, p_content, p_event_date, p_location, p_capacity,
    NULL::timestamptz);
END $function$;

-- The event's end shifted by the move of its start (its duration kept); NULL without an end.
CREATE FUNCTION private.event_shifted_end(p_event uuid, p_start timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN e.ends_at IS NULL OR p_start IS NULL THEN e.ends_at
    ELSE e.ends_at + (p_start - e.event_date) END
  FROM public.events e WHERE e.id = p_event
$$;

CREATE OR REPLACE FUNCTION private.event_edit(p_actor uuid, p_event_id uuid, p_expected_revision integer,
  p_content jsonb, p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.event_edit(p_actor, p_event_id, p_expected_revision, p_content, p_event_date, p_location,
    p_capacity, private.event_shifted_end(p_event_id, p_event_date));
END $function$;

CREATE OR REPLACE FUNCTION private.save_event(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_content jsonb, p_date timestamp with time zone, p_location text, p_capacity integer, p_cover text,
  p_phone boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.save_event(p_actor, p_event, p_committee, p_revision, p_content, p_date, p_location, p_capacity,
    p_cover, p_phone, CASE WHEN p_event IS NULL THEN NULL ELSE private.event_shifted_end(p_event, p_date) END);
END $function$;

-- =============================================================================================
-- 3. Readers
-- =============================================================================================

-- Public availability also follows the event's registration form: closed when the form is not open
-- (closed early, its closing date passed, not open yet), so the website never offers a
-- registration the form would refuse (ADR 0051).
CREATE OR REPLACE FUNCTION private.public_event_availability(p_event_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN e.event_date <= clock_timestamp() THEN 'closed'
    WHEN f.id IS NOT NULL AND NOT coalesce((private.form_state(f) ->> 'open')::boolean, false) THEN 'closed'
    WHEN e.status = 'full'
      OR EXISTS (SELECT 1 FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted')
      OR (e.capacity IS NOT NULL AND (SELECT count(*) FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') >= e.capacity)
    THEN 'waitlist'
    ELSE 'open'
  END FROM public.events e LEFT JOIN private.registration_forms f ON f.event_id = e.id WHERE e.id = p_event_id;
$function$;

-- An event form's activity ends at the event's end (reminders timed after an event use it).
CREATE OR REPLACE FUNCTION private.form_activity(f private.registration_forms)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN (SELECT jsonb_build_object('startsAt', e.event_date,
      'endsAt', coalesce(e.ends_at, e.event_date), 'location', e.location, 'title', e.title)
      FROM public.events e WHERE e.id = f.event_id)
    ELSE jsonb_build_object('startsAt', f.activity_starts_at,
      'endsAt', coalesce(f.activity_ends_at, f.activity_starts_at), 'location', f.activity_location,
      'title', coalesce(nullif(btrim(f.title_en), ''), nullif(btrim(f.title_ar), ''))) END;
$function$;

-- The website's event options gain the end time (a new return type, so it is created again).
DROP FUNCTION private.public_event_options(uuid[]);
CREATE FUNCTION private.public_event_options(p_ids uuid[])
  RETURNS TABLE(id uuid, cover_image_key text, phone_required boolean, title_en text, title_ar text,
    description_en text, description_ar text, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.id, e.cover_image_key, e.phone_required, t ->> 'titleEn', t ->> 'titleAr', t ->> 'descriptionEn',
    t ->> 'descriptionAr', e.ends_at
  FROM public.events e CROSS JOIN LATERAL private.event_text(e) t
  WHERE e.id = ANY(p_ids) AND cardinality(p_ids) <= 50
    AND e.archived_at IS NULL AND e.status IN ('published','full');
$$;

-- The dashboard's event options: also the end time, how many attendance records and certificates a
-- schedule change keeps, and the registration form's state (ADR 0051).
CREATE OR REPLACE FUNCTION private.admin_event_options(p_actor uuid, p_event uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('coverImageKey', e.cover_image_key, 'phoneRequired', e.phone_required)
    || private.event_text(e)
    || jsonb_build_object('endsAt', e.ends_at,
      'attendedCount', (SELECT count(*)::int FROM public.registrations r
        WHERE r.event_id = e.id AND r.status = 'confirmed' AND r.attended),
      'certificateCount', (SELECT count(*)::int FROM private.issued_certificates c
        WHERE c.event_id = e.id AND c.status IN ('processing', 'issued')),
      'formId', f.id,
      'registration', CASE WHEN f.id IS NOT NULL THEN (SELECT jsonb_build_object('open', s -> 'open',
          'reason', s -> 'reason', 'closesAt', s -> 'closesAt') FROM private.form_state(f) s) END)
  FROM public.events e LEFT JOIN private.registration_forms f ON f.event_id = e.id
  WHERE e.id = p_event AND private.can_access_committee(p_actor, e.committee_id);
$function$;

-- =============================================================================================
-- 4. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND (p.proname IN ('event_schedule_problem', 'event_shifted_end', 'public_event_options')
        OR (p.proname = 'event_create' AND p.pronargs = 7)
        OR (p.proname = 'event_edit' AND p.pronargs = 8)
        OR (p.proname = 'save_event' AND p.pronargs = 11)) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.event_create(uuid, uuid, jsonb, timestamptz, text, integer, timestamptz) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.event_edit(uuid, uuid, integer, jsonb, timestamptz, text, integer, timestamptz)
    TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.save_event(uuid, uuid, uuid, integer, jsonb, timestamptz, text, integer, text,
    boolean, timestamptz) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.public_event_options(uuid[]) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 62 THEN RAISE EXCEPTION '0062 self-check failed: version'; END IF;
  FOREACH v_fn IN ARRAY ARRAY[
      'private.event_create(uuid,uuid,jsonb,timestamptz,text,integer,timestamptz)',
      'private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer,timestamptz)',
      'private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz)',
      'private.event_create(uuid,uuid,jsonb,timestamptz,text,integer)',
      'private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer)',
      'private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean)',
      'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)',
      'private.public_event_options(uuid[])', 'private.admin_event_options(uuid,uuid)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0062 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['private.event_schedule_problem(timestamptz,timestamptz)',
      'private.event_shifted_end(uuid,timestamptz)'] LOOP
    IF has_function_privilege('app_runtime', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0062 self-check failed: internal routine %', v_fn;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('anon', 'public.events', 'ends_at', 'SELECT') THEN
    RAISE EXCEPTION '0062 self-check failed: anon column';
  END IF;
  IF private.event_schedule_problem(timestamptz '2026-09-28 10:00+04', timestamptz '2026-09-28 09:00+04') ->> 'reason'
       IS DISTINCT FROM 'before_start'
     OR private.event_schedule_problem(timestamptz '2026-09-28 10:00+04', NULL) IS NOT NULL THEN
    RAISE EXCEPTION '0062 self-check failed: end rule';
  END IF;
END $$;
