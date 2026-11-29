-- 0041: Smart QR attendance (Development Cycle 3.1, ADR 0032, owner request 2026-11-24).
-- Requires 0040.
--
-- Builds on the attendance of ADRs 0020 and 0022 (one session per event, per-minute codes derived
-- from a session secret, organizer-assisted attendance with fixed reasons) and keeps every record:
--
-- 1. Attendance settings per event, on the event's session row: the mode (registration_required,
--    the default and today's behaviour, or open: any signed-in Society member may check in without
--    registering), a start time (a session can be scheduled up to 30 days ahead, at most 12 hours
--    long) and a pause. A session is closed, scheduled, live or paused; codes work only while live.
-- 2. Walk-ins: in open mode a member without a seat checks in as a walk-in, recorded as a confirmed
--    registration marked walk_in (so attendance, history and future certificates keep one record);
--    a waitlisted member's row becomes that walk-in. Registration-required events refuse both.
-- 3. Member passes: a member's own short-lived QR (same three-minute rule as event codes, derived
--    from a private key that never leaves the database) that an organizer scans at the door;
--    recorded with method 'pass' and the organizer as the actor.
-- 4. Statistics (registered, attended, absent, walk-ins, by method), the walk-in filter, the export
--    format in the audit, and the attendance history read from the audit.
--
-- Permissions are unchanged: registrations.view reads (statistics, lists, export, history) and
-- registrations.manage acts (sessions, settings, scanning, manual attendance), each over the
-- event's committee or society-wide (ADR 0027). Old signatures keep working, so the Core release
-- before this one still runs against it.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 41 $$;

-- ---------------------------------------------------------------------------------------------
-- 1. Attendance settings, with the event's session row. A closed session keeps its mode.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE private.event_checkin_sessions
  ADD COLUMN mode text NOT NULL DEFAULT 'registration_required',
  ADD COLUMN opens_at timestamptz,
  ADD COLUMN paused_at timestamptz,
  ADD CONSTRAINT event_checkin_sessions_mode_check CHECK (mode IN ('open', 'registration_required')),
  ADD CONSTRAINT event_checkin_sessions_window_check
    CHECK (opens_at IS NULL OR closes_at IS NULL OR opens_at < closes_at),
  ADD CONSTRAINT event_checkin_sessions_closed_check
    CHECK (is_open OR (opens_at IS NULL AND paused_at IS NULL));

-- ---------------------------------------------------------------------------------------------
-- 2. Walk-ins and organizer-scanned passes, on the registration record.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.registrations ADD COLUMN walk_in boolean NOT NULL DEFAULT false;
ALTER TABLE public.registrations DROP CONSTRAINT registrations_checkin_method_check;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_checkin_method_check
  CHECK (checkin_method IS NULL OR checkin_method IN ('qr', 'manual', 'pass'));
-- A walk-in never waits for a seat.
ALTER TABLE public.registrations ADD CONSTRAINT registrations_walk_in_check
  CHECK (NOT walk_in OR status <> 'waitlisted');

-- ---------------------------------------------------------------------------------------------
-- 3. The member-pass key: one random secret, readable only by the routine owner. Filled before
--    row-level security is forced, so the migration role needs no policy.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE private.member_pass_keys (
  id smallint PRIMARY KEY CHECK (id = 1),
  secret text NOT NULL CHECK (secret ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO private.member_pass_keys (id, secret) VALUES (1, encode(sha256(convert_to(
  gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'));
DO $$ BEGIN
  IF (SELECT count(*) FROM private.member_pass_keys) <> 1 THEN RAISE EXCEPTION '0041: pass key missing'; END IF;
END $$;
ALTER TABLE private.member_pass_keys OWNER TO uc02_routine_owner;
ALTER TABLE private.member_pass_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_pass_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY routine_owner_pass_keys ON private.member_pass_keys
  TO uc02_routine_owner USING (true) WITH CHECK (true);
REVOKE ALL ON private.member_pass_keys FROM PUBLIC, anon, authenticated,
  app_runtime, app_maintenance, service_role;

-- Extend the audit vocabulary without discarding any prior allowed action.
DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check)-8) ||
    ' OR action IN (''attendance.settings_changed'',''attendance.walk_in'',''attendance.pass_scanned''))';
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Shared rules.
-- ---------------------------------------------------------------------------------------------
-- Where a session stands. An expired session is closed; a legacy session without a start is live.
CREATE FUNCTION private.attendance_state(p_is_open boolean, p_opens timestamptz, p_closes timestamptz,
  p_paused timestamptz, p_now timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN NOT coalesce(p_is_open, false) OR p_closes IS NULL OR p_closes <= p_now THEN 'closed'
    WHEN p_paused IS NOT NULL THEN 'paused'
    WHEN p_opens IS NOT NULL AND p_opens > p_now THEN 'scheduled'
    ELSE 'live' END
$$;

-- A member's pass code for a minute: 128 bits of sha256 over the private key, the member and the
-- minute. Valid in its minute and the two after, like an event code.
CREATE FUNCTION private.member_pass_code(p_member uuid, p_window bigint) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT left(encode(sha256(convert_to(k.secret || ':pass:' || p_member::text || ':' || p_window::text,
    'UTF8')), 'hex'), 32)
  FROM private.member_pass_keys k WHERE k.id = 1
$$;

-- The attendance list's filters, in one place for the count and the page.
CREATE FUNCTION private.attendance_row_matches(p_status public.registration_status, p_attended boolean,
  p_walk_in boolean, p_name text, p_email text, p_filter text, p_search text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_status IN ('confirmed', 'waitlisted')
    AND (p_filter = 'all'
      OR p_filter = 'waitlisted' AND p_status = 'waitlisted'
      OR p_filter = 'attended' AND p_status = 'confirmed' AND p_attended
      OR p_filter = 'absent' AND p_status = 'confirmed' AND NOT p_attended AND NOT p_walk_in
      OR p_filter = 'registered' AND p_status = 'confirmed' AND NOT p_walk_in
      OR p_filter = 'walk_in' AND p_status = 'confirmed' AND p_walk_in)
    AND (p_search = '' OR position(lower(p_search) IN lower(p_name || ' ' || p_email)) > 0)
$$;

-- Records a verified check-in for a member. Callers have locked the event, found the session live
-- and verified the event code or the member's pass. Registration-required events accept only a
-- confirmed seat; open events admit everyone else as a walk-in. A retry is a read, never a write.
CREATE FUNCTION private.record_member_checkin(p_member uuid, p_event uuid, p_mode text, p_method text,
  p_recorder uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_registration public.registrations%ROWTYPE; v_committee uuid;
  v_now timestamptz := clock_timestamp(); v_id uuid; v_email text; v_name text; v_waitlisted boolean;
BEGIN
  v_profile := private.get_member_profile(p_member);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT committee_id INTO v_committee FROM public.events WHERE id = p_event;
  PERFORM private.link_member_registration(p_member, p_event);
  SELECT * INTO v_registration FROM public.registrations
  WHERE event_id = p_event AND member_id = p_member AND status IN ('confirmed', 'waitlisted') FOR UPDATE;
  IF v_registration.id IS NOT NULL AND v_registration.attended THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_registration.checked_in_at,
      'alreadyAttended', true, 'walkIn', v_registration.walk_in);
  END IF;
  IF v_registration.id IS NOT NULL AND v_registration.status = 'confirmed' THEN
    UPDATE public.registrations SET attended = true, checked_in_at = v_now, checkin_method = p_method
    WHERE id = v_registration.id;
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_committee, p_event, v_registration.id, 'authenticated', p_recorder,
      CASE WHEN v_registration.walk_in THEN 'attendance.walk_in'
           WHEN p_method = 'pass' THEN 'attendance.pass_scanned' ELSE 'attendance.confirmed' END,
      jsonb_build_object('checkedInAt', v_now, 'method', p_method));
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_now, 'alreadyAttended', false,
      'walkIn', v_registration.walk_in);
  END IF;
  IF p_mode IS DISTINCT FROM 'open' THEN
    RETURN jsonb_build_object('code', CASE WHEN v_registration.id IS NULL THEN 'NOT_REGISTERED' ELSE 'WAITLISTED' END);
  END IF;
  -- Open attendance: the member is present, so the waitlist no longer applies to them.
  v_waitlisted := v_registration.id IS NOT NULL;
  IF v_waitlisted THEN
    UPDATE public.registrations SET status = 'confirmed', walk_in = true, attended = true,
      checked_in_at = v_now, checkin_method = p_method
    WHERE id = v_registration.id;
    v_id := v_registration.id;
  ELSE
    v_email := lower(btrim(v_profile->>'email'));
    v_name := coalesce(nullif(btrim(left(btrim(v_profile->>'name'), 200)), ''), left(v_email, 200));
    BEGIN
      INSERT INTO public.registrations (event_id, member_id, attendee_name, attendee_email, attendee_phone,
        status, walk_in, attended, checked_in_at, checkin_method)
      VALUES (p_event, p_member, v_name, v_email, v_profile->>'phone', 'confirmed', true, true, v_now, p_method)
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      -- Another active registration holds this email without being linked to the member.
      RETURN jsonb_build_object('code', 'CONFLICT');
    END;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_committee, p_event, v_id, 'authenticated', p_recorder, 'attendance.walk_in',
    jsonb_build_object('checkedInAt', v_now, 'method', p_method, 'fromWaitlist', v_waitlisted));
  RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_now, 'alreadyAttended', false, 'walkIn', true);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Sessions and settings. Reading needs registrations.view or .manage over the event's committee;
--    only .manage sees the live code and changes anything.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION private.manage_attendance_session(p_actor uuid, p_event uuid, p_operation text,
  p_secret text, p_opens timestamptz, p_closes timestamptz, p_mode text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event public.events%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_now timestamptz := clock_timestamp(); v_state text; v_window bigint; v_manage boolean;
  v_committee uuid; v_opens timestamptz; v_mode text;
BEGIN
  SELECT committee_id INTO v_committee FROM public.events WHERE id = p_event;
  IF p_operation = 'read' THEN
    IF v_committee IS NULL OR NOT (private.can_in_committee(p_actor, 'registrations.view', v_committee)
        OR private.can_in_committee(p_actor, 'registrations.manage', v_committee)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    v_manage := private.can_in_committee(p_actor, 'registrations.manage', v_committee);
    SELECT * INTO v_session FROM private.event_checkin_sessions WHERE event_id = p_event;
    v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
      v_session.paused_at, v_now);
    v_window := private.checkin_window(v_now);
    RETURN jsonb_build_object('code', 'SUCCESS', 'state', v_state, 'isOpen', v_state <> 'closed',
      'mode', coalesce(v_session.mode, 'registration_required'),
      'opensAt', CASE WHEN v_state <> 'closed' THEN v_session.opens_at END,
      'closesAt', CASE WHEN v_state <> 'closed' THEN v_session.closes_at END,
      'pausedAt', CASE WHEN v_state = 'paused' THEN v_session.paused_at END,
      'checkinCode', CASE WHEN v_state = 'live' AND v_manage
        THEN private.checkin_code(v_session.code_secret, v_window) END,
      'refreshAt', CASE WHEN v_state = 'live' THEN least(v_session.closes_at, to_timestamp((v_window + 1) * 60))
                        WHEN v_state = 'scheduled' THEN v_session.opens_at END,
      'codeMinutes', 3, 'canManage', v_manage);
  END IF;

  IF v_committee IS NULL OR NOT private.lock_committee_permission(p_actor, 'registrations.manage', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_operation IS NULL OR p_operation NOT IN ('open', 'rotate', 'pause', 'resume', 'close', 'set_mode') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT * INTO v_event FROM public.events WHERE id = p_event FOR UPDATE;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE event_id = p_event FOR UPDATE;
  v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
    v_session.paused_at, v_now);

  IF p_operation = 'set_mode' THEN
    IF p_mode IS NULL OR p_mode NOT IN ('open', 'registration_required') THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'mode');
    END IF;
    IF v_event.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
    v_mode := coalesce(v_session.mode, 'registration_required');
    IF v_mode <> p_mode THEN
      INSERT INTO private.event_checkin_sessions (event_id, mode) VALUES (p_event, p_mode)
      ON CONFLICT (event_id) DO UPDATE SET mode = excluded.mode;
      INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
      VALUES (v_event.committee_id, p_event, 'authenticated', p_actor, 'attendance.settings_changed',
        jsonb_build_object('mode', p_mode, 'previousMode', v_mode));
    END IF;
    RETURN private.manage_attendance_session(p_actor, p_event, 'read', NULL, NULL, NULL, NULL);
  END IF;

  IF p_operation <> 'close' AND (v_event.archived_at IS NOT NULL OR v_event.status NOT IN ('published', 'full')) THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION');
  END IF;
  IF p_operation IN ('rotate', 'pause', 'resume') AND v_state = 'closed' THEN
    RETURN jsonb_build_object('code', 'CHECKIN_CLOSED');
  END IF;
  -- Pausing a paused session or resuming a running one changes nothing.
  IF (p_operation = 'pause' AND v_state = 'paused') OR (p_operation = 'resume' AND v_state <> 'paused') THEN
    RETURN private.manage_attendance_session(p_actor, p_event, 'read', NULL, NULL, NULL, NULL);
  END IF;
  IF p_operation IN ('open', 'rotate', 'resume') AND (p_secret IS NULL OR p_secret !~ '^[0-9a-f]{64}$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;

  IF p_operation = 'open' THEN
    -- A future start schedules the session; otherwise a running session keeps its start.
    v_opens := CASE WHEN p_opens IS NOT NULL AND p_opens > v_now THEN p_opens
                    WHEN v_state <> 'closed' THEN least(coalesce(v_session.opens_at, v_now), v_now)
                    ELSE v_now END;
    IF p_closes IS NULL OR p_closes <= v_now OR p_closes <= v_opens
       OR p_closes > greatest(v_opens, v_now) + interval '12 hours'
       OR v_opens > v_now + interval '30 days' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'window');
    END IF;
    INSERT INTO private.event_checkin_sessions (event_id, is_open, opens_at, closes_at, paused_at, code_secret)
    VALUES (p_event, true, v_opens, p_closes, NULL, p_secret)
    ON CONFLICT (event_id) DO UPDATE SET is_open = true, opens_at = excluded.opens_at,
      closes_at = excluded.closes_at,
      -- Changing an open session's times keeps its pause and its secret: codes on screen stay valid.
      paused_at = CASE WHEN v_state = 'closed' THEN NULL ELSE event_checkin_sessions.paused_at END,
      code_secret = CASE WHEN v_state = 'closed' THEN excluded.code_secret ELSE event_checkin_sessions.code_secret END;
  ELSIF p_operation = 'rotate' THEN
    UPDATE private.event_checkin_sessions SET code_secret = p_secret WHERE event_id = p_event;
  ELSIF p_operation = 'pause' THEN
    UPDATE private.event_checkin_sessions SET paused_at = v_now WHERE event_id = p_event;
  ELSIF p_operation = 'resume' THEN
    -- A new secret on resume: no code shown before the pause works after it.
    UPDATE private.event_checkin_sessions SET paused_at = NULL, code_secret = p_secret WHERE event_id = p_event;
  ELSE
    INSERT INTO private.event_checkin_sessions (event_id, is_open) VALUES (p_event, false)
    ON CONFLICT (event_id) DO UPDATE SET is_open = false, opens_at = NULL, closes_at = NULL,
      paused_at = NULL, code_secret = NULL;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_event.committee_id, p_event, 'authenticated', p_actor, 'attendance.session_changed',
    jsonb_build_object('operation', p_operation,
      'opensAt', CASE WHEN p_operation = 'open' THEN v_opens END,
      'closesAt', CASE WHEN p_operation = 'open' THEN p_closes END));
  RETURN private.manage_attendance_session(p_actor, p_event, 'read', NULL, NULL, NULL, NULL);
END $$;

-- The 0030 contract, for the previous Core release: open now, rotate, close and read.
CREATE OR REPLACE FUNCTION private.manage_event_checkin(p_actor uuid, p_event uuid, p_operation text,
  p_secret text, p_closes timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_operation IS NULL OR p_operation NOT IN ('read', 'open', 'rotate', 'close') THEN
    IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event
        AND private.lock_committee_permission(p_actor, 'registrations.manage', e.committee_id)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  RETURN private.manage_attendance_session(p_actor, p_event, p_operation, p_secret, NULL, p_closes, NULL);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Members: scanning the event code, reading their state, and their own pass.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.confirm_member_attendance(p_actor uuid, p_event uuid, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_event public.events%ROWTYPE; v_registration public.registrations%ROWTYPE;
  v_session private.event_checkin_sessions%ROWTYPE; v_now timestamptz := clock_timestamp(); v_window bigint;
  v_state text; v_mode text;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT * INTO v_event FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND OR v_event.archived_at IS NOT NULL OR v_event.status NOT IN ('published', 'full') THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  PERFORM private.link_member_registration(p_actor, p_event);
  SELECT * INTO v_registration FROM public.registrations
  WHERE event_id = p_event AND member_id = p_actor AND status IN ('confirmed', 'waitlisted');
  -- A retry is a read of the original successful result, never another write.
  IF v_registration.id IS NOT NULL AND v_registration.attended THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_registration.checked_in_at,
      'alreadyAttended', true, 'walkIn', v_registration.walk_in);
  END IF;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE event_id = p_event;
  v_mode := coalesce(v_session.mode, 'registration_required');
  IF v_mode <> 'open' THEN
    IF v_registration.id IS NULL THEN RETURN jsonb_build_object('code', 'NOT_REGISTERED'); END IF;
    IF v_registration.status <> 'confirmed' THEN RETURN jsonb_build_object('code', 'WAITLISTED'); END IF;
  END IF;
  v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
    v_session.paused_at, v_now);
  IF v_state = 'paused' THEN RETURN jsonb_build_object('code', 'CHECKIN_PAUSED'); END IF;
  IF v_state = 'scheduled' THEN
    RETURN jsonb_build_object('code', 'CHECKIN_NOT_STARTED', 'opensAt', v_session.opens_at);
  END IF;
  IF v_state <> 'live' THEN RETURN jsonb_build_object('code', 'CHECKIN_CLOSED'); END IF;
  v_window := private.checkin_window(v_now);
  IF p_code IS NULL OR p_code !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('code', 'INVALID_CHALLENGE'); END IF;
  IF p_code NOT IN (private.checkin_code(v_session.code_secret, v_window),
                    private.checkin_code(v_session.code_secret, v_window - 1),
                    private.checkin_code(v_session.code_secret, v_window - 2)) THEN
    -- A code from this session's last half hour is expired, anything else is not a code at all.
    IF EXISTS (SELECT 1 FROM generate_series(3, 30) k
        WHERE private.checkin_code(v_session.code_secret, v_window - k) = p_code) THEN
      RETURN jsonb_build_object('code', 'CHALLENGE_EXPIRED');
    END IF;
    RETURN jsonb_build_object('code', 'INVALID_CHALLENGE');
  END IF;
  RETURN private.record_member_checkin(p_actor, p_event, v_mode, 'qr', p_actor);
END $$;

-- The member's own view links their verified guest registration, so it writes.
CREATE OR REPLACE FUNCTION private.get_member_event(p_actor uuid, p_event uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_registration public.registrations%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_state text;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events WHERE id = p_event AND archived_at IS NULL AND status IN ('published', 'full')) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  PERFORM private.link_member_registration(p_actor, p_event);
  SELECT * INTO v_registration FROM public.registrations
  WHERE event_id = p_event AND member_id = p_actor AND status IN ('confirmed', 'waitlisted');
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE event_id = p_event;
  v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
    v_session.paused_at, clock_timestamp());
  RETURN jsonb_build_object('code', 'SUCCESS', 'profile', v_profile,
    'registration', CASE WHEN v_registration.id IS NOT NULL THEN jsonb_build_object(
      'status', v_registration.status, 'attended', v_registration.attended,
      'checkedInAt', v_registration.checked_in_at, 'walkIn', v_registration.walk_in) END,
    'checkinOpen', v_state = 'live',
    'checkinState', v_state,
    'mode', coalesce(v_session.mode, 'registration_required'),
    'opensAt', CASE WHEN v_state <> 'closed' THEN v_session.opens_at END,
    'closesAt', CASE WHEN v_state <> 'closed' THEN v_session.closes_at END);
END $$;

-- The signed-in member's pass for this minute. Nothing is stored; the database derives it again.
CREATE FUNCTION private.issue_member_pass(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_window bigint := private.checkin_window(clock_timestamp());
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'name', v_profile->>'name',
    'token', 'ESSQU-P1.' || p_actor::text || '.' || private.member_pass_code(p_actor, v_window),
    'refreshAt', to_timestamp((v_window + 1) * 60), 'validMinutes', 3);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Organizers: scanning a member's pass.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION private.scan_member_pass(p_actor uuid, p_event uuid, p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event public.events%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_registration public.registrations%ROWTYPE; v_now timestamptz := clock_timestamp(); v_window bigint;
  v_state text; v_mode text; v_match text[]; v_member uuid; v_code text; v_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = p_event
      AND private.lock_committee_permission(p_actor, 'registrations.manage', e.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_token IS NULL OR char_length(p_token) > 200 THEN RETURN jsonb_build_object('code', 'INVALID_PASS'); END IF;
  v_match := regexp_match(p_token,
    '^ESSQU-P1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{32})$');
  IF v_match IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_PASS'); END IF;
  v_member := v_match[1]::uuid;
  v_code := v_match[2];
  SELECT * INTO v_event FROM public.events WHERE id = p_event FOR UPDATE;
  IF v_event.archived_at IS NOT NULL OR v_event.status NOT IN ('published', 'full') THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION');
  END IF;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE event_id = p_event;
  v_mode := coalesce(v_session.mode, 'registration_required');
  v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
    v_session.paused_at, v_now);
  IF v_state = 'paused' THEN RETURN jsonb_build_object('code', 'CHECKIN_PAUSED'); END IF;
  IF v_state = 'scheduled' THEN RETURN jsonb_build_object('code', 'CHECKIN_NOT_STARTED'); END IF;
  IF v_state <> 'live' THEN RETURN jsonb_build_object('code', 'CHECKIN_CLOSED'); END IF;
  v_window := private.checkin_window(v_now);
  IF v_code NOT IN (private.member_pass_code(v_member, v_window),
                    private.member_pass_code(v_member, v_window - 1),
                    private.member_pass_code(v_member, v_window - 2)) THEN
    IF EXISTS (SELECT 1 FROM generate_series(3, 30) k
        WHERE private.member_pass_code(v_member, v_window - k) = v_code) THEN
      RETURN jsonb_build_object('code', 'PASS_EXPIRED');
    END IF;
    RETURN jsonb_build_object('code', 'INVALID_PASS');
  END IF;
  -- Only a genuine pass reaches here, so the organizer may see whose it is.
  SELECT full_name INTO v_name FROM public.members WHERE id = v_member;
  IF v_member = p_actor THEN RETURN jsonb_build_object('code', 'SELF_CHECKIN', 'name', v_name); END IF;
  IF v_mode <> 'open' THEN
    PERFORM private.link_member_registration(v_member, p_event);
    SELECT * INTO v_registration FROM public.registrations
    WHERE event_id = p_event AND member_id = v_member AND status IN ('confirmed', 'waitlisted');
    IF v_registration.id IS NULL THEN RETURN jsonb_build_object('code', 'NOT_REGISTERED', 'name', v_name); END IF;
    IF v_registration.status <> 'confirmed' THEN RETURN jsonb_build_object('code', 'WAITLISTED', 'name', v_name); END IF;
  END IF;
  RETURN private.record_member_checkin(v_member, p_event, v_mode, 'pass', p_actor)
    || jsonb_build_object('name', v_name);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 8. The dashboard list (statistics, walk-in filter, export format) and the attendance history.
-- ---------------------------------------------------------------------------------------------
DROP FUNCTION private.list_event_attendance(uuid, uuid, text, text, integer, integer, boolean);
CREATE FUNCTION private.list_event_attendance(p_actor uuid, p_event uuid, p_filter text, p_search text,
  p_offset integer, p_limit integer, p_export boolean DEFAULT false, p_format text DEFAULT 'csv') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_committee uuid; v_rows jsonb; v_total integer; v_stats jsonb;
BEGIN
  SELECT committee_id INTO v_committee FROM public.events WHERE id = p_event;
  IF NOT FOUND OR NOT private.lock_committee_permission(p_actor, 'registrations.view', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  PERFORM 1 FROM public.events WHERE id = p_event FOR SHARE;
  IF p_filter IS NULL OR p_filter NOT IN ('all', 'attended', 'absent', 'waitlisted', 'registered', 'walk_in')
     OR p_search IS NULL OR char_length(p_search) > 200
     OR p_offset IS NULL OR p_offset < 0 OR p_offset > 100000
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > (CASE WHEN p_export THEN 10000 ELSE 101 END)
     OR p_format IS NULL OR p_format NOT IN ('csv', 'xlsx') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT jsonb_build_object(
      'confirmed', count(*) FILTER (WHERE status = 'confirmed' AND NOT walk_in),
      'attended', count(*) FILTER (WHERE status = 'confirmed' AND attended),
      'registeredAttended', count(*) FILTER (WHERE status = 'confirmed' AND attended AND NOT walk_in),
      'absent', count(*) FILTER (WHERE status = 'confirmed' AND NOT attended AND NOT walk_in),
      'walkIns', count(*) FILTER (WHERE status = 'confirmed' AND attended AND walk_in),
      'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
      'methods', jsonb_build_object(
        'qr', count(*) FILTER (WHERE status = 'confirmed' AND attended AND checkin_method = 'qr'),
        'pass', count(*) FILTER (WHERE status = 'confirmed' AND attended AND checkin_method = 'pass'),
        'manual', count(*) FILTER (WHERE status = 'confirmed' AND attended AND checkin_method = 'manual')),
      'lastCheckInAt', max(checked_in_at) FILTER (WHERE status = 'confirmed' AND attended))
  INTO v_stats FROM public.registrations WHERE event_id = p_event;
  SELECT count(*) INTO v_total FROM public.registrations r
  WHERE r.event_id = p_event AND private.attendance_row_matches(r.status, r.attended, r.walk_in,
    r.attendee_name, r.attendee_email, p_filter, p_search);
  IF p_export AND v_total > 10000 THEN RETURN jsonb_build_object('code', 'EXPORT_LIMIT'); END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY lower(x.name), x.email, x.id), '[]') INTO v_rows FROM (
    SELECT r.id, r.attendee_name AS name, r.attendee_email AS email, r.status, r.attended,
      r.checked_in_at AS "checkedInAt", r.registered_at AS "registeredAt", r.checkin_method AS method,
      r.member_id IS NOT NULL AS "hasAccount", r.walk_in AS "walkIn"
    FROM public.registrations r
    WHERE r.event_id = p_event AND private.attendance_row_matches(r.status, r.attended, r.walk_in,
      r.attendee_name, r.attendee_email, p_filter, p_search)
    ORDER BY lower(r.attendee_name), r.attendee_email, r.id OFFSET p_offset LIMIT p_limit
  ) x;
  IF p_export THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_committee, p_event, 'authenticated', p_actor, 'attendance.exported',
      jsonb_build_object('rowCount', v_total, 'filter', p_filter, 'format', p_format));
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total) || v_stats;
END $$;

-- Attendance changes for one event, newest first, from the audit. Actors appear by member name,
-- or by sign-in email for a dashboard account without a member record.
CREATE FUNCTION private.list_attendance_history(p_actor uuid, p_event uuid, p_offset integer, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_committee uuid; v_rows jsonb; v_total integer;
BEGIN
  SELECT committee_id INTO v_committee FROM public.events WHERE id = p_event;
  IF v_committee IS NULL OR NOT private.can_in_committee(p_actor, 'registrations.view', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 100000 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 101 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT count(*) INTO v_total FROM private.uc02_audit a
  WHERE a.event_id = p_event AND a.action LIKE 'attendance.%';
  SELECT coalesce(jsonb_agg(x ORDER BY x."occurredAt" DESC, x.id DESC), '[]') INTO v_rows FROM (
    SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.changes AS details,
      CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END AS actor,
      coalesce(a.actor_user_id = r.member_id, false) AS "selfService",
      r.attendee_name AS participant
    FROM private.uc02_audit a
    LEFT JOIN public.registrations r ON r.id = a.registration_id
    LEFT JOIN public.members m ON m.id = a.actor_user_id
    LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
    WHERE a.event_id = p_event AND a.action LIKE 'attendance.%'
    ORDER BY a.occurred_at DESC, a.id DESC OFFSET p_offset LIMIT p_limit
  ) x;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Ownership and grants: the NOLOGIN executor owns every routine; the runtime may call only the
--    API-facing ones; browser roles and maintenance get nothing.
-- ---------------------------------------------------------------------------------------------
DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'private'::regnamespace
    AND proname IN ('attendance_state', 'member_pass_code', 'attendance_row_matches', 'record_member_checkin',
      'manage_attendance_session', 'manage_event_checkin', 'confirm_member_attendance', 'get_member_event',
      'issue_member_pass', 'scan_member_pass', 'list_event_attendance', 'list_attendance_history') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION private.manage_attendance_session(uuid, uuid, text, text, timestamptz, timestamptz, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.manage_event_checkin(uuid, uuid, text, text, timestamptz) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.confirm_member_attendance(uuid, uuid, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.get_member_event(uuid, uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.issue_member_pass(uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.scan_member_pass(uuid, uuid, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.list_event_attendance(uuid, uuid, text, text, integer, integer, boolean, text) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.list_attendance_history(uuid, uuid, integer, integer) TO app_runtime;

-- Self-check: the release fails here rather than shipping a wrong grant.
DO $$ BEGIN
  IF private.core_schema_version() <> 41
     OR NOT has_function_privilege('app_runtime', 'private.manage_attendance_session(uuid,uuid,text,text,timestamptz,timestamptz,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.manage_event_checkin(uuid,uuid,text,text,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.confirm_member_attendance(uuid,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_member_event(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.issue_member_pass(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.scan_member_pass(uuid,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.list_event_attendance(uuid,uuid,text,text,integer,integer,boolean,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.list_attendance_history(uuid,uuid,integer,integer)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.record_member_checkin(uuid,uuid,text,text,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.member_pass_code(uuid,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.issue_member_pass(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.scan_member_pass(uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('app_maintenance', 'private.list_attendance_history(uuid,uuid,integer,integer)', 'EXECUTE')
     OR has_table_privilege('app_runtime', 'private.member_pass_keys', 'SELECT')
     OR has_table_privilege('authenticated', 'private.member_pass_keys', 'SELECT')
     OR NOT (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'private.member_pass_keys'::regclass)
     OR (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'private.member_pass_keys'::regclass) <> 'uc02_routine_owner' THEN
    RAISE EXCEPTION '0041 self-check failed';
  END IF;
END $$;
