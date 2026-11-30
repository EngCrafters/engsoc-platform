-- 0046: the Technical Team committee is removed, and registration no longer asks for a discipline
-- (owner request 2026-11-30, ADR 0037). Requires 0045.
--
-- 1. The committee with slug technical-team leaves the committee structure. Technical access (the
--    TECHNICAL level, ADR 0012) was never tied to it and is unchanged. The migration refuses while
--    the committee owns anything that must not be lost: events, projects, certificates, email
--    campaigns, manager grants (active or historical), teams, roster places or leadership. It
--    removes only what exists because the committee exists: registrants' requests to join it and
--    its permission settings. Audit rows stay, keeping its id as a plain reference (as deleted
--    events' rows do, ADR 0024), so the audit's foreign key to committees is dropped. One audit row
--    records the removal, with the join requests it removed.
-- 2. A registration may leave the discipline out. Applications keep the discipline they were
--    given; members still set theirs in their profile, and the Email Centre and certificate
--    filters still use it. The submission routine accepts no discipline, and still validates one
--    that is sent (by a website build that still asks for it).

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 46 $$;

-- =============================================================================================
-- 1. The Technical Team committee
-- =============================================================================================

-- Audit rows outlive what they describe (ADR 0024): the committee id stays as a plain reference.
DO $$ DECLARE v_name text; BEGIN
  FOR v_name IN SELECT conname FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
      AND contype = 'f' AND confrelid = 'public.committees'::regclass LOOP
    EXECUTE format('ALTER TABLE private.uc02_audit DROP CONSTRAINT %I', v_name);
  END LOOP;
END $$;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action = ''committee.deleted'')';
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
    'committee.registration_changed', 'team.registration_changed', 'committee.deleted']
$$;

DO $$
DECLARE
  c public.committees%ROWTYPE;
  v_blockers text[] := '{}';
  v_requests jsonb;
  v_permissions integer;
BEGIN
  -- The committee catalog lock the administration routines take (0032), so no grant, team or
  -- event can be added to it while it is removed.
  PERFORM pg_advisory_xact_lock(hashtextextended('committee-catalog', 0));
  SELECT * INTO c FROM public.committees WHERE slug = 'technical-team' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  IF EXISTS (SELECT 1 FROM public.events WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'events'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.projects WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'projects'::text; END IF;
  IF EXISTS (SELECT 1 FROM public.administrative_access WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'manager grants'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.committee_teams WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'teams'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.committee_members WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'roster members'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.leadership_appointments WHERE committee_id = c.id)
     OR EXISTS (SELECT 1 FROM private.leadership_requests WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'leadership appointments or requests'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.certificate_templates WHERE committee_id = c.id)
     OR EXISTS (SELECT 1 FROM private.certificate_batches WHERE committee_id = c.id)
     OR EXISTS (SELECT 1 FROM private.issued_certificates WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'certificates'::text; END IF;
  IF EXISTS (SELECT 1 FROM private.email_campaigns WHERE committee_id = c.id) THEN
    v_blockers := v_blockers || 'email campaigns'::text; END IF;
  IF cardinality(v_blockers) > 0 THEN
    RAISE EXCEPTION '0046: the Technical Team committee still has %; move or remove them first',
      array_to_string(v_blockers, ', ');
  END IF;

  -- Registrants' requests to join it: their applications and memberships are not affected.
  WITH gone AS (
    DELETE FROM private.committee_join_requests WHERE committee_id = c.id
    RETURNING id, application_id, status, created_at
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', id, 'applicationId', application_id,
      'status', status) ORDER BY created_at, id), '[]'::jsonb)
  INTO v_requests FROM gone;
  DELETE FROM private.group_permissions WHERE committee_id = c.id;
  GET DIAGNOSTICS v_permissions = ROW_COUNT;

  -- Anything else still pointing at it (a table this list does not know) stops the migration here.
  DELETE FROM public.committees WHERE id = c.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
  VALUES (c.id, 'migration', 'committee.deleted', jsonb_build_object(
    'name', c.name, 'slug', c.slug, 'joinRequests', v_requests, 'permissionRows', v_permissions,
    'reason', 'Removed from the committee structure by the owner''s request of 2026-11-30 (ADR 0037)'));
END $$;

-- The committee no longer exists, so the routines stop treating its slug as protected from
-- archiving: only Society Affairs, which the membership and project workflows name, stays so.
-- Each routine is rewritten from its own current definition, changing that list only.
DO $$
DECLARE v_fn regprocedure; v_def text; v_new text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.admin_list_committees(uuid)'::regprocedure,
    'private.admin_get_committee(uuid,uuid)'::regprocedure,
    'private.admin_set_committee_archived(uuid,uuid,boolean)'::regprocedure] LOOP
    v_def := pg_get_functiondef(v_fn);
    v_new := replace(v_def, '(''society-affairs'', ''technical-team'')', '(''society-affairs'')');
    IF v_new = v_def THEN RAISE EXCEPTION '0046: % does not list the protected committees as expected', v_fn; END IF;
    EXECUTE v_new;
  END LOOP;
END $$;

-- =============================================================================================
-- 2. Registration without a discipline
-- =============================================================================================
ALTER TABLE private.membership_applications ALTER COLUMN discipline DROP NOT NULL;
COMMENT ON COLUMN private.membership_applications.discipline IS
  'The discipline the applicant gave, if any. Registration no longer asks for it (ADR 0037); members set it in their profile.';

-- 0045's v3, with the discipline optional: absent is accepted, a value sent must still be known.
CREATE OR REPLACE FUNCTION private.submit_membership_application_v3(
  p_full_name text, p_email text, p_category text, p_institution_id text, p_institution_name text,
  p_academic_year integer, p_discipline text, p_interests text[], p_consent_version text,
  p_status_token_hash text, p_ip inet, p_committee uuid, p_team uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name text := btrim(coalesce(p_full_name, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_institution_name text := nullif(btrim(coalesce(p_institution_name, '')), '');
  v_discipline text := nullif(btrim(coalesce(p_discipline, '')), '');
  v_interests text[] := coalesce(p_interests, '{}');
  v_field text; v_recent integer; v_id uuid; v_automatic boolean; v_activation text;
  v_status private.membership_application_status; v_problem jsonb; v_request uuid;
BEGIN
  IF p_ip IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_IP'); END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'fullName'); END IF;
  IF char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'email'); END IF;
  v_field := private.membership_details_invalid_field(p_category, p_institution_id, v_institution_name,
    p_academic_year);
  IF v_field IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_field); END IF;
  IF v_discipline IS NOT NULL AND NOT (v_discipline = ANY (private.member_discipline_ids())) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'discipline'); END IF;
  IF cardinality(v_interests) > 4 OR array_position(v_interests, NULL) IS NOT NULL
     OR NOT (v_interests <@ private.member_interest_ids())
     OR (SELECT count(DISTINCT x) FROM unnest(v_interests) x) <> cardinality(v_interests) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'interests'); END IF;
  IF p_consent_version IS NULL OR p_consent_version NOT IN ('2026-10-v1', '2026-11-v2') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'consent'); END IF;
  IF p_status_token_hash IS NULL OR p_status_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'statusToken'); END IF;
  -- The committee choice, checked against the settings in force now.
  v_problem := private.enrollment_problem(p_committee, p_team);
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR') || v_problem; END IF;

  -- The same five an hour per address as 0025, in the same log.
  DELETE FROM private.membership_submission_attempts WHERE created_at < clock_timestamp() - interval '1 day';
  INSERT INTO private.membership_submission_attempts (ip_address) VALUES (p_ip);
  SELECT count(*) INTO v_recent FROM private.membership_submission_attempts
  WHERE ip_address = p_ip AND created_at > clock_timestamp() - interval '1 hour';
  IF v_recent > 5 THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;

  IF EXISTS (SELECT 1 FROM public.members WHERE lower(email) = v_email) THEN
    RETURN jsonb_build_object('code', 'ALREADY_MEMBER'); END IF;
  IF EXISTS (SELECT 1 FROM private.membership_applications
      WHERE status IN ('pending_review', 'verified', 'approved') AND email = v_email) THEN
    RETURN jsonb_build_object('code', 'ALREADY_APPLIED'); END IF;

  SELECT approval_policy = 'automatic', account_activation INTO v_automatic, v_activation
  FROM private.membership_settings FOR SHARE;
  v_automatic := coalesce(v_automatic, false);
  v_status := CASE WHEN v_automatic THEN 'approved' ELSE 'pending_review' END;

  BEGIN
    INSERT INTO private.membership_applications (full_name, email, university_id, academic_year,
      discipline, interests, consent_version, status_token_hash, category, institution_id,
      institution_name, status, decided_at, auto_approved, account_activation)
    VALUES (v_name, v_email, NULL, p_academic_year, v_discipline, v_interests, p_consent_version,
      p_status_token_hash, p_category, p_institution_id, v_institution_name,
      v_status, CASE WHEN v_automatic THEN now() END, v_automatic, v_activation)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('code', 'ALREADY_APPLIED');
  END;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
  VALUES (NULL, 'anonymous', 'membership.submitted',
    jsonb_build_object('applicationId', v_id, 'category', p_category));
  IF v_automatic THEN
    INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
    VALUES (NULL, 'anonymous', 'membership.approved', jsonb_build_object(
      'applicationId', v_id, 'previous', 'pending_review', 'next', 'approved',
      'reviewer', NULL, 'policy', 'automatic', 'documentDeleted', false, 'hasNote', false));
  END IF;
  -- The committee choice: a request of its own, separate from the Society membership.
  IF p_committee IS NOT NULL THEN
    INSERT INTO private.committee_join_requests (application_id, committee_id, team_id)
    VALUES (v_id, p_committee, p_team) RETURNING id INTO v_request;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
    VALUES (p_committee, 'anonymous', 'committee.join_requested', jsonb_build_object(
      'applicationId', v_id, 'requestId', v_request, 'teamId', p_team));
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'applicationId', v_id, 'status', v_status::text,
    'accountActivation', v_activation,
    'enrollment', CASE WHEN p_committee IS NULL THEN NULL
      ELSE jsonb_build_object('committeeId', p_committee, 'teamId', p_team, 'status', 'pending') END);
END $$;

-- =============================================================================================
-- Self-check
-- =============================================================================================
DO $$ BEGIN
  IF private.core_schema_version() <> 46
     OR EXISTS (SELECT 1 FROM public.committees WHERE slug = 'technical-team')
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
          AND contype = 'f' AND confrelid = 'public.committees'::regclass)
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'private'::regnamespace
          AND proname IN ('admin_list_committees', 'admin_get_committee', 'admin_set_committee_archived')
          AND (prosrc LIKE '%technical-team%' OR pg_get_userbyid(proowner) <> 'uc02_routine_owner'))
     OR (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'private.membership_applications'::regclass
          AND attname = 'discipline')
     OR (SELECT pg_get_userbyid(proowner) FROM pg_proc
          WHERE oid = 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)'::regprocedure) <> 'uc02_routine_owner'
     OR NOT has_function_privilege('app_runtime', 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_set_committee_archived(uuid,uuid,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_list_committees(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_get_committee(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0046 self-check failed';
  END IF;
END $$;
