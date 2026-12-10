-- 0058: attendance, communications and certificates on registration forms (owner request
-- 2026-12-10, ADR 0047, phase 2 of ADR 0046). Requires 0057.
--
-- The three engines that act on registrations are re-keyed on the registration form, the common
-- integration point. An event's routines stay, as wrappers over its form, so existing events keep
-- their behaviour, data and contracts. A form without an event carries its own activity (start,
-- end, location) and may take attendance.
--
-- 1. Permissions (area "attendance", five keys backfilled from the registrations keys), audit.
-- 2. Context: activity details on forms, the completion mark on registrations, form_activity, and
--    the trigger that keeps every engine row's event equal to its form's event.
-- 3. Attendance: sessions per form; the form_attendance_* engine; the event routines as wrappers.
-- 4. Communications: settings, reminder rules and campaigns per form; review emails.
-- 5. Certificates: settings with a rule per form; form batches; automatic issuing on acceptance,
--    attendance or completion.
-- 6. Responses: the completion mark, the waitlist head; members' own registrations.
-- 7. Grants and self-check.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 58 $$;

-- =============================================================================================
-- 1. Permissions and audit
-- =============================================================================================

ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates', 'statistics', 'event_communications', 'media',
    'forms', 'attendance'));

INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('attendance.view', 'attendance', 'View attendance',
    'See check-in sessions, attendance lists, statistics and the attendance history of events and forms.', true, 160),
  ('attendance.configure', 'attendance', 'Run check-in',
    'Choose the attendance mode, and open, schedule, pause, resume and close check-in.', true, 161),
  ('attendance.scan', 'attendance', 'Scan member passes',
    'Check members in by scanning their check-in pass.', true, 162),
  ('attendance.record', 'attendance', 'Record attendance by hand',
    'Record or correct attendance with a reason.', true, 163),
  ('attendance.export', 'attendance', 'Export attendance',
    'Download attendance lists as CSV or Excel.', true, 164);

-- Whoever reads or manages registrations reads or runs attendance, with the same scope; a level or
-- group holds each new key once, with the broadest scope of its sources.
CREATE TEMP TABLE attendance_backfill (old_key text, new_key text);
INSERT INTO attendance_backfill VALUES ('registrations.view', 'attendance.view'),
  ('registrations.view', 'attendance.export'), ('registrations.manage', 'attendance.view'),
  ('registrations.manage', 'attendance.configure'), ('registrations.manage', 'attendance.scan'),
  ('registrations.manage', 'attendance.record');
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, b.new_key, CASE WHEN bool_or(a.scope = 'all') THEN 'all' ELSE 'own' END
  FROM private.access_level_permissions a JOIN attendance_backfill b ON b.old_key = a.permission
  GROUP BY a.access_level, b.new_key
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, b.new_key, CASE WHEN bool_or(g.scope = 'all') THEN 'all' ELSE 'own' END,
    (array_agg(g.granted_by ORDER BY g.scope))[1]
  FROM private.group_permissions g JOIN attendance_backfill b ON b.old_key = g.permission
  GROUP BY g.committee_id, g.team_id, b.new_key
  ON CONFLICT DO NOTHING;
DROP TABLE attendance_backfill;

-- The communications and certificate keys keep their names and now cover forms too.
UPDATE private.permission_catalog SET description_en = replace(description_en, 'an event''s', 'an event''s or a form''s')
WHERE key LIKE 'events.comms\_%' AND description_en LIKE '%an event''s%';
UPDATE private.permission_catalog SET description_en = 'Issue certificates for events, projects and registration forms, '
  || 'to their participants or selected responses.'
WHERE key = 'certificates.issue_linked';

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''registration.completed'', ''registration.uncompleted''))';
END $$;

-- =============================================================================================
-- 2. Context
-- =============================================================================================

-- A form without an event carries its own activity; an event's form takes it from the event.
ALTER TABLE private.registration_forms
  ADD COLUMN activity_starts_at timestamptz,
  ADD COLUMN activity_ends_at timestamptz,
  ADD COLUMN activity_location text CHECK (activity_location IS NULL
    OR (char_length(btrim(activity_location)) BETWEEN 1 AND 200 AND activity_location !~ '[[:cntrl:]]')),
  ADD COLUMN attendance_enabled boolean NOT NULL DEFAULT false;
-- Every event has always taken attendance.
UPDATE private.registration_forms SET attendance_enabled = true WHERE event_id IS NOT NULL;
ALTER TABLE private.registration_forms
  ADD CONSTRAINT registration_forms_activity_check
    CHECK (activity_ends_at IS NULL OR (activity_starts_at IS NOT NULL AND activity_ends_at >= activity_starts_at)),
  ADD CONSTRAINT registration_forms_event_activity_check
    CHECK (event_id IS NULL OR (activity_starts_at IS NULL AND activity_ends_at IS NULL
      AND activity_location IS NULL AND attendance_enabled));

-- The completion mark (ADR 0047): set on a confirmed response by organizers; a record of what
-- happened, so it neither changes the response's status nor blocks a later change of status.
ALTER TABLE public.registrations
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN completed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD CONSTRAINT registrations_completed_by_check CHECK (completed_by IS NULL OR completed_at IS NOT NULL);

-- When and where a form's activity takes place, and what it is called (for emails, check-in and
-- certificates). An event's: its date (an event has no end) and location.
CREATE FUNCTION private.form_activity(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN (SELECT jsonb_build_object('startsAt', e.event_date,
      'endsAt', e.event_date, 'location', e.location, 'title', e.title) FROM public.events e WHERE e.id = f.event_id)
    ELSE jsonb_build_object('startsAt', f.activity_starts_at,
      'endsAt', coalesce(f.activity_ends_at, f.activity_starts_at), 'location', f.activity_location,
      'title', coalesce(nullif(btrim(f.title_en), ''), nullif(btrim(f.title_ar), ''))) END;
$$;

-- Whether a form may take attendance now: an event's while the event is public; another form's
-- while it is published or closed (registration over, attendance continuing) and has attendance on.
CREATE FUNCTION private.form_attendance_live(f private.registration_forms) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN EXISTS (SELECT 1 FROM public.events e WHERE e.id = f.event_id
      AND e.archived_at IS NULL AND e.status IN ('published', 'full'))
    ELSE f.attendance_enabled AND f.status IN ('published', 'closed') END;
$$;

-- Every engine row names its form; where it also keeps event_id, that is derived from the form,
-- never chosen. A legacy caller that gives only the event gets its event's form.
CREATE FUNCTION private.form_context_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event uuid; v_form uuid;
BEGIN
  IF NEW.form_id IS NULL AND NEW.event_id IS NOT NULL THEN
    SELECT id INTO v_form FROM private.registration_forms WHERE event_id = NEW.event_id;
    NEW.form_id := v_form;
  END IF;
  IF NEW.form_id IS NOT NULL THEN
    SELECT event_id INTO v_event FROM private.registration_forms WHERE id = NEW.form_id;
    IF NEW.event_id IS NULL THEN NEW.event_id := v_event;
    ELSIF NEW.event_id IS DISTINCT FROM v_event THEN
      RAISE EXCEPTION '% row does not match its form''s event', TG_TABLE_NAME USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- An event's form takes attendance from the start (redefines 0057's trigger function).
CREATE OR REPLACE FUNCTION private.event_create_form() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := gen_random_uuid();
BEGIN
  INSERT INTO private.registration_forms (id, committee_id, event_id, status, published_version, attendance_enabled)
  VALUES (v_form, NEW.committee_id, NEW.id, 'published', 1, true);
  INSERT INTO private.registration_form_versions (form_id, version, structure) VALUES (v_form, 1, '{"items": []}'::jsonb);
  RETURN NULL;
END $$;

-- =============================================================================================
-- 3. Attendance
-- =============================================================================================

-- The session belongs to the form (an event's session to the event's form).
ALTER TABLE private.event_checkin_sessions
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE CASCADE;
UPDATE private.event_checkin_sessions s SET form_id = f.id
FROM private.registration_forms f WHERE f.event_id = s.event_id;
ALTER TABLE private.event_checkin_sessions ALTER COLUMN form_id SET NOT NULL;
ALTER TABLE private.event_checkin_sessions DROP CONSTRAINT event_checkin_sessions_pkey;
ALTER TABLE private.event_checkin_sessions ADD PRIMARY KEY (form_id);
ALTER TABLE private.event_checkin_sessions ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE private.event_checkin_sessions ADD CONSTRAINT event_checkin_sessions_event_key UNIQUE (event_id);
CREATE TRIGGER event_checkin_sessions_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.event_checkin_sessions FOR EACH ROW EXECUTE FUNCTION private.form_context_event();
COMMENT ON TABLE private.event_checkin_sessions IS
  'The attendance session of a registration form (ADR 0047); an event''s is its form''s. Historical name.';

-- Links a member's verified guest registration in a form to their account (as 0030 does for events).
CREATE FUNCTION private.form_link_member(p_actor uuid, p_form uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_email text; v_registration uuid; f private.registration_forms%ROWTYPE;
BEGIN
  SELECT lower(email) INTO v_email FROM private.access_auth_users
  WHERE id = p_actor AND email_confirmed_at IS NOT NULL;
  IF v_email IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form AND member_id IS NULL
      AND attendee_email = v_email AND status IN ('pending', 'confirmed', 'waitlisted')) THEN
    RETURN false;
  END IF;
  -- Canonical lock order: event, form, then registration.
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  PERFORM 1 FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form AND member_id = p_actor
      AND status IN ('pending', 'confirmed', 'waitlisted')) THEN
    RETURN false;
  END IF;
  SELECT id INTO v_registration FROM public.registrations
  WHERE form_id = p_form AND member_id IS NULL AND attendee_email = v_email
    AND status IN ('pending', 'confirmed', 'waitlisted')
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.registrations SET member_id = p_actor WHERE id = v_registration;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, v_registration, 'authenticated', p_actor, 'registration.member_linked',
    jsonb_build_object('via', 'confirmed_email', 'formId', p_form));
  RETURN true;
END $$;

-- Records a verified check-in. Callers have locked the context, found the session live and
-- verified the code or the member's pass. Registration-required attendance accepts only a confirmed
-- seat; open attendance admits everyone else as a walk-in. A retry is a read, never a write.
CREATE FUNCTION private.form_record_checkin(p_member uuid, p_form uuid, p_mode text, p_method text,
  p_recorder uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_registration public.registrations%ROWTYPE; f private.registration_forms%ROWTYPE;
  v_now timestamptz := clock_timestamp(); v_id uuid; v_email text; v_name text; v_waitlisted boolean;
BEGIN
  v_profile := private.get_member_profile(p_member);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  PERFORM private.form_link_member(p_member, p_form);
  SELECT * INTO v_registration FROM public.registrations
  WHERE form_id = p_form AND member_id = p_member AND status IN ('confirmed', 'waitlisted') FOR UPDATE;
  IF v_registration.id IS NOT NULL AND v_registration.attended THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_registration.checked_in_at,
      'alreadyAttended', true, 'walkIn', v_registration.walk_in);
  END IF;
  IF v_registration.id IS NOT NULL AND v_registration.status = 'confirmed' THEN
    UPDATE public.registrations SET attended = true, checked_in_at = v_now, checkin_method = p_method
    WHERE id = v_registration.id;
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (f.committee_id, f.event_id, v_registration.id, 'authenticated', p_recorder,
      CASE WHEN v_registration.walk_in THEN 'attendance.walk_in'
           WHEN p_method = 'pass' THEN 'attendance.pass_scanned' ELSE 'attendance.confirmed' END,
      jsonb_build_object('checkedInAt', v_now, 'method', p_method, 'formId', p_form));
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_now, 'alreadyAttended', false,
      'walkIn', v_registration.walk_in);
  END IF;
  -- A response awaiting review is neither a seat nor a walk-in: the organizers decide it first.
  IF v_registration.id IS NULL AND EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form
      AND member_id = p_member AND status = 'pending') THEN
    RETURN jsonb_build_object('code', 'PENDING_REVIEW');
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
      INSERT INTO public.registrations (form_id, event_id, member_id, attendee_name, attendee_email, attendee_phone,
        status, walk_in, attended, checked_in_at, checkin_method)
      VALUES (p_form, f.event_id, p_member, v_name, v_email, v_profile->>'phone', 'confirmed', true, true, v_now,
        p_method)
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      -- Another active registration holds this email without being linked to the member.
      RETURN jsonb_build_object('code', CASE WHEN EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form
        AND attendee_email = v_email AND status = 'pending') THEN 'PENDING_REVIEW' ELSE 'CONFLICT' END);
    END;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, v_id, 'authenticated', p_recorder, 'attendance.walk_in',
    jsonb_build_object('checkedInAt', v_now, 'method', p_method, 'fromWaitlist', v_waitlisted, 'formId', p_form));
  RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_now, 'alreadyAttended', false, 'walkIn', true);
END $$;

-- Sessions and settings. Reading needs attendance.view or .configure over the form's committee
-- (the Society's forms need the Society scope); only .configure sees the live code and changes
-- anything.
CREATE FUNCTION private.form_attendance_session(p_actor uuid, p_form uuid, p_operation text,
  p_secret text, p_opens timestamptz, p_closes timestamptz, p_mode text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_now timestamptz := clock_timestamp(); v_state text; v_window bigint; v_manage boolean;
  v_opens timestamptz; v_mode text; v_live boolean;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_operation = 'read' THEN
    IF NOT (private.form_can(p_actor, 'attendance.view', f.committee_id)
        OR private.form_can(p_actor, 'attendance.configure', f.committee_id)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    v_manage := private.form_can(p_actor, 'attendance.configure', f.committee_id);
    SELECT * INTO v_session FROM private.event_checkin_sessions WHERE form_id = p_form;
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
      'codeMinutes', 3, 'canManage', v_manage,
      'canScan', private.form_can(p_actor, 'attendance.scan', f.committee_id),
      'canRecord', private.form_can(p_actor, 'attendance.record', f.committee_id),
      'canExport', private.form_can(p_actor, 'attendance.export', f.committee_id),
      'available', private.form_attendance_live(f), 'activity', private.form_activity(f),
      'formId', f.id, 'eventId', f.event_id);
  END IF;

  IF NOT private.form_lock(p_actor, 'attendance.configure', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_operation IS NULL OR p_operation NOT IN ('open', 'rotate', 'pause', 'resume', 'close', 'set_mode') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  -- Canonical lock order: event, then form.
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  v_live := private.form_attendance_live(f);
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE form_id = p_form FOR UPDATE;
  v_state := private.attendance_state(v_session.is_open, v_session.opens_at, v_session.closes_at,
    v_session.paused_at, v_now);

  IF p_operation = 'set_mode' THEN
    IF p_mode IS NULL OR p_mode NOT IN ('open', 'registration_required') THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'mode');
    END IF;
    IF f.status = 'archived' OR (f.event_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.events WHERE id = f.event_id AND archived_at IS NOT NULL)) THEN
      RETURN jsonb_build_object('code', 'INVALID_TRANSITION');
    END IF;
    v_mode := coalesce(v_session.mode, 'registration_required');
    IF v_mode <> p_mode THEN
      INSERT INTO private.event_checkin_sessions (form_id, mode) VALUES (p_form, p_mode)
      ON CONFLICT (form_id) DO UPDATE SET mode = excluded.mode;
      INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
      VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'attendance.settings_changed',
        jsonb_build_object('mode', p_mode, 'previousMode', v_mode, 'formId', p_form));
    END IF;
    RETURN private.form_attendance_session(p_actor, p_form, 'read', NULL, NULL, NULL, NULL);
  END IF;

  IF p_operation <> 'close' AND NOT v_live THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF p_operation IN ('rotate', 'pause', 'resume') AND v_state = 'closed' THEN
    RETURN jsonb_build_object('code', 'CHECKIN_CLOSED');
  END IF;
  -- Pausing a paused session or resuming a running one changes nothing.
  IF (p_operation = 'pause' AND v_state = 'paused') OR (p_operation = 'resume' AND v_state <> 'paused') THEN
    RETURN private.form_attendance_session(p_actor, p_form, 'read', NULL, NULL, NULL, NULL);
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
    INSERT INTO private.event_checkin_sessions (form_id, is_open, opens_at, closes_at, paused_at, code_secret)
    VALUES (p_form, true, v_opens, p_closes, NULL, p_secret)
    ON CONFLICT (form_id) DO UPDATE SET is_open = true, opens_at = excluded.opens_at,
      closes_at = excluded.closes_at,
      -- Changing an open session's times keeps its pause and its secret: codes on screen stay valid.
      paused_at = CASE WHEN v_state = 'closed' THEN NULL ELSE event_checkin_sessions.paused_at END,
      code_secret = CASE WHEN v_state = 'closed' THEN excluded.code_secret ELSE event_checkin_sessions.code_secret END;
  ELSIF p_operation = 'rotate' THEN
    UPDATE private.event_checkin_sessions SET code_secret = p_secret WHERE form_id = p_form;
  ELSIF p_operation = 'pause' THEN
    UPDATE private.event_checkin_sessions SET paused_at = v_now WHERE form_id = p_form;
  ELSIF p_operation = 'resume' THEN
    -- A new secret on resume: no code shown before the pause works after it.
    UPDATE private.event_checkin_sessions SET paused_at = NULL, code_secret = p_secret WHERE form_id = p_form;
  ELSE
    INSERT INTO private.event_checkin_sessions (form_id, is_open) VALUES (p_form, false)
    ON CONFLICT (form_id) DO UPDATE SET is_open = false, opens_at = NULL, closes_at = NULL,
      paused_at = NULL, code_secret = NULL;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'attendance.session_changed',
    jsonb_build_object('operation', p_operation,
      'opensAt', CASE WHEN p_operation = 'open' THEN v_opens END,
      'closesAt', CASE WHEN p_operation = 'open' THEN p_closes END, 'formId', p_form));
  RETURN private.form_attendance_session(p_actor, p_form, 'read', NULL, NULL, NULL, NULL);
END $$;

-- The member's own check-in state for a form (it links their verified guest registration, so it
-- writes). An event's form keeps the event's answer shape; the activity is added.
CREATE FUNCTION private.form_member_attendance(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_registration public.registrations%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_state text; f private.registration_forms%ROWTYPE;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_attendance_live(f) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  PERFORM private.form_link_member(p_actor, p_form);
  SELECT * INTO v_registration FROM public.registrations
  WHERE form_id = p_form AND member_id = p_actor AND status IN ('pending', 'confirmed', 'waitlisted')
  ORDER BY (status = 'pending'), registered_at DESC LIMIT 1;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE form_id = p_form;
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
    'closesAt', CASE WHEN v_state <> 'closed' THEN v_session.closes_at END,
    'formId', f.id, 'eventId', f.event_id, 'title', private.form_title(f), 'activity', private.form_activity(f));
END $$;

-- A member scans the live code shown by the organizers.
CREATE FUNCTION private.form_confirm_attendance(p_actor uuid, p_form uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; f private.registration_forms%ROWTYPE; v_registration public.registrations%ROWTYPE;
  v_session private.event_checkin_sessions%ROWTYPE; v_now timestamptz := clock_timestamp(); v_window bigint;
  v_state text; v_mode text;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF NOT private.form_attendance_live(f) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  PERFORM private.form_link_member(p_actor, p_form);
  SELECT * INTO v_registration FROM public.registrations
  WHERE form_id = p_form AND member_id = p_actor AND status IN ('confirmed', 'waitlisted');
  -- A retry is a read of the original successful result, never another write.
  IF v_registration.id IS NOT NULL AND v_registration.attended THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'checkedInAt', v_registration.checked_in_at,
      'alreadyAttended', true, 'walkIn', v_registration.walk_in);
  END IF;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE form_id = p_form;
  v_mode := coalesce(v_session.mode, 'registration_required');
  IF v_mode <> 'open' THEN
    IF v_registration.id IS NULL THEN
      RETURN jsonb_build_object('code', CASE WHEN EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form
        AND member_id = p_actor AND status = 'pending') THEN 'PENDING_REVIEW' ELSE 'NOT_REGISTERED' END);
    END IF;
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
  RETURN private.form_record_checkin(p_actor, p_form, v_mode, 'qr', p_actor);
END $$;

-- An organizer scans a member's pass (attendance.scan).
CREATE FUNCTION private.form_scan_pass(p_actor uuid, p_form uuid, p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_session private.event_checkin_sessions%ROWTYPE;
  v_registration public.registrations%ROWTYPE; v_now timestamptz := clock_timestamp(); v_window bigint;
  v_state text; v_mode text; v_match text[]; v_member uuid; v_code text; v_name text;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_lock(p_actor, 'attendance.scan', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_token IS NULL OR char_length(p_token) > 200 THEN RETURN jsonb_build_object('code', 'INVALID_PASS'); END IF;
  v_match := regexp_match(p_token,
    '^ESSQU-P1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{32})$');
  IF v_match IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_PASS'); END IF;
  v_member := v_match[1]::uuid;
  v_code := v_match[2];
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF NOT private.form_attendance_live(f) THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  SELECT * INTO v_session FROM private.event_checkin_sessions WHERE form_id = p_form;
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
    PERFORM private.form_link_member(v_member, p_form);
    SELECT * INTO v_registration FROM public.registrations
    WHERE form_id = p_form AND member_id = v_member AND status IN ('confirmed', 'waitlisted');
    IF v_registration.id IS NULL THEN
      RETURN jsonb_build_object('code', CASE WHEN EXISTS (SELECT 1 FROM public.registrations WHERE form_id = p_form
        AND member_id = v_member AND status = 'pending') THEN 'PENDING_REVIEW' ELSE 'NOT_REGISTERED' END,
        'name', v_name);
    END IF;
    IF v_registration.status <> 'confirmed' THEN RETURN jsonb_build_object('code', 'WAITLISTED', 'name', v_name); END IF;
  END IF;
  RETURN private.form_record_checkin(v_member, p_form, v_mode, 'pass', p_actor)
    || jsonb_build_object('name', v_name);
END $$;

-- The dashboard list (statistics, filters, export). Reading needs attendance.view; exporting
-- attendance.export.
CREATE FUNCTION private.form_attendance_list(p_actor uuid, p_form uuid, p_filter text, p_search text,
  p_offset integer, p_limit integer, p_export boolean DEFAULT false, p_format text DEFAULT 'csv') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_rows jsonb; v_total integer; v_stats jsonb;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_lock(p_actor, CASE WHEN p_export THEN 'attendance.export' ELSE 'attendance.view' END,
      f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR SHARE; END IF;
  PERFORM 1 FROM private.registration_forms WHERE id = p_form FOR SHARE;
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
  INTO v_stats FROM public.registrations WHERE form_id = p_form;
  SELECT count(*) INTO v_total FROM public.registrations r
  WHERE r.form_id = p_form AND private.attendance_row_matches(r.status, r.attended, r.walk_in,
    r.attendee_name, r.attendee_email, p_filter, p_search);
  IF p_export AND v_total > 10000 THEN RETURN jsonb_build_object('code', 'EXPORT_LIMIT'); END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY lower(x.name), x.email, x.id), '[]') INTO v_rows FROM (
    SELECT r.id, r.attendee_name AS name, r.attendee_email AS email, r.status, r.attended,
      r.checked_in_at AS "checkedInAt", r.registered_at AS "registeredAt", r.checkin_method AS method,
      r.member_id IS NOT NULL AS "hasAccount", r.walk_in AS "walkIn", r.completed_at AS "completedAt"
    FROM public.registrations r
    WHERE r.form_id = p_form AND private.attendance_row_matches(r.status, r.attended, r.walk_in,
      r.attendee_name, r.attendee_email, p_filter, p_search)
    ORDER BY lower(r.attendee_name), r.attendee_email, r.id OFFSET p_offset LIMIT p_limit
  ) x;
  IF p_export THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'attendance.exported',
      jsonb_build_object('rowCount', v_total, 'filter', p_filter, 'format', p_format, 'formId', p_form));
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total) || v_stats;
END $$;

-- Attendance changes for one form, newest first, from the audit: an event's rows by event, every
-- form's by its formId.
CREATE INDEX uc02_audit_form_attendance_idx ON private.uc02_audit ((changes ->> 'formId'), occurred_at)
  WHERE event_id IS NULL AND action LIKE 'attendance.%';
CREATE FUNCTION private.form_attendance_history(p_actor uuid, p_form uuid, p_offset integer, p_limit integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_rows jsonb; v_total integer;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'attendance.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 100000 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 101 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT count(*) INTO v_total FROM private.uc02_audit a
  WHERE a.action LIKE 'attendance.%'
    AND ((f.event_id IS NOT NULL AND a.event_id = f.event_id)
      OR (f.event_id IS NULL AND a.changes ->> 'formId' = p_form::text));
  SELECT coalesce(jsonb_agg(x ORDER BY x."occurredAt" DESC, x.id DESC), '[]') INTO v_rows FROM (
    SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.changes AS details,
      CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END AS actor,
      coalesce(a.actor_user_id = r.member_id, false) AS "selfService",
      r.attendee_name AS participant
    FROM private.uc02_audit a
    LEFT JOIN public.registrations r ON r.id = a.registration_id
    LEFT JOIN public.members m ON m.id = a.actor_user_id
    LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
    WHERE a.action LIKE 'attendance.%'
      AND ((f.event_id IS NOT NULL AND a.event_id = f.event_id)
      OR (f.event_id IS NULL AND a.changes ->> 'formId' = p_form::text))
    ORDER BY a.occurred_at DESC, a.id DESC OFFSET p_offset LIMIT p_limit
  ) x;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total);
END $$;

-- Organizer-recorded attendance and corrections, with a fixed reason (attendance.record).
CREATE FUNCTION private.form_manual_attendance(p_actor uuid, p_form uuid, p_registration uuid,
  p_attended boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_registration public.registrations%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_lock(p_actor, 'attendance.record', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF p_attended IS NULL OR p_reason IS NULL
     OR (p_attended AND p_reason NOT IN ('qr_unavailable', 'no_account', 'organizer_verified'))
     OR (NOT p_attended AND p_reason NOT IN ('recorded_in_error', 'not_present')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF NOT private.form_attendance_live(f) THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  SELECT * INTO v_registration FROM public.registrations
  WHERE id = p_registration AND form_id = p_form AND status IN ('confirmed', 'waitlisted') FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF v_registration.status <> 'confirmed' THEN RETURN jsonb_build_object('code', 'WAITLISTED'); END IF;
  IF v_registration.member_id = p_actor THEN RETURN jsonb_build_object('code', 'SELF_CHECKIN'); END IF;
  IF v_registration.attended = p_attended THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'attended', p_attended,
      'checkedInAt', v_registration.checked_in_at, 'unchanged', true);
  END IF;
  UPDATE public.registrations SET attended = p_attended,
    checked_in_at = CASE WHEN p_attended THEN v_now END,
    checkin_method = CASE WHEN p_attended THEN 'manual' END
  WHERE id = v_registration.id;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, v_registration.id, 'authenticated', p_actor,
    CASE WHEN p_attended THEN 'attendance.manual_confirmed' ELSE 'attendance.manual_reverted' END,
    jsonb_build_object('reason', p_reason, 'previousMethod', v_registration.checkin_method, 'formId', p_form));
  RETURN jsonb_build_object('code', 'SUCCESS', 'attended', p_attended,
    'checkedInAt', CASE WHEN p_attended THEN v_now END, 'unchanged', false);
END $$;

-- The event routines, unchanged in signature and answers, over the event's form.
CREATE FUNCTION private.event_form_id(p_event uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT id FROM private.registration_forms WHERE event_id = p_event;
$$;

CREATE OR REPLACE FUNCTION private.manage_attendance_session(p_actor uuid, p_event uuid, p_operation text,
  p_secret text, p_opens timestamptz, p_closes timestamptz, p_mode text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_attendance_session(p_actor, v_form, p_operation, p_secret, p_opens, p_closes, p_mode);
END $$;

-- The 0030 contract, for the previous Core release: open now, rotate, close and read.
CREATE OR REPLACE FUNCTION private.manage_event_checkin(p_actor uuid, p_event uuid, p_operation text,
  p_secret text, p_closes timestamp with time zone) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_operation IS NULL OR p_operation NOT IN ('read', 'open', 'rotate', 'close') THEN
    IF NOT EXISTS (SELECT 1 FROM private.registration_forms f WHERE f.event_id = p_event
        AND private.form_lock(p_actor, 'attendance.configure', f.committee_id)) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  RETURN private.manage_attendance_session(p_actor, p_event, p_operation, p_secret, NULL, p_closes, NULL);
END $$;

CREATE OR REPLACE FUNCTION private.confirm_member_attendance(p_actor uuid, p_event uuid, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_form uuid := private.event_form_id(p_event);
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_confirm_attendance(p_actor, v_form, p_code);
END $$;

CREATE OR REPLACE FUNCTION private.get_member_event(p_actor uuid, p_event uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_form uuid := private.event_form_id(p_event); v_result jsonb;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_result := private.form_member_attendance(p_actor, v_form);
  -- The event answer never reported pending registrations (an event's form is automatic).
  IF v_result -> 'registration' ->> 'status' = 'pending' THEN
    v_result := jsonb_set(v_result, '{registration}', 'null'::jsonb);
  END IF;
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION private.scan_member_pass(p_actor uuid, p_event uuid, p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_scan_pass(p_actor, v_form, p_token);
END $$;

CREATE OR REPLACE FUNCTION private.list_event_attendance(p_actor uuid, p_event uuid, p_filter text, p_search text,
  p_offset integer, p_limit integer, p_export boolean DEFAULT false, p_format text DEFAULT 'csv') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_attendance_list(p_actor, v_form, p_filter, p_search, p_offset, p_limit, p_export, p_format);
END $$;

CREATE OR REPLACE FUNCTION private.list_attendance_history(p_actor uuid, p_event uuid, p_offset integer,
  p_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_attendance_history(p_actor, v_form, p_offset, p_limit);
END $$;

CREATE OR REPLACE FUNCTION private.record_manual_attendance(p_actor uuid, p_event uuid, p_registration uuid,
  p_attended boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_manual_attendance(p_actor, v_form, p_registration, p_attended, p_reason);
END $$;

CREATE OR REPLACE FUNCTION private.record_member_checkin(p_member uuid, p_event uuid, p_mode text, p_method text,
  p_recorder uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN private.form_record_checkin(p_member, private.event_form_id(p_event), p_mode, p_method, p_recorder);
END $$;


-- =============================================================================================
-- 4. Communications
-- =============================================================================================

-- Settings per form and kind; reminder rules per form; campaigns name their form (an event's
-- campaigns their event's form). The review kinds join the vocabulary; the event-only kinds
-- (date_changed, location_changed, cancellation, postponed, reopened) stay for event forms.
ALTER TABLE private.event_comm_settings
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE CASCADE;
UPDATE private.event_comm_settings s SET form_id = f.id FROM private.registration_forms f WHERE f.event_id = s.event_id;
ALTER TABLE private.event_comm_settings ALTER COLUMN form_id SET NOT NULL;
ALTER TABLE private.event_comm_settings DROP CONSTRAINT event_comm_settings_pkey;
ALTER TABLE private.event_comm_settings ADD PRIMARY KEY (form_id, kind);
ALTER TABLE private.event_comm_settings ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE private.event_comm_settings ADD CONSTRAINT event_comm_settings_event_kind_key UNIQUE (event_id, kind);
ALTER TABLE private.event_comm_settings DROP CONSTRAINT event_comm_settings_kind_check;
ALTER TABLE private.event_comm_settings ADD CONSTRAINT event_comm_settings_kind_check CHECK (kind IN ('date_changed',
  'location_changed', 'reminder', 'registration_confirmation', 'waitlist', 'promoted', 'cancellation', 'postponed',
  'reopened', 'announcement', 'attendance_reminder', 'post_event', 'submission_received', 'accepted', 'rejected'));
ALTER TABLE private.event_comm_settings DROP CONSTRAINT event_comm_settings_recipients_check;
ALTER TABLE private.event_comm_settings ADD CONSTRAINT event_comm_settings_recipients_check CHECK (recipients IN
  ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees', 'all', 'pending', 'rejected'));
CREATE TRIGGER event_comm_settings_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.event_comm_settings FOR EACH ROW EXECUTE FUNCTION private.form_context_event();

ALTER TABLE private.event_reminder_rules
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE CASCADE;
UPDATE private.event_reminder_rules r SET form_id = f.id FROM private.registration_forms f WHERE f.event_id = r.event_id;
ALTER TABLE private.event_reminder_rules ALTER COLUMN form_id SET NOT NULL;
ALTER TABLE private.event_reminder_rules ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE private.event_reminder_rules DROP CONSTRAINT event_reminder_rules_recipients_check;
ALTER TABLE private.event_reminder_rules ADD CONSTRAINT event_reminder_rules_recipients_check CHECK (recipients IN
  ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees', 'all', 'pending', 'rejected'));
CREATE INDEX event_reminder_rules_form_idx ON private.event_reminder_rules (form_id);
CREATE TRIGGER event_reminder_rules_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.event_reminder_rules FOR EACH ROW EXECUTE FUNCTION private.form_context_event();

ALTER TABLE private.email_campaigns
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE CASCADE;
UPDATE private.email_campaigns c SET form_id = f.id FROM private.registration_forms f WHERE f.event_id = c.event_id;
ALTER TABLE private.email_campaigns DROP CONSTRAINT email_campaigns_event_check;
ALTER TABLE private.email_campaigns ADD CONSTRAINT email_campaigns_event_check CHECK ((form_id IS NULL) = (event_kind IS NULL)
  AND (event_kind IS NULL) = (origin IS NULL));
ALTER TABLE private.email_campaigns DROP CONSTRAINT email_campaigns_event_kind_check;
ALTER TABLE private.email_campaigns ADD CONSTRAINT email_campaigns_event_kind_check CHECK (event_kind IS NULL
  OR event_kind IN ('date_changed', 'location_changed', 'reminder', 'registration_confirmation', 'waitlist', 'promoted',
    'cancellation', 'postponed', 'reopened', 'announcement', 'attendance_reminder', 'post_event', 'submission_received',
    'accepted', 'rejected'));
CREATE INDEX email_campaigns_form_idx ON private.email_campaigns (form_id, event_kind, created_at DESC)
  WHERE form_id IS NOT NULL;
CREATE TRIGGER email_campaigns_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.email_campaigns FOR EACH ROW EXECUTE FUNCTION private.form_context_event();
INSERT INTO private.email_templates (id, name, purpose, description, subject_en, subject_ar, design) VALUES
  ('0e000000-0000-4000-8000-000000000113', 'Form: registration received', 'event',
    'The default email for this kind of form communication.',
    'We received your registration: {{eventName}}', 'استلمنا تسجيلك: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"We received your registration","ar":"استلمنا تسجيلك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nThank you for registering for **{{eventName}}**. The organizers will review your registration and let you know.","ar":"عزيزنا {{recipientName}}،\n\nشكرًا لتسجيلك في **{{eventName}}**. سيراجع المنظمون تسجيلك ويبلغونك بالنتيجة."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View details","ar":"عرض التفاصيل"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000114', 'Form: registration accepted', 'event',
    'The default email for this kind of form communication.',
    'You''re accepted: {{eventName}}', 'تم قبولك: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Your registration is accepted","ar":"تم قبول تسجيلك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nGood news: your registration for **{{eventName}}** has been accepted.","ar":"عزيزنا {{recipientName}}،\n\nخبر سار: تم قبول تسجيلك في **{{eventName}}**."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View details","ar":"عرض التفاصيل"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000115', 'Form: registration not accepted', 'event',
    'The default email for this kind of form communication.',
    'About your registration: {{eventName}}', 'بخصوص تسجيلك: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"About your registration","ar":"بخصوص تسجيلك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nThank you for your interest in **{{eventName}}**. We are sorry that we cannot accept your registration this time.","ar":"عزيزنا {{recipientName}}،\n\nشكرًا لاهتمامك بـ **{{eventName}}**. نأسف لعدم تمكننا من قبول تسجيلك هذه المرة."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"button","type":"button","label":{"en":"View details","ar":"عرض التفاصيل"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb);
INSERT INTO private.email_template_versions (id, template_id, version, name, purpose, subject_en, subject_ar, design, fields)
  SELECT ('0e000000-0000-4000-8000-0000000002' || s.n)::uuid, t.id, 1, t.name, t.purpose, t.subject_en, t.subject_ar, t.design,
    s.fields
  FROM private.email_templates t JOIN (VALUES
  ('13', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('14', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('15', ARRAY['committeeName', 'customText', 'eventLink', 'eventName', 'recipientName'])) AS s(n, fields) ON t.id = ('0e000000-0000-4000-8000-0000000001' || s.n)::uuid;
UPDATE private.email_templates t SET published_version_id = v.id, published_revision = t.revision
  FROM private.email_template_versions v
  WHERE v.template_id = t.id AND v.version = 1 AND t.id::text IN ('0e000000-0000-4000-8000-000000000113',
    '0e000000-0000-4000-8000-000000000114', '0e000000-0000-4000-8000-000000000115');


-- The kinds, in order (the seeded template of a kind is …01NN for its position NN).
CREATE OR REPLACE FUNCTION private.event_comm_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['date_changed', 'location_changed', 'reminder', 'registration_confirmation', 'waitlist', 'promoted',
    'cancellation', 'postponed', 'reopened', 'announcement', 'attendance_reminder', 'post_event',
    'submission_received', 'accepted', 'rejected'];
$$;

-- The kinds an event's form alone may use.
CREATE FUNCTION private.form_comm_event_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['date_changed', 'location_changed', 'cancellation', 'postponed', 'reopened'];
$$;

-- The kinds sent automatically when a registration arrives or changes status.
CREATE FUNCTION private.form_comm_automatic_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['registration_confirmation', 'waitlist', 'promoted', 'submission_received', 'accepted', 'rejected'];
$$;

CREATE OR REPLACE FUNCTION private.event_comm_default_recipients(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind IN ('reminder', 'registration_confirmation', 'promoted', 'accepted') THEN 'confirmed'
    WHEN p_kind IN ('waitlist', 'reopened') THEN 'waitlisted' WHEN p_kind = 'attendance_reminder' THEN 'absentees'
    WHEN p_kind = 'post_event' THEN 'attendees' WHEN p_kind = 'submission_received' THEN 'pending'
    WHEN p_kind = 'rejected' THEN 'rejected' ELSE 'registered' END;
$$;

-- The people a form's email goes to, one per address, from the form's current responses.
-- registered: confirmed or waitlisted; absentees: confirmed and not checked in; walk-ins only count
-- as attendees; all: every response still open or decided (pending, confirmed, waitlisted, rejected).
CREATE FUNCTION private.form_comm_recipients(p_form uuid, p_group text, p_selected uuid[])
RETURNS TABLE (registration_id uuid, member_id uuid, email text, name text, status text)
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (k.email) k.id, k.member_id, k.email, k.name, k.status FROM (
    SELECT r.id, r.member_id, lower(btrim(coalesce(m.email, r.attendee_email))) AS email,
      btrim(coalesce(m.full_name, r.attendee_name)) AS name, r.status::text AS status, r.registered_at
    FROM public.registrations r LEFT JOIN public.members m ON m.id = r.member_id
    WHERE r.form_id = p_form AND r.status NOT IN ('superseded', 'withdrawn')
      AND CASE p_group
        WHEN 'confirmed' THEN r.status = 'confirmed' AND NOT r.walk_in
        WHEN 'waitlisted' THEN r.status = 'waitlisted'
        WHEN 'registered' THEN r.status IN ('confirmed', 'waitlisted') AND NOT r.walk_in
        WHEN 'attendees' THEN r.attended AND r.status = 'confirmed'
        WHEN 'absentees' THEN r.status = 'confirmed' AND NOT r.walk_in AND NOT r.attended
        WHEN 'all' THEN r.status IN ('pending', 'confirmed', 'waitlisted', 'rejected')
        WHEN 'pending' THEN r.status = 'pending'
        WHEN 'rejected' THEN r.status = 'rejected'
        WHEN 'selected' THEN r.id = ANY (coalesce(p_selected, '{}'))
        ELSE false END) k
  WHERE k.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' AND char_length(k.name) > 0
  ORDER BY k.email, k.registered_at;
$$;

CREATE OR REPLACE FUNCTION private.event_comm_recipients(p_event uuid, p_group text, p_selected uuid[])
RETURNS TABLE (registration_id uuid, member_id uuid, email text, name text, status text)
LANGUAGE sql STABLE AS $$
  SELECT * FROM private.form_comm_recipients(private.event_form_id(p_event), p_group, p_selected);
$$;

-- Who has already received an email: same form, same kind, same subject matter (dedupe key),
-- waiting or accepted. Failed, skipped and cancelled deliveries do not count.
-- What makes two emails of a kind the same (0052), also for a form without a date.
CREATE OR REPLACE FUNCTION private.event_comm_dedupe_key(p_kind text, p_date timestamptz, p_location text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_kind IN ('date_changed', 'reminder', 'attendance_reminder', 'postponed', 'reopened')
      THEN p_kind || ':' || coalesce(to_char(p_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'), 'undated')
    WHEN p_kind = 'location_changed' THEN p_kind || ':' || md5(coalesce(p_location, ''))
    WHEN p_kind = 'announcement' THEN NULL
    ELSE p_kind END;
$$;

CREATE FUNCTION private.form_comm_already_sent(p_form uuid, p_kind text, p_key text, p_email text, p_except uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_key IS NOT NULL AND EXISTS (SELECT 1 FROM private.email_campaigns c
    JOIN private.email_deliveries d ON d.campaign_id = c.id
    WHERE c.form_id = p_form AND c.event_kind = p_kind AND c.dedupe_key = p_key AND c.id IS DISTINCT FROM p_except
      AND d.email = p_email AND d.status IN ('pending', 'sending', 'accepted', 'delivered'));
$$;

CREATE OR REPLACE FUNCTION private.event_comm_already_sent(p_event uuid, p_kind text, p_key text, p_email text,
  p_except uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT private.form_comm_already_sent(private.event_form_id(p_event), p_kind, p_key, p_email, p_except);
$$;

-- The field of a send, setting or reminder specification that is malformed (null when none).
CREATE OR REPLACE FUNCTION private.event_comm_spec_problem(p_spec jsonb, p_rule boolean) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' THEN 'spec'
    WHEN NOT coalesce(p_spec ->> 'kind' = ANY (private.event_comm_kinds()), false) THEN 'kind'
    WHEN jsonb_typeof(p_spec -> 'templateId') IS DISTINCT FROM 'string'
      OR NOT (p_spec ->> 'templateId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN 'template'
    WHEN coalesce(p_spec ->> 'language', 'both') NOT IN ('en', 'ar', 'both') THEN 'language'
    WHEN NOT coalesce(p_spec ->> 'recipients' IN ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees',
        'all', 'pending', 'rejected')
      OR NOT p_rule AND p_spec ->> 'recipients' = 'selected', false) THEN 'recipients'
    WHEN p_spec ->> 'recipients' = 'selected' AND CASE WHEN jsonb_typeof(p_spec -> 'registrations') = 'array'
        THEN jsonb_array_length(p_spec -> 'registrations') NOT BETWEEN 1 AND 2000
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_spec -> 'registrations') x WHERE jsonb_typeof(x) <> 'string'
            OR NOT (x #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        ELSE true END THEN 'registrations'
    WHEN coalesce(jsonb_typeof(p_spec -> 'subjectEn'), 'null') NOT IN ('null', 'string')
      OR coalesce(jsonb_typeof(p_spec -> 'subjectAr'), 'null') NOT IN ('null', 'string')
      OR char_length(btrim(p_spec ->> 'subjectEn')) > 200 OR char_length(btrim(p_spec ->> 'subjectAr')) > 200 THEN 'subject'
    WHEN coalesce(jsonb_typeof(p_spec -> 'customTextEn'), 'null') NOT IN ('null', 'string')
      OR coalesce(jsonb_typeof(p_spec -> 'customTextAr'), 'null') NOT IN ('null', 'string')
      OR char_length(btrim(p_spec ->> 'customTextEn')) > 2000 OR char_length(btrim(p_spec ->> 'customTextAr')) > 2000
      THEN 'customText'
    WHEN coalesce(jsonb_typeof(p_spec -> 'resend'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'draft'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'enabled'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'pendingChange'), 'boolean') <> 'boolean' THEN 'spec'
    END;
$$;

-- A form's previous date and location (only an event's form has them).
CREATE FUNCTION private.form_comm_previous(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN private.event_comm_previous(f.event_id) ELSE '{}'::jsonb END;
$$;

-- Whether a form's emails may go out: an event's while the event is neither a draft nor archived;
-- another form's while it is published or closed.
CREATE FUNCTION private.form_comm_available(f private.registration_forms) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN EXISTS (SELECT 1 FROM public.events e WHERE e.id = f.event_id
      AND e.archived_at IS NULL AND e.status <> 'draft')
    ELSE f.status IN ('published', 'closed') END;
$$;

-- The statuses a registration may have for one of a form's emails to still go to it.
CREATE FUNCTION private.form_comm_statuses(p_kind text, p_group text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind = 'submission_received' THEN ARRAY['pending', 'confirmed', 'waitlisted']
    WHEN p_kind = 'rejected' OR p_group = 'rejected' THEN ARRAY['rejected']
    WHEN p_group = 'pending' THEN ARRAY['pending']
    WHEN p_group = 'all' THEN ARRAY['pending', 'confirmed', 'waitlisted', 'rejected']
    ELSE ARRAY['confirmed', 'waitlisted'] END;
$$;

-- Queues a form email's deliveries: its recipients now, minus anyone who already received the
-- same email unless p_resend.
CREATE OR REPLACE FUNCTION private.event_comm_fill(p_campaign uuid, p_resend boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_selected uuid[]; v_total integer; v_queued integer;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign;
  v_selected := private.event_comm_selected(c.audience);
  SELECT count(*) INTO v_total FROM private.form_comm_recipients(c.form_id, c.audience ->> 'group', v_selected);
  INSERT INTO private.email_deliveries (campaign_id, member_id, registration_id, email, name)
  SELECT c.id, r.member_id, r.registration_id, r.email, r.name
  FROM private.form_comm_recipients(c.form_id, c.audience ->> 'group', v_selected) r
  WHERE p_resend OR NOT private.form_comm_already_sent(c.form_id, c.event_kind, c.dedupe_key, r.email, c.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_queued = ROW_COUNT;
  UPDATE private.email_campaigns SET recipient_count = v_queued WHERE id = c.id;
  RETURN jsonb_build_object('queued', v_queued, 'excluded', v_total - v_queued);
END $$;

-- Scheduled sends and reminder rules that came due become queued deliveries (recipients resolved
-- now). Reminders count from the activity's start; post-activity emails (a negative offset) from
-- its end (an event's end is its start). Called by the dispatcher's claim; bounded per call.
CREATE OR REPLACE FUNCTION private.event_comm_materialize() RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; r record; v_now timestamptz := clock_timestamp(); v_content jsonb;
  v_id uuid; v_fill jsonb; v_reason text; f private.registration_forms%ROWTYPE; v_activity jsonb;
BEGIN
  FOR c IN SELECT * FROM private.email_campaigns WHERE status = 'scheduled' AND send_after <= v_now
      ORDER BY send_after, id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
    SELECT * INTO f FROM private.registration_forms WHERE id = c.form_id;
    IF f.id IS NULL OR NOT private.form_comm_available(f) THEN
      UPDATE private.email_campaigns SET status = 'halted', halted_at = v_now, halt_reason = 'EVENT_UNAVAILABLE' WHERE id = c.id;
      CONTINUE;
    END IF;
    v_activity := private.form_activity(f);
    UPDATE private.email_campaigns SET status = 'queued', queued_at = v_now,
      dedupe_key = private.event_comm_dedupe_key(c.event_kind, (v_activity ->> 'startsAt')::timestamptz,
        v_activity ->> 'location')
      WHERE id = c.id;
    v_fill := private.event_comm_fill(c.id, coalesce((c.audience ->> 'resend')::boolean, false));
    PERFORM private.email_finish_campaigns(c.id);
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (c.committee_id, c.event_id, 'migration', NULL, 'event.comm_queued', jsonb_build_object('campaignId', c.id,
      'kind', c.event_kind, 'scheduledBy', c.queued_by, 'sendAfter', c.send_after, 'formId', c.form_id) || v_fill);
  END LOOP;

  FOR r IN SELECT x.* FROM (
        SELECT rr.id, rr.form_id, rr.event_id, rr.kind, rr.offset_minutes, rr.recipients, rr.template_id, rr.language,
          rr.subject_en, rr.subject_ar, rr.custom_text_en, rr.custom_text_ar, rr.updated_by, rr.fired_for,
          (a.v ->> 'startsAt')::timestamptz AS starts_at, (a.v ->> 'endsAt')::timestamptz AS ends_at,
          a.v ->> 'location' AS location, fo.committee_id
        FROM private.event_reminder_rules rr JOIN private.registration_forms fo ON fo.id = rr.form_id
          CROSS JOIN LATERAL (SELECT private.form_activity(fo) AS v) a
        WHERE rr.enabled AND private.form_comm_available(fo)
          AND (fo.event_id IS NULL OR EXISTS (SELECT 1 FROM public.events e WHERE e.id = fo.event_id
            AND e.status IN ('published', 'full')))) x
      WHERE x.starts_at IS NOT NULL AND x.fired_for IS DISTINCT FROM x.starts_at
        AND CASE WHEN x.offset_minutes < 0 THEN x.ends_at ELSE x.starts_at END
          - make_interval(mins => x.offset_minutes) <= v_now
      ORDER BY CASE WHEN x.offset_minutes < 0 THEN x.ends_at ELSE x.starts_at END
        - make_interval(mins => x.offset_minutes), x.id LIMIT 20 LOOP
    PERFORM 1 FROM private.event_reminder_rules WHERE id = r.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    UPDATE private.event_reminder_rules SET fired_for = r.starts_at WHERE id = r.id;
    v_content := private.event_comm_content(jsonb_build_object('kind', r.kind, 'templateId', r.template_id,
      'language', r.language, 'subjectEn', r.subject_en, 'subjectAr', r.subject_ar), r.committee_id, '{}'::jsonb);
    -- A reminder no dispatch reached before the activity started (or two days after a
    -- post-activity time) is recorded as missed rather than sent late.
    v_reason := CASE
      WHEN r.offset_minutes > 0 AND v_now >= r.starts_at
        OR r.offset_minutes < 0 AND v_now > r.ends_at - make_interval(mins => r.offset_minutes) + interval '2 days'
        THEN 'MISSED'
      WHEN v_content ->> 'code' <> 'SUCCESS' THEN 'TEMPLATE_UNAVAILABLE' END;
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, queued_by,
        queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context, form_id, event_id,
        event_kind, origin, dedupe_key, send_after, reminder_rule_id, halted_at, halt_reason, recipient_count)
    VALUES (CASE WHEN v_reason IS NULL THEN 'queued' ELSE 'halted' END, r.language, v_content ->> 'subjectEn',
      v_content ->> 'subjectAr', jsonb_build_object('group', r.recipients, 'resend', true), r.updated_by, r.updated_by,
      v_now, r.committee_id, (v_content ->> 'versionId')::uuid, r.custom_text_en, r.custom_text_ar,
      jsonb_build_object('offsetMinutes', r.offset_minutes), r.form_id, r.event_id, r.kind, 'reminder_rule',
      private.event_comm_dedupe_key(r.kind, r.starts_at, r.location),
      CASE WHEN r.offset_minutes < 0 THEN r.ends_at ELSE r.starts_at END - make_interval(mins => r.offset_minutes), r.id,
      CASE WHEN v_reason IS NOT NULL THEN v_now END, v_reason, CASE WHEN v_reason IS NOT NULL THEN 0 END)
    RETURNING id INTO v_id;
    v_fill := '{}'::jsonb;
    IF v_reason IS NULL THEN
      v_fill := private.event_comm_fill(v_id, true);
      PERFORM private.email_finish_campaigns(v_id);
    END IF;
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (r.committee_id, r.event_id, 'migration', NULL, 'event.comm_queued', jsonb_build_object('campaignId', v_id,
      'kind', r.kind, 'ruleId', r.id, 'offsetMinutes', r.offset_minutes, 'haltReason', v_reason, 'formId', r.form_id)
      || v_fill);
  END LOOP;
END $$;

-- The kinds a form shows, in order: an event's form all of them, another form the general ones.
CREATE FUNCTION private.form_comm_kinds(f private.registration_forms) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT array_agg(k ORDER BY n) FROM unnest(private.event_comm_kinds()) WITH ORDINALITY AS t(k, n)
  WHERE f.event_id IS NOT NULL OR k <> ALL (private.form_comm_event_kinds());
$$;

-- The overview of a form's communications (events.comms_view over the form's committee).
CREATE FUNCTION private.form_comm_overview(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_previous jsonb; v_send boolean; v_activity jsonb; e public.events%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF f.event_id IS NOT NULL THEN SELECT * INTO e FROM public.events WHERE id = f.event_id; END IF;
  v_previous := private.form_comm_previous(f);
  v_activity := private.form_activity(f);
  v_send := private.form_can(p_actor, 'events.comms_send', f.committee_id);
  RETURN jsonb_build_object('code', 'SUCCESS',
    'event', jsonb_build_object('id', f.event_id, 'formId', f.id, 'title', v_activity ->> 'title',
      'eventDate', v_activity -> 'startsAt', 'endsAt', v_activity -> 'endsAt', 'location', v_activity ->> 'location',
      'status', coalesce(e.status::text, f.status),
      'archived', CASE WHEN f.event_id IS NOT NULL THEN e.archived_at IS NOT NULL ELSE f.status = 'archived' END,
      'available', private.form_comm_available(f), 'committeeId', f.committee_id,
      'committee', (SELECT name FROM public.committees WHERE id = f.committee_id),
      'committeeAr', (SELECT name_ar FROM public.committees WHERE id = f.committee_id)),
    'abilities', jsonb_build_object('view', true, 'send', v_send,
      'reminders', private.form_can(p_actor, 'events.comms_reminders', f.committee_id),
      'templates', private.form_can(p_actor, 'events.comms_templates', f.committee_id),
      'history', private.form_can(p_actor, 'events.comms_history', f.committee_id),
      'retry', private.form_can(p_actor, 'events.comms_retry', f.committee_id)),
    'previous', v_previous,
    'groups', (SELECT jsonb_build_object(
        'confirmed', count(*) FILTER (WHERE status = 'confirmed' AND NOT walk_in),
        'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
        'registered', count(*) FILTER (WHERE status IN ('confirmed', 'waitlisted') AND NOT walk_in),
        'attendees', count(*) FILTER (WHERE attended AND status = 'confirmed'),
        'absentees', count(*) FILTER (WHERE status = 'confirmed' AND NOT walk_in AND NOT attended),
        'all', count(*) FILTER (WHERE status IN ('pending', 'confirmed', 'waitlisted', 'rejected')),
        'pending', count(*) FILTER (WHERE status = 'pending'),
        'rejected', count(*) FILTER (WHERE status = 'rejected'))
      FROM public.registrations WHERE form_id = f.id),
    'settings', (SELECT jsonb_agg(jsonb_build_object('kind', k.kind,
        'enabled', coalesce(s.enabled, f.event_id IS NOT NULL AND k.kind IN ('date_changed', 'location_changed')),
        'templateId', coalesce(s.template_id, private.event_comm_default_template(k.kind)),
        'language', coalesce(s.language, 'both'),
        'recipients', coalesce(s.recipients, private.event_comm_default_recipients(k.kind)),
        'subjectEn', s.subject_en, 'subjectAr', s.subject_ar, 'customTextEn', s.custom_text_en,
        'customTextAr', s.custom_text_ar, 'saved', s.form_id IS NOT NULL, 'updatedAt', s.updated_at,
        'updatedByEmail', private.membership_actor_email(s.updated_by),
        'senderAuthorized', s.updated_by IS NOT NULL
          AND private.form_can(s.updated_by, 'events.comms_send', f.committee_id),
        -- Why this kind's emails could not go out with these settings now (null when they can).
        'problem', nullif(private.event_comm_content(jsonb_build_object('kind', k.kind,
            'templateId', coalesce(s.template_id, private.event_comm_default_template(k.kind)),
            'language', coalesce(s.language, 'both'), 'subjectEn', s.subject_en, 'subjectAr', s.subject_ar),
          f.committee_id, '{"previousEventDate": "", "locationChanged": true}'::jsonb) - 'versionId' - 'templateId'
            - 'version' - 'name' - 'subjectEn' - 'subjectAr', '{"code": "SUCCESS"}'::jsonb)) ORDER BY k.n)
      FROM unnest(private.form_comm_kinds(f)) WITH ORDINALITY AS k(kind, n)
      LEFT JOIN private.event_comm_settings s ON s.form_id = f.id AND s.kind = k.kind),
    'templates', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'purpose', t.purpose,
        'committee', (SELECT name FROM public.committees WHERE id = t.committee_id),
        'team', (SELECT name_en FROM private.committee_teams WHERE id = t.team_id),
        'version', v.version, 'versionId', v.id, 'fields', v.fields, 'subjectEn', v.subject_en, 'subjectAr', v.subject_ar)
        ORDER BY t.purpose <> 'event', t.committee_id IS NULL, t.name)
      FROM private.email_templates t JOIN private.email_template_versions v ON v.id = t.published_version_id
      WHERE t.archived_at IS NULL AND t.purpose NOT IN ('section', 'certificate') AND v.design IS NOT NULL
        AND (t.committee_id IS NULL OR t.committee_id = f.committee_id)), '[]'::jsonb),
    'reminders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind,
        'offsetMinutes', r.offset_minutes, 'recipients', r.recipients, 'templateId', r.template_id,
        'template', (SELECT name FROM private.email_templates WHERE id = r.template_id), 'language', r.language,
        'subjectEn', r.subject_en, 'subjectAr', r.subject_ar, 'customTextEn', r.custom_text_en,
        'customTextAr', r.custom_text_ar, 'enabled', r.enabled,
        'dueAt', CASE WHEN r.offset_minutes < 0 THEN (v_activity ->> 'endsAt')::timestamptz
          ELSE (v_activity ->> 'startsAt')::timestamptz END - make_interval(mins => r.offset_minutes),
        'handled', r.fired_for IS NOT DISTINCT FROM (v_activity ->> 'startsAt')::timestamptz,
        'updatedByEmail', private.membership_actor_email(r.updated_by),
        'senderAuthorized', r.updated_by IS NOT NULL
          AND private.form_can(r.updated_by, 'events.comms_send', f.committee_id))
        ORDER BY r.offset_minutes DESC, r.created_at)
      FROM private.event_reminder_rules r WHERE r.form_id = f.id), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(private.event_comm_json(c) ORDER BY c.created_at DESC, c.id)
      FROM (SELECT * FROM private.email_campaigns WHERE form_id = f.id AND origin <> 'automatic'
        ORDER BY created_at DESC, id LIMIT 100) c), '[]'::jsonb),
    -- Automatic emails, one campaign per message, summed by kind.
    'automatic', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', a.event_kind, 'messages', a.messages,
        'lastAt', a.last_at, 'counts', a.counts) ORDER BY a.event_kind)
      FROM (SELECT c.event_kind, count(DISTINCT c.id) AS messages, max(c.created_at) AS last_at,
          jsonb_build_object('pending', count(d.id) FILTER (WHERE d.status = 'pending'),
            'sending', count(d.id) FILTER (WHERE d.status = 'sending'),
            'accepted', count(d.id) FILTER (WHERE d.status = 'accepted'),
            'delivered', count(d.id) FILTER (WHERE d.status = 'delivered'),
            'failed', count(d.id) FILTER (WHERE d.status = 'failed'),
            'skipped', count(d.id) FILTER (WHERE d.status = 'skipped'), 'total', count(d.id)) AS counts
        FROM private.email_campaigns c LEFT JOIN private.email_deliveries d ON d.campaign_id = c.id
        WHERE c.form_id = f.id AND c.origin = 'automatic' GROUP BY c.event_kind) a), '[]'::jsonb),
    -- The form's people, for choosing recipients one by one.
    'people', CASE WHEN v_send THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id,
        'name', btrim(coalesce(m.full_name, r.attendee_name)), 'email', lower(btrim(coalesce(m.email, r.attendee_email))),
        'status', r.status, 'attended', r.attended, 'walkIn', r.walk_in)
        ORDER BY lower(btrim(coalesce(m.full_name, r.attendee_name))), r.id)
      FROM (SELECT * FROM public.registrations WHERE form_id = f.id AND status NOT IN ('superseded', 'withdrawn')
        ORDER BY registered_at LIMIT 2000) r LEFT JOIN public.members m ON m.id = r.member_id), '[]'::jsonb)
      ELSE '[]'::jsonb END);
END $$;

-- What a send would do now (see event_comm_preview in 0052).
CREATE FUNCTION private.form_comm_preview(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
      'eventDate', v_activity -> 'startsAt', 'location', v_activity ->> 'location',
      'committee', (SELECT name FROM public.committees WHERE id = f.committee_id),
      'committeeAr', (SELECT name_ar FROM public.committees WHERE id = f.committee_id)),
    'total', (SELECT count(*) FROM private.form_comm_recipients(f.id, p_spec ->> 'recipients', v_selected)),
    'recipients', coalesce((SELECT jsonb_agg(jsonb_build_object('registrationId', r.registration_id, 'name', r.name,
        'email', r.email, 'status', r.status,
        'alreadySent', private.form_comm_already_sent(f.id, v_kind, v_key, r.email, NULL)) ORDER BY lower(r.name), r.email)
      FROM private.form_comm_recipients(f.id, p_spec ->> 'recipients', v_selected) r), '[]'::jsonb),
    'resend', v_resend);
END $$;


-- Sends now, schedules, or saves a draft (see event_comm_send in 0052). The event-only kinds are
-- refused for a form without an event; the activity's start and location key the deduplication.
CREATE FUNCTION private.form_comm_send(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; c private.email_campaigns%ROWTYPE; v_problem text; v_content jsonb;
  v_previous jsonb; v_kind text := p_spec ->> 'kind'; v_group text := p_spec ->> 'recipients'; v_selected uuid[] := '{}';
  v_after timestamptz; v_draft boolean; v_resend boolean; v_status text; v_key text; v_id uuid; v_draft_id uuid;
  v_request uuid; v_total integer; v_new integer; v_context jsonb := '{}'::jsonb; v_fill jsonb := '{}'::jsonb;
  v_audience jsonb; v_activity jsonb;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, false);
  IF v_problem IS NULL AND (jsonb_typeof(p_spec -> 'requestKey') IS DISTINCT FROM 'string'
      OR NOT (p_spec ->> 'requestKey') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    v_problem := 'requestKey'; END IF;
  IF v_problem IS NULL AND coalesce(jsonb_typeof(p_spec -> 'draftId'), 'null') <> 'null'
      AND (jsonb_typeof(p_spec -> 'draftId') <> 'string'
        OR NOT (p_spec ->> 'draftId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    v_problem := 'draftId'; END IF;
  IF v_problem IS NULL AND coalesce(jsonb_typeof(p_spec -> 'sendAfter'), 'null') NOT IN ('null', 'string') THEN
    v_problem := 'sendAfter'; END IF;
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  IF jsonb_typeof(p_spec -> 'sendAfter') = 'string' THEN
    BEGIN
      v_after := (p_spec ->> 'sendAfter')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'sendAfter');
    END;
  END IF;
  v_request := (p_spec ->> 'requestKey')::uuid;
  v_draft_id := (p_spec ->> 'draftId')::uuid;
  v_draft := coalesce((p_spec ->> 'draft')::boolean, false);
  v_resend := coalesce((p_spec ->> 'resend')::boolean, false);

  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_send', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF v_kind <> ALL (private.form_comm_kinds(f)) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'kind'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE request_key = v_request;
  IF FOUND THEN
    IF c.form_id IS DISTINCT FROM f.id THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'requestKey'); END IF;
    RETURN jsonb_build_object('code', 'SUCCESS', 'campaignId', c.id, 'status', c.status,
      'recipients', coalesce(c.recipient_count, 0), 'excluded', 0, 'repeated', true);
  END IF;
  IF NOT private.form_comm_available(f) THEN RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  IF v_group = 'selected' THEN
    v_selected := private.event_comm_selected(p_spec);
    IF EXISTS (SELECT 1 FROM unnest(v_selected) s WHERE NOT EXISTS (SELECT 1 FROM public.registrations r
        WHERE r.id = s AND r.form_id = f.id AND r.status NOT IN ('superseded', 'withdrawn'))) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrations'); END IF;
  END IF;
  v_previous := private.form_comm_previous(f);
  v_activity := private.form_activity(f);
  v_content := private.event_comm_content(p_spec, f.committee_id, v_previous);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  IF NOT v_draft AND v_after IS NOT NULL AND (v_after < clock_timestamp() + interval '1 minute'
      OR v_after > clock_timestamp() + interval '180 days') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'sendAfter'); END IF;
  v_status := CASE WHEN v_draft THEN 'draft' WHEN v_after IS NOT NULL THEN 'scheduled' ELSE 'queued' END;
  v_key := private.event_comm_dedupe_key(v_kind, (v_activity ->> 'startsAt')::timestamptz, v_activity ->> 'location');
  IF v_kind = 'date_changed' AND v_previous ->> 'previousEventDate' IS NOT NULL THEN
    v_context := jsonb_build_object('previousEventDate', v_previous ->> 'previousEventDate');
  ELSIF v_kind = 'location_changed' AND (v_previous ->> 'locationChanged')::boolean THEN
    v_context := jsonb_build_object('previousEventLocation', v_previous -> 'previousEventLocation');
  END IF;
  IF v_status = 'queued' THEN
    SELECT count(*), count(*) FILTER (WHERE v_resend
        OR NOT private.form_comm_already_sent(f.id, v_kind, v_key, r.email, v_draft_id))
      INTO v_total, v_new FROM private.form_comm_recipients(f.id, v_group, v_selected) r;
    IF v_new = 0 THEN
      RETURN jsonb_build_object('code', 'NO_RECIPIENTS', 'total', v_total, 'excluded', v_total); END IF;
  END IF;
  v_audience := jsonb_build_object('group', v_group, 'registrations', to_jsonb(v_selected), 'resend', v_resend);

  IF v_draft_id IS NOT NULL THEN
    SELECT * INTO c FROM private.email_campaigns WHERE id = v_draft_id AND form_id = f.id FOR UPDATE;
    IF NOT FOUND OR c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'draftId'); END IF;
    UPDATE private.email_campaigns SET status = v_status, language = coalesce(p_spec ->> 'language', 'both'),
      subject_en = v_content ->> 'subjectEn', subject_ar = v_content ->> 'subjectAr', audience = v_audience,
      updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1,
      queued_by = CASE WHEN v_status = 'draft' THEN NULL ELSE p_actor END,
      queued_at = CASE WHEN v_status = 'draft' THEN NULL ELSE clock_timestamp() END,
      template_version_id = (v_content ->> 'versionId')::uuid,
      custom_text_en = nullif(btrim(p_spec ->> 'customTextEn'), ''),
      custom_text_ar = nullif(btrim(p_spec ->> 'customTextAr'), ''), context = v_context, event_kind = v_kind,
      dedupe_key = CASE WHEN v_status = 'queued' THEN v_key END, send_after = v_after, request_key = v_request
    WHERE id = c.id;
    v_id := c.id;
  ELSE
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, updated_by,
        updated_at, queued_by, queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context,
        form_id, event_id, event_kind, origin, dedupe_key, send_after, request_key)
    VALUES (v_status, coalesce(p_spec ->> 'language', 'both'), v_content ->> 'subjectEn', v_content ->> 'subjectAr',
      v_audience, p_actor, p_actor, clock_timestamp(), CASE WHEN v_status = 'draft' THEN NULL ELSE p_actor END,
      CASE WHEN v_status = 'draft' THEN NULL ELSE clock_timestamp() END, f.committee_id,
      (v_content ->> 'versionId')::uuid, nullif(btrim(p_spec ->> 'customTextEn'), ''),
      nullif(btrim(p_spec ->> 'customTextAr'), ''), v_context, f.id, f.event_id, v_kind, 'manual',
      CASE WHEN v_status = 'queued' THEN v_key END, v_after, v_request)
    RETURNING id INTO v_id;
  END IF;

  IF v_status = 'queued' THEN
    v_fill := private.event_comm_fill(v_id, v_resend);
    IF v_kind = 'date_changed' THEN
      -- An earlier date-change notice still waiting announces a date that is no longer current.
      UPDATE private.email_deliveries d SET status = 'skipped', skip_reason = 'cancelled', updated_at = clock_timestamp()
        FROM private.email_campaigns o
        WHERE d.campaign_id = o.id AND o.form_id = f.id AND o.event_kind = 'date_changed' AND o.id <> v_id
          AND d.status = 'pending';
      PERFORM private.email_finish_campaigns(o.id) FROM private.email_campaigns o
        WHERE o.form_id = f.id AND o.event_kind = 'date_changed' AND o.id <> v_id AND o.status IN ('queued', 'sending');
    END IF;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, CASE v_status WHEN 'draft' THEN 'event.comm_drafted'
      WHEN 'scheduled' THEN 'event.comm_scheduled' ELSE 'event.comm_queued' END,
    jsonb_build_object('campaignId', v_id, 'kind', v_kind, 'templateVersionId', v_content ->> 'versionId',
      'recipients', v_group, 'selected', cardinality(v_selected), 'resend', v_resend, 'sendAfter', v_after,
      'formId', f.id) || v_fill);
  RETURN jsonb_build_object('code', 'SUCCESS', 'campaignId', v_id, 'status', v_status,
    'recipients', coalesce((v_fill ->> 'queued')::integer, 0), 'excluded', coalesce((v_fill ->> 'excluded')::integer, 0));
END $$;

-- Discards a draft, or stops a scheduled or sending email of a form (or an event).
CREATE OR REPLACE FUNCTION private.event_comm_cancel(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_skipped integer := 0;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign AND event_kind IS NOT NULL;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_send', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF c.status = 'draft' THEN
    DELETE FROM private.email_campaigns WHERE id = c.id;
  ELSIF c.status IN ('scheduled', 'queued', 'sending') THEN
    UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', updated_at = clock_timestamp()
      WHERE campaign_id = c.id AND status = 'pending';
    GET DIAGNOSTICS v_skipped = ROW_COUNT;
    UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = clock_timestamp(), cancelled_by = p_actor
      WHERE id = c.id;
  ELSE
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'status', c.status);
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, c.event_id, 'authenticated', p_actor, 'event.comm_cancelled', jsonb_build_object(
    'campaignId', c.id, 'kind', c.event_kind, 'status', c.status, 'notSent', v_skipped, 'formId', c.form_id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'discarded', c.status = 'draft', 'notSent', v_skipped);
END $$;

-- {"campaignId": …} (one send of this form) or {"automaticKind": …} (all its automatic emails of
-- that kind); null when the target is malformed or not this form's.
CREATE FUNCTION private.form_comm_targets(p_form uuid, p_target jsonb) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_target -> 'campaignId') = 'string'
        AND (p_target ->> 'campaignId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      (SELECT nullif(array_agg(id), '{}') FROM private.email_campaigns
        WHERE id = (p_target ->> 'campaignId')::uuid AND form_id = p_form AND origin <> 'automatic')
    WHEN jsonb_typeof(p_target -> 'automaticKind') = 'string'
        AND p_target ->> 'automaticKind' = ANY (private.form_comm_automatic_kinds()) THEN
      (SELECT coalesce(array_agg(id), '{}') FROM private.email_campaigns
        WHERE form_id = p_form AND origin = 'automatic' AND event_kind = p_target ->> 'automaticKind') END;
$$;

CREATE OR REPLACE FUNCTION private.event_comm_targets(p_event uuid, p_target jsonb) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT private.form_comm_targets(private.event_form_id(p_event), p_target);
$$;

-- The emails one send (or one automatic kind) went to, problems first.
CREATE FUNCTION private.form_comm_deliveries(p_actor uuid, p_form uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_campaigns uuid[];
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_can(p_actor, 'events.comms_history', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_campaigns := private.form_comm_targets(f.id, p_target);
  IF v_campaigns IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', d.id, 'name', d.name, 'email', d.email, 'status', d.status, 'attempts', d.attempts, 'round', d.round,
      'error', d.last_error, 'skipReason', d.skip_reason, 'updatedAt', d.updated_at, 'acceptedAt', d.accepted_at,
      'deliveredAt', d.delivered_at, 'failedAt', d.failed_at)
      ORDER BY d.status NOT IN ('failed', 'skipped'), d.updated_at DESC, d.id)
    FROM (SELECT * FROM private.email_deliveries WHERE campaign_id = ANY (v_campaigns)
      ORDER BY status NOT IN ('failed', 'skipped'), updated_at DESC, id LIMIT 500) d), '[]'::jsonb));
END $$;

-- Sends failed deliveries again (see event_comm_retry in 0052).
CREATE FUNCTION private.form_comm_retry(p_actor uuid, p_form uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_campaigns uuid[]; v_retried integer;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_retry', f.committee_id)
     OR NOT private.form_can(p_actor, 'events.comms_send', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF f.status = 'archived' OR (f.event_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.events WHERE id = f.event_id AND archived_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  v_campaigns := private.form_comm_targets(f.id, p_target);
  IF v_campaigns IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  PERFORM 1 FROM private.email_campaigns WHERE id = ANY (v_campaigns) FOR UPDATE;
  UPDATE private.email_deliveries d SET status = 'pending', attempts = 0, round = round + 1,
    next_attempt_at = clock_timestamp(), last_error = NULL, failed_at = NULL, skip_reason = NULL,
    updated_at = clock_timestamp()
    FROM private.email_campaigns c
    WHERE c.id = d.campaign_id AND c.id = ANY (v_campaigns) AND c.status IN ('queued', 'sending', 'completed', 'halted')
      AND (d.status = 'failed' OR d.status = 'skipped' AND d.skip_reason = 'sender_not_authorized')
      AND d.round < 50 AND NOT EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email);
  GET DIAGNOSTICS v_retried = ROW_COUNT;
  IF v_retried = 0 THEN RETURN jsonb_build_object('code', 'NOTHING_TO_RETRY'); END IF;
  UPDATE private.email_campaigns c SET status = 'queued', queued_by = p_actor, completed_at = NULL, halted_at = NULL,
    halt_reason = NULL
    WHERE c.id = ANY (v_campaigns)
      AND EXISTS (SELECT 1 FROM private.email_deliveries d WHERE d.campaign_id = c.id AND d.status = 'pending');
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'event.comm_retried', jsonb_build_object(
    'target', p_target, 'retried', v_retried, 'formId', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'retried', v_retried);
END $$;

-- The settings of one kind (see event_comm_settings_save in 0052). The automatic kinds include the
-- review emails; turning one on makes the editor its sender, so it also needs events.comms_send.
CREATE FUNCTION private.form_comm_settings_save(p_actor uuid, p_form uuid, p_settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_problem text; v_content jsonb; v_kind text := p_settings ->> 'kind';
  v_enabled boolean;
BEGIN
  v_problem := private.event_comm_spec_problem(p_settings, true);
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_templates', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF v_kind <> ALL (private.form_comm_kinds(f)) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'kind'); END IF;
  v_enabled := coalesce((p_settings ->> 'enabled')::boolean, false)
    AND (v_kind = ANY (private.form_comm_automatic_kinds()) OR v_kind IN ('date_changed', 'location_changed'));
  IF v_enabled AND v_kind = ANY (private.form_comm_automatic_kinds())
     AND NOT private.form_can(p_actor, 'events.comms_send', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'enabled'); END IF;
  -- A change notice's previous date or location exists once a change is recorded: allowed here.
  v_content := private.event_comm_content(p_settings, f.committee_id,
    '{"previousEventDate": "", "locationChanged": true}'::jsonb);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  INSERT INTO private.event_comm_settings (form_id, kind, enabled, template_id, language, recipients, subject_en,
      subject_ar, custom_text_en, custom_text_ar, updated_by, updated_at)
  VALUES (f.id, v_kind, v_enabled, (p_settings ->> 'templateId')::uuid, coalesce(p_settings ->> 'language', 'both'),
    p_settings ->> 'recipients', nullif(btrim(p_settings ->> 'subjectEn'), ''), nullif(btrim(p_settings ->> 'subjectAr'), ''),
    nullif(btrim(p_settings ->> 'customTextEn'), ''), nullif(btrim(p_settings ->> 'customTextAr'), ''), p_actor,
    clock_timestamp())
  ON CONFLICT (form_id, kind) DO UPDATE SET enabled = excluded.enabled, template_id = excluded.template_id,
    language = excluded.language, recipients = excluded.recipients, subject_en = excluded.subject_en,
    subject_ar = excluded.subject_ar, custom_text_en = excluded.custom_text_en, custom_text_ar = excluded.custom_text_ar,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'event.comm_settings_changed', jsonb_build_object(
    'kind', v_kind, 'enabled', v_enabled, 'templateVersionId', v_content ->> 'versionId',
    'recipients', p_settings ->> 'recipients', 'language', coalesce(p_settings ->> 'language', 'both'), 'formId', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Adds or changes a reminder rule (at most ten per form; see event_reminder_save in 0052). A form
-- without an event needs its activity's start first.
CREATE FUNCTION private.form_reminder_save(p_actor uuid, p_form uuid, p_rule uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_problem text; v_content jsonb; v_offset integer; v_id uuid;
  v_passed boolean; v_activity jsonb; v_start timestamptz; v_anchor timestamptz;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, true);
  IF v_problem IS NULL AND p_spec ->> 'kind' NOT IN ('reminder', 'attendance_reminder', 'post_event') THEN
    v_problem := 'kind'; END IF;
  IF v_problem IS NULL AND (jsonb_typeof(p_spec -> 'offsetMinutes') IS DISTINCT FROM 'number'
      OR NOT (p_spec ->> 'offsetMinutes') ~ '^-?[0-9]{1,6}$'
      OR (p_spec ->> 'offsetMinutes')::integer NOT BETWEEN -20160 AND 86400 OR (p_spec ->> 'offsetMinutes')::integer = 0) THEN
    v_problem := 'offsetMinutes'; END IF;
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  v_offset := (p_spec ->> 'offsetMinutes')::integer;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'events.comms_view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_reminders', f.committee_id)
     OR NOT private.form_can(p_actor, 'events.comms_send', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF f.status = 'archived' OR (f.event_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.events WHERE id = f.event_id AND archived_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  v_activity := private.form_activity(f);
  v_start := (v_activity ->> 'startsAt')::timestamptz;
  IF v_start IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'activity'); END IF;
  v_content := private.event_comm_content(p_spec, f.committee_id, '{}'::jsonb);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  v_anchor := CASE WHEN v_offset < 0 THEN (v_activity ->> 'endsAt')::timestamptz ELSE v_start END;
  v_passed := v_anchor - make_interval(mins => v_offset) <= clock_timestamp();
  IF p_rule IS NULL THEN
    IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
    PERFORM 1 FROM private.registration_forms WHERE id = f.id FOR UPDATE;
    IF (SELECT count(*) FROM private.event_reminder_rules WHERE form_id = f.id) >= 10 THEN
      RETURN jsonb_build_object('code', 'LIMIT_REACHED'); END IF;
    INSERT INTO private.event_reminder_rules (form_id, kind, offset_minutes, recipients, template_id, language,
        subject_en, subject_ar, custom_text_en, custom_text_ar, enabled, fired_for, created_by, updated_by)
    VALUES (f.id, p_spec ->> 'kind', v_offset, p_spec ->> 'recipients', (p_spec ->> 'templateId')::uuid,
      coalesce(p_spec ->> 'language', 'both'), nullif(btrim(p_spec ->> 'subjectEn'), ''),
      nullif(btrim(p_spec ->> 'subjectAr'), ''), nullif(btrim(p_spec ->> 'customTextEn'), ''),
      nullif(btrim(p_spec ->> 'customTextAr'), ''), coalesce((p_spec ->> 'enabled')::boolean, true),
      CASE WHEN v_passed THEN v_start END, p_actor, p_actor)
    RETURNING id INTO v_id;
  ELSE
    UPDATE private.event_reminder_rules SET kind = p_spec ->> 'kind', offset_minutes = v_offset,
      recipients = p_spec ->> 'recipients', template_id = (p_spec ->> 'templateId')::uuid,
      language = coalesce(p_spec ->> 'language', 'both'), subject_en = nullif(btrim(p_spec ->> 'subjectEn'), ''),
      subject_ar = nullif(btrim(p_spec ->> 'subjectAr'), ''), custom_text_en = nullif(btrim(p_spec ->> 'customTextEn'), ''),
      custom_text_ar = nullif(btrim(p_spec ->> 'customTextAr'), ''), enabled = coalesce((p_spec ->> 'enabled')::boolean, true),
      fired_for = CASE WHEN v_passed THEN v_start END, updated_by = p_actor, updated_at = clock_timestamp()
    WHERE id = p_rule AND form_id = f.id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'rule'); END IF;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'event.reminder_saved', jsonb_build_object(
    'ruleId', v_id, 'kind', p_spec ->> 'kind', 'offsetMinutes', v_offset, 'recipients', p_spec ->> 'recipients',
    'templateVersionId', v_content ->> 'versionId', 'enabled', coalesce((p_spec ->> 'enabled')::boolean, true),
    'passed', v_passed, 'formId', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'ruleId', v_id, 'passed', v_passed);
END $$;

CREATE OR REPLACE FUNCTION private.event_reminder_delete(p_actor uuid, p_rule uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r private.event_reminder_rules%ROWTYPE; v_committee uuid;
BEGIN
  SELECT * INTO r FROM private.event_reminder_rules WHERE id = p_rule;
  IF FOUND THEN SELECT committee_id INTO v_committee FROM private.registration_forms WHERE id = r.form_id; END IF;
  IF r.id IS NULL OR NOT private.form_can(p_actor, 'events.comms_view', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'events.comms_reminders', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  DELETE FROM private.event_reminder_rules WHERE id = r.id;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_committee, r.event_id, 'authenticated', p_actor, 'event.reminder_deleted', jsonb_build_object(
    'ruleId', r.id, 'kind', r.kind, 'offsetMinutes', r.offset_minutes, 'formId', r.form_id));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- The event routines, unchanged in signature and answers, over the event's form.
CREATE OR REPLACE FUNCTION private.event_comm_overview(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_comm_overview(p_actor, v_form);
END $$;

CREATE OR REPLACE FUNCTION private.event_comm_preview(p_actor uuid, p_event uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN
    RETURN coalesce((SELECT jsonb_build_object('code', 'VALIDATION_ERROR', 'field', p)
      FROM private.event_comm_spec_problem(p_spec, false) p WHERE p IS NOT NULL), jsonb_build_object('code', 'NOT_FOUND'));
  END IF;
  RETURN private.form_comm_preview(p_actor, v_form, p_spec);
END $$;

CREATE OR REPLACE FUNCTION private.event_comm_send(p_actor uuid, p_event uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_comm_send(p_actor, v_form, p_spec);
END $$;

CREATE OR REPLACE FUNCTION private.event_comm_deliveries(p_actor uuid, p_event uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_comm_deliveries(p_actor, v_form, p_target);
END $$;

CREATE OR REPLACE FUNCTION private.event_comm_retry(p_actor uuid, p_event uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_comm_retry(p_actor, v_form, p_target);
END $$;

CREATE OR REPLACE FUNCTION private.event_comm_settings_save(p_actor uuid, p_event uuid, p_settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN
    RETURN coalesce((SELECT jsonb_build_object('code', 'VALIDATION_ERROR', 'field', p)
      FROM private.event_comm_spec_problem(p_settings, true) p WHERE p IS NOT NULL), jsonb_build_object('code', 'NOT_FOUND'));
  END IF;
  RETURN private.form_comm_settings_save(p_actor, v_form, p_settings);
END $$;

CREATE OR REPLACE FUNCTION private.event_reminder_save(p_actor uuid, p_event uuid, p_rule uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event);
BEGIN
  IF v_form IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.form_reminder_save(p_actor, v_form, p_rule, p_spec);
END $$;

-- Automatic emails: queued for a new or changed response while the form's setting is on (walk-ins
-- excluded), once per address and form, sent by whoever turned it on (checked again when sent). It
-- never blocks the registration or the review: a failure is audited (event.comm_failed).
CREATE OR REPLACE FUNCTION private.event_comm_on_registration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_kind text; s private.event_comm_settings%ROWTYPE; v_committee uuid; v_content jsonb; r record; v_id uuid;
  v_last text;
BEGIN
  IF NEW.walk_in OR NEW.status IN ('superseded', 'withdrawn') OR NEW.form_id IS NULL THEN RETURN NULL; END IF;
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
END $$;

-- The dispatcher's claim: form emails come due, are checked as service messages, and carry the
-- activity's current values and the registration's status (see 0052).
CREATE OR REPLACE FUNCTION private.email_claim_deliveries(p_limit integer, p_lease_seconds integer, p_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; d record; v_out jsonb := '[]'::jsonb; v_skip text; v_context jsonb; v_activity jsonb;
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
      v_context := v_context || jsonb_build_object('eventId', d.event_id, 'formId', d.form_id,
        'eventName', v_activity ->> 'title', 'eventDate', v_activity -> 'startsAt',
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
END $$;

-- =============================================================================================
-- 5. Certificates
-- =============================================================================================

-- One settings row per form (an event's is its form's), with a rule. Automatic issuing happens
-- while enabled and the rule is an automatic one; archiving the template turns enabled off
-- (0042) and leaves the rule for the organizers to see.
ALTER TABLE private.certificate_event_settings
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE CASCADE,
  ADD COLUMN rule text NOT NULL DEFAULT 'manual'
    CHECK (rule IN ('disabled', 'manual', 'on_acceptance', 'on_attendance', 'on_completion'));
UPDATE private.certificate_event_settings s SET form_id = f.id,
  rule = CASE WHEN s.enabled THEN 'on_attendance' ELSE 'manual' END
FROM private.registration_forms f WHERE f.event_id = s.event_id;
ALTER TABLE private.certificate_event_settings ALTER COLUMN form_id SET NOT NULL;
ALTER TABLE private.certificate_event_settings DROP CONSTRAINT certificate_event_settings_pkey;
ALTER TABLE private.certificate_event_settings ADD PRIMARY KEY (form_id);
ALTER TABLE private.certificate_event_settings ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE private.certificate_event_settings ADD CONSTRAINT certificate_event_settings_event_key UNIQUE (event_id);
ALTER TABLE private.certificate_event_settings ALTER COLUMN template_id DROP NOT NULL;
ALTER TABLE private.certificate_event_settings ADD CONSTRAINT certificate_event_settings_template_check
  CHECK (rule = 'disabled' OR template_id IS NOT NULL);
ALTER TABLE private.certificate_event_settings ADD CONSTRAINT certificate_event_settings_enabled_check
  CHECK (NOT enabled OR rule IN ('on_acceptance', 'on_attendance', 'on_completion'));
CREATE TRIGGER certificate_event_settings_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.certificate_event_settings FOR EACH ROW EXECUTE FUNCTION private.form_context_event();
COMMENT ON TABLE private.certificate_event_settings IS
  'A registration form''s certificate settings and rule (ADR 0047); an event''s is its form''s. Historical name.';

-- Batches and certificates name their form: a form batch always, an event batch (and anything
-- associated with an event) its event's form; a certificate its batch's form.
ALTER TABLE private.certificate_batches
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE SET NULL;
UPDATE private.certificate_batches b SET form_id = f.id FROM private.registration_forms f WHERE f.event_id = b.event_id;
ALTER TABLE private.certificate_batches DROP CONSTRAINT certificate_batches_kind_check;
ALTER TABLE private.certificate_batches ADD CONSTRAINT certificate_batches_kind_check
  CHECK (kind IN ('event', 'project', 'individual', 'bulk', 'automatic', 'form'));
ALTER TABLE private.certificate_batches ADD CONSTRAINT certificate_batches_form_check
  CHECK ((kind = 'form') <= (form_id IS NOT NULL));
CREATE TRIGGER certificate_batches_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.certificate_batches FOR EACH ROW EXECUTE FUNCTION private.form_context_event();

ALTER TABLE private.issued_certificates
  ADD COLUMN form_id uuid REFERENCES private.registration_forms (id) ON DELETE SET NULL;
UPDATE private.issued_certificates c SET form_id = b.form_id FROM private.certificate_batches b
WHERE b.id = c.batch_id AND b.form_id IS NOT NULL;
CREATE INDEX issued_certificates_form_idx ON private.issued_certificates (form_id) WHERE form_id IS NOT NULL;
CREATE FUNCTION private.cert_context_form() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.form_id IS NULL AND TG_OP = 'INSERT' THEN
    SELECT form_id INTO NEW.form_id FROM private.certificate_batches WHERE id = NEW.batch_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issued_certificates_form_from_batch BEFORE INSERT ON private.issued_certificates
  FOR EACH ROW EXECUTE FUNCTION private.cert_context_form();
CREATE TRIGGER issued_certificates_form BEFORE INSERT OR UPDATE OF form_id, event_id
  ON private.issued_certificates FOR EACH ROW EXECUTE FUNCTION private.form_context_event();

-- A form's certificate email may name its activity, like an event's.
CREATE OR REPLACE FUNCTION private.cert_email_fields(p_kind text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['recipientName', 'recipientEmail', 'certificateTitle', 'certificateNumber', 'certificateType',
    'certificateLink', 'verificationLink', 'committeeName', 'issueDate', 'customText']
    || CASE WHEN p_kind IN ('event', 'automatic', 'form') THEN ARRAY['eventName', 'eventDate']
            WHEN p_kind = 'project' THEN ARRAY['projectName', 'projectDate'] ELSE ARRAY[]::text[] END;
$$;

CREATE OR REPLACE FUNCTION private.cert_row_json(c private.issued_certificates) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', c.id, 'number', c.number, 'status', c.status, 'recipientName', c.recipient_name,
    'recipientEmail', c.recipient_email, 'memberId', c.member_id, 'external', c.member_id IS NULL,
    'role', c.role, 'title', c.fields ->> 'certificateTitle', 'activityName', c.fields ->> 'activityName',
    'committeeId', c.committee_id, 'committee', c.fields ->> 'committeeName', 'eventId', c.event_id,
    'projectId', c.project_id, 'formId', c.form_id, 'registrationId', c.registration_id, 'batchId', c.batch_id,
    'kind', b.kind, 'delivery', c.delivery,
    'emailStatus', c.email_status, 'emailError', c.email_error, 'emailDeliveredAt', c.email_delivered_at,
    'lastError', c.last_error,
    'issuedAt', c.issued_at, 'createdAt', c.created_at, 'revokedAt', c.revoked_at,
    'revocationReason', c.revocation_reason,
    'replacedBy', (SELECT number FROM private.issued_certificates WHERE id = c.replaced_by_id),
    'replaces', (SELECT number FROM private.issued_certificates WHERE id = c.replaces_id),
    'templateName', v.name, 'templateVersion', v.version, 'templateId', v.template_id)
  FROM private.certificate_batches b, private.certificate_template_versions v
  WHERE b.id = c.batch_id AND v.id = c.template_version_id
$$;

-- The values a form certificate fills from its activity when the organizer gives none.
CREATE FUNCTION private.cert_form_values(f private.registration_forms, p_values jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN f.event_id IS NOT NULL THEN coalesce(p_values, '{}'::jsonb)
    ELSE coalesce(p_values, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'activityName', coalesce(nullif(btrim(p_values ->> 'activityName'), ''), private.form_activity(f) ->> 'title'),
      'activityDate', coalesce(nullif(p_values ->> 'activityDate', ''), to_char((private.form_activity(f) ->> 'startsAt')::timestamptz
        AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD')))) END;
$$;

-- A form's certificate rule as it stands: its settings, or by default manual for an event's form
-- (as events have always been) and disabled for any other form.
CREATE FUNCTION private.cert_form_rule(f private.registration_forms) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT rule FROM private.certificate_event_settings WHERE form_id = f.id),
    CASE WHEN f.event_id IS NOT NULL THEN 'manual' ELSE 'disabled' END);
$$;

-- Issuing to a form's selected responses (certificates.issue_linked over the form's committee).
-- The roles of an event; "attendee" needs recorded attendance. An event's form deduplicates with
-- its event's certificates.
CREATE FUNCTION private.cert_issue_form(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; t private.certificate_templates%ROWTYPE; v_version uuid;
  s private.certificate_settings%ROWTYPE; v_delivery text; v_title text; v_values jsonb := coalesce(p_spec -> 'values', '{}');
  v_batch uuid; r jsonb; i integer := -1; v_reg public.registrations%ROWTYPE; v_role text; v_key text; v_who text;
  v_id uuid; v_created uuid[] := '{}'; v_skipped jsonb := '[]'; v_name text; v_template uuid; v_form uuid;
BEGIN
  IF jsonb_typeof(p_spec -> 'recipients') <> 'array' OR jsonb_array_length(p_spec -> 'recipients') NOT BETWEEN 1 AND 1000
     OR jsonb_typeof(v_values) <> 'object' OR octet_length(v_values::text) > 8000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  BEGIN
    v_template := (p_spec ->> 'templateId')::uuid;
    v_form := (p_spec ->> 'formId')::uuid;
    IF v_values ? 'activityDate' AND nullif(v_values ->> 'activityDate', '') IS NOT NULL THEN PERFORM (v_values ->> 'activityDate')::date; END IF;
    IF v_values ? 'issueDate' AND nullif(v_values ->> 'issueDate', '') IS NOT NULL THEN PERFORM (v_values ->> 'issueDate')::date; END IF;
  EXCEPTION WHEN others THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END;
  SELECT * INTO f FROM private.registration_forms WHERE id = v_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'form'); END IF;
  IF NOT private.form_lock(p_actor, 'certificates.issue_linked', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF private.cert_form_rule(f) = 'disabled' THEN RETURN jsonb_build_object('code', 'CERTIFICATES_DISABLED'); END IF;
  IF f.status = 'draft' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'field', 'form'); END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = v_template FOR SHARE;
  IF NOT FOUND OR t.status <> 'published' OR (t.committee_id IS NOT NULL AND t.committee_id IS DISTINCT FROM f.committee_id) THEN
    RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
  SELECT id INTO v_version FROM private.certificate_template_versions WHERE template_id = t.id AND version = t.published_version;
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1;
  v_delivery := coalesce(p_spec ->> 'delivery', s.default_delivery);
  IF v_delivery NOT IN ('profile', 'profile_email') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'delivery'); END IF;
  v_title := coalesce(nullif(btrim(p_spec ->> 'title'), ''), private.cert_category_label(t.category, 'en'));
  IF char_length(v_title) > 200 OR v_title ~ '[[:cntrl:]]' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'title'); END IF;
  v_values := private.cert_form_values(f, v_values);
  INSERT INTO private.certificate_batches (kind, template_version_id, committee_id, form_id, event_id, delivery,
    title, "values", created_by)
  VALUES ('form', v_version, f.committee_id, f.id, f.event_id, v_delivery, v_title, v_values, p_actor)
  RETURNING id INTO v_batch;

  FOR r IN SELECT value FROM jsonb_array_elements(p_spec -> 'recipients') LOOP
    i := i + 1;
    v_reg := NULL;
    v_role := coalesce(r ->> 'role', 'participant');
    IF jsonb_typeof(r) <> 'object' OR v_role NOT IN ('attendee', 'participant', 'organizer', 'volunteer', 'speaker') THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_ROLE'); CONTINUE; END IF;
    BEGIN
      SELECT * INTO v_reg FROM public.registrations WHERE id = (r ->> 'registrationId')::uuid AND form_id = f.id
        AND status = 'confirmed';
    EXCEPTION WHEN invalid_text_representation THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_RECIPIENT'); CONTINUE;
    END;
    IF v_reg.id IS NULL THEN v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'NOT_REGISTERED'); CONTINUE; END IF;
    IF v_role = 'attendee' AND NOT v_reg.attended THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'NOT_ATTENDED', 'name', v_reg.attendee_name); CONTINUE; END IF;
    v_name := coalesce(nullif(btrim(coalesce(r ->> 'name', '')), ''), v_reg.attendee_name);
    IF char_length(btrim(v_name)) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_NAME'); CONTINUE; END IF;
    v_who := coalesce(v_reg.member_id::text, v_reg.attendee_email);
    v_key := CASE WHEN f.event_id IS NOT NULL THEN 'event:' || f.event_id ELSE 'form:' || f.id END
      || ':' || v_role || ':' || v_who;
    IF EXISTS (SELECT 1 FROM private.issued_certificates WHERE dedupe_key = v_key AND status IN ('processing', 'issued')) THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'DUPLICATE', 'name', v_name); CONTINUE; END IF;
    BEGIN
      v_id := private.cert_create(v_batch, v_version, f.committee_id, f.event_id, NULL, v_reg.id, v_reg.member_id,
        v_name, v_reg.attendee_email, v_role,
        private.cert_build_fields(t.category, v_title, v_values, f.event_id, NULL, f.committee_id, v_name, v_role),
        v_key, v_delivery, NULL);
      v_created := v_created || v_id;
    EXCEPTION WHEN unique_violation THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'DUPLICATE', 'name', v_name);
    END;
  END LOOP;
  IF cardinality(v_created) = 0 THEN
    DELETE FROM private.certificate_batches WHERE id = v_batch;
    RETURN jsonb_build_object('code', 'NOTHING_TO_ISSUE', 'skipped', v_skipped);
  END IF;
  PERFORM private.cert_audit(p_actor, 'certificate.batch_created', f.committee_id, f.event_id, NULL, jsonb_build_object(
    'batchId', v_batch, 'kind', 'form', 'templateId', t.id, 'version', t.published_version, 'title', v_title,
    'formId', f.id, 'delivery', v_delivery, 'created', cardinality(v_created), 'skipped', jsonb_array_length(v_skipped)));
  RETURN jsonb_build_object('code', 'SUCCESS', 'batchId', v_batch, 'created', cardinality(v_created),
    'certificateIds', to_jsonb(v_created), 'skipped', v_skipped);
END $$;

-- cert_issue keeps its 0042 behaviour for every earlier kind and sends the form kind to its issuer.
ALTER FUNCTION private.cert_issue(uuid, jsonb) RENAME TO cert_issue_base;
CREATE FUNCTION private.cert_issue(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_spec IS NOT NULL AND jsonb_typeof(p_spec) = 'object' AND p_spec ->> 'kind' = 'form' THEN
    RETURN private.cert_issue_form(p_actor, p_spec);
  END IF;
  RETURN private.cert_issue_base(p_actor, p_spec);
END $$;

-- A form's certificate settings (certificates.automation over the form's committee).
CREATE FUNCTION private.cert_form_settings_save(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; t private.certificate_templates%ROWTYPE; v_rule text; v_delivery text;
  v_title text; v_template uuid;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_lock(p_actor, 'certificates.automation', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('rule', 'templateId', 'delivery', 'title')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_rule := p_spec ->> 'rule';
  v_delivery := coalesce(p_spec ->> 'delivery', 'profile');
  IF v_rule IS NULL OR v_rule NOT IN ('disabled', 'manual', 'on_acceptance', 'on_attendance', 'on_completion') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'rule'); END IF;
  IF v_delivery NOT IN ('profile', 'profile_email') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'delivery'); END IF;
  IF v_rule = 'on_attendance' AND NOT f.attendance_enabled THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'attendance'); END IF;
  IF nullif(p_spec ->> 'templateId', '') IS NOT NULL THEN
    BEGIN v_template := (p_spec ->> 'templateId')::uuid;
    EXCEPTION WHEN others THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'template'); END;
    SELECT * INTO t FROM private.certificate_templates WHERE id = v_template;
    IF NOT FOUND OR t.status <> 'published' OR (t.committee_id IS NOT NULL AND t.committee_id IS DISTINCT FROM f.committee_id) THEN
      RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
  ELSIF v_rule <> 'disabled' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'template');
  END IF;
  IF v_delivery = 'profile_email' AND v_rule IN ('on_acceptance', 'on_attendance', 'on_completion')
     AND NOT private.form_can(p_actor, 'certificates.email_send', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'delivery'); END IF;
  v_title := coalesce(nullif(btrim(p_spec ->> 'title'), ''), CASE WHEN t.id IS NOT NULL
    THEN private.cert_category_label(t.category, 'en') ELSE 'Certificate' END);
  IF char_length(v_title) > 200 OR v_title ~ '[[:cntrl:]]' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'title'); END IF;
  INSERT INTO private.certificate_event_settings (form_id, template_id, rule, enabled, delivery, title, updated_by)
  VALUES (f.id, v_template, v_rule, v_rule IN ('on_acceptance', 'on_attendance', 'on_completion'), v_delivery, v_title, p_actor)
  ON CONFLICT (form_id) DO UPDATE SET template_id = excluded.template_id, rule = excluded.rule, enabled = excluded.enabled,
    delivery = excluded.delivery, title = excluded.title, updated_by = excluded.updated_by, updated_at = clock_timestamp();
  PERFORM private.cert_audit(p_actor, 'certificate.automation_changed', f.committee_id, f.event_id, NULL, jsonb_build_object(
    'templateId', v_template, 'rule', v_rule, 'delivery', v_delivery, 'title', v_title, 'formId', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- The event page's automatic attendance certificates, over the event's form (0042's contract:
-- enabled means "on attendance"; disabling keeps the form's manual issuing).
CREATE OR REPLACE FUNCTION private.cert_event_settings_save(p_actor uuid, p_event uuid, p_template uuid, p_enabled boolean,
  p_delivery text, p_title text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := private.event_form_id(p_event); v_committee uuid;
BEGIN
  SELECT committee_id INTO v_committee FROM private.registration_forms WHERE id = v_form;
  IF v_form IS NULL OR NOT private.form_lock(p_actor, 'certificates.automation', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_enabled IS NULL OR p_delivery IS NULL OR p_delivery NOT IN ('profile', 'profile_email') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN private.cert_form_settings_save(p_actor, v_form, jsonb_build_object('rule',
    CASE WHEN p_enabled THEN 'on_attendance' ELSE 'manual' END, 'templateId', p_template, 'delivery', p_delivery,
    'title', p_title));
END $$;

-- A form's certificates: its settings, the responses that may receive one, and what was issued.
-- Readable with any of certificates.view, .issue_linked or .automation over the form's committee.
CREATE FUNCTION private.cert_form_overview(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; s private.certificate_event_settings%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT (private.form_can(p_actor, 'certificates.view', f.committee_id)
      OR private.form_can(p_actor, 'certificates.issue_linked', f.committee_id)
      OR private.form_can(p_actor, 'certificates.automation', f.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO s FROM private.certificate_event_settings WHERE form_id = f.id;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'form', jsonb_build_object('id', f.id, 'eventId', f.event_id, 'status', f.status, 'committeeId', f.committee_id,
      'attendanceEnabled', f.attendance_enabled, 'activity', private.form_activity(f)),
    'settings', jsonb_build_object('rule', private.cert_form_rule(f), 'saved', s.form_id IS NOT NULL,
      'templateId', s.template_id, 'template', (SELECT name FROM private.certificate_templates WHERE id = s.template_id),
      'templateStatus', (SELECT status FROM private.certificate_templates WHERE id = s.template_id),
      'enabled', coalesce(s.enabled, false), 'delivery', coalesce(s.delivery, 'profile'), 'title', s.title,
      'updatedAt', s.updated_at),
    'abilities', jsonb_build_object(
      'configure', private.form_can(p_actor, 'certificates.automation', f.committee_id),
      'issue', private.form_can(p_actor, 'certificates.issue_linked', f.committee_id),
      'revoke', private.form_can(p_actor, 'certificates.revoke', f.committee_id),
      'email', private.form_can(p_actor, 'certificates.email_send', f.committee_id)),
    'templates', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'category', t.category,
        'committee', (SELECT name FROM public.committees WHERE id = t.committee_id)) ORDER BY t.committee_id IS NULL, t.name)
      FROM private.certificate_templates t WHERE t.status = 'published'
        AND (t.committee_id IS NULL OR t.committee_id = f.committee_id)), '[]'::jsonb),
    -- The form's people, only for whoever issues or automates (as cert_event_recipients).
    'recipients', CASE WHEN private.form_can(p_actor, 'certificates.issue_linked', f.committee_id)
        OR private.form_can(p_actor, 'certificates.automation', f.committee_id)
      THEN coalesce((SELECT jsonb_agg(jsonb_build_object('registrationId', r.id, 'name', r.attendee_name,
        'email', r.attendee_email, 'memberId', r.member_id, 'attended', r.attended, 'walkIn', r.walk_in,
        'completedAt', r.completed_at,
        'certificates', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'role', c.role, 'number', c.number,
            'status', c.status, 'emailStatus', c.email_status)), '[]')
          FROM private.issued_certificates c WHERE c.registration_id = r.id AND c.status IN ('processing', 'issued', 'failed')))
        ORDER BY lower(r.attendee_name), r.id)
      FROM (SELECT * FROM public.registrations WHERE form_id = f.id AND status = 'confirmed'
        ORDER BY registered_at LIMIT 2000) r), '[]'::jsonb) ELSE '[]'::jsonb END,
    'issued', coalesce((SELECT jsonb_agg(private.cert_row_json(c) ORDER BY c.created_at DESC, c.id)
      FROM (SELECT * FROM private.issued_certificates WHERE form_id = f.id ORDER BY created_at DESC, id LIMIT 500) c),
      '[]'::jsonb));
END $$;

-- The event page's certificate view, over the event's form (0042's answer shape).
CREATE OR REPLACE FUNCTION private.cert_event_recipients(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_form uuid := private.event_form_id(p_event);
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR v_form IS NULL OR NOT (private.can_in_committee(p_actor, 'certificates.issue_linked', e.committee_id)
      OR private.can_in_committee(p_actor, 'certificates.automation', e.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'event', jsonb_build_object('id', e.id, 'title', e.title,
      'date', e.event_date, 'committeeId', e.committee_id, 'status', e.status),
    'automation', (SELECT jsonb_build_object('templateId', s.template_id, 'enabled', s.enabled AND s.rule = 'on_attendance',
        'delivery', s.delivery, 'title', s.title, 'rule', s.rule,
        'template', (SELECT name FROM private.certificate_templates WHERE id = s.template_id))
      FROM private.certificate_event_settings s WHERE s.form_id = v_form),
    'recipients', (SELECT coalesce(jsonb_agg(jsonb_build_object('registrationId', r.id, 'name', r.attendee_name,
        'email', r.attendee_email, 'memberId', r.member_id, 'attended', r.attended, 'walkIn', r.walk_in,
        'certificates', (SELECT coalesce(jsonb_agg(jsonb_build_object('role', c.role, 'number', c.number, 'status', c.status)), '[]')
          FROM private.issued_certificates c WHERE c.registration_id = r.id AND c.status IN ('processing', 'issued')))
        ORDER BY lower(r.attendee_name)), '[]')
      FROM public.registrations r WHERE r.form_id = v_form AND r.status = 'confirmed'));
END $$;

-- Automatic certificates: on acceptance (a response becomes confirmed), on attendance (recorded,
-- the event behaviour), or on completion (the organizers' mark), while the form's rule is on. An
-- event's form keeps 0042's deduplication key, so nobody receives a second attendance certificate.
CREATE OR REPLACE FUNCTION private.cert_after_attendance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.certificate_event_settings%ROWTYPE; t private.certificate_templates%ROWTYPE;
  f private.registration_forms%ROWTYPE; v_version uuid; v_batch uuid; v_key text; v_role text; v_values jsonb;
BEGIN
  IF NEW.status <> 'confirmed' OR NEW.form_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM private.certificate_event_settings WHERE form_id = NEW.form_id AND enabled;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT (CASE s.rule
      WHEN 'on_attendance' THEN NEW.attended AND (TG_OP = 'INSERT' OR NOT OLD.attended OR OLD.status <> 'confirmed')
      WHEN 'on_acceptance' THEN TG_OP = 'INSERT' OR OLD.status <> 'confirmed'
      WHEN 'on_completion' THEN NEW.completed_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.completed_at IS NULL)
      ELSE false END) THEN
    RETURN NULL;
  END IF;
  BEGIN
    SELECT * INTO f FROM private.registration_forms WHERE id = NEW.form_id;
    SELECT * INTO t FROM private.certificate_templates WHERE id = s.template_id;
    IF t.status <> 'published' THEN RAISE EXCEPTION 'template % is not published', t.id; END IF;
    SELECT id INTO v_version FROM private.certificate_template_versions WHERE template_id = t.id AND version = t.published_version;
    v_role := CASE WHEN s.rule = 'on_attendance' THEN 'attendee' ELSE 'participant' END;
    v_key := CASE WHEN f.event_id IS NOT NULL THEN 'event:' || f.event_id ELSE 'form:' || f.id END
      || ':' || v_role || ':' || coalesce(NEW.member_id::text, NEW.attendee_email);
    IF EXISTS (SELECT 1 FROM private.issued_certificates WHERE dedupe_key = v_key AND status IN ('processing', 'issued')) THEN
      RETURN NULL; END IF;
    v_values := private.cert_form_values(f, '{}'::jsonb);
    SELECT id INTO v_batch FROM private.certificate_batches
    WHERE kind = 'automatic' AND form_id = f.id AND template_version_id = v_version AND delivery = s.delivery
      AND title = s.title LIMIT 1;
    IF v_batch IS NULL THEN
      INSERT INTO private.certificate_batches (kind, template_version_id, committee_id, form_id, event_id, delivery,
        title, "values", created_by)
      VALUES ('automatic', v_version, f.committee_id, f.id, f.event_id, s.delivery, s.title, v_values, NULL)
      RETURNING id INTO v_batch;
    END IF;
    PERFORM private.cert_create(v_batch, v_version, f.committee_id, f.event_id, NULL, NEW.id, NEW.member_id,
      NEW.attendee_name, NEW.attendee_email, v_role,
      private.cert_build_fields(t.category, s.title, v_values, f.event_id, NULL, f.committee_id, NEW.attendee_name, v_role),
      v_key, s.delivery, NULL);
  EXCEPTION WHEN unique_violation THEN
    NULL; -- Issued concurrently: one certificate is enough.
  WHEN others THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, action, changes)
    VALUES (f.committee_id, NEW.event_id, NEW.id, 'anonymous', 'certificate.failed',
      jsonb_build_object('source', 'automatic', 'rule', s.rule, 'error', left(SQLERRM, 200), 'formId', NEW.form_id));
  END;
  RETURN NULL;
END $$;
DROP TRIGGER registrations_certificate_after_attendance ON public.registrations;
CREATE TRIGGER registrations_certificate_after_attendance
  AFTER INSERT OR UPDATE OF attended, status, completed_at ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION private.cert_after_attendance();

-- The overview counts every form's automatic certificates.
CREATE OR REPLACE FUNCTION private.cert_overview(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_all boolean; v_scope uuid[];
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_all := private.has_permission(p_actor, 'certificates.view');
  v_scope := private.permission_committees(p_actor, 'certificates.view');
  RETURN jsonb_build_object('code', 'SUCCESS', 'societyWide', v_all,
    'certificates', (SELECT jsonb_build_object('total', count(*),
        'issued', count(*) FILTER (WHERE status = 'issued'), 'processing', count(*) FILTER (WHERE status = 'processing'),
        'failed', count(*) FILTER (WHERE status = 'failed'), 'revoked', count(*) FILTER (WHERE status = 'revoked'),
        'external', count(*) FILTER (WHERE member_id IS NULL AND status = 'issued'),
        'emailQueued', count(*) FILTER (WHERE email_status = 'queued'),
        'emailFailed', count(*) FILTER (WHERE email_status = 'failed'),
        'thisMonth', count(*) FILTER (WHERE status = 'issued' AND issued_at >= date_trunc('month', clock_timestamp())))
      FROM private.issued_certificates c
      WHERE (c.committee_id IS NULL AND v_all) OR c.committee_id = ANY (v_scope)),
    'templates', (SELECT jsonb_build_object('draft', count(*) FILTER (WHERE status = 'draft'),
        'published', count(*) FILTER (WHERE status = 'published'), 'archived', count(*) FILTER (WHERE status = 'archived'))
      FROM private.certificate_templates t WHERE t.committee_id IS NULL OR t.committee_id = ANY (v_scope)),
    'automations', (SELECT count(*) FROM private.certificate_event_settings s
      JOIN private.registration_forms f ON f.id = s.form_id
      WHERE s.enabled AND ((f.committee_id IS NULL AND v_all) OR f.committee_id = ANY (v_scope))),
    'recent', (SELECT coalesce(jsonb_agg(x ORDER BY x."occurredAt" DESC), '[]') FROM (
      SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.changes AS details,
        CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END AS actor
      FROM private.uc02_audit a
      LEFT JOIN public.members m ON m.id = a.actor_user_id
      LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
      WHERE a.action LIKE 'certificate.%' AND ((a.committee_id IS NULL AND v_all) OR a.committee_id = ANY (v_scope))
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT 8) x));
END $$;


-- =============================================================================================
-- 6. Responses: activity settings, the completion mark, the waitlist head, members' own forms
-- =============================================================================================

-- Saving a form also sets, for a form without an event, its activity and whether it takes
-- attendance (an event's come from the event). Attendance stays on while the form's certificates
-- are issued on attendance. Redefines 0057.
CREATE OR REPLACE FUNCTION private.form_save(p_actor uuid, p_form uuid, p_revision integer, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_participation text;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('titleEn', 'titleAr', 'descriptionEn', 'descriptionAr', 'opensAt', 'closesAt', 'capacity',
         'waitlist', 'acceptance', 'participation', 'teamMin', 'teamMax', 'teamMembers', 'audience', 'phoneMode',
         'allowEdit', 'allowWithdraw', 'confirmationEn', 'confirmationAr', 'draft', 'projectId',
         'activityStartsAt', 'activityEndsAt', 'activityLocation', 'attendanceEnabled')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.edit', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF f.revision <> p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', f.revision); END IF;
  IF f.status = 'archived' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  -- An event's form takes its capacity, phone requirement and activity from the event, and stays
  -- its event's.
  IF f.event_id IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(ARRAY['capacity', 'phoneMode', 'projectId',
       'activityStartsAt', 'activityEndsAt', 'activityLocation', 'attendanceEnabled']) k
       WHERE p_spec ? k AND jsonb_typeof(p_spec -> k) <> 'null') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'event');
  END IF;
  IF p_spec ? 'draft' AND NOT private.form_structure_valid(p_spec -> 'draft') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'draft');
  END IF;
  IF nullif(p_spec ->> 'projectId', '') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM private.projects WHERE id = (p_spec ->> 'projectId')::uuid) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'projectId');
  END IF;
  IF (p_spec ->> 'attendanceEnabled')::boolean IS FALSE AND EXISTS (SELECT 1 FROM private.certificate_event_settings
       WHERE form_id = f.id AND rule = 'on_attendance') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'attendanceEnabled', 'reason', 'certificateRule');
  END IF;
  v_participation := coalesce(p_spec ->> 'participation', f.participation);
  UPDATE private.registration_forms SET
    title_en = CASE WHEN p_spec ? 'titleEn' THEN btrim(coalesce(p_spec ->> 'titleEn', '')) ELSE title_en END,
    title_ar = CASE WHEN p_spec ? 'titleAr' THEN btrim(coalesce(p_spec ->> 'titleAr', '')) ELSE title_ar END,
    description_en = CASE WHEN p_spec ? 'descriptionEn' THEN btrim(coalesce(p_spec ->> 'descriptionEn', '')) ELSE description_en END,
    description_ar = CASE WHEN p_spec ? 'descriptionAr' THEN btrim(coalesce(p_spec ->> 'descriptionAr', '')) ELSE description_ar END,
    opens_at = CASE WHEN p_spec ? 'opensAt' THEN (p_spec ->> 'opensAt')::timestamptz ELSE opens_at END,
    closes_at = CASE WHEN p_spec ? 'closesAt' THEN (p_spec ->> 'closesAt')::timestamptz ELSE closes_at END,
    capacity = CASE WHEN f.event_id IS NULL AND p_spec ? 'capacity' THEN (p_spec ->> 'capacity')::integer ELSE capacity END,
    waitlist = coalesce((p_spec ->> 'waitlist')::boolean, waitlist),
    acceptance = coalesce(p_spec ->> 'acceptance', acceptance),
    participation = v_participation,
    team_min = CASE WHEN v_participation = 'individual' THEN NULL
      WHEN p_spec ? 'teamMin' THEN (p_spec ->> 'teamMin')::smallint ELSE coalesce(team_min, 2) END,
    team_max = CASE WHEN v_participation = 'individual' THEN NULL
      WHEN p_spec ? 'teamMax' THEN (p_spec ->> 'teamMax')::smallint ELSE coalesce(team_max, 5) END,
    team_members = coalesce(p_spec ->> 'teamMembers', team_members),
    audience = coalesce(p_spec ->> 'audience', audience),
    phone_mode = CASE WHEN f.event_id IS NULL THEN coalesce(p_spec ->> 'phoneMode', phone_mode) END,
    allow_edit = coalesce((p_spec ->> 'allowEdit')::boolean, allow_edit),
    allow_withdraw = coalesce((p_spec ->> 'allowWithdraw')::boolean, allow_withdraw),
    confirmation_en = CASE WHEN p_spec ? 'confirmationEn' THEN btrim(coalesce(p_spec ->> 'confirmationEn', '')) ELSE confirmation_en END,
    confirmation_ar = CASE WHEN p_spec ? 'confirmationAr' THEN btrim(coalesce(p_spec ->> 'confirmationAr', '')) ELSE confirmation_ar END,
    draft = coalesce(p_spec -> 'draft', draft),
    project_id = CASE WHEN f.event_id IS NULL AND p_spec ? 'projectId' THEN nullif(p_spec ->> 'projectId', '')::uuid ELSE project_id END,
    activity_starts_at = CASE WHEN f.event_id IS NULL AND p_spec ? 'activityStartsAt'
      THEN (p_spec ->> 'activityStartsAt')::timestamptz ELSE activity_starts_at END,
    activity_ends_at = CASE WHEN f.event_id IS NULL AND p_spec ? 'activityEndsAt'
      THEN (p_spec ->> 'activityEndsAt')::timestamptz ELSE activity_ends_at END,
    activity_location = CASE WHEN f.event_id IS NULL AND p_spec ? 'activityLocation'
      THEN nullif(btrim(coalesce(p_spec ->> 'activityLocation', '')), '') ELSE activity_location END,
    attendance_enabled = CASE WHEN f.event_id IS NULL
      THEN coalesce((p_spec ->> 'attendanceEnabled')::boolean, attendance_enabled) ELSE attendance_enabled END,
    revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = p_form RETURNING * INTO f;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.saved',
    jsonb_build_object('formId', f.id, 'revision', f.revision));
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_json(f, p_actor));
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow
    OR numeric_value_out_of_range OR check_violation THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- The dashboard's form: also its activity, attendance switch and what the actor may do with the
-- three engines (redefines 0057).
CREATE OR REPLACE FUNCTION private.form_json(f private.registration_forms, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', f.id, 'committeeId', f.committee_id,
    'committee', (SELECT name FROM public.committees WHERE id = f.committee_id), 'status', f.status,
    'context', private.form_context(f), 'title', private.form_title(f),
    'titleEn', f.title_en, 'titleAr', f.title_ar, 'descriptionEn', f.description_en, 'descriptionAr', f.description_ar,
    'opensAt', f.opens_at, 'closesAt', f.closes_at, 'capacity', f.capacity, 'waitlist', f.waitlist,
    'acceptance', f.acceptance, 'participation', f.participation, 'teamMin', f.team_min, 'teamMax', f.team_max,
    'teamMembers', f.team_members, 'audience', f.audience, 'phoneMode', f.phone_mode, 'allowEdit', f.allow_edit,
    'allowWithdraw', f.allow_withdraw, 'confirmationEn', f.confirmation_en, 'confirmationAr', f.confirmation_ar,
    'activityStartsAt', f.activity_starts_at, 'activityEndsAt', f.activity_ends_at,
    'activityLocation', f.activity_location, 'attendanceEnabled', f.attendance_enabled,
    'activity', private.form_activity(f),
    'draft', f.draft, 'revision', f.revision, 'publishedVersion', f.published_version,
    'published', (SELECT v.structure FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version),
    'state', private.form_state(f), 'createdAt', f.created_at, 'updatedAt', f.updated_at,
    'hasRegistrations', EXISTS (SELECT 1 FROM public.registrations r WHERE r.form_id = f.id),
    'abilities', jsonb_build_object('edit', private.form_can(p_actor, 'forms.edit', f.committee_id),
      'publish', private.form_can(p_actor, 'forms.publish', f.committee_id),
      'responses', private.form_can(p_actor, 'forms.responses', f.committee_id),
      'export', private.form_can(p_actor, 'forms.export', f.committee_id),
      'review', private.form_can(p_actor, 'forms.review', f.committee_id),
      'templates', private.has_any_permission(p_actor, 'forms.templates'),
      'create', private.form_can(p_actor, 'forms.create', f.committee_id),
      'attendance', private.form_can(p_actor, 'attendance.view', f.committee_id),
      'communications', private.form_can(p_actor, 'events.comms_view', f.committee_id),
      'certificates', private.form_can(p_actor, 'certificates.view', f.committee_id)));
$$;

-- The public form: also its activity and whether it takes attendance (redefines 0057).
CREATE OR REPLACE FUNCTION private.form_public_json(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', f.id, 'title', private.form_title(f),
    'description', jsonb_build_object('en', f.description_en, 'ar', f.description_ar),
    'context', CASE WHEN f.project_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'project',
        'projectId', CASE WHEN p.published_content IS NOT NULL THEN p.id END,
        'title', coalesce(p.published_content -> 'title', '{}'::jsonb))
      FROM private.projects p WHERE p.id = f.project_id)
      ELSE private.form_context(f) - 'eventStatus' - 'archived' END,
    'status', f.status, 'acceptance', f.acceptance,
    'participation', f.participation, 'teamMin', f.team_min, 'teamMax', f.team_max, 'teamMembers', f.team_members,
    'audience', f.audience, 'allowEdit', f.allow_edit, 'allowWithdraw', f.allow_withdraw,
    'confirmation', jsonb_build_object('en', f.confirmation_en, 'ar', f.confirmation_ar),
    'state', (SELECT jsonb_build_object('open', s -> 'open', 'reason', s -> 'reason', 'full', s -> 'full',
        'waitlistAvailable', s -> 'waitlistAvailable', 'opensAt', s -> 'opensAt', 'closesAt', s -> 'closesAt',
        'phoneMode', s -> 'phoneMode') FROM (SELECT private.form_state(f) AS s) x),
    'activity', private.form_activity(f) - 'title', 'attendance', f.attendance_enabled,
    'version', f.published_version,
    'structure', (SELECT v.structure FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version));
$$;

-- A response: also its completion mark (redefines 0057).
CREATE OR REPLACE FUNCTION private.form_registration_json(r public.registrations, p_detail boolean) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', r.id, 'status', r.status, 'name', r.attendee_name, 'email', r.attendee_email,
    'phone', r.attendee_phone, 'memberId', CASE WHEN p_detail THEN r.member_id END, 'member', r.member_id IS NOT NULL,
    'registeredAt', r.registered_at, 'reviewedAt', r.reviewed_at, 'formVersion', r.form_version, 'walkIn', r.walk_in,
    'attended', r.attended, 'checkedInAt', r.checked_in_at, 'completedAt', r.completed_at,
    'answers', coalesce((SELECT jsonb_object_agg(a.question_id, a.value) FROM private.registration_answers a
      WHERE a.registration_id = r.id), '{}'::jsonb),
    'team', (SELECT jsonb_build_object('name', t.name, 'members', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'name', m.name, 'email', m.email, 'member', m.member_id IS NOT NULL,
        'memberName', CASE WHEN p_detail THEN (SELECT full_name FROM public.members WHERE id = m.member_id) END)
        ORDER BY m.position) FROM private.registration_team_members m WHERE m.registration_id = r.id), '[]'::jsonb))
      FROM private.registration_teams t WHERE t.registration_id = r.id),
    'uploads', coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'questionId', u.question_id,
        'fileName', u.file_name, 'mediaType', u.media_type, 'byteSize', u.byte_size) ORDER BY u.created_at)
      FROM private.registration_uploads u WHERE u.registration_id = r.id), '[]'::jsonb));
$$;

-- Review also marks confirmed responses completed, or clears the mark (forms.review, audited). The
-- mark never changes a status. Redefines 0057.
CREATE OR REPLACE FUNCTION private.form_review(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_event uuid; v_state jsonb; v_ids uuid[]; v_decision text;
  r public.registrations%ROWTYPE; v_capacity integer; v_confirmed integer; v_waitlisted integer; v_held boolean;
  v_to public.registration_status; v_approved integer := 0; v_waitlist integer := 0; v_rejected integer := 0;
  v_full integer := 0; v_skipped integer := 0; v_completed integer := 0; v_uncompleted integer := 0;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('ids', 'decision'))
     OR jsonb_typeof(p_spec -> 'ids') IS DISTINCT FROM 'array' OR jsonb_array_length(p_spec -> 'ids') NOT BETWEEN 1 AND 500
     OR p_spec ->> 'decision' IS NULL OR p_spec ->> 'decision' NOT IN ('approve', 'reject', 'complete', 'uncomplete') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_ids := ARRAY(SELECT jsonb_array_elements_text(p_spec -> 'ids'))::uuid[];
  v_decision := p_spec ->> 'decision';
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', (SELECT committee_id FROM private.registration_forms WHERE id = p_form)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.review', (SELECT committee_id FROM private.registration_forms WHERE id = p_form)) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF v_decision IN ('complete', 'uncomplete') THEN
    FOR r IN SELECT * FROM public.registrations WHERE form_id = f.id AND id = ANY (v_ids)
        ORDER BY registered_at, id FOR UPDATE LOOP
      IF v_decision = 'complete' AND r.status = 'confirmed' AND r.completed_at IS NULL THEN
        UPDATE public.registrations SET completed_at = clock_timestamp(), completed_by = p_actor WHERE id = r.id;
        v_completed := v_completed + 1;
      ELSIF v_decision = 'uncomplete' AND r.completed_at IS NOT NULL THEN
        UPDATE public.registrations SET completed_at = NULL, completed_by = NULL WHERE id = r.id;
        v_uncompleted := v_uncompleted + 1;
      ELSE
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;
      INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
      VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor,
        CASE WHEN v_decision = 'complete' THEN 'registration.completed' ELSE 'registration.uncompleted' END,
        jsonb_build_object('formId', f.id, 'status', r.status));
    END LOOP;
    RETURN jsonb_build_object('code', 'SUCCESS', 'completed', v_completed, 'uncompleted', v_uncompleted,
      'skipped', v_skipped);
  END IF;
  v_state := private.form_state(f);
  v_capacity := (v_state ->> 'capacity')::integer;
  v_confirmed := (v_state ->> 'confirmed')::integer;
  v_waitlisted := (v_state ->> 'waitlisted')::integer;
  v_held := v_event IS NOT NULL AND (SELECT status = 'full' FROM public.events WHERE id = v_event);
  FOR r IN SELECT * FROM public.registrations WHERE form_id = f.id AND id = ANY (v_ids)
      ORDER BY registered_at, id FOR UPDATE LOOP
    IF v_decision = 'approve' THEN
      IF r.status NOT IN ('pending', 'rejected')
         OR EXISTS (SELECT 1 FROM public.registrations o WHERE o.form_id = f.id AND o.id <> r.id
           AND o.status IN ('pending', 'confirmed', 'waitlisted')
           AND (o.attendee_email = r.attendee_email OR (r.member_id IS NOT NULL AND o.member_id = r.member_id))) THEN
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;
      IF NOT (v_held OR (v_capacity IS NOT NULL AND v_confirmed >= v_capacity) OR v_waitlisted > 0) THEN
        v_to := 'confirmed'; v_confirmed := v_confirmed + 1; v_approved := v_approved + 1;
      ELSIF f.waitlist THEN
        v_to := 'waitlisted'; v_waitlisted := v_waitlisted + 1; v_waitlist := v_waitlist + 1;
      ELSE
        v_full := v_full + 1;
        CONTINUE;
      END IF;
    ELSE
      IF r.status NOT IN ('pending', 'confirmed', 'waitlisted') THEN v_skipped := v_skipped + 1; CONTINUE; END IF;
      v_to := 'rejected';
      v_rejected := v_rejected + 1;
    END IF;
    UPDATE public.registrations SET status = v_to, reviewed_by = p_actor, reviewed_at = clock_timestamp() WHERE id = r.id;
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor,
      CASE WHEN v_decision = 'approve' THEN 'registration.approved' ELSE 'registration.rejected' END,
      jsonb_build_object('formId', f.id, 'from', r.status, 'status', v_to));
  END LOOP;
  RETURN jsonb_build_object('code', 'SUCCESS', 'approved', v_approved, 'waitlisted', v_waitlist, 'rejected', v_rejected,
    'full', v_full, 'skipped', v_skipped);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- Responses: also the first person on the waitlist, wherever the list is paged or filtered, so
-- organizers can promote from any view, and the number completed (redefines 0057).
CREATE OR REPLACE FUNCTION private.form_responses(p_actor uuid, p_form uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_status text; v_participation text; v_search text; v_sort text;
  v_offset integer; v_limit integer; v_total integer; v_rows jsonb; v_versions jsonb; v_counts jsonb; v_next jsonb;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_can(p_actor, 'forms.responses', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_filter) k
       WHERE k NOT IN ('status', 'participation', 'search', 'sort', 'offset', 'limit')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_status := coalesce(nullif(p_filter ->> 'status', ''), 'active');
  v_participation := nullif(p_filter ->> 'participation', '');
  v_search := nullif(btrim(coalesce(p_filter ->> 'search', '')), '');
  v_sort := coalesce(nullif(p_filter ->> 'sort', ''), 'newest');
  v_offset := coalesce((p_filter ->> 'offset')::integer, 0);
  v_limit := coalesce((p_filter ->> 'limit')::integer, 50);
  IF v_status NOT IN ('active', 'all', 'pending', 'confirmed', 'waitlisted', 'rejected', 'withdrawn', 'superseded')
     OR (v_participation IS NOT NULL AND v_participation NOT IN ('individual', 'team'))
     OR v_sort NOT IN ('newest', 'oldest', 'name') OR char_length(coalesce(v_search, '')) > 100
     OR v_offset NOT BETWEEN 0 AND 100000 OR v_limit NOT BETWEEN 1 AND 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  WITH matched AS (
    SELECT r.* FROM public.registrations r LEFT JOIN private.registration_teams t ON t.registration_id = r.id
    WHERE r.form_id = f.id
      AND CASE v_status WHEN 'active' THEN r.status IN ('pending', 'confirmed', 'waitlisted') WHEN 'all' THEN true
        ELSE r.status::text = v_status END
      AND (v_participation IS NULL OR (v_participation = 'team') = (t.registration_id IS NOT NULL))
      AND (v_search IS NULL OR r.attendee_name ILIKE '%' || v_search || '%' OR r.attendee_email ILIKE '%' || v_search || '%'
        OR t.name ILIKE '%' || v_search || '%')),
  page AS (
    SELECT * FROM matched ORDER BY
      CASE WHEN v_sort = 'name' THEN lower(attendee_name) END,
      CASE WHEN v_sort = 'oldest' THEN registered_at END,
      CASE WHEN v_sort = 'newest' THEN registered_at END DESC, id
    OFFSET v_offset LIMIT v_limit)
  SELECT (SELECT count(*) FROM matched),
    coalesce((SELECT jsonb_agg(private.form_registration_json(p, true) ORDER BY
        CASE WHEN v_sort = 'name' THEN lower(p.attendee_name) END,
        CASE WHEN v_sort = 'oldest' THEN p.registered_at END,
        CASE WHEN v_sort = 'newest' THEN p.registered_at END DESC, p.id) FROM page p), '[]'::jsonb),
    coalesce((SELECT jsonb_object_agg(v.version::text, v.structure) FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version IN (SELECT form_version FROM page)), '{}'::jsonb)
  INTO v_total, v_rows, v_versions;
  SELECT jsonb_build_object('pending', count(*) FILTER (WHERE status = 'pending'),
      'confirmed', count(*) FILTER (WHERE status = 'confirmed'), 'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
      'rejected', count(*) FILTER (WHERE status = 'rejected'), 'withdrawn', count(*) FILTER (WHERE status = 'withdrawn'),
      'superseded', count(*) FILTER (WHERE status = 'superseded'), 'all', count(*),
      'completed', count(*) FILTER (WHERE status = 'confirmed' AND completed_at IS NOT NULL))
    INTO v_counts FROM public.registrations WHERE form_id = f.id;
  -- The same order form_promote enforces.
  SELECT jsonb_build_object('id', r.id, 'name', r.attendee_name, 'registeredAt', r.registered_at) INTO v_next
  FROM public.registrations r WHERE r.form_id = f.id AND r.status = 'waitlisted'
  ORDER BY r.registered_at, r.id LIMIT 1;
  RETURN jsonb_build_object('code', 'SUCCESS', 'total', v_total, 'counts', v_counts, 'responses', v_rows,
    'versions', v_versions, 'nextWaitlisted', v_next);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- A copy keeps whether the form takes attendance and, from a form without an event, where; not its
-- dates, since a copy is usually a new run (redefines 0057).
CREATE OR REPLACE FUNCTION private.form_duplicate(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_id uuid := gen_random_uuid(); v_title jsonb; v_state jsonb;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.create', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_title := private.form_title(f);
  v_state := private.form_state(f);
  INSERT INTO private.registration_forms (id, committee_id, project_id, title_en, title_ar, description_en, description_ar,
      capacity, waitlist, acceptance, participation, team_min, team_max, team_members, audience, phone_mode, allow_edit,
      allow_withdraw, confirmation_en, confirmation_ar, draft, created_by, activity_location, attendance_enabled)
  VALUES (v_id, f.committee_id, f.project_id,
    left(CASE WHEN btrim(v_title ->> 'en') = '' THEN '' ELSE 'Copy of ' || (v_title ->> 'en') END, 200),
    left(CASE WHEN btrim(v_title ->> 'ar') = '' THEN '' ELSE 'نسخة من ' || (v_title ->> 'ar') END, 200),
    f.description_en, f.description_ar, (v_state ->> 'capacity')::integer, f.waitlist, f.acceptance, f.participation,
    f.team_min, f.team_max, f.team_members, f.audience, v_state ->> 'phoneMode', f.allow_edit, f.allow_withdraw,
    f.confirmation_en, f.confirmation_ar, f.draft, p_actor, f.activity_location, f.attendance_enabled);
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, 'authenticated', p_actor, 'form.duplicated', jsonb_build_object('formId', v_id, 'from', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

-- A member's own registrations in forms without an event, most recent first (an event's stay in
-- list_own_registrations). Guest registrations made with the member's confirmed email are linked
-- first, as for events.
CREATE FUNCTION private.form_own_registrations(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_email text; v_form uuid; v_rows jsonb;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT lower(email) INTO v_email FROM private.access_auth_users WHERE id = p_actor;
  FOR v_form IN SELECT DISTINCT r.form_id FROM public.registrations r
      JOIN private.registration_forms f ON f.id = r.form_id AND f.event_id IS NULL
      WHERE r.member_id IS NULL AND r.attendee_email = v_email AND r.status IN ('pending', 'confirmed', 'waitlisted') LOOP
    PERFORM private.form_link_member(p_actor, v_form);
  END LOOP;
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.sort_at DESC, x.id), '[]'::jsonb) INTO v_rows FROM (
    SELECT r.id, coalesce(f.activity_starts_at, r.registered_at) AS sort_at,
      jsonb_build_object('formId', f.id, 'title', private.form_title(f),
        'context', CASE WHEN f.project_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'project',
            'projectId', CASE WHEN p.published_content IS NOT NULL THEN p.id END,
            'title', coalesce(p.published_content -> 'title', '{}'::jsonb))
          FROM private.projects p WHERE p.id = f.project_id) ELSE jsonb_build_object('kind', 'standalone') END,
        'activity', private.form_activity(f) - 'title', 'status', r.status, 'registeredAt', r.registered_at,
        'attended', r.attended, 'checkedInAt', r.checked_in_at, 'completedAt', r.completed_at,
        'attendance', private.form_attendance_live(f)) AS item
    FROM public.registrations r JOIN private.registration_forms f ON f.id = r.form_id
    WHERE r.member_id = p_actor AND f.event_id IS NULL AND f.status IN ('published', 'closed')
      AND r.status IN ('pending', 'confirmed', 'waitlisted', 'rejected')
    ORDER BY coalesce(f.activity_starts_at, r.registered_at) DESC LIMIT 100
  ) x;
  RETURN jsonb_build_object('code', 'SUCCESS', 'registrations', v_rows);
END $$;


-- =============================================================================================
-- 7. Ownership, grants and self-check
-- =============================================================================================

-- Every routine this migration creates belongs to the routine owner and is closed to everyone; the
-- entry points below are then opened to the application. Redefined routines keep their owner and
-- grants. The renamed cert_issue_base keeps 0053's closed grants; the new cert_issue, like the old
-- one, is reached only through cert_issue_with_email.
DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname = ANY (ARRAY['form_activity', 'form_attendance_live', 'form_context_event', 'form_link_member',
        'form_record_checkin', 'form_attendance_session', 'form_member_attendance', 'form_confirm_attendance',
        'form_scan_pass', 'form_attendance_list', 'form_attendance_history', 'form_manual_attendance', 'event_form_id',
        'form_comm_event_kinds', 'form_comm_automatic_kinds', 'form_comm_recipients', 'form_comm_already_sent',
        'form_comm_previous', 'form_comm_available', 'form_comm_statuses', 'form_comm_kinds', 'form_comm_overview',
        'form_comm_preview', 'form_comm_send', 'form_comm_targets', 'form_comm_deliveries', 'form_comm_retry',
        'form_comm_settings_save', 'form_reminder_save',
        'cert_context_form', 'cert_form_values', 'cert_form_rule', 'cert_issue_form', 'cert_issue', 'cert_issue_base',
        'cert_form_settings_save', 'cert_form_overview', 'form_own_registrations']) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname = ANY (ARRAY['form_attendance_session', 'form_member_attendance', 'form_confirm_attendance',
        'form_scan_pass', 'form_attendance_list', 'form_attendance_history', 'form_manual_attendance',
        'form_comm_overview', 'form_comm_preview', 'form_comm_send', 'form_comm_deliveries', 'form_comm_retry',
        'form_comm_settings_save', 'form_reminder_save', 'cert_form_settings_save', 'cert_form_overview',
        'form_own_registrations']) LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ DECLARE v_name text; v_count integer; BEGIN
  IF private.core_schema_version() <> 58 THEN RAISE EXCEPTION '0058 self-check failed: version'; END IF;
  IF (SELECT count(*) FROM private.permission_catalog WHERE area = 'attendance') <> 5 THEN
    RAISE EXCEPTION '0058 self-check failed: permissions';
  END IF;
  -- Every engine row names its form, and its event is its form's.
  IF EXISTS (SELECT 1 FROM private.registration_forms WHERE event_id IS NOT NULL AND NOT attendance_enabled)
     OR EXISTS (SELECT 1 FROM private.event_checkin_sessions s JOIN private.registration_forms f ON f.id = s.form_id
       WHERE f.event_id IS DISTINCT FROM s.event_id)
     OR EXISTS (SELECT 1 FROM private.event_comm_settings s JOIN private.registration_forms f ON f.id = s.form_id
       WHERE f.event_id IS DISTINCT FROM s.event_id)
     OR EXISTS (SELECT 1 FROM private.event_reminder_rules s JOIN private.registration_forms f ON f.id = s.form_id
       WHERE f.event_id IS DISTINCT FROM s.event_id)
     OR EXISTS (SELECT 1 FROM private.email_campaigns c WHERE (c.event_id IS NOT NULL OR c.event_kind IS NOT NULL)
       AND (c.form_id IS NULL OR (SELECT f.event_id FROM private.registration_forms f WHERE f.id = c.form_id)
         IS DISTINCT FROM c.event_id))
     OR EXISTS (SELECT 1 FROM private.certificate_event_settings s JOIN private.registration_forms f ON f.id = s.form_id
       WHERE f.event_id IS DISTINCT FROM s.event_id)
     OR EXISTS (SELECT 1 FROM private.certificate_batches b WHERE b.event_id IS NOT NULL
       AND b.form_id IS DISTINCT FROM (SELECT f.id FROM private.registration_forms f WHERE f.event_id = b.event_id))
     OR EXISTS (SELECT 1 FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
       WHERE c.form_id IS DISTINCT FROM b.form_id) THEN
    RAISE EXCEPTION '0058 self-check failed: form context';
  END IF;
  -- An event's automatic certificates keep issuing on attendance; nothing else changed rule.
  IF EXISTS (SELECT 1 FROM private.certificate_event_settings
      WHERE event_id IS NOT NULL AND rule <> CASE WHEN enabled THEN 'on_attendance' ELSE 'manual' END) THEN
    RAISE EXCEPTION '0058 self-check failed: certificate rules';
  END IF;
  IF cardinality(private.event_comm_kinds()) <> 15
     OR (SELECT count(*) FROM private.email_templates WHERE id IN ('0e000000-0000-4000-8000-000000000113',
       '0e000000-0000-4000-8000-000000000114', '0e000000-0000-4000-8000-000000000115')
       AND published_version_id IS NOT NULL AND archived_at IS NULL) <> 3 THEN
    RAISE EXCEPTION '0058 self-check failed: communication kinds';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['form_attendance_session', 'form_member_attendance', 'form_confirm_attendance',
      'form_scan_pass', 'form_attendance_list', 'form_attendance_history', 'form_manual_attendance',
      'form_comm_overview', 'form_comm_preview', 'form_comm_send', 'form_comm_deliveries', 'form_comm_retry',
      'form_comm_settings_save', 'form_reminder_save', 'cert_form_settings_save', 'cert_form_overview',
      'form_own_registrations', 'form_save', 'form_review', 'form_responses'] LOOP
    SELECT count(*) INTO v_count FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = v_name
      AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
      AND p.proconfig = ARRAY['search_path=public, pg_temp']
      AND has_function_privilege('app_runtime', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE');
    IF v_count <> 1 THEN RAISE EXCEPTION '0058 self-check failed: %', v_name; END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY['cert_issue', 'cert_issue_base', 'cert_issue_form', 'form_record_checkin',
      'form_link_member', 'form_comm_recipients', 'form_comm_targets', 'cert_form_rule'] LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = v_name
        AND (has_function_privilege('app_runtime', p.oid, 'EXECUTE')
          OR pg_get_userbyid(p.proowner) <> 'uc02_routine_owner')) THEN
      RAISE EXCEPTION '0058 self-check failed: internal %', v_name;
    END IF;
  END LOOP;
END $$;
