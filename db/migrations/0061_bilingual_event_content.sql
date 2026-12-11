-- 0061: bilingual event titles and descriptions (owner request 2026-12-11, ADR 0050). Requires 0060.
--
-- 1. public.events gains title_en, title_ar, description_en and description_ar. title and
--    description stay as the display text (English when there is English, otherwise Arabic),
--    enforced by constraints, so every routine that is not language-aware is unchanged.
-- 2. Existing titles and descriptions move to the language they are written in; no text changes.
-- 3. event_create, event_edit and save_event take the four texts as one content object;
--    create_event, edit_event and save_event_details stay as single-language wrappers.
-- 4. Language-aware readers: the public event options, the dashboard's event options, event forms'
--    titles and contexts, the member's events, and the event name in emails (English and Arabic).

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 61 $$;

-- =============================================================================================
-- 1. Columns, existing text, constraints
-- =============================================================================================

ALTER TABLE public.events
  ADD COLUMN title_en text,
  ADD COLUMN title_ar text,
  ADD COLUMN description_en text,
  ADD COLUMN description_ar text;

-- Each existing title and description goes to the language it is written in: Arabic when it has
-- more Arabic letters than Latin ones, otherwise English. title and description keep their text.
UPDATE public.events e SET
  title_en = CASE WHEN x.title_arabic THEN NULL ELSE e.title END,
  title_ar = CASE WHEN x.title_arabic THEN e.title END,
  description_en = CASE WHEN e.description IS NULL OR x.description_arabic THEN NULL ELSE e.description END,
  description_ar = CASE WHEN e.description IS NOT NULL AND x.description_arabic THEN e.description END
FROM (
  SELECT id,
    char_length(regexp_replace(title, '[^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]', '', 'g'))
      > char_length(regexp_replace(title, '[^A-Za-z]', '', 'g')) AS title_arabic,
    char_length(regexp_replace(coalesce(description, ''), '[^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]', '', 'g'))
      > char_length(regexp_replace(coalesce(description, ''), '[^A-Za-z]', '', 'g')) AS description_arabic
  FROM public.events
) x
WHERE x.id = e.id;

ALTER TABLE public.events
  ADD CONSTRAINT events_title_en_bounds CHECK (title_en IS NULL
    OR (title_en = btrim(title_en) AND char_length(title_en) BETWEEN 1 AND 200)),
  ADD CONSTRAINT events_title_ar_bounds CHECK (title_ar IS NULL
    OR (title_ar = btrim(title_ar) AND char_length(title_ar) BETWEEN 1 AND 200)),
  ADD CONSTRAINT events_description_en_bounds CHECK (description_en IS NULL
    OR (char_length(btrim(description_en)) >= 1 AND char_length(description_en) <= 10000)),
  ADD CONSTRAINT events_description_ar_bounds CHECK (description_ar IS NULL
    OR (char_length(btrim(description_ar)) >= 1 AND char_length(description_ar) <= 10000)),
  -- title and description are the display text, never a copy that can drift: English when there is
  -- English, otherwise Arabic. A row without language columns (older fixtures) reads as English.
  ADD CONSTRAINT events_title_languages CHECK ((title_en IS NULL AND title_ar IS NULL)
    OR title = coalesce(title_en, title_ar)),
  ADD CONSTRAINT events_description_languages CHECK ((title_en IS NULL AND title_ar IS NULL)
    OR description IS NOT DISTINCT FROM coalesce(description_en, description_ar));

-- The four texts are public like title and description: anon reads them on published events only
-- (the existing row policy), as it reads title and description.
GRANT SELECT (title_en, title_ar, description_en, description_ar) ON public.events TO anon;

COMMENT ON COLUMN public.events.title_en IS 'English title (ADR 0050); NULL when the event has none.';
COMMENT ON COLUMN public.events.title_ar IS 'Arabic title (ADR 0050); NULL when the event has none.';
COMMENT ON COLUMN public.events.description_en IS 'English description (ADR 0050); NULL when none.';
COMMENT ON COLUMN public.events.description_ar IS 'Arabic description (ADR 0050); NULL when none.';
COMMENT ON COLUMN public.events.title IS
  'Display title: title_en, otherwise title_ar (ADR 0050, constraint events_title_languages).';
COMMENT ON COLUMN public.events.description IS
  'Display description: description_en, otherwise description_ar (ADR 0050).';

-- =============================================================================================
-- 2. Content helpers
-- =============================================================================================

-- The event's texts per language, NULL where a language has none. A row without language columns
-- reads as English.
CREATE FUNCTION private.event_text(e public.events) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN e.title_en IS NULL AND e.title_ar IS NULL
    THEN jsonb_build_object('titleEn', e.title, 'titleAr', NULL, 'descriptionEn', e.description, 'descriptionAr', NULL)
    ELSE jsonb_build_object('titleEn', e.title_en, 'titleAr', e.title_ar,
      'descriptionEn', e.description_en, 'descriptionAr', e.description_ar) END
$$;

-- The title as registration forms carry theirs: { en, ar }, an empty string where a language has none
-- (form_title, form_context and form_duplicate rely on strings, as for a form's own titles).
CREATE FUNCTION private.event_titles(e public.events) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('en', coalesce(t ->> 'titleEn', ''), 'ar', coalesce(t ->> 'titleAr', ''))
  FROM private.event_text(e) t
$$;

-- An email's event name per language, NULL where there is none: the event's titles, or a form's own.
CREATE FUNCTION private.form_activity_names(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL
    THEN (SELECT jsonb_build_object('en', t ->> 'titleEn', 'ar', t ->> 'titleAr')
      FROM public.events e CROSS JOIN LATERAL private.event_text(e) t WHERE e.id = f.event_id)
    ELSE jsonb_build_object('en', nullif(btrim(f.title_en), ''), 'ar', nullif(btrim(f.title_ar), '')) END
$$;

-- The dashboard's content object, trimmed with blanks as NULL; or the refusal when it is malformed.
CREATE FUNCTION private.event_content(p_content jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_content IS NULL OR jsonb_typeof(p_content) <> 'object'
      OR EXISTS (SELECT 1 FROM jsonb_each(p_content) x
        WHERE x.key NOT IN ('titleEn', 'titleAr', 'descriptionEn', 'descriptionAr')
          OR jsonb_typeof(x.value) NOT IN ('string', 'null'))
      THEN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'content', 'reason', 'malformed')
    ELSE jsonb_build_object(
      'titleEn', nullif(btrim(p_content ->> 'titleEn'), ''),
      'titleAr', nullif(btrim(p_content ->> 'titleAr'), ''),
      'descriptionEn', nullif(btrim(p_content ->> 'descriptionEn'), ''),
      'descriptionAr', nullif(btrim(p_content ->> 'descriptionAr'), '')) END
$$;

-- The first problem with the texts themselves, or NULL. At least one title; each within its limit.
-- (A published event's description, the date, location and capacity: event_details_problem.)
CREATE FUNCTION private.event_content_problem(c jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN c ->> 'titleEn' IS NULL AND c ->> 'titleAr' IS NULL
      THEN jsonb_build_object('field', 'title', 'reason', 'one_required')
    WHEN char_length(c ->> 'titleEn') > 200 THEN jsonb_build_object('field', 'titleEn', 'reason', 'too_long', 'max', 200)
    WHEN char_length(c ->> 'titleAr') > 200 THEN jsonb_build_object('field', 'titleAr', 'reason', 'too_long', 'max', 200)
    WHEN char_length(c ->> 'descriptionEn') > 10000
      THEN jsonb_build_object('field', 'descriptionEn', 'reason', 'too_long', 'max', 10000)
    WHEN char_length(c ->> 'descriptionAr') > 10000
      THEN jsonb_build_object('field', 'descriptionAr', 'reason', 'too_long', 'max', 10000)
  END
$$;

-- What a single-language caller (create_event, edit_event, save_event_details) means: its title and
-- description are the English text, except that a value equal to the current display text leaves
-- the event's languages as they are (an Arabic-only title read back and saved stays Arabic).
CREATE FUNCTION private.event_legacy_content(p_event uuid, p_title text, p_description text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN e.id IS NULL
    THEN jsonb_build_object('titleEn', p_title, 'descriptionEn', p_description)
    ELSE jsonb_build_object(
      'titleEn', CASE WHEN btrim(p_title) IS NOT DISTINCT FROM e.title THEN t ->> 'titleEn' ELSE p_title END,
      'titleAr', t ->> 'titleAr',
      'descriptionEn', CASE WHEN nullif(btrim(p_description), '') IS NOT DISTINCT FROM e.description
        THEN t ->> 'descriptionEn' ELSE p_description END,
      'descriptionAr', t ->> 'descriptionAr') END
  FROM (SELECT 1) one
  LEFT JOIN public.events e ON e.id = p_event
  LEFT JOIN LATERAL private.event_text(e) t ON e.id IS NOT NULL
$$;

-- =============================================================================================
-- 3. Saving: one content object with both languages
-- =============================================================================================

CREATE FUNCTION private.event_create(p_actor uuid, p_committee_id uuid, p_content jsonb,
  p_event_date timestamp with time zone, p_location text, p_capacity integer) RETURNS jsonb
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
  -- Any date in the window (ADR 0049); at least one title (ADR 0050).
  v_problem := coalesce(private.event_content_problem(c),
    private.event_details_problem(v_title, v_description, p_event_date, p_location, p_capacity, false));
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem;
  END IF;

  INSERT INTO public.events (
    id, title, title_en, title_ar, description, description_en, description_ar, event_date, location,
    committee_id, capacity, status
  ) VALUES (
    gen_random_uuid(), v_title, c ->> 'titleEn', c ->> 'titleAr', v_description, c ->> 'descriptionEn',
    c ->> 'descriptionAr', p_event_date, NULLIF(btrim(p_location), ''), p_committee_id, p_capacity, 'draft'
  ) RETURNING id INTO v_event_id;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (p_committee_id, v_event_id, 'authenticated', p_actor, 'event.created', jsonb_build_object(
    'after', jsonb_build_object(
      'title', v_title, 'description', v_description, 'eventDate', p_event_date,
      'location', NULLIF(btrim(p_location), ''), 'capacity', p_capacity, 'status', 'draft', 'revision', 1) || c,
    'past', p_event_date <= clock_timestamp()));

  RETURN jsonb_build_object('code', 'SUCCESS', 'eventId', v_event_id, 'revision', 1);
END $$;

CREATE FUNCTION private.event_edit(p_actor uuid, p_event_id uuid, p_expected_revision integer, p_content jsonb,
  p_event_date timestamp with time zone, p_location text, p_capacity integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
  c jsonb;
  v_title text;
  v_description text;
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
  c := private.event_content(p_content);
  IF c ? 'code' THEN RETURN c; END IF;
  v_title := coalesce(c ->> 'titleEn', c ->> 'titleAr');
  v_description := coalesce(c ->> 'descriptionEn', c ->> 'descriptionAr');
  v_problem := coalesce(private.event_content_problem(c),
    private.event_details_problem(v_title, v_description, p_event_date, p_location, p_capacity,
      v_event.status <> 'draft'));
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
  v_changed := v_title IS DISTINCT FROM v_event.title
    OR v_description IS DISTINCT FROM v_event.description
    OR c IS DISTINCT FROM private.event_text(v_event)
    OR v_moved
    OR NULLIF(btrim(p_location), '') IS DISTINCT FROM v_event.location
    OR p_capacity IS DISTINCT FROM v_event.capacity;
  IF NOT v_changed THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision, 'notices', 0);
  END IF;

  UPDATE public.events SET
    title = v_title, title_en = c ->> 'titleEn', title_ar = c ->> 'titleAr',
    description = v_description, description_en = c ->> 'descriptionEn', description_ar = c ->> 'descriptionAr',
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
      'revision', v_event.revision) || private.event_text(v_event),
    'after', jsonb_build_object('title', v_title, 'description', v_description,
      'eventDate', p_event_date, 'location', NULLIF(btrim(p_location), ''), 'capacity', p_capacity,
      'revision', v_event.revision + 1) || c));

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
END $$;

-- The single-language routines, kept for their callers: their text is the English version.
CREATE OR REPLACE FUNCTION private.create_event(p_actor uuid, p_committee_id uuid, p_title text,
  p_description text, p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.event_create(p_actor, p_committee_id, private.event_legacy_content(NULL, p_title, p_description),
    p_event_date, p_location, p_capacity);
END $function$;

CREATE OR REPLACE FUNCTION private.edit_event(p_actor uuid, p_event_id uuid, p_expected_revision integer,
  p_title text, p_description text, p_event_date timestamp with time zone, p_location text, p_capacity integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.event_edit(p_actor, p_event_id, p_expected_revision,
    private.event_legacy_content(p_event_id, p_title, p_description), p_event_date, p_location, p_capacity);
END $function$;

-- The dashboard's save: details, cover and phone requirement in one transaction (0055's
-- save_event_details, with both languages).
CREATE FUNCTION private.save_event(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_content jsonb, p_date timestamp with time zone, p_location text, p_capacity integer, p_cover text,
  p_phone boolean) RETURNS jsonb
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
    v_result := private.event_create(p_actor, p_committee, p_content, p_date, p_location, p_capacity);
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
    v_result := private.event_edit(p_actor, p_event, p_revision, p_content, p_date, p_location, p_capacity);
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
END $$;

CREATE OR REPLACE FUNCTION private.save_event_details(p_actor uuid, p_event uuid, p_committee uuid,
  p_revision integer, p_title text, p_description text, p_date timestamp with time zone, p_location text,
  p_capacity integer, p_cover text, p_phone boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN private.save_event(p_actor, p_event, p_committee, p_revision,
    private.event_legacy_content(p_event, p_title, p_description), p_date, p_location, p_capacity, p_cover, p_phone);
END $function$;

-- =============================================================================================
-- 4. Readers in both languages
-- =============================================================================================

-- The website's event options gain the four texts (a new return type, so it is created again).
DROP FUNCTION private.public_event_options(uuid[]);
CREATE FUNCTION private.public_event_options(p_ids uuid[])
  RETURNS TABLE(id uuid, cover_image_key text, phone_required boolean, title_en text, title_ar text,
    description_en text, description_ar text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.id, e.cover_image_key, e.phone_required, t ->> 'titleEn', t ->> 'titleAr', t ->> 'descriptionEn',
    t ->> 'descriptionAr'
  FROM public.events e CROSS JOIN LATERAL private.event_text(e) t
  WHERE e.id = ANY(p_ids) AND cardinality(p_ids) <= 50
    AND e.archived_at IS NULL AND e.status IN ('published','full');
$$;

-- Event names in emails (English and Arabic), event forms' titles and contexts, the member's events and
-- the dashboard's event options: their 0058/0059 definitions with the language-aware parts.

CREATE OR REPLACE FUNCTION private.email_claim_deliveries(p_limit integer, p_lease_seconds integer, p_campaign uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c record; d record; v_out jsonb := '[]'::jsonb; v_skip text; v_context jsonb; v_activity jsonb; v_names jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  -- Scheduled form emails and reminder rules that came due are queued first (ADR 0042, 0047).
  PERFORM private.event_comm_materialize();
  FOR c IN SELECT id, queued_by, committee_id, event_id, event_kind, form_id FROM private.email_campaigns
      WHERE status IN ('queued', 'sending') AND (p_campaign IS NULL OR id = p_campaign) FOR UPDATE SKIP LOCKED LOOP
    -- A form email's sender needs events.comms_send over the form's committee (the Society's
    -- forms: Society-wide); a campaign's, email.send in its scope.
    IF c.queued_by IS NULL OR NOT (CASE WHEN c.event_kind IS NULL
        THEN private.email_can(c.queued_by, 'email.send', c.committee_id)
        ELSE private.form_can(c.queued_by, 'events.comms_send', c.committee_id) END) THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'sender_not_authorized',
        lease_until = NULL, updated_at = clock_timestamp()
        WHERE campaign_id = c.id AND status IN ('pending', 'sending');
      UPDATE private.email_campaigns SET status = 'halted', halted_at = clock_timestamp(),
        halt_reason = 'SENDER_NOT_AUTHORIZED' WHERE id = c.id;
      INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
      VALUES (c.committee_id, c.event_id, 'migration', NULL, 'email.campaign_halted', jsonb_build_object(
        'campaignId', c.id, 'reason', 'SENDER_NOT_AUTHORIZED', 'queuedBy', c.queued_by, 'formId', c.form_id));
    END IF;
  END LOOP;
  FOR d IN SELECT dl.id, dl.campaign_id, dl.member_id, dl.email, dl.name, dl.attempts, dl.round, cp.audience,
        cp.language, cp.subject_en, cp.subject_ar, cp.body_en, cp.body_ar, cp.committee_id, cp.template_version_id,
        cp.custom_text_en, cp.custom_text_ar, cp.context, cp.event_id, cp.event_kind, cp.form_id,
        rg.status::text AS registration_status, fo AS form_row, cm.name AS committee_name,
        cm.name_ar AS committee_name_ar
      FROM private.email_deliveries dl JOIN private.email_campaigns cp ON cp.id = dl.campaign_id
        LEFT JOIN public.registrations rg ON rg.id = dl.registration_id
        LEFT JOIN private.registration_forms fo ON fo.id = cp.form_id
        LEFT JOIN public.committees cm ON cm.id = cp.committee_id
      WHERE cp.status IN ('queued', 'sending') AND (p_campaign IS NULL OR cp.id = p_campaign)
        AND ((dl.status = 'pending' AND dl.next_attempt_at <= clock_timestamp())
          OR (dl.status = 'sending' AND dl.lease_until < clock_timestamp()))
      ORDER BY dl.next_attempt_at, dl.id LIMIT p_limit
      FOR UPDATE OF dl SKIP LOCKED LOOP
    IF d.event_kind IS NOT NULL THEN
      -- Service messages about a form the person registered for: no announcement preference, but
      -- the registration must still be in a state this email is about, and suppressions apply.
      v_skip := CASE
        WHEN d.registration_status IS NULL
          OR d.registration_status <> ALL (private.form_comm_statuses(d.event_kind, d.audience ->> 'group'))
          THEN 'registration_ended'
        WHEN (d.form_row).id IS NULL OR NOT private.form_comm_available(d.form_row) THEN 'not_eligible'
        WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    ELSE
      v_skip := CASE
        WHEN NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = d.member_id
            AND m.status::text = ANY (coalesce(nullif(private.email_text_list(d.audience, 'statuses'), '{}'), ARRAY['member'])))
          THEN 'not_eligible'
        WHEN d.committee_id IS NOT NULL AND NOT private.email_in_committees(d.member_id, ARRAY[d.committee_id])
          THEN 'not_eligible'
        WHEN EXISTS (SELECT 1 FROM private.email_preferences p WHERE p.member_id = d.member_id AND NOT p.announcements)
          THEN 'unsubscribed'
        WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    END IF;
    IF v_skip IS NOT NULL THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = v_skip, lease_until = NULL,
        updated_at = clock_timestamp() WHERE id = d.id;
      CONTINUE;
    END IF;
    UPDATE private.email_deliveries SET status = 'sending', attempts = attempts + 1,
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
      WHERE id = d.id;
    UPDATE private.email_campaigns SET status = 'sending' WHERE id = d.campaign_id AND status = 'queued';
    v_context := coalesce(d.context, '{}'::jsonb);
    IF d.event_kind IS NOT NULL THEN
      v_activity := private.form_activity(d.form_row);
      v_names := private.form_activity_names(d.form_row);
      v_context := v_context || jsonb_build_object('eventId', d.event_id, 'formId', d.form_id,
        'eventName', v_activity ->> 'title', 'eventNameEn', v_names ->> 'en', 'eventNameAr', v_names ->> 'ar',
        'eventDate', v_activity -> 'startsAt',
        'eventLocation', v_activity ->> 'location',
        'committeeName', coalesce(d.committee_name, 'Engineering Society'),
        'committeeNameAr', coalesce(d.committee_name_ar, 'الجماعة الهندسية'),
        'registrationStatus', d.registration_status);
    END IF;
    v_out := v_out || jsonb_build_object('id', d.id, 'campaignId', d.campaign_id, 'email', d.email, 'name', d.name,
      'attempt', d.attempts + 1, 'round', d.round, 'eventKind', d.event_kind, 'language', d.language,
      'subjectEn', d.subject_en, 'subjectAr', d.subject_ar, 'bodyEn', d.body_en, 'bodyAr', d.body_ar,
      'templateVersionId', d.template_version_id, 'customTextEn', d.custom_text_en,
      'customTextAr', d.custom_text_ar, 'context', v_context);
  END LOOP;
  PERFORM private.email_finish_campaigns(p_campaign);
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v_out);
END $function$;

CREATE OR REPLACE FUNCTION private.email_queue_campaign_base(p_actor uuid, p_campaign uuid, p_revision integer, p_expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE c private.email_campaigns%ROWTYPE; v_count integer; v_refused text; v_missing text[]; v_context jsonb := '{}';
  v_team uuid; v_event uuid;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_permission(p_actor, 'email.send', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.send', c.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'ALREADY_QUEUED'); END IF;
  IF c.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF (c.language IN ('en', 'both') AND (c.subject_en IS NULL OR c.template_version_id IS NULL AND c.body_en IS NULL))
     OR (c.language IN ('ar', 'both') AND (c.subject_ar IS NULL OR c.template_version_id IS NULL AND c.body_ar IS NULL)) THEN
    RETURN jsonb_build_object('code', 'CONTENT_INCOMPLETE'); END IF;
  IF NOT private.email_audience_valid(c.audience) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'audience'); END IF;
  v_refused := private.email_audience_allowed(p_actor, c.audience, c.committee_id);
  IF v_refused IS NOT NULL THEN RETURN jsonb_build_object('code', v_refused); END IF;
  -- Every field the template uses must have a value for every recipient.
  SELECT coalesce(array_agg(f ORDER BY f), '{}') INTO v_missing FROM unnest(private.email_campaign_used_fields(c)) f
    WHERE f <> ALL (private.email_campaign_fields(c));
  IF cardinality(v_missing) > 0 THEN RETURN jsonb_build_object('code', 'FIELDS_UNAVAILABLE', 'fields', to_jsonb(v_missing)); END IF;
  SELECT count(*) INTO v_count FROM private.email_scope_members(c.audience, c.committee_id);
  IF v_count = 0 THEN RETURN jsonb_build_object('code', 'EMPTY_AUDIENCE'); END IF;
  IF p_expected IS DISTINCT FROM v_count THEN RETURN jsonb_build_object('code', 'AUDIENCE_CHANGED', 'count', v_count); END IF;
  -- What the fields resolve to, fixed now.
  IF c.committee_id IS NOT NULL THEN
    v_context := v_context || jsonb_build_object('committeeName', (SELECT name FROM public.committees WHERE id = c.committee_id),
      'committeeNameAr', (SELECT name_ar FROM public.committees WHERE id = c.committee_id));
  END IF;
  IF cardinality(private.email_uuid_list(c.audience, 'teams')) = 1 THEN
    v_team := (private.email_uuid_list(c.audience, 'teams'))[1];
    v_context := v_context || (SELECT jsonb_build_object('teamName', name_en, 'teamNameAr', name_ar)
      FROM private.committee_teams WHERE id = v_team);
  END IF;
  IF cardinality(private.email_uuid_list(c.audience, 'events')) = 1 THEN
    v_event := (private.email_uuid_list(c.audience, 'events'))[1];
    v_context := v_context || coalesce((SELECT jsonb_build_object('eventId', e.id, 'eventName', e.title, 'eventNameEn', t ->> 'titleEn',
        'eventNameAr', t ->> 'titleAr', 'eventDate', e.event_date)
      FROM public.events e CROSS JOIN LATERAL private.event_text(e) t WHERE e.id = v_event), '{}');
  END IF;
  INSERT INTO private.email_deliveries (campaign_id, member_id, email, name)
    SELECT c.id, a.member_id, a.email, a.name FROM private.email_scope_members(c.audience, c.committee_id) a
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE private.email_campaigns SET status = 'queued', queued_by = p_actor, queued_at = clock_timestamp(),
    recipient_count = v_count, context = v_context, revision = revision + 1 WHERE id = c.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, 'authenticated', p_actor, 'email.campaign_queued', jsonb_build_object(
    'campaignId', c.id, 'recipients', v_count, 'language', c.language, 'audience', c.audience,
    'templateVersionId', c.template_version_id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'recipients', v_count);
END $function$;

CREATE OR REPLACE FUNCTION private.form_comm_preview(p_actor uuid, p_form uuid, p_spec jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f private.registration_forms%ROWTYPE; v_problem text; v_previous jsonb; v_selected uuid[]; v_key text;
  v_resend boolean; v_kind text; v_pending boolean; v_activity jsonb;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, false);
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_kind := p_spec ->> 'kind';
  IF v_kind <> ALL (private.form_comm_kinds(f)) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'kind'); END IF;
  v_previous := private.form_comm_previous(f);
  v_activity := private.form_activity(f);
  v_selected := private.event_comm_selected(p_spec);
  v_resend := coalesce((p_spec ->> 'resend')::boolean, false);
  v_pending := coalesce((p_spec ->> 'pendingChange')::boolean, false);
  v_key := CASE WHEN NOT v_pending THEN private.event_comm_dedupe_key(v_kind, (v_activity ->> 'startsAt')::timestamptz,
    v_activity ->> 'location') END;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'content', private.event_comm_content(p_spec, f.committee_id, CASE WHEN v_pending
      THEN v_previous || '{"previousEventDate": "", "locationChanged": true}'::jsonb ELSE v_previous END),
    'previous', v_previous,
    'event', jsonb_build_object('id', f.event_id, 'formId', f.id, 'title', v_activity ->> 'title',
      'titleEn', private.form_activity_names(f) ->> 'en', 'titleAr', private.form_activity_names(f) ->> 'ar',
      'eventDate', v_activity -> 'startsAt', 'location', v_activity ->> 'location',
      'committee', (SELECT name FROM public.committees WHERE id = f.committee_id),
      'committeeAr', (SELECT name_ar FROM public.committees WHERE id = f.committee_id)),
    'total', (SELECT count(*) FROM private.form_comm_recipients(f.id, p_spec ->> 'recipients', v_selected)),
    'recipients', coalesce((SELECT jsonb_agg(jsonb_build_object('registrationId', r.registration_id, 'name', r.name,
        'email', r.email, 'status', r.status,
        'alreadySent', private.form_comm_already_sent(f.id, v_kind, v_key, r.email, NULL)) ORDER BY lower(r.name), r.email)
      FROM private.form_comm_recipients(f.id, p_spec ->> 'recipients', v_selected) r), '[]'::jsonb),
    'resend', v_resend);
END $function$;

CREATE OR REPLACE FUNCTION private.form_context(f private.registration_forms)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE
    WHEN f.event_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'event', 'eventId', e.id,
        'title', private.event_titles(e), 'date', e.event_date, 'location', e.location,
        'eventStatus', e.status, 'archived', e.archived_at IS NOT NULL)
      FROM public.events e WHERE e.id = f.event_id)
    WHEN f.project_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'project', 'projectId', p.id,
        'title', coalesce(p.published_content -> 'title', p.content -> 'title', '{}'::jsonb))
      FROM private.projects p WHERE p.id = f.project_id)
    ELSE jsonb_build_object('kind', 'standalone') END;
$function$;

CREATE OR REPLACE FUNCTION private.form_title(f private.registration_forms)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE WHEN btrim(f.title_en) <> '' OR btrim(f.title_ar) <> '' OR f.event_id IS NULL
    THEN jsonb_build_object('en', f.title_en, 'ar', f.title_ar)
    ELSE (SELECT private.event_titles(e) FROM public.events e WHERE e.id = f.event_id) END;
$function$;

CREATE OR REPLACE FUNCTION private.list_own_registrations(p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_profile jsonb; v_email text; v_event uuid; v_rows jsonb;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT lower(email) INTO v_email FROM private.access_auth_users WHERE id = p_actor;
  FOR v_event IN SELECT DISTINCT event_id FROM public.registrations
      WHERE member_id IS NULL AND attendee_email = v_email AND status IN ('confirmed', 'waitlisted') LOOP
    PERFORM private.link_member_registration(p_actor, v_event);
  END LOOP;
  SELECT coalesce(jsonb_agg(x ORDER BY x."eventDate" DESC, x."eventId"), '[]'::jsonb) INTO v_rows FROM (
    SELECT e.id AS "eventId", e.title, private.event_text(e) ->> 'titleEn' AS "titleEn",
      private.event_text(e) ->> 'titleAr' AS "titleAr", e.event_date AS "eventDate", e.location, r.status,
      r.attended, r.checked_in_at AS "checkedInAt", r.checkin_method AS method, r.registered_at AS "registeredAt"
    FROM public.registrations r JOIN public.events e ON e.id = r.event_id
    WHERE r.member_id = p_actor AND r.status IN ('confirmed', 'waitlisted')
      AND e.archived_at IS NULL AND e.status IN ('published', 'full')
    ORDER BY e.event_date DESC LIMIT 100
  ) x;
  RETURN jsonb_build_object('code', 'SUCCESS', 'registrations', v_rows);
END $function$;

CREATE OR REPLACE FUNCTION private.admin_event_options(p_actor uuid, p_event uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('coverImageKey', e.cover_image_key, 'phoneRequired', e.phone_required)
    || private.event_text(e)
  FROM public.events e WHERE e.id = p_event AND private.can_access_committee(p_actor, e.committee_id);
$function$;

-- =============================================================================================
-- 5. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname IN ('event_text', 'event_titles', 'form_activity_names', 'event_content', 'event_content_problem',
        'event_legacy_content', 'event_create', 'event_edit', 'save_event', 'public_event_options') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.event_create(uuid, uuid, jsonb, timestamptz, text, integer) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.event_edit(uuid, uuid, integer, jsonb, timestamptz, text, integer) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.save_event(uuid, uuid, uuid, integer, jsonb, timestamptz, text, integer, text, boolean)
    TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.public_event_options(uuid[]) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 61 THEN RAISE EXCEPTION '0061 self-check failed: version'; END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.event_create(uuid,uuid,jsonb,timestamptz,text,integer)',
      'private.event_edit(uuid,uuid,integer,jsonb,timestamptz,text,integer)',
      'private.save_event(uuid,uuid,uuid,integer,jsonb,timestamptz,text,integer,text,boolean)',
      'private.public_event_options(uuid[])',
      'private.create_event(uuid,uuid,text,text,timestamptz,text,integer)',
      'private.edit_event(uuid,uuid,integer,text,text,timestamptz,text,integer)',
      'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0061 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['private.event_text(public.events)', 'private.event_content(jsonb)',
      'private.event_legacy_content(uuid,text,text)', 'private.form_activity_names(private.registration_forms)'] LOOP
    IF has_function_privilege('app_runtime', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0061 self-check failed: internal routine %', v_fn;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('anon', 'public.events', 'title_ar', 'SELECT')
     OR has_column_privilege('anon', 'public.events', 'capacity', 'SELECT') THEN
    RAISE EXCEPTION '0061 self-check failed: anon columns';
  END IF;
  -- Every event has its display text in a language column, and nothing was lost.
  IF EXISTS (SELECT 1 FROM public.events WHERE title_en IS NULL AND title_ar IS NULL)
     OR EXISTS (SELECT 1 FROM public.events WHERE title IS DISTINCT FROM coalesce(title_en, title_ar)
       OR description IS DISTINCT FROM coalesce(description_en, description_ar)) THEN
    RAISE EXCEPTION '0061 self-check failed: existing text';
  END IF;
END $$;
