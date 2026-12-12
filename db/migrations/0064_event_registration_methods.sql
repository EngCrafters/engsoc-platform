-- 0064: how people register for an event (owner request 2026-12-12, ADR 0053). Requires 0063.
--
-- 1. public.events.registration_method (internal, external, email, none) with registration_url and
--    registration_email. Every existing event is internal. No grant to anon.
-- 2. form_state reports the event's method and refuses registrations here when it is not internal;
--    event_registration derives the public state of an event's registration from the method, the
--    form's dates and status, and the event. public_event_availability follows it, and is corrected
--    for a full event without a waitlist (closed) or with manual acceptance (open).
-- 3. save_event gains the registration settings (a new signature); the earlier one stays as a
--    wrapper that keeps them. A change of method on an event with active registrations must be
--    acknowledged, and is audited as event.registration_changed.
-- 4. Readers: the website's event options carry the registration, the dashboard's carry the
--    settings, the event list carries the method. A form's own title, description, confirmation and
--    member options now count as custom, so the website shows the form they belong to.
-- 5. A question may carry teammate (true or false): whether team leaders collect it from teammates.
-- 6. event_edit: a registration whose opening date is still ahead is not closed by a date change.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 64 $$;

-- =============================================================================================
-- 1. Columns and the audit action
-- =============================================================================================

-- The rules are written out in the constraints (not calls to private functions), so any role that
-- may write the table can be checked by them. A link: http or https, a real host name, no
-- credentials, spaces or characters that need escaping. An address: one, safe in a mailto link.
ALTER TABLE public.events
  ADD COLUMN registration_method text NOT NULL DEFAULT 'internal',
  ADD COLUMN registration_url text,
  ADD COLUMN registration_email text,
  ADD CONSTRAINT events_registration_method_check
    CHECK (registration_method IN ('internal', 'external', 'email', 'none')),
  ADD CONSTRAINT events_registration_url_check CHECK (registration_url IS NULL OR (
    char_length(registration_url) <= 2000 AND registration_url ~*
      '^https?://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})(:[0-9]{1,5})?([/?#][]a-z0-9._~:/?#[@!$&''()*+,;=%-]*)?$')),
  ADD CONSTRAINT events_registration_email_check CHECK (registration_email IS NULL OR (
    char_length(registration_email) <= 254 AND registration_email ~*
      '^[a-z0-9_%+''-]+(\.[a-z0-9_%+''-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$')),
  ADD CONSTRAINT events_registration_target_check CHECK (
    (registration_method <> 'external' OR registration_url IS NOT NULL)
    AND (registration_method <> 'email' OR registration_email IS NOT NULL));

COMMENT ON COLUMN public.events.registration_method IS
  'How people register (ADR 0053): internal (the event''s ESSQU form), external (registration_url), email (registration_email) or none. The event keeps its form whatever the method. Not readable by anon.';
COMMENT ON COLUMN public.events.registration_url IS
  'The registration link for the external method (ADR 0053): http or https. Kept when the method changes; public only through Core, while registration is open.';
COMMENT ON COLUMN public.events.registration_email IS
  'The registration address for the email method (ADR 0053). Kept when the method changes; public only through Core, while registration is open.';

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action = ''event.registration_changed'')';
END $$;

-- =============================================================================================
-- 2. State
-- =============================================================================================

-- A form's state. An event that registers elsewhere, or not at all, keeps its form closed (reason
-- method), so every routine that checks `open` refuses.
CREATE OR REPLACE FUNCTION private.form_state(f private.registration_forms)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE e public.events%ROWTYPE; v_capacity integer; v_phone text; v_closes timestamptz; v_reason text;
  v_confirmed integer; v_waitlisted integer; v_pending integer; v_full boolean; v_method text := 'internal';
BEGIN
  IF f.event_id IS NOT NULL THEN
    SELECT * INTO e FROM public.events WHERE id = f.event_id;
    v_method := coalesce(e.registration_method, 'internal');
  END IF;
  v_capacity := CASE WHEN f.event_id IS NULL THEN f.capacity ELSE e.capacity END;
  v_phone := CASE WHEN f.event_id IS NULL THEN f.phone_mode WHEN e.phone_required THEN 'required' ELSE 'optional' END;
  v_closes := CASE WHEN f.event_id IS NULL THEN f.closes_at ELSE least(coalesce(f.closes_at, e.event_date), e.event_date) END;
  SELECT count(*) FILTER (WHERE status = 'confirmed'), count(*) FILTER (WHERE status = 'waitlisted'),
      count(*) FILTER (WHERE status = 'pending')
    INTO v_confirmed, v_waitlisted, v_pending FROM public.registrations WHERE form_id = f.id;
  -- Nobody overtakes the waitlist; an organizer may hold an event full.
  v_full := (f.event_id IS NOT NULL AND e.status = 'full')
    OR (v_capacity IS NOT NULL AND v_confirmed >= v_capacity) OR v_waitlisted > 0;
  v_reason := CASE
    WHEN f.status <> 'published' THEN f.status
    WHEN f.event_id IS NOT NULL AND (e.archived_at IS NOT NULL OR e.status NOT IN ('published', 'full')) THEN 'event_unavailable'
    WHEN v_method <> 'internal' THEN 'method'
    WHEN f.opens_at IS NOT NULL AND clock_timestamp() < f.opens_at THEN 'not_open'
    WHEN v_closes IS NOT NULL AND clock_timestamp() >= v_closes THEN 'ended'
    END;
  RETURN jsonb_build_object('capacity', v_capacity, 'phoneMode', v_phone, 'opensAt', f.opens_at, 'closesAt', v_closes,
    'open', v_reason IS NULL, 'reason', v_reason, 'full', v_full, 'waitlistAvailable', f.waitlist AND v_full,
    'confirmed', v_confirmed, 'waitlisted', v_waitlisted, 'pending', v_pending, 'method', v_method);
END $function$;

-- An event's registration, derived (ADR 0053): the method, its state and dates, and where to
-- register while it is open. The form's dates and status apply to every method but none; a form that
-- organizers accept by hand stays open when it is full.
CREATE FUNCTION private.event_registration(p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; f private.registration_forms%ROWTYPE; s jsonb; v_state text;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE event_id = e.id;
  IF FOUND THEN s := private.form_state(f); END IF;
  v_state := CASE
    WHEN e.registration_method = 'none' THEN 'none'
    WHEN e.event_date <= v_now OR f.id IS NULL OR f.status <> 'published' THEN 'closed'
    WHEN f.opens_at IS NOT NULL AND v_now < f.opens_at THEN 'not_open'
    WHEN f.closes_at IS NOT NULL AND v_now >= f.closes_at THEN 'closed'
    WHEN e.registration_method <> 'internal' THEN CASE WHEN e.status = 'full' THEN 'full' ELSE 'open' END
    WHEN NOT (s ->> 'full')::boolean OR f.acceptance = 'manual' THEN 'open'
    WHEN f.waitlist THEN 'waitlist'
    ELSE 'full' END;
  RETURN jsonb_build_object('method', e.registration_method, 'state', v_state,
    'opensAt', CASE WHEN v_state <> 'none' THEN f.opens_at END,
    'closesAt', CASE WHEN v_state <> 'none' THEN least(coalesce(f.closes_at, e.event_date), e.event_date) END,
    'url', CASE WHEN v_state = 'open' AND e.registration_method = 'external' THEN e.registration_url END,
    'email', CASE WHEN v_state = 'open' AND e.registration_method = 'email' THEN e.registration_email END);
END $$;

-- Registration through ESSQU, for readers that know nothing of methods: closed for the others.
CREATE OR REPLACE FUNCTION private.public_event_availability(p_event_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN r ->> 'method' <> 'internal' THEN 'closed'
    WHEN r ->> 'state' IN ('open', 'waitlist') THEN r ->> 'state'
    ELSE 'closed' END
  FROM (SELECT private.event_registration(p_event_id) AS r) x WHERE r IS NOT NULL;
$function$;

-- =============================================================================================
-- 3. Saving
-- =============================================================================================

-- The registration settings of a save, checked and merged with the event's current ones: {method,
-- url, email}, or a VALIDATION_ERROR with the field and reason. A missing key keeps its value. NULL
-- settings keep everything.
CREATE FUNCTION private.event_registration_spec(p_spec jsonb, p_method text, p_url text, p_email text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v_method text := p_method; v_url text := p_url; v_email text := p_email;
BEGIN
  IF p_spec IS NULL OR p_spec = 'null'::jsonb THEN
    RETURN jsonb_build_object('method', v_method, 'url', v_url, 'email', v_email);
  END IF;
  IF jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_each(p_spec) k
       WHERE k.key NOT IN ('method', 'url', 'email', 'opensAt', 'closesAt', 'acknowledged')
         OR (k.key <> 'acknowledged' AND jsonb_typeof(k.value) NOT IN ('string', 'null'))
         OR (k.key = 'acknowledged' AND jsonb_typeof(k.value) <> 'boolean')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registration', 'reason', 'invalid');
  END IF;
  IF p_spec ? 'method' THEN v_method := p_spec ->> 'method'; END IF;
  IF v_method IS NULL OR v_method NOT IN ('internal', 'external', 'email', 'none') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationMethod', 'reason', 'required');
  END IF;
  IF p_spec ? 'url' THEN v_url := nullif(btrim(coalesce(p_spec ->> 'url', '')), ''); END IF;
  IF p_spec ? 'email' THEN v_email := nullif(btrim(coalesce(p_spec ->> 'email', '')), ''); END IF;
  IF v_method = 'external' AND v_url IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationUrl', 'reason', 'required');
  END IF;
  IF v_method = 'email' AND v_email IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationEmail', 'reason', 'required');
  END IF;
  IF char_length(v_url) > 2000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationUrl', 'reason', 'too_long', 'max', 2000);
  END IF;
  -- The same expressions as the table's constraints.
  IF v_url !~* '^https?://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})(:[0-9]{1,5})?([/?#][]a-z0-9._~:/?#[@!$&''()*+,;=%-]*)?$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationUrl', 'reason', 'invalid');
  END IF;
  IF char_length(v_email) > 254
     OR v_email !~* '^[a-z0-9_%+''-]+(\.[a-z0-9_%+''-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationEmail', 'reason', 'invalid');
  END IF;
  RETURN jsonb_build_object('method', v_method, 'url', v_url, 'email', v_email);
END $$;

-- Creates (p_event NULL) or edits an event with its registration settings (ADR 0053).
-- p_registration: {method, url, email, opensAt, closesAt, acknowledged}; NULL or a missing key keeps
-- the current value. The method, link and address are part of editing the event; the dates belong to
-- the event's form and need forms.edit. Changing the method of an event with active registrations
-- needs `acknowledged`; the form and its registrations are never touched.
CREATE FUNCTION private.save_event(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_content jsonb, p_date timestamp with time zone, p_location text, p_capacity integer, p_cover text,
  p_phone boolean, p_ends_at timestamp with time zone, p_registration jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result jsonb; v_event public.events%ROWTYPE; f private.registration_forms%ROWTYPE; v_id uuid; r jsonb;
  v_cover_changed boolean; v_phone_changed boolean; v_notices integer := 0; v_kept_closed boolean := false;
  v_registration_changed boolean; v_method_changed boolean; v_counts jsonb := '{}'::jsonb;
  v_opens timestamptz; v_closes timestamptz; v_opens_changed boolean := false; v_closes_changed boolean := false;
  v_spec jsonb := coalesce(nullif(p_registration, 'null'::jsonb), '{}'::jsonb); v_now timestamptz := clock_timestamp();
BEGIN
  IF p_phone IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'phoneRequired', 'reason', 'required');
  END IF;
  IF p_cover IS NOT NULL AND p_cover !~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'cover', 'reason', 'invalid');
  END IF;
  IF p_event IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event
        AND private.lock_committee_permission(p_actor, 'events.edit', e.committee_id)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    -- Canonical lock order: event, form, then registrations.
    SELECT * INTO v_event FROM public.events WHERE id = p_event FOR UPDATE;
    SELECT * INTO f FROM private.registration_forms WHERE event_id = p_event FOR UPDATE;
  END IF;

  -- The registration settings are checked before anything is written.
  r := private.event_registration_spec(p_registration, coalesce(v_event.registration_method, 'internal'),
    v_event.registration_url, v_event.registration_email);
  IF r ? 'code' THEN RETURN r; END IF;
  v_method_changed := r ->> 'method' <> coalesce(v_event.registration_method, 'internal');
  v_registration_changed := v_method_changed OR (r ->> 'url') IS DISTINCT FROM v_event.registration_url
    OR (r ->> 'email') IS DISTINCT FROM v_event.registration_email;
  BEGIN
    v_opens := CASE WHEN v_spec ? 'opensAt' THEN nullif(v_spec ->> 'opensAt', '')::timestamptz ELSE f.opens_at END;
    v_closes := CASE WHEN v_spec ? 'closesAt' THEN nullif(v_spec ->> 'closesAt', '')::timestamptz ELSE f.closes_at END;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationOpensAt', 'reason', 'invalid');
  END;
  -- Compared by the minute, as the dashboard writes them.
  v_opens_changed := date_trunc('minute', v_opens) IS DISTINCT FROM date_trunc('minute', f.opens_at);
  v_closes_changed := date_trunc('minute', v_closes) IS DISTINCT FROM date_trunc('minute', f.closes_at);
  IF v_opens_changed OR v_closes_changed THEN
    IF NOT private.form_lock(p_actor, 'forms.edit', coalesce(v_event.committee_id, p_committee)) THEN
      RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'registrationOpensAt', 'reason', 'forms_edit');
    END IF;
    IF v_opens_changed AND (v_opens < timestamptz '1980-01-01 00:00:00+04' OR v_opens >= timestamptz '2101-01-01 00:00:00+04') THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationOpensAt', 'reason', 'out_of_range');
    END IF;
    IF v_closes_changed AND (v_closes < timestamptz '1980-01-01 00:00:00+04' OR v_closes >= timestamptz '2101-01-01 00:00:00+04') THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationClosesAt', 'reason', 'out_of_range');
    END IF;
    IF v_opens >= v_closes THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrationClosesAt', 'reason', 'before_open');
    END IF;
  END IF;
  -- People registered here: the organizer confirms before registration moves elsewhere (or back).
  -- A stale or archived event falls through to event_edit, which answers for it.
  IF v_method_changed AND p_event IS NOT NULL AND v_event.revision IS NOT DISTINCT FROM p_revision
     AND v_event.archived_at IS NULL THEN
    SELECT jsonb_build_object('registrations', count(*),
        'confirmed', count(*) FILTER (WHERE status = 'confirmed'),
        'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
        'pending', count(*) FILTER (WHERE status = 'pending')) INTO v_counts
    FROM public.registrations WHERE event_id = p_event AND status IN ('pending', 'confirmed', 'waitlisted');
    IF (v_counts ->> 'registrations')::integer > 0 AND NOT coalesce((v_spec ->> 'acknowledged')::boolean, false) THEN
      RETURN jsonb_build_object('code', 'METHOD_CHANGE_UNCONFIRMED', 'field', 'registrationMethod',
        'from', v_event.registration_method, 'to', r ->> 'method') || v_counts;
    END IF;
  END IF;

  IF p_event IS NULL THEN
    v_result := private.event_create(p_actor, p_committee, p_content, p_date, p_location, p_capacity, p_ends_at);
    IF v_result->>'code' <> 'SUCCESS' THEN RETURN v_result; END IF;
    v_id := (v_result->>'eventId')::uuid;
    UPDATE public.events SET cover_image_key = p_cover, phone_required = p_phone,
      registration_method = r ->> 'method', registration_url = r ->> 'url', registration_email = r ->> 'email'
    WHERE id = v_id;
    SELECT * INTO f FROM private.registration_forms WHERE event_id = v_id FOR UPDATE;
    v_cover_changed := p_cover IS NOT NULL;
    v_phone_changed := p_phone;
  ELSE
    v_result := private.event_edit(p_actor, p_event, p_revision, p_content, p_date, p_location, p_capacity, p_ends_at);
    IF v_result->>'code' <> 'SUCCESS' THEN RETURN v_result; END IF;
    v_notices := coalesce((v_result->>'notices')::integer, 0);
    v_kept_closed := coalesce((v_result ->> 'registrationKeptClosed')::boolean, false);
    v_id := p_event;
    v_cover_changed := v_event.cover_image_key IS DISTINCT FROM p_cover;
    v_phone_changed := v_event.phone_required IS DISTINCT FROM p_phone;
    IF v_cover_changed OR v_phone_changed OR v_registration_changed THEN
      UPDATE public.events SET cover_image_key = p_cover, phone_required = p_phone,
        registration_method = r ->> 'method', registration_url = r ->> 'url', registration_email = r ->> 'email',
        revision = CASE WHEN revision = v_event.revision THEN revision + 1 ELSE revision END,
        flagged_by = CASE WHEN review_required THEN p_actor ELSE flagged_by END,
        approved_by = CASE WHEN review_required THEN NULL ELSE approved_by END,
        approved_at = CASE WHEN review_required THEN NULL ELSE approved_at END,
        approved_revision = CASE WHEN review_required THEN NULL ELSE approved_revision END
      WHERE id = v_id;
    END IF;
  END IF;

  IF v_opens_changed OR v_closes_changed THEN
    -- Registration that event_edit just kept closed (ADR 0051) stays closed unless this save sets a
    -- closing date or an opening date still ahead.
    IF v_kept_closed AND NOT v_closes_changed AND (v_opens IS NULL OR v_opens <= v_now) THEN
      UPDATE private.registration_forms SET opens_at = CASE WHEN v_opens < closes_at THEN v_opens END,
        revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp() WHERE event_id = v_id;
    ELSE
      UPDATE private.registration_forms SET opens_at = v_opens, closes_at = v_closes,
        revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp() WHERE event_id = v_id;
      v_kept_closed := false;
    END IF;
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    SELECT fo.committee_id, fo.event_id, 'authenticated', p_actor, 'form.saved', jsonb_build_object(
      'formId', fo.id, 'revision', fo.revision, 'via', 'event',
      'before', jsonb_build_object('opensAt', f.opens_at, 'closesAt', f.closes_at),
      'after', jsonb_build_object('opensAt', fo.opens_at, 'closesAt', fo.closes_at))
    FROM private.registration_forms fo WHERE fo.event_id = v_id;
  END IF;
  IF v_cover_changed OR v_phone_changed THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    SELECT committee_id, id, 'authenticated', p_actor, 'event.updated',
      jsonb_build_object('coverChanged', v_cover_changed, 'phoneRequiredChanged', v_phone_changed,
        'phoneRequired', p_phone)
    FROM public.events WHERE id = v_id;
  END IF;
  IF v_registration_changed THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    SELECT committee_id, id, 'authenticated', p_actor, 'event.registration_changed', jsonb_build_object(
      'before', CASE WHEN p_event IS NOT NULL THEN jsonb_build_object('method', v_event.registration_method,
        'url', v_event.registration_url, 'email', v_event.registration_email) END,
      'after', r, 'registrationsKept', coalesce((v_counts ->> 'registrations')::integer, 0))
    FROM public.events WHERE id = v_id;
  END IF;
  RETURN (SELECT jsonb_build_object('code', 'SUCCESS', 'eventId', id, 'revision', revision, 'notices', v_notices,
      'registrationKeptClosed', v_kept_closed AND registration_method <> 'none',
      'registrationMethodChanged', v_method_changed)
    FROM public.events WHERE id = v_id);
END $$;

-- The 0062 routine, kept for its callers: the registration settings stay as they are.
CREATE OR REPLACE FUNCTION private.save_event(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_content jsonb, p_date timestamp with time zone, p_location text, p_capacity integer, p_cover text,
  p_phone boolean, p_ends_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.save_event(p_actor, p_event, p_committee, p_revision, p_content, p_date, p_location, p_capacity,
    p_cover, p_phone, p_ends_at, NULL::jsonb);
END $function$;

-- =============================================================================================
-- 4. Registering and readers
-- =============================================================================================

-- As 0062, but a registration that has not opened yet keeps its own opening date when the event moves.
CREATE OR REPLACE FUNCTION private.event_edit(p_actor uuid, p_event_id uuid, p_expected_revision integer, p_content jsonb, p_event_date timestamp with time zone, p_location text, p_capacity integer, p_ends_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      -- One that organizers scheduled to open later has not been open yet: it opens on that date.
      IF v_event.status IN ('published', 'full') AND v_event.event_date <= v_now AND p_event_date > v_now
         AND NOT EXISTS (SELECT 1 FROM private.registration_forms WHERE event_id = p_event_id AND opens_at >= v_now) THEN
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
END $function$;

-- As 0057, with the check for an event that registers elsewhere.
CREATE OR REPLACE FUNCTION private.form_register_core(p_form uuid, p_actor uuid, p_ip inet, p_spec jsonb, p_legacy boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f private.registration_forms%ROWTYPE; v_event uuid; v_state jsonb; v_profile jsonb; v_structure jsonb;
  v_name text; v_email text; v_phone text; v_intent text; v_checked jsonb; v_status public.registration_status;
  v_id uuid; v_recent integer; v_existing text; v_linked uuid;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('name', 'email', 'phone', 'intent', 'participation', 'answers', 'team')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_intent := coalesce(p_spec ->> 'intent', 'register');
  IF v_intent NOT IN ('register', 'join_waitlist') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  -- Rate limits first; the canonical lock order is limiter, event, form, registrations.
  IF p_actor IS NULL THEN
    IF p_ip IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_ip::text));
    PERFORM private.purge_rate_limit_attempts();
    SELECT count(*) INTO v_recent FROM public.registration_attempts
      WHERE ip_address = p_ip AND created_at > clock_timestamp() - interval '10 minutes';
    INSERT INTO public.registration_attempts (ip_address) VALUES (p_ip);
    IF v_recent >= private.guest_registration_limit() THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  ELSE
    v_profile := private.get_member_profile(p_actor);
    IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('member-registration:' || p_actor::text, 0));
    PERFORM private.purge_rate_limit_attempts();
    SELECT count(*) INTO v_recent FROM private.member_registration_attempts
      WHERE member_id = p_actor AND created_at > clock_timestamp() - interval '10 minutes';
    INSERT INTO private.member_registration_attempts (member_id) VALUES (p_actor);
    IF v_recent >= private.member_registration_limit() THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  END IF;
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'FORM_NOT_FOUND'); END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  v_state := private.form_state(f);
  IF f.status IN ('draft', 'archived') OR v_state ->> 'reason' = 'event_unavailable' THEN
    RETURN jsonb_build_object('code', 'FORM_NOT_FOUND');
  END IF;
  -- ADR 0053: an event that registers elsewhere, or not at all, takes no registrations here.
  IF v_state ->> 'method' <> 'internal' THEN RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED'); END IF;
  SELECT structure INTO v_structure FROM private.registration_form_versions
    WHERE form_id = f.id AND version = f.published_version;
  IF p_legacy AND (f.acceptance = 'manual' OR f.participation = 'team' OR (f.audience = 'members' AND p_actor IS NULL)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_structure -> 'items') i
         WHERE coalesce((i ->> 'required')::boolean, false))) THEN
    RETURN jsonb_build_object('code', 'FORM_REQUIRED', 'formId', f.id);
  END IF;
  IF f.audience = 'members' AND p_actor IS NULL THEN RETURN jsonb_build_object('code', 'MEMBERS_ONLY'); END IF;
  -- Who is registering.
  IF p_actor IS NULL THEN
    v_name := btrim(coalesce(p_spec ->> 'name', ''));
    v_email := lower(btrim(coalesce(p_spec ->> 'email', '')));
    v_phone := nullif(btrim(coalesce(p_spec ->> 'phone', '')), '');
    IF char_length(v_name) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
        jsonb_build_array(jsonb_build_object('question', 'name', 'code', 'invalid')));
    END IF;
    IF char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR v_email ~ '[[:cntrl:]]' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
        jsonb_build_array(jsonb_build_object('question', 'email', 'code', 'invalid')));
    END IF;
  ELSE
    v_name := v_profile ->> 'name';
    v_email := lower(v_profile ->> 'email');
    v_phone := v_profile ->> 'phone';
    -- A registration made with this member's email before signing in becomes theirs.
    IF NOT EXISTS (SELECT 1 FROM public.registrations WHERE form_id = f.id AND member_id = p_actor
        AND status IN ('pending', 'confirmed', 'waitlisted')) THEN
      UPDATE public.registrations SET member_id = p_actor
      WHERE id = (SELECT id FROM public.registrations WHERE form_id = f.id AND member_id IS NULL
          AND attendee_email = v_email AND status IN ('pending', 'confirmed', 'waitlisted') LIMIT 1)
      RETURNING id INTO v_linked;
      IF v_linked IS NOT NULL THEN
        INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
        VALUES (f.committee_id, f.event_id, v_linked, 'authenticated', p_actor, 'registration.member_linked',
          jsonb_build_object('via', 'confirmed_email', 'formId', f.id));
      END IF;
    END IF;
  END IF;
  SELECT status::text INTO v_existing FROM public.registrations WHERE form_id = f.id
    AND (attendee_email = v_email OR (p_actor IS NOT NULL AND member_id = p_actor))
    AND status IN ('pending', 'confirmed', 'waitlisted') LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('code', CASE v_existing WHEN 'confirmed' THEN 'ALREADY_REGISTERED'
      WHEN 'waitlisted' THEN 'ALREADY_WAITLISTED' ELSE 'ALREADY_PENDING' END);
  END IF;
  IF EXISTS (SELECT 1 FROM private.registration_team_members m JOIN public.registrations r ON r.id = m.registration_id
      WHERE r.form_id = f.id AND r.status IN ('pending', 'confirmed', 'waitlisted') AND m.email = v_email) THEN
    RETURN jsonb_build_object('code', 'ALREADY_IN_TEAM');
  END IF;
  IF f.status = 'closed' OR v_state ->> 'reason' = 'ended' THEN RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED'); END IF;
  IF v_state ->> 'reason' = 'not_open' THEN RETURN jsonb_build_object('code', 'NOT_OPEN', 'opensAt', f.opens_at); END IF;
  IF v_state ->> 'phoneMode' = 'hidden' THEN
    v_phone := NULL;
  ELSIF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
      jsonb_build_array(jsonb_build_object('question', 'phone', 'code', 'invalid')));
  ELSIF v_phone IS NULL AND v_state ->> 'phoneMode' = 'required' THEN
    RETURN jsonb_build_object('code', 'PHONE_REQUIRED');
  END IF;
  v_checked := private.form_check_submission(f, v_structure, p_spec, v_email, NULL);
  IF jsonb_array_length(v_checked -> 'problems') > 0 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems', v_checked -> 'problems');
  END IF;
  -- The seat: organizers decide under manual acceptance; otherwise first come, first served.
  IF f.acceptance = 'manual' THEN
    v_status := 'pending';
  ELSIF (v_state ->> 'full')::boolean THEN
    IF NOT f.waitlist OR v_intent = 'register' THEN
      RETURN jsonb_build_object('code', 'FULL', 'waitlist', f.waitlist);
    END IF;
    v_status := 'waitlisted';
  ELSE
    IF v_intent = 'join_waitlist' THEN RETURN jsonb_build_object('code', 'REGISTRATION_AVAILABLE'); END IF;
    v_status := 'confirmed';
  END IF;
  INSERT INTO public.registrations (id, event_id, form_id, form_version, member_id, attendee_name, attendee_email,
      attendee_phone, status)
  VALUES (gen_random_uuid(), f.event_id, f.id, f.published_version, p_actor, v_name, v_email, v_phone, v_status)
  RETURNING id INTO v_id;
  PERFORM private.form_store_submission(v_id, v_checked);
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, v_id, CASE WHEN p_actor IS NULL THEN 'anonymous' ELSE 'authenticated' END, p_actor,
    CASE v_status WHEN 'confirmed' THEN 'registration.created' WHEN 'waitlisted' THEN 'registration.waitlisted'
      ELSE 'registration.submitted' END,
    jsonb_build_object('status', v_status, 'formId', f.id, 'version', f.published_version,
      'participation', v_checked ->> 'participation'));
  RETURN jsonb_build_object('code', CASE v_status WHEN 'confirmed' THEN 'SUCCESS' WHEN 'waitlisted' THEN 'WAITLISTED'
    ELSE 'PENDING' END, 'registrationId', v_id, 'status', v_status);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('code', 'ALREADY_REGISTERED');
END $function$;

-- The form the website shows for an event: none when the event registers elsewhere; custom when the
-- form asks more than a name and email, or has text or member options of its own.
CREATE OR REPLACE FUNCTION private.event_form_summary(p_event uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT fo.* INTO f FROM private.registration_forms fo JOIN public.events e ON e.id = fo.event_id
  WHERE fo.event_id = p_event AND e.archived_at IS NULL AND e.status IN ('published', 'full')
    AND e.registration_method = 'internal';
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'formId', f.id, 'custom', f.status <> 'published'
    OR f.acceptance <> 'automatic' OR f.participation <> 'individual' OR f.audience <> 'anyone' OR NOT f.waitlist
    OR f.opens_at IS NOT NULL OR f.closes_at IS NOT NULL
    -- The form's own text and member options are part of the form (ADR 0053).
    OR btrim(f.title_en || f.title_ar || f.description_en || f.description_ar || f.confirmation_en
      || f.confirmation_ar) <> '' OR f.allow_edit OR f.allow_withdraw
    OR jsonb_array_length((SELECT v.structure -> 'items' FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version)) > 0);
END $function$;

-- The website's event options gain the registration (a new return type, so it is created again).
DROP FUNCTION private.public_event_options(uuid[]);
CREATE FUNCTION private.public_event_options(p_ids uuid[])
 RETURNS TABLE(id uuid, cover_image_key text, phone_required boolean, title_en text, title_ar text, description_en text, description_ar text, ends_at timestamp with time zone, registration jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT e.id, e.cover_image_key, e.phone_required, t ->> 'titleEn', t ->> 'titleAr', t ->> 'descriptionEn',
    t ->> 'descriptionAr', e.ends_at, private.event_registration(e.id)
  FROM public.events e CROSS JOIN LATERAL private.event_text(e) t
  WHERE e.id = ANY(p_ids) AND cardinality(p_ids) <= 50
    AND e.archived_at IS NULL AND e.status IN ('published','full');
$function$;

-- The dashboard's event options gain the registration settings (ADR 0053).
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
          'reason', s -> 'reason', 'closesAt', s -> 'closesAt',
          -- ADR 0053: the method and its settings, the form's own dates and status, the public state,
          -- and how many active registrations a change of method keeps.
          'method', e.registration_method, 'url', e.registration_url, 'email', e.registration_email,
          'state', x ->> 'state', 'formStatus', f.status, 'formOpensAt', f.opens_at, 'formClosesAt', f.closes_at,
          'confirmed', s -> 'confirmed', 'waitlisted', s -> 'waitlisted', 'pending', s -> 'pending')
        FROM private.form_state(f) s, private.event_registration(e.id) x) END)
  FROM public.events e LEFT JOIN private.registration_forms f ON f.event_id = e.id
  WHERE e.id = p_event AND private.can_access_committee(p_actor, e.committee_id);
$function$;

-- The dashboard's event list gains the method (a new return type, so it is created again).
DROP FUNCTION private.list_admin_events(uuid, uuid, text, timestamptz, uuid, integer);
CREATE FUNCTION private.list_admin_events(p_actor uuid, p_committee_id uuid DEFAULT NULL::uuid, p_status text DEFAULT 'all'::text, p_cursor_event_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 21)
 RETURNS TABLE(id uuid, title text, description text, event_date timestamp with time zone, location text, committee_id uuid, committee_name text, status event_status, capacity integer, revision integer, archived_at timestamp with time zone, review_required boolean, flagged_by uuid, approved_by uuid, confirmed_count integer, waitlisted_count integer, registration_method text)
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
      e.approved_by,
      e.registration_method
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
    e.id, e.title, e.description, e.event_date, e.location, e.committee_id, e.committee_name, e.status, e.capacity,
    e.revision, e.archived_at, e.review_required, e.flagged_by, e.approved_by,
    (SELECT count(*)::integer FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'confirmed'),
    (SELECT count(*)::integer FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted'),
    e.registration_method
  FROM scoped_events e
  ORDER BY e.event_date ASC, e.id ASC;
$function$;

-- =============================================================================================
-- 5. Questions for teammates
-- =============================================================================================

-- As 0057, with the optional key teammate on questions.
CREATE OR REPLACE FUNCTION private.form_structure_valid(p jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
DECLARE v_item jsonb; v_type text; v_id text; v_ids text[] := '{}'; v_refs jsonb := '{}'::jsonb;
  v_option jsonb; v_options text[]; v_val jsonb; v_cond jsonb; v_ref jsonb; v_op text; v_value jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' OR jsonb_typeof(p -> 'items') <> 'array'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k <> 'items')
     OR jsonb_array_length(p -> 'items') > 150 OR octet_length(p::text) > 300000 THEN
    RETURN false;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p -> 'items') LOOP
    IF jsonb_typeof(v_item) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) k
         WHERE k NOT IN ('id', 'type', 'label', 'help', 'required', 'options', 'validation', 'condition', 'teammate')) THEN
      RETURN false;
    END IF;
    v_id := v_item ->> 'id';
    v_type := v_item ->> 'type';
    IF jsonb_typeof(v_item -> 'id') IS DISTINCT FROM 'string' OR v_id !~ '^q_[a-z0-9]{8,24}$' OR v_id = ANY (v_ids)
       OR jsonb_typeof(v_item -> 'type') IS DISTINCT FROM 'string'
       OR v_type NOT IN ('short_text', 'long_text', 'email', 'phone', 'number', 'date', 'dropdown', 'single_choice',
         'multiple_choice', 'yes_no', 'consent', 'file', 'section', 'description', 'page_break')
       OR NOT private.form_text_ok(v_item -> 'label', 300, false)
       OR NOT private.form_text_ok(v_item -> 'help', 2000, true) THEN
      RETURN false;
    END IF;
    IF v_item ? 'required' AND (jsonb_typeof(v_item -> 'required') <> 'boolean'
         OR v_type IN ('section', 'description', 'page_break')) THEN
      RETURN false;
    END IF;
    -- ADR 0053: whether team leaders collect this question from their teammates.
    IF v_item ? 'teammate' AND (jsonb_typeof(v_item -> 'teammate') <> 'boolean'
         OR v_type IN ('section', 'description', 'page_break')) THEN
      RETURN false;
    END IF;
    IF v_type = 'page_break' AND (v_item ? 'label' OR v_item ? 'help' OR v_item ? 'condition') THEN RETURN false; END IF;
    -- Options of choice questions.
    v_options := '{}';
    IF v_type IN ('dropdown', 'single_choice', 'multiple_choice') THEN
      IF jsonb_typeof(v_item -> 'options') IS DISTINCT FROM 'array' OR jsonb_array_length(v_item -> 'options') > 50 THEN
        RETURN false;
      END IF;
      FOR v_option IN SELECT value FROM jsonb_array_elements(v_item -> 'options') LOOP
        IF jsonb_typeof(v_option) <> 'object'
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_option) k WHERE k NOT IN ('id', 'label'))
           OR jsonb_typeof(v_option -> 'id') IS DISTINCT FROM 'string'
           OR (v_option ->> 'id') !~ '^o_[a-z0-9]{4,24}$' OR (v_option ->> 'id') = ANY (v_options)
           OR NOT private.form_text_ok(v_option -> 'label', 200, false) THEN
          RETURN false;
        END IF;
        v_options := v_options || (v_option ->> 'id');
      END LOOP;
    ELSIF v_item ? 'options' THEN
      RETURN false;
    END IF;
    -- Validation, by type.
    v_val := v_item -> 'validation';
    IF v_val IS NOT NULL THEN
      IF jsonb_typeof(v_val) <> 'object' THEN RETURN false; END IF;
      CASE v_type
        WHEN 'short_text', 'long_text' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k <> 'maxLength')
             OR (v_val ? 'maxLength' AND (jsonb_typeof(v_val -> 'maxLength') <> 'number'
               OR (v_val ->> 'maxLength')::numeric <> trunc((v_val ->> 'maxLength')::numeric)
               OR (v_val ->> 'maxLength')::numeric NOT BETWEEN 1 AND CASE v_type WHEN 'short_text' THEN 500 ELSE 5000 END)) THEN
            RETURN false;
          END IF;
        WHEN 'number' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('min', 'max', 'integer'))
             OR (v_val ? 'min' AND jsonb_typeof(v_val -> 'min') <> 'number')
             OR (v_val ? 'max' AND jsonb_typeof(v_val -> 'max') <> 'number')
             OR (v_val ? 'integer' AND jsonb_typeof(v_val -> 'integer') <> 'boolean')
             OR (v_val ? 'min' AND v_val ? 'max' AND (v_val ->> 'min')::numeric > (v_val ->> 'max')::numeric)
             OR abs(coalesce((v_val ->> 'min')::numeric, 0)) > 1e12 OR abs(coalesce((v_val ->> 'max')::numeric, 0)) > 1e12 THEN
            RETURN false;
          END IF;
        WHEN 'date' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('min', 'max'))
             OR (v_val ? 'min' AND (jsonb_typeof(v_val -> 'min') <> 'string' OR (v_val ->> 'min') !~ '^\d{4}-\d{2}-\d{2}$'
               OR to_char((v_val ->> 'min')::date, 'YYYY-MM-DD') <> v_val ->> 'min'))
             OR (v_val ? 'max' AND (jsonb_typeof(v_val -> 'max') <> 'string' OR (v_val ->> 'max') !~ '^\d{4}-\d{2}-\d{2}$'
               OR to_char((v_val ->> 'max')::date, 'YYYY-MM-DD') <> v_val ->> 'max'))
             OR (v_val ? 'min' AND v_val ? 'max' AND (v_val ->> 'min')::date > (v_val ->> 'max')::date) THEN
            RETURN false;
          END IF;
        WHEN 'multiple_choice' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('minSelected', 'maxSelected'))
             OR (v_val ? 'minSelected' AND (jsonb_typeof(v_val -> 'minSelected') <> 'number'
               OR (v_val ->> 'minSelected')::numeric <> trunc((v_val ->> 'minSelected')::numeric)
               OR (v_val ->> 'minSelected')::numeric NOT BETWEEN 0 AND 50))
             OR (v_val ? 'maxSelected' AND (jsonb_typeof(v_val -> 'maxSelected') <> 'number'
               OR (v_val ->> 'maxSelected')::numeric <> trunc((v_val ->> 'maxSelected')::numeric)
               OR (v_val ->> 'maxSelected')::numeric NOT BETWEEN 1 AND 50))
             OR (v_val ? 'minSelected' AND v_val ? 'maxSelected'
               AND (v_val ->> 'minSelected')::numeric > (v_val ->> 'maxSelected')::numeric) THEN
            RETURN false;
          END IF;
        WHEN 'file' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k <> 'types')
             OR (v_val ? 'types' AND (jsonb_typeof(v_val -> 'types') <> 'array' OR jsonb_array_length(v_val -> 'types') = 0
               OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_val -> 'types') t
                 WHERE jsonb_typeof(t) <> 'string' OR t #>> '{}' NOT IN ('pdf', 'image'))
               OR (SELECT count(DISTINCT t #>> '{}') FROM jsonb_array_elements(v_val -> 'types') t)
                 <> jsonb_array_length(v_val -> 'types'))) THEN
            RETURN false;
          END IF;
        ELSE
          RETURN false;
      END CASE;
    END IF;
    -- One condition, on an earlier question (never itself or a later one, so logic cannot loop).
    v_cond := v_item -> 'condition';
    IF v_cond IS NOT NULL THEN
      IF jsonb_typeof(v_cond) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_cond) k WHERE k NOT IN ('question', 'op', 'value'))
         OR jsonb_typeof(v_cond -> 'question') IS DISTINCT FROM 'string' OR NOT v_cond ? 'value' THEN
        RETURN false;
      END IF;
      v_op := v_cond ->> 'op';
      v_value := v_cond -> 'value';
      IF v_cond ->> 'question' = '$participation' THEN
        IF v_op IS DISTINCT FROM 'equals' OR v_value NOT IN ('"individual"'::jsonb, '"team"'::jsonb) THEN RETURN false; END IF;
      ELSE
        v_ref := v_refs -> (v_cond ->> 'question');
        IF v_ref IS NULL THEN RETURN false; END IF;
        IF v_ref ->> 'type' = 'yes_no' THEN
          IF v_op IS DISTINCT FROM 'equals' OR jsonb_typeof(v_value) <> 'boolean' THEN RETURN false; END IF;
        ELSIF v_ref ->> 'type' = 'multiple_choice' THEN
          IF v_op IS DISTINCT FROM 'includes' OR jsonb_typeof(v_value) <> 'string'
             OR NOT (v_ref -> 'options') ? (v_value #>> '{}') THEN RETURN false; END IF;
        ELSE
          IF v_op IS NULL OR v_op NOT IN ('equals', 'not_equals') OR jsonb_typeof(v_value) <> 'string'
             OR NOT (v_ref -> 'options') ? (v_value #>> '{}') THEN RETURN false; END IF;
        END IF;
      END IF;
    END IF;
    IF v_type IN ('dropdown', 'single_choice', 'multiple_choice') THEN
      v_refs := v_refs || jsonb_build_object(v_id, jsonb_build_object('type', v_type, 'options', to_jsonb(v_options)));
    ELSIF v_type = 'yes_no' THEN
      v_refs := v_refs || jsonb_build_object(v_id, jsonb_build_object('type', 'yes_no'));
    END IF;
    v_ids := v_ids || v_id;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END $function$;

-- =============================================================================================
-- 6. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND (p.proname IN ('event_registration', 'event_registration_spec', 'public_event_options', 'list_admin_events')
        OR (p.proname = 'save_event' AND p.pronargs = 12)) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.save_event(uuid, uuid, uuid, integer, jsonb, timestamptz, text, integer, text,
    boolean, timestamptz, jsonb) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.public_event_options(uuid[]) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.list_admin_events(uuid, uuid, text, timestamptz, uuid, integer) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; v_column text; v jsonb; BEGIN
  IF private.core_schema_version() <> 64 THEN RAISE EXCEPTION '0064 self-check failed: version'; END IF;
  FOREACH v_fn IN ARRAY ARRAY[
      'private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz,jsonb)',
      'private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean,timestamptz)',
      'private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer,timestamptz)',
      'private.public_event_options(uuid[])', 'private.admin_event_options(uuid,uuid)',
      'private.event_form_summary(uuid)',
      'private.list_admin_events(uuid,uuid,text,timestamptz,uuid,integer)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0064 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['private.event_registration(uuid)',
      'private.event_registration_spec(jsonb,text,text,text)',
      'private.form_register_core(uuid,uuid,inet,jsonb,boolean)'] LOOP
    IF has_function_privilege('app_runtime', v_fn, 'EXECUTE') OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0064 self-check failed: internal routine %', v_fn;
    END IF;
  END LOOP;
  -- The settings reach the public only through Core, and only while registration is open.
  FOREACH v_column IN ARRAY ARRAY['registration_method', 'registration_url', 'registration_email'] LOOP
    IF has_column_privilege('anon', 'public.events', v_column, 'SELECT')
       OR has_column_privilege('anon', 'public.events', v_column, 'UPDATE') THEN
      RAISE EXCEPTION '0064 self-check failed: anon can use %', v_column;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.events WHERE registration_method <> 'internal'
       OR registration_url IS NOT NULL OR registration_email IS NOT NULL) THEN
    RAISE EXCEPTION '0064 self-check failed: an existing event changed';
  END IF;
  v := private.event_registration_spec('{"method": "external", "url": "https://forms.gle/AbC123"}', 'internal', NULL, NULL);
  IF v ->> 'url' IS DISTINCT FROM 'https://forms.gle/AbC123' OR v ? 'code'
     OR private.event_registration_spec('{"method": "external", "url": "javascript:alert(1)"}', 'internal', NULL, NULL) ->> 'reason' IS DISTINCT FROM 'invalid'
     OR private.event_registration_spec('{"method": "external", "url": "https://user:pw@example.com/"}', 'internal', NULL, NULL) ->> 'reason' IS DISTINCT FROM 'invalid'
     OR private.event_registration_spec('{"method": "external"}', 'internal', NULL, NULL) ->> 'reason' IS DISTINCT FROM 'required'
     OR private.event_registration_spec('{"method": "email", "email": "a@example.com?bcc=b@example.com"}', 'internal', NULL, NULL) ->> 'reason' IS DISTINCT FROM 'invalid' THEN
    RAISE EXCEPTION '0064 self-check failed: registration settings';
  END IF;
  IF NOT private.form_structure_valid('{"items": [{"id": "q_aaaaaaaa", "type": "short_text", "teammate": true}]}'::jsonb)
     OR private.form_structure_valid('{"items": [{"id": "q_aaaaaaaa", "type": "section", "teammate": true}]}'::jsonb) THEN
    RAISE EXCEPTION '0064 self-check failed: teammate questions';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
       AND conname = 'uc02_audit_action_check' AND pg_get_constraintdef(oid) LIKE '%event.registration_changed%') THEN
    RAISE EXCEPTION '0064 self-check failed: audit action';
  END IF;
END $$;
