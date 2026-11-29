-- 0044: Rescheduling events with registrations, and configurable Email Centre permissions (owner
-- request 2026-11-29, ADR 0035). Requires 0043.
--
-- 1. An event's date may move while it has registrations (ADR 0035 supersedes UC-02 decision D05 on
--    rescheduling). Registrations, attendance and every participant record are kept. Each confirmed
--    or waitlisted registration gets one notice of the new date, sent through the Email Centre's
--    transport by Core; a later move before it is sent replaces it, and moving back to the date the
--    participant already knows sends nothing. A scheduled (not yet started) check-in session moves
--    with the event. Every move is audited as event.rescheduled. Started events stay locked.
-- 2. The Email Centre's single email.send becomes four permissions: email.view, email.compose and
--    email.send (scopable: society-wide, or for the holder's committee) and email.manage (the
--    template library, society-wide). A campaign belongs to the Society or to a committee; a
--    committee campaign reaches only that committee's members (roster and current leaders). Every
--    existing holder of email.send keeps everything it allowed.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 44 $$;

-- =============================================================================================
-- 1. Rescheduling
-- =============================================================================================

-- One notice of a new date per registration. At most one waits per registration and event.
CREATE TABLE private.event_change_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  -- The move that queued it (its event.rescheduled audit row carries the same changeId).
  change_id uuid NOT NULL,
  registration_id uuid NOT NULL REFERENCES public.registrations (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  previous_date timestamptz NOT NULL,
  new_date timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'superseded', 'skipped')),
  skip_reason text CHECK (skip_reason IS NULL OR skip_reason IN ('suppressed', 'not_registered', 'event_closed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 50),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 300),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_date <> new_date),
  CHECK ((status = 'sending') = (lease_until IS NOT NULL)),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE UNIQUE INDEX event_change_notices_waiting ON private.event_change_notices (event_id, registration_id)
  WHERE status = 'pending';
CREATE INDEX event_change_notices_due ON private.event_change_notices (next_attempt_at)
  WHERE status IN ('pending', 'sending');
CREATE INDEX event_change_notices_event ON private.event_change_notices (event_id, status);
CREATE INDEX event_change_notices_change ON private.event_change_notices (change_id);
ALTER TABLE private.event_change_notices OWNER TO uc02_routine_owner;
ALTER TABLE private.event_change_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.event_change_notices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.event_change_notices FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance;
CREATE POLICY routine_owner ON private.event_change_notices TO uc02_routine_owner USING (true) WITH CHECK (true);

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action IN (''event.rescheduled''))';
END $$;

-- Queues the notices of a move: replaces waiting ones (the participant never got them, so the date
-- they know is the replaced notice's previous date), and skips anyone whose known date is the new one.
CREATE FUNCTION private.event_queue_change_notices(p_event uuid, p_change uuid, p_from timestamptz, p_to timestamptz,
  p_actor uuid)
RETURNS integer LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_count integer; v_known jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(registration_id::text, previous_date), '{}'::jsonb) INTO v_known
    FROM private.event_change_notices WHERE event_id = p_event AND status = 'pending';
  UPDATE private.event_change_notices SET status = 'superseded', updated_at = clock_timestamp()
    WHERE event_id = p_event AND status = 'pending';
  INSERT INTO private.event_change_notices (event_id, change_id, registration_id, email, name, previous_date, new_date,
    created_by)
  SELECT p_event, p_change, k.registration_id, k.email, k.name, k.known_date, p_to, p_actor FROM (
    SELECT r.id AS registration_id,
      lower(btrim(coalesce(m.email, r.attendee_email))) AS email,
      btrim(coalesce(m.full_name, r.attendee_name)) AS name,
      coalesce((v_known ->> r.id::text)::timestamptz, p_from) AS known_date
    FROM public.registrations r LEFT JOIN public.members m ON m.id = r.member_id
    WHERE r.event_id = p_event AND r.status IN ('confirmed', 'waitlisted')) k
  WHERE k.known_date <> p_to AND k.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    AND char_length(k.name) > 0;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

-- edit_event without the registrations lock on the date (same signature). A started event still
-- keeps its date and capacity; a new date must be in the future.
CREATE OR REPLACE FUNCTION private.edit_event(p_actor uuid, p_event_id uuid, p_expected_revision integer, p_title text,
  p_description text, p_event_date timestamptz, p_location text, p_capacity integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_confirmed_count integer;
  v_changed boolean;
  v_moved boolean;
  v_registrations integer := 0;
  v_notices integer := 0;
  v_session_moved boolean := false;
  v_change uuid;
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
  IF v_event.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF p_title IS NULL OR char_length(btrim(p_title)) NOT BETWEEN 1 AND 200
     OR p_description IS NOT NULL AND char_length(p_description) > 10000
     OR p_location IS NOT NULL AND char_length(p_location) > 500
     OR p_event_date IS NULL OR p_capacity IS NOT NULL AND p_capacity < 1
     OR v_event.status <> 'draft' AND (p_description IS NULL OR char_length(btrim(p_description)) = 0) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;

  IF v_event.event_date <= clock_timestamp() THEN
    IF p_event_date IS DISTINCT FROM v_event.event_date OR p_capacity IS DISTINCT FROM v_event.capacity THEN
      RETURN jsonb_build_object('code', 'INVALID_TRANSITION');
    END IF;
  ELSIF p_event_date <= clock_timestamp() THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;

  SELECT count(*) INTO v_confirmed_count
  FROM public.registrations WHERE event_id = p_event_id AND status = 'confirmed';
  IF p_capacity IS NOT NULL AND p_capacity < v_confirmed_count THEN
    RETURN jsonb_build_object('code', 'CAPACITY_BELOW_COUNT');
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
      'notices', v_notices, 'checkinSessionMoved', v_session_moved));
  END IF;

  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', v_event.revision + 1, 'notices', v_notices,
    'rescheduled', v_moved);
END $$;

-- save_event_details (same signature) passes the notice count through.
CREATE OR REPLACE FUNCTION private.save_event_details(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_title text, p_description text, p_date timestamptz, p_location text, p_capacity integer, p_cover text, p_phone boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result jsonb; v_event public.events%ROWTYPE; v_id uuid;
  v_cover_changed boolean; v_phone_changed boolean; v_notices integer := 0;
BEGIN
  IF p_phone IS NULL OR (p_cover IS NOT NULL AND p_cover !~ '^event-covers/[0-9a-f-]{36}\.(jpg|png)$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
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
END $$;

-- Claims due notices for one bounded batch (Core's worker, after its own authorization). A notice
-- whose registration ended, whose event was archived or moved again, or whose address is suppressed
-- is not sent. A claim is a lease; the notice id is the provider's idempotency key.
CREATE FUNCTION private.event_change_notice_claim(p_limit integer, p_lease_seconds integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n record; v_out jsonb := '[]'::jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  FOR n IN SELECT x.id, x.email, x.name, x.previous_date, x.new_date, x.attempts, x.event_id, e.title, e.location,
        e.event_date, e.archived_at, r.status AS registration_status
      FROM private.event_change_notices x
      JOIN public.events e ON e.id = x.event_id
      JOIN public.registrations r ON r.id = x.registration_id
      WHERE (x.status = 'pending' AND x.next_attempt_at <= clock_timestamp())
         OR (x.status = 'sending' AND x.lease_until < clock_timestamp())
      ORDER BY x.next_attempt_at, x.id LIMIT p_limit
      FOR UPDATE OF x SKIP LOCKED LOOP
    IF n.event_date IS DISTINCT FROM n.new_date THEN
      UPDATE private.event_change_notices SET status = 'superseded', lease_until = NULL, updated_at = clock_timestamp()
        WHERE id = n.id;
      CONTINUE;
    END IF;
    IF n.archived_at IS NOT NULL OR n.registration_status NOT IN ('confirmed', 'waitlisted')
       OR EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = n.email) THEN
      UPDATE private.event_change_notices SET status = 'skipped', lease_until = NULL, updated_at = clock_timestamp(),
        skip_reason = CASE WHEN n.archived_at IS NOT NULL THEN 'event_closed'
          WHEN n.registration_status NOT IN ('confirmed', 'waitlisted') THEN 'not_registered' ELSE 'suppressed' END
        WHERE id = n.id;
      CONTINUE;
    END IF;
    UPDATE private.event_change_notices SET status = 'sending', attempts = attempts + 1,
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
      WHERE id = n.id;
    v_out := v_out || jsonb_build_object('id', n.id, 'eventId', n.event_id, 'email', n.email, 'name', n.name,
      'title', n.title, 'location', n.location, 'previousDate', n.previous_date, 'newDate', n.new_date,
      'attempt', n.attempts + 1);
  END LOOP;
  RETURN jsonb_build_object('code', 'SUCCESS', 'notices', v_out);
END $$;

-- The outcome of one send attempt, from the lease holder: 'sent', 'retry' (back-off, five attempts)
-- or 'failed'. A late answer for a notice no longer leased is ignored.
CREATE FUNCTION private.event_change_notice_complete(p_notice uuid, p_outcome text, p_error text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n private.event_change_notices%ROWTYPE; v_error text := left(nullif(btrim(coalesce(p_error, '')), ''), 300);
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'retry', 'failed') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO n FROM private.event_change_notices WHERE id = p_notice FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF n.status <> 'sending' THEN RETURN jsonb_build_object('code', 'NOT_LEASED', 'status', n.status); END IF;
  IF p_outcome = 'sent' THEN
    UPDATE private.event_change_notices SET status = 'sent', sent_at = clock_timestamp(), lease_until = NULL,
      last_error = NULL, updated_at = clock_timestamp() WHERE id = n.id;
  ELSIF p_outcome = 'retry' AND n.attempts < 5 THEN
    UPDATE private.event_change_notices SET status = 'pending', lease_until = NULL, last_error = v_error,
      next_attempt_at = clock_timestamp() + make_interval(mins => least(60, (2 ^ n.attempts)::integer)),
      updated_at = clock_timestamp() WHERE id = n.id;
  ELSE
    UPDATE private.event_change_notices SET status = 'failed', lease_until = NULL,
      last_error = coalesce(v_error, 'Gave up after five attempts.'), updated_at = clock_timestamp() WHERE id = n.id;
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- The latest move's notices for the dashboard (events.view for the event's committee).
CREATE FUNCTION private.event_change_notice_summary(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_committee uuid; v_change uuid; v_at timestamptz;
BEGIN
  SELECT committee_id INTO v_committee FROM public.events WHERE id = p_event;
  IF NOT FOUND OR NOT private.can_in_committee(p_actor, 'events.view', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT (changes ->> 'changeId')::uuid, occurred_at INTO v_change, v_at FROM private.uc02_audit
    WHERE event_id = p_event AND action = 'event.rescheduled' ORDER BY occurred_at DESC, id DESC LIMIT 1;
  RETURN jsonb_build_object('code', 'SUCCESS', 'movedAt', v_at,
    'counts', (SELECT jsonb_build_object('waiting', count(*) FILTER (WHERE status IN ('pending', 'sending')),
        'sent', count(*) FILTER (WHERE status = 'sent'), 'failed', count(*) FILTER (WHERE status = 'failed'),
        'skipped', count(*) FILTER (WHERE status IN ('skipped', 'superseded')))
      FROM private.event_change_notices WHERE event_id = p_event AND change_id = v_change),
    'reschedules', (SELECT count(*) FROM private.uc02_audit WHERE event_id = p_event AND action = 'event.rescheduled'));
END $$;

-- =============================================================================================
-- 2. Email Centre permissions
-- =============================================================================================

UPDATE private.permission_catalog SET label_en = 'Send email', scopable = true, sort_order = 92,
  description_en = 'Queue and stop the sending of emails: to any members society-wide, or to the committee''s own members.'
  WHERE key = 'email.send';
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('email.view', 'communications', 'View emails',
    'See Email Centre messages, their recipients and results, and the template library.', true, 90),
  ('email.compose', 'communications', 'Compose emails',
    'Create and edit drafts, preview their recipients and send a test to yourself.', true, 91),
  ('email.manage', 'communications', 'Manage email templates',
    'Create, edit and archive the shared email templates.', false, 93);

-- Every holder of email.send keeps what it allowed: viewing, composing and the templates.
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, p.key, a.scope FROM private.access_level_permissions a
  CROSS JOIN (VALUES ('email.view'), ('email.compose'), ('email.manage')) AS p(key)
  WHERE a.permission = 'email.send'
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, p.key, g.scope, g.granted_by FROM private.group_permissions g
  CROSS JOIN (VALUES ('email.view'), ('email.compose'), ('email.manage')) AS p(key)
  WHERE g.permission = 'email.send' AND (p.key <> 'email.manage' OR g.scope = 'all')
  ON CONFLICT DO NOTHING;

-- A campaign belongs to the Society (NULL) or to a committee.
ALTER TABLE private.email_campaigns ADD COLUMN committee_id uuid REFERENCES public.committees (id);
CREATE INDEX email_campaigns_committee_idx ON private.email_campaigns (committee_id, created_at DESC);

-- A permission for a campaign's scope: society-wide for Society campaigns, the committee's otherwise.
CREATE FUNCTION private.email_can(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_committee IS NULL THEN private.has_permission(p_actor, p_permission)
    ELSE private.can_in_committee(p_actor, p_permission, p_committee) END;
$$;
CREATE FUNCTION private.email_visible(p_actor uuid, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT private.email_can(p_actor, 'email.view', p_committee) OR private.email_can(p_actor, 'email.compose', p_committee)
    OR private.email_can(p_actor, 'email.send', p_committee);
$$;
CREATE FUNCTION private.email_any(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT private.has_any_permission(p_actor, 'email.view') OR private.has_any_permission(p_actor, 'email.compose')
    OR private.has_any_permission(p_actor, 'email.send') OR private.has_any_permission(p_actor, 'email.manage');
$$;

-- The committees where the actor holds any of the given Email Centre permissions (every live
-- committee for a society-wide holder).
CREATE FUNCTION private.email_committees(p_actor uuid, p_permissions text[]) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT c), '{}') FROM unnest(p_permissions) p,
    unnest(private.permission_committees(p_actor, p)) c;
$$;

-- A committee's members: its roster and its current leaders, at committee or team level.
CREATE FUNCTION private.email_in_committees(p_member uuid, p_committees uuid[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM private.committee_members cm WHERE cm.member_id = p_member AND cm.committee_id = ANY (p_committees))
    OR EXISTS (SELECT 1 FROM private.leadership_appointments la LEFT JOIN private.committee_teams t ON t.id = la.team_id
      WHERE la.member_id = p_member AND la.ended_at IS NULL AND coalesce(la.committee_id, t.committee_id) = ANY (p_committees));
$$;

-- A campaign's recipients: the audience, and for a committee campaign only that committee's members.
CREATE FUNCTION private.email_scope_members(p_audience jsonb, p_committee uuid)
RETURNS TABLE (member_id uuid, email text, name text)
LANGUAGE sql STABLE AS $$
  SELECT a.member_id, a.email, a.name FROM private.email_audience_members(p_audience) a
  WHERE p_committee IS NULL OR private.email_in_committees(a.member_id, ARRAY[p_committee]);
$$;

CREATE OR REPLACE FUNCTION private.email_filter_options(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS') || private.audience_filter_options() || jsonb_build_object(
    'unsubscribed', (SELECT count(*) FROM private.email_preferences WHERE NOT announcements),
    'suppressed', (SELECT count(*) FROM private.email_suppressions),
    -- Where the actor may compose and send: the Society (society-wide), and each committee in scope.
    'composeSociety', private.has_permission(p_actor, 'email.compose'),
    'composeCommittees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]')
      FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL
        AND private.can_in_committee(p_actor, 'email.compose', c.id)),
    'sendSociety', private.has_permission(p_actor, 'email.send'),
    'sendCommittees', to_jsonb(private.email_committees(p_actor, ARRAY['email.send'])));
END $$;

-- The recipients of an audience in a scope: the count and one page of 25, searchable.
CREATE FUNCTION private.email_audience_preview(p_actor uuid, p_audience jsonb, p_search text, p_offset integer,
  p_committee uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_search, '')), ''); v_pattern text;
BEGIN
  IF NOT private.email_visible(p_actor, p_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF NOT private.email_audience_valid(p_audience) OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000
     OR char_length(coalesce(v_search, '')) > 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN (WITH audience AS (SELECT * FROM private.email_scope_members(p_audience, p_committee)),
    shown AS (SELECT a.* FROM audience a WHERE v_search IS NULL OR a.name ILIKE v_pattern ESCAPE '\'
      OR a.email ILIKE v_pattern ESCAPE '\')
  SELECT jsonb_build_object('code', 'SUCCESS', 'count', (SELECT count(*) FROM audience),
    'matching', (SELECT count(*) FROM shown),
    'recipients', coalesce((SELECT jsonb_agg(r.j ORDER BY r.name, r.email) FROM (
      SELECT s.name, s.email, jsonb_build_object('id', m.id, 'name', m.full_name, 'email', s.email,
        'category', m.category, 'institution', m.institution_id, 'year', m.year, 'discipline', m.major,
        'status', m.status, 'squVerified', EXISTS (SELECT 1 FROM private.squ_verifications v
          WHERE v.member_id = m.id AND v.revoked_at IS NULL),
        'leader', EXISTS (SELECT 1 FROM private.leadership_appointments la WHERE la.member_id = m.id AND la.ended_at IS NULL)) AS j
      FROM shown s JOIN public.members m ON m.id = s.member_id
      ORDER BY s.name, s.email OFFSET p_offset LIMIT 25) r), '[]'::jsonb)));
END $$;

-- The previous Core's preview: the Society's audience.
CREATE OR REPLACE FUNCTION private.email_audience_preview(p_actor uuid, p_audience jsonb, p_search text, p_offset integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT private.email_audience_preview(p_actor, p_audience, p_search, p_offset, NULL::uuid);
$$;

-- Members to include or exclude by hand. A committee-scoped composer finds only the members of the
-- committees they compose for.
CREATE OR REPLACE FUNCTION private.email_search_members(p_actor uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_query text := nullif(btrim(coalesce(p_query, '')), ''); v_pattern text;
  v_society boolean := private.has_permission(p_actor, 'email.compose'); v_committees uuid[];
BEGIN
  IF NOT private.has_any_permission(p_actor, 'email.compose') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF v_query IS NULL OR char_length(v_query) < 2 OR char_length(v_query) > 100 THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'members', '[]'::jsonb); END IF;
  IF NOT v_society THEN v_committees := private.email_committees(p_actor, ARRAY['email.compose']); END IF;
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object('code', 'SUCCESS', 'members', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id,
      'name', full_name, 'email', email, 'status', status) ORDER BY full_name) FROM (
    SELECT id, full_name, email, status FROM public.members m
    WHERE (full_name ILIKE v_pattern ESCAPE '\' OR email ILIKE v_pattern ESCAPE '\')
      AND (v_society OR private.email_in_committees(m.id, v_committees))
    ORDER BY full_name LIMIT 10) x), '[]'::jsonb));
END $$;

-- Names for a campaign's included or excluded ids, within the actor's reach.
CREATE OR REPLACE FUNCTION private.email_member_names(p_actor uuid, p_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_society boolean := private.email_visible(p_actor, NULL); v_committees uuid[];
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF cardinality(coalesce(p_ids, '{}')) > 1000 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF NOT v_society THEN
    v_committees := private.email_committees(p_actor, ARRAY['email.view', 'email.compose', 'email.send']); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'members', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id,
    'name', full_name, 'email', email)) FROM public.members m WHERE id = ANY (p_ids)
      AND (v_society OR private.email_in_committees(m.id, v_committees))), '[]'::jsonb));
END $$;

-- Creates (p_campaign NULL) or updates a draft. p_content: {language, subjectEn, subjectAr, bodyEn,
-- bodyAr, audience, committeeId}. committeeId (null: the Society) is the campaign's scope; it may
-- change while a draft, with email.compose in both scopes.
CREATE OR REPLACE FUNCTION private.email_save_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_content jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_id uuid;
  v_language text := coalesce(p_content ->> 'language', 'en');
  v_subject_en text := nullif(btrim(coalesce(p_content ->> 'subjectEn', '')), '');
  v_subject_ar text := nullif(btrim(coalesce(p_content ->> 'subjectAr', '')), '');
  v_body_en text := nullif(btrim(coalesce(p_content ->> 'bodyEn', '')), '');
  v_body_ar text := nullif(btrim(coalesce(p_content ->> 'bodyAr', '')), '');
  v_audience jsonb := coalesce(p_content -> 'audience', '{}'::jsonb);
  v_scope_given boolean := p_content IS NOT NULL AND jsonb_typeof(p_content) = 'object' AND p_content ? 'committeeId';
  v_committee uuid;
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' OR v_language NOT IN ('en', 'ar', 'both')
     OR char_length(coalesce(v_subject_en, '')) > 200 OR char_length(coalesce(v_subject_ar, '')) > 200
     OR char_length(coalesce(v_body_en, '')) > 20000 OR char_length(coalesce(v_body_ar, '')) > 20000
     OR coalesce(v_subject_en, '') ~ '[\x01-\x1f\x7f]' OR coalesce(v_subject_ar, '') ~ '[\x01-\x1f\x7f]'
     OR v_scope_given AND jsonb_typeof(p_content -> 'committeeId') NOT IN ('null', 'string')
     OR v_scope_given AND jsonb_typeof(p_content -> 'committeeId') = 'string'
        AND p_content ->> 'committeeId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'content'); END IF;
  IF NOT private.email_audience_valid(v_audience) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'audience'); END IF;
  v_committee := (p_content ->> 'committeeId')::uuid;
  IF p_campaign IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'email.compose', v_committee)
       OR v_committee IS NOT NULL AND NOT private.can_in_committee(p_actor, 'email.compose', v_committee) THEN
      RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    INSERT INTO private.email_campaigns (language, subject_en, subject_ar, body_en, body_ar, audience, created_by, committee_id)
    VALUES (v_language, v_subject_en, v_subject_ar, v_body_en, v_body_ar, v_audience, p_actor, v_committee) RETURNING id INTO v_id;
    RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id, 'revision', 1);
  END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT v_scope_given THEN v_committee := c.committee_id; END IF;
  IF NOT private.lock_permission(p_actor, 'email.compose', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.compose', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.compose', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF c.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  UPDATE private.email_campaigns SET language = v_language, subject_en = v_subject_en, subject_ar = v_subject_ar,
    body_en = v_body_en, body_ar = v_body_ar, audience = v_audience, committee_id = v_committee, updated_by = p_actor,
    updated_at = clock_timestamp(), revision = revision + 1
  WHERE id = c.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', c.id, 'revision', c.revision + 1);
END $$;

-- What the actor may do with a campaign, for the dashboard (every routine checks again).
CREATE FUNCTION private.email_abilities(p_actor uuid, c private.email_campaigns) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'edit', c.status = 'draft' AND private.email_can(p_actor, 'email.compose', c.committee_id),
    'send', c.status = 'draft' AND private.email_can(p_actor, 'email.send', c.committee_id),
    'cancel', c.status IN ('queued', 'sending') AND private.email_can(p_actor, 'email.send', c.committee_id),
    'templates', private.has_permission(p_actor, 'email.manage'));
$$;

-- The campaigns the actor may see: the Society's with a society-wide permission, and those of the
-- committees in their scope.
CREATE OR REPLACE FUNCTION private.email_list_campaigns(p_actor uuid, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_society boolean; v_committees uuid[];
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_society := private.email_visible(p_actor, NULL);
  v_committees := private.email_committees(p_actor, ARRAY['email.view', 'email.compose', 'email.send']);
  RETURN jsonb_build_object('code', 'SUCCESS',
    'total', (SELECT count(*) FROM private.email_campaigns c
      WHERE c.committee_id IS NULL AND v_society OR c.committee_id = ANY (v_committees)),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'language', c.language,
        'subject', coalesce(c.subject_en, c.subject_ar), 'createdAt', c.created_at,
        'createdByEmail', private.membership_actor_email(c.created_by), 'queuedAt', c.queued_at,
        'queuedByEmail', private.membership_actor_email(c.queued_by), 'recipientCount', c.recipient_count,
        'completedAt', c.completed_at, 'haltReason', c.halt_reason, 'committeeId', c.committee_id,
        'committee', (SELECT name FROM public.committees WHERE id = c.committee_id),
        'counts', CASE WHEN c.status = 'draft' THEN NULL ELSE private.email_campaign_counts(c.id) END)
        ORDER BY c.created_at DESC, c.id)
      FROM (SELECT * FROM private.email_campaigns x WHERE x.committee_id IS NULL AND v_society
          OR x.committee_id = ANY (v_committees)
        ORDER BY created_at DESC, id OFFSET p_offset LIMIT 20) c), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION private.email_get_campaign(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE;
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'campaign', jsonb_build_object('id', c.id, 'status', c.status,
      'language', c.language, 'subjectEn', c.subject_en, 'subjectAr', c.subject_ar, 'bodyEn', c.body_en,
      'bodyAr', c.body_ar, 'audience', c.audience, 'revision', c.revision, 'createdAt', c.created_at,
      'createdByEmail', private.membership_actor_email(c.created_by), 'updatedAt', c.updated_at,
      'queuedAt', c.queued_at, 'queuedByEmail', private.membership_actor_email(c.queued_by),
      'recipientCount', c.recipient_count, 'testSentAt', c.test_sent_at, 'completedAt', c.completed_at,
      'cancelledAt', c.cancelled_at, 'haltedAt', c.halted_at, 'haltReason', c.halt_reason,
      'committeeId', c.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = c.committee_id)),
    'abilities', private.email_abilities(p_actor, c),
    'counts', private.email_campaign_counts(c.id),
    'problems', coalesce((SELECT jsonb_agg(jsonb_build_object('email', d.email, 'name', d.name, 'status', d.status,
        'attempts', d.attempts, 'error', d.last_error, 'skipReason', d.skip_reason, 'at', d.updated_at)
        ORDER BY d.updated_at DESC)
      FROM (SELECT * FROM private.email_deliveries WHERE campaign_id = c.id AND status IN ('failed', 'skipped')
        ORDER BY updated_at DESC LIMIT 100) d), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION private.email_queue_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_count integer;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_permission(p_actor, 'email.send', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.send', c.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'ALREADY_QUEUED'); END IF;
  IF c.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF (c.language IN ('en', 'both') AND (c.subject_en IS NULL OR c.body_en IS NULL))
     OR (c.language IN ('ar', 'both') AND (c.subject_ar IS NULL OR c.body_ar IS NULL)) THEN
    RETURN jsonb_build_object('code', 'CONTENT_INCOMPLETE'); END IF;
  IF NOT private.email_audience_valid(c.audience) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'audience'); END IF;
  SELECT count(*) INTO v_count FROM private.email_scope_members(c.audience, c.committee_id);
  IF v_count = 0 THEN RETURN jsonb_build_object('code', 'EMPTY_AUDIENCE'); END IF;
  IF p_expected IS DISTINCT FROM v_count THEN RETURN jsonb_build_object('code', 'AUDIENCE_CHANGED', 'count', v_count); END IF;
  INSERT INTO private.email_deliveries (campaign_id, member_id, email, name)
    SELECT c.id, a.member_id, a.email, a.name FROM private.email_scope_members(c.audience, c.committee_id) a
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE private.email_campaigns SET status = 'queued', queued_by = p_actor, queued_at = clock_timestamp(),
    recipient_count = v_count, revision = revision + 1 WHERE id = c.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, 'authenticated', p_actor, 'email.campaign_queued', jsonb_build_object(
    'campaignId', c.id, 'recipients', v_count, 'language', c.language, 'audience', c.audience));
  RETURN jsonb_build_object('code', 'SUCCESS', 'recipients', v_count);
END $$;

CREATE OR REPLACE FUNCTION private.email_cancel_campaign(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_skipped integer;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_permission(p_actor, 'email.send', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.send', c.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status NOT IN ('queued', 'sending') THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', updated_at = clock_timestamp()
    WHERE campaign_id = c.id AND status = 'pending';
  GET DIAGNOSTICS v_skipped = ROW_COUNT;
  UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = clock_timestamp(), cancelled_by = p_actor
    WHERE id = c.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, 'authenticated', p_actor, 'email.campaign_cancelled', jsonb_build_object(
    'campaignId', c.id, 'skipped', v_skipped));
  RETURN jsonb_build_object('code', 'SUCCESS', 'skipped', v_skipped);
END $$;

CREATE OR REPLACE FUNCTION private.email_record_test(p_actor uuid, p_campaign uuid, p_outcome text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_email text; c private.email_campaigns%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('accepted', 'failed') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_permission(p_actor, 'email.compose', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.compose', c.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT lower(email) INTO v_email FROM private.access_auth_users WHERE id = p_actor;
  IF p_outcome = 'accepted' THEN
    UPDATE private.email_campaigns SET test_sent_at = clock_timestamp() WHERE id = c.id;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, 'authenticated', p_actor, 'email.test_sent', jsonb_build_object(
    'campaignId', p_campaign, 'outcome', p_outcome));
  RETURN jsonb_build_object('code', 'SUCCESS', 'email', v_email);
END $$;

-- Templates: a shared library. Anyone in the Email Centre uses them; email.manage changes them.
CREATE OR REPLACE FUNCTION private.email_save_template(p_actor uuid, p_template uuid, p_revision integer, p_content jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; v_id uuid;
  v_name text := nullif(btrim(coalesce(p_content ->> 'name', '')), '');
BEGIN
  IF NOT private.lock_permission(p_actor, 'email.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF v_name IS NULL OR char_length(v_name) > 120 OR char_length(coalesce(p_content ->> 'subjectEn', '')) > 200
     OR char_length(coalesce(p_content ->> 'subjectAr', '')) > 200 OR char_length(coalesce(p_content ->> 'bodyEn', '')) > 20000
     OR char_length(coalesce(p_content ->> 'bodyAr', '')) > 20000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'template'); END IF;
  IF p_template IS NULL THEN
    INSERT INTO private.email_templates (name, subject_en, subject_ar, body_en, body_ar, created_by)
    VALUES (v_name, nullif(btrim(p_content ->> 'subjectEn'), ''), nullif(btrim(p_content ->> 'subjectAr'), ''),
      nullif(btrim(p_content ->> 'bodyEn'), ''), nullif(btrim(p_content ->> 'bodyAr'), ''), p_actor) RETURNING id INTO v_id;
  ELSE
    SELECT * INTO t FROM private.email_templates WHERE id = p_template AND archived_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
    IF t.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
    UPDATE private.email_templates SET name = v_name, subject_en = nullif(btrim(p_content ->> 'subjectEn'), ''),
      subject_ar = nullif(btrim(p_content ->> 'subjectAr'), ''), body_en = nullif(btrim(p_content ->> 'bodyEn'), ''),
      body_ar = nullif(btrim(p_content ->> 'bodyAr'), ''), updated_by = p_actor, updated_at = clock_timestamp(),
      revision = revision + 1 WHERE id = t.id;
    v_id := t.id;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'email.template_saved', jsonb_build_object('templateId', v_id, 'name', v_name));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

CREATE OR REPLACE FUNCTION private.email_list_templates(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'canManage', private.has_permission(p_actor, 'email.manage'),
    'templates', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id,
      'name', name, 'subjectEn', subject_en, 'subjectAr', subject_ar, 'bodyEn', body_en, 'bodyAr', body_ar,
      'revision', revision, 'updatedAt', coalesce(updated_at, created_at)) ORDER BY name)
    FROM private.email_templates WHERE archived_at IS NULL), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION private.email_archive_template(p_actor uuid, p_template uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.lock_permission(p_actor, 'email.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  UPDATE private.email_templates SET archived_at = clock_timestamp() WHERE id = p_template AND archived_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'email.template_archived', jsonb_build_object('templateId', p_template));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- The worker's claim (same signature): the sender must still hold email.send for the campaign's
-- scope, and a committee campaign's recipient must still be one of the committee's members.
CREATE OR REPLACE FUNCTION private.email_claim_deliveries(p_limit integer, p_lease_seconds integer, p_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; d record; v_out jsonb := '[]'::jsonb; v_skip text;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  FOR c IN SELECT id, queued_by, committee_id FROM private.email_campaigns
      WHERE status IN ('queued', 'sending') AND (p_campaign IS NULL OR id = p_campaign) FOR UPDATE SKIP LOCKED LOOP
    IF c.queued_by IS NULL OR NOT private.email_can(c.queued_by, 'email.send', c.committee_id) THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'sender_not_authorized',
        lease_until = NULL, updated_at = clock_timestamp()
        WHERE campaign_id = c.id AND status IN ('pending', 'sending');
      UPDATE private.email_campaigns SET status = 'halted', halted_at = clock_timestamp(),
        halt_reason = 'SENDER_NOT_AUTHORIZED' WHERE id = c.id;
      INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
      VALUES (c.committee_id, 'migration', NULL, 'email.campaign_halted', jsonb_build_object(
        'campaignId', c.id, 'reason', 'SENDER_NOT_AUTHORIZED', 'queuedBy', c.queued_by));
    END IF;
  END LOOP;
  FOR d IN SELECT dl.id, dl.campaign_id, dl.member_id, dl.email, dl.name, dl.attempts, cp.audience, cp.language,
        cp.subject_en, cp.subject_ar, cp.body_en, cp.body_ar, cp.committee_id
      FROM private.email_deliveries dl JOIN private.email_campaigns cp ON cp.id = dl.campaign_id
      WHERE cp.status IN ('queued', 'sending') AND (p_campaign IS NULL OR cp.id = p_campaign)
        AND ((dl.status = 'pending' AND dl.next_attempt_at <= clock_timestamp())
          OR (dl.status = 'sending' AND dl.lease_until < clock_timestamp()))
      ORDER BY dl.next_attempt_at, dl.id LIMIT p_limit
      FOR UPDATE OF dl SKIP LOCKED LOOP
    v_skip := CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = d.member_id
          AND m.status::text = ANY (coalesce(nullif(private.email_text_list(d.audience, 'statuses'), '{}'), ARRAY['member'])))
        THEN 'not_eligible'
      WHEN d.committee_id IS NOT NULL AND NOT private.email_in_committees(d.member_id, ARRAY[d.committee_id])
        THEN 'not_eligible'
      WHEN EXISTS (SELECT 1 FROM private.email_preferences p WHERE p.member_id = d.member_id AND NOT p.announcements)
        THEN 'unsubscribed'
      WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    IF v_skip IS NOT NULL THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = v_skip, lease_until = NULL,
        updated_at = clock_timestamp() WHERE id = d.id;
      CONTINUE;
    END IF;
    UPDATE private.email_deliveries SET status = 'sending', attempts = attempts + 1,
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
      WHERE id = d.id;
    UPDATE private.email_campaigns SET status = 'sending' WHERE id = d.campaign_id AND status = 'queued';
    v_out := v_out || jsonb_build_object('id', d.id, 'campaignId', d.campaign_id, 'email', d.email, 'name', d.name,
      'attempt', d.attempts + 1, 'language', d.language, 'subjectEn', d.subject_en, 'subjectAr', d.subject_ar,
      'bodyEn', d.body_en, 'bodyAr', d.body_ar);
  END LOOP;
  PERFORM private.email_finish_campaigns(p_campaign);
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v_out);
END $$;

-- =============================================================================================
-- Ownership and grants
-- =============================================================================================
DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'private'::regnamespace
    AND (proname LIKE 'email\_%' OR proname LIKE 'event\_change\_notice%'
      OR proname IN ('event_queue_change_notices', 'edit_event', 'save_event_details')) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
END $$;
DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.edit_event(uuid,uuid,integer,text,text,timestamptz,text,integer)',
    'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)',
    'private.event_change_notice_claim(integer,integer)', 'private.event_change_notice_complete(uuid,text,text)',
    'private.event_change_notice_summary(uuid,uuid)',
    'private.email_filter_options(uuid)', 'private.email_audience_preview(uuid,jsonb,text,integer)',
    'private.email_audience_preview(uuid,jsonb,text,integer,uuid)', 'private.email_search_members(uuid,text)',
    'private.email_member_names(uuid,uuid[])', 'private.email_save_campaign(uuid,uuid,integer,jsonb)',
    'private.email_list_campaigns(uuid,integer)', 'private.email_get_campaign(uuid,uuid)',
    'private.email_queue_campaign(uuid,uuid,integer,integer)', 'private.email_cancel_campaign(uuid,uuid)',
    'private.email_record_test(uuid,uuid,text)', 'private.email_save_template(uuid,uuid,integer,jsonb)',
    'private.email_list_templates(uuid)', 'private.email_archive_template(uuid,uuid)',
    'private.email_claim_deliveries(integer,integer,uuid)', 'private.email_complete_delivery(uuid,text,text,text,boolean)',
    'private.email_record_event(text,text,text)', 'private.email_unsubscribe(uuid)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

-- Self-check: the release fails here rather than shipping a wrong grant or a lost permission.
DO $$ BEGIN
  IF private.core_schema_version() <> 44
     OR (SELECT count(*) FROM private.permission_catalog WHERE key IN ('email.view', 'email.compose', 'email.send', 'email.manage')) <> 4
     OR NOT (SELECT scopable FROM private.permission_catalog WHERE key = 'email.send')
     OR (SELECT scopable FROM private.permission_catalog WHERE key = 'email.manage')
     OR EXISTS (SELECT 1 FROM private.access_level_permissions a WHERE a.permission = 'email.send'
          AND NOT EXISTS (SELECT 1 FROM private.access_level_permissions b WHERE b.access_level = a.access_level
            AND b.permission = 'email.compose'))
     OR EXISTS (SELECT 1 FROM private.group_permissions g WHERE g.permission = 'email.send'
          AND NOT EXISTS (SELECT 1 FROM private.group_permissions h WHERE h.permission = 'email.compose'
            AND h.committee_id IS NOT DISTINCT FROM g.committee_id AND h.team_id IS NOT DISTINCT FROM g.team_id))
     OR NOT (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'private.event_change_notices'::regclass)
     OR has_table_privilege('app_runtime', 'private.event_change_notices', 'SELECT')
     OR NOT has_function_privilege('app_runtime', 'private.email_audience_preview(uuid,jsonb,text,integer,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_scope_members(jsonb,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.event_queue_change_notices(uuid,uuid,timestamptz,timestamptz,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.event_change_notice_claim(integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION '0044 self-check failed';
  END IF;
END $$;
