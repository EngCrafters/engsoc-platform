-- 0048: committee and team membership without approval, changed from the profile (owner request
-- 2026-11-30, ADR 0038). Requires 0047.
--
-- 1. A registration's committee or team choice is kept with the application (new columns) and,
--    with no request to decide, the member joins that roster when the membership is activated
--    (membership_complete_activation, which every activation path uses). Existing pending join
--    requests are accepted automatically; their rows and audit stay as history.
-- 2. Members change their own roster place: join (when on none), change or leave the team, move to
--    another open committee, or leave. One transaction, re-checked, audited; refused while they
--    hold a Chief or Assistant Chief appointment there. Leadership and dashboard access are never
--    changed by membership.
-- 3. The member filters' Teams also match a team's roster members; the member's administration
--    page lists each roster place with its team; the committee page lists registrants who join
--    when their membership starts.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 48 $$;

-- =============================================================================================
-- 1. The choice kept with the application
-- =============================================================================================
ALTER TABLE private.membership_applications
  ADD COLUMN committee_id uuid REFERENCES public.committees (id),
  ADD COLUMN team_id uuid REFERENCES private.committee_teams (id) ON DELETE SET NULL,
  ADD CONSTRAINT membership_applications_team_needs_committee CHECK (team_id IS NULL OR committee_id IS NOT NULL);
COMMENT ON COLUMN private.membership_applications.committee_id IS
  'The committee chosen at registration (ADR 0038); the member joins its roster when the membership is activated.';
COMMENT ON COLUMN private.membership_applications.team_id IS
  'The team chosen at registration within committee_id, if any (set null if the team is deleted).';
CREATE INDEX membership_applications_committee_idx ON private.membership_applications (committee_id)
  WHERE committee_id IS NOT NULL;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action = ''committee.join_skipped'')';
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
    'committee.join_skipped']
$$;

-- Whether a member holds an active leadership appointment in a committee (itself or any of its
-- teams; p_team NULL) or in one team.
CREATE FUNCTION private.member_leads_in(p_member uuid, p_committee uuid, p_team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM private.leadership_appointments la
    LEFT JOIN private.committee_teams t ON t.id = la.team_id
    WHERE la.member_id = p_member AND la.ended_at IS NULL
      AND CASE WHEN p_team IS NULL THEN coalesce(la.committee_id, t.committee_id) = p_committee
               ELSE la.team_id = p_team END)
$$;

-- Puts a newly activated member on the roster chosen at registration (internal; the caller holds
-- the application). The committee must still be live; it need not still be open. A team no longer
-- active is left out. p_actor NULL: the migration itself.
CREATE FUNCTION private.registration_roster_join(p_application uuid, p_member uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE a private.membership_applications%ROWTYPE; c public.committees%ROWTYPE; v_team uuid; v_added boolean;
  v_kind text := CASE WHEN p_actor IS NULL THEN 'migration' ELSE 'authenticated' END;
BEGIN
  SELECT * INTO a FROM private.membership_applications WHERE id = p_application;
  IF NOT FOUND OR a.committee_id IS NULL OR p_member IS NULL THEN RETURN; END IF;
  SELECT * INTO c FROM public.committees WHERE id = a.committee_id FOR SHARE;
  IF NOT FOUND OR c.slug IS NULL OR c.archived_at IS NOT NULL THEN
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (a.committee_id, v_kind, p_actor, 'committee.join_skipped', jsonb_build_object(
      'memberId', p_member, 'applicationId', a.id, 'teamId', a.team_id, 'reason', 'committee_unavailable'));
    RETURN;
  END IF;
  SELECT id INTO v_team FROM private.committee_teams
    WHERE id = a.team_id AND committee_id = c.id AND status = 'active' FOR SHARE;
  INSERT INTO private.committee_members (committee_id, member_id, team_id)
  VALUES (c.id, p_member, v_team)
  ON CONFLICT (committee_id, member_id) DO UPDATE
    SET team_id = coalesce(private.committee_members.team_id, excluded.team_id)
  RETURNING (xmax = 0) INTO v_added;
  IF v_added THEN
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (c.id, v_kind, p_actor, 'committee.member_added', jsonb_build_object(
      'memberId', p_member, 'teamId', v_team, 'source', 'registration', 'applicationId', a.id,
      'teamLeftOut', a.team_id IS NOT NULL AND v_team IS NULL));
  END IF;
END $$;

-- What the applicant and the dashboard see of the registration's committee choice: accepted (joins
-- when the membership starts), joined (on the roster), not_on_roster (left or changed since) or
-- cancelled (the application was rejected). An application from before 0048 with only a decided
-- join request shows that request, as 0045 did.
CREATE FUNCTION private.application_enrollment_json(a private.membership_applications) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN a.committee_id IS NOT NULL THEN jsonb_build_object(
      'committeeId', a.committee_id,
      'committee', (SELECT jsonb_build_object('en', c.name, 'ar', c.name_ar) FROM public.committees c WHERE c.id = a.committee_id),
      'teamId', a.team_id,
      'team', (SELECT jsonb_build_object('en', t.name_en, 'ar', t.name_ar) FROM private.committee_teams t WHERE t.id = a.team_id),
      'status', CASE WHEN a.status = 'rejected' THEN 'cancelled'
        WHEN a.member_id IS NULL THEN 'accepted'
        WHEN EXISTS (SELECT 1 FROM private.committee_members cm
          WHERE cm.committee_id = a.committee_id AND cm.member_id = a.member_id) THEN 'joined'
        ELSE 'not_on_roster' END)
    ELSE (SELECT private.enrollment_json(r, a.status::text) FROM private.committee_join_requests r
      WHERE r.application_id = a.id) END
$$;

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
  v_status private.membership_application_status; v_problem jsonb;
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
      institution_name, status, decided_at, auto_approved, account_activation, committee_id, team_id)
    VALUES (v_name, v_email, NULL, p_academic_year, v_discipline, v_interests, p_consent_version,
      p_status_token_hash, p_category, p_institution_id, v_institution_name,
      v_status, CASE WHEN v_automatic THEN now() END, v_automatic, v_activation,
      p_committee, CASE WHEN p_committee IS NULL THEN NULL ELSE p_team END)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('code', 'ALREADY_APPLIED');
  END;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
  VALUES (NULL, 'anonymous', 'membership.submitted',
    jsonb_build_object('applicationId', v_id, 'category', p_category,
      'committeeId', p_committee, 'teamId', p_team));
  IF v_automatic THEN
    INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
    VALUES (NULL, 'anonymous', 'membership.approved', jsonb_build_object(
      'applicationId', v_id, 'previous', 'pending_review', 'next', 'approved',
      'reviewer', NULL, 'policy', 'automatic', 'documentDeleted', false, 'hasNote', false));
  END IF;
  -- ADR 0038: the committee choice is kept with the application, and the member joins that
  -- roster when the membership is activated. No request waits for a decision.
  RETURN jsonb_build_object('code', 'SUCCESS', 'applicationId', v_id, 'status', v_status::text,
    'accountActivation', v_activation,
    'enrollment', CASE WHEN p_committee IS NULL THEN NULL
      ELSE jsonb_build_object('committeeId', p_committee, 'teamId', p_team, 'status', 'accepted') END);
END $$;

CREATE OR REPLACE FUNCTION private.membership_complete_activation(
  p_application_id uuid, p_user uuid, p_actor uuid, p_completed_by text, p_invitation text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_app private.membership_applications%ROWTYPE;
BEGIN
  SELECT * INTO v_app FROM private.membership_applications WHERE id = p_application_id;
  IF NOT FOUND OR v_app.status <> 'approved' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF v_app.activated_at IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'ALREADY_ACTIVE', 'memberId', v_app.member_id);
  END IF;
  IF EXISTS (SELECT 1 FROM public.members WHERE id = p_user) THEN
    -- Already a member under this identity (for example after an earlier application).
    NULL;
  ELSIF EXISTS (SELECT 1 FROM public.members
      WHERE lower(email) = v_app.email OR university_id = v_app.university_id) THEN
    RETURN jsonb_build_object('code', 'CONFLICT');
  ELSE
    INSERT INTO public.members (id, full_name, email, university_id, year, major, status,
      category, institution_id, institution_name)
    VALUES (p_user, v_app.full_name, v_app.email, v_app.university_id, v_app.academic_year,
      v_app.discipline, 'member', v_app.category, v_app.institution_id, v_app.institution_name);
  END IF;
  UPDATE private.membership_applications
  SET member_id = p_user, auth_user_id = p_user, activated_at = now(), revision = revision + 1
  WHERE id = v_app.id;
  -- ADR 0038: the committee or team chosen at registration, in the same transaction.
  PERFORM private.registration_roster_join(v_app.id, p_user, p_actor);
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'membership.activated', jsonb_build_object(
    'applicationId', v_app.id, 'memberId', p_user, 'invitation', p_invitation,
    'reviewer', p_completed_by));
  RETURN jsonb_build_object('code', 'SUCCESS', 'memberId', p_user);
END $$;

CREATE OR REPLACE FUNCTION private.get_membership_application_status(p_status_token_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_app private.membership_applications%ROWTYPE;
BEGIN
  IF p_status_token_hash IS NULL OR p_status_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  SELECT * INTO v_app FROM private.membership_applications WHERE status_token_hash = p_status_token_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  -- Verification is an internal stage: to the applicant it is still "under review".
  RETURN jsonb_build_object('code', 'SUCCESS',
    'status', CASE WHEN v_app.status = 'verified' THEN 'pending_review' ELSE v_app.status::text END,
    'submittedAt', v_app.submitted_at, 'decidedAt', v_app.decided_at,
    'activated', v_app.activated_at IS NOT NULL,
    'accountActivation', coalesce(v_app.account_activation, 'email_confirmation'),
    'enrollment', private.application_enrollment_json(v_app));
END $$;

CREATE OR REPLACE FUNCTION private.get_membership_application(p_actor uuid, p_application_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_kind text := private.membership_reviewer_kind(p_actor, false);
  v_app private.membership_applications%ROWTYPE;
  v_document jsonb;
BEGIN
  IF v_kind IS NULL THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO v_app FROM private.membership_applications WHERE id = p_application_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT jsonb_build_object('mediaType', media_type, 'byteSize', byte_size) INTO v_document
  FROM private.membership_documents WHERE application_id = v_app.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'reviewer', v_kind,
    'policy', (SELECT approval_policy FROM private.membership_settings),
    'ownApplication', coalesce(v_app.email = private.membership_actor_email(p_actor), false),
    'application', jsonb_build_object(
      'id', v_app.id, 'fullName', v_app.full_name, 'email', v_app.email,
      'universityId', v_app.university_id, 'academicYear', v_app.academic_year,
      'discipline', v_app.discipline, 'interests', to_jsonb(v_app.interests),
      'consentVersion', v_app.consent_version, 'consentAcceptedAt', v_app.consent_accepted_at,
      'status', v_app.status::text, 'submittedAt', v_app.submitted_at,
      'verifiedBy', v_app.verified_by, 'verifiedAt', v_app.verified_at,
      'verifiedByEmail', private.membership_actor_email(v_app.verified_by),
      'decidedBy', v_app.decided_by, 'decidedAt', v_app.decided_at,
      'decidedByEmail', private.membership_actor_email(v_app.decided_by),
      'autoApproved', v_app.auto_approved,
      'accountActivation', v_app.account_activation,
      'accountUnverified', v_app.immediate_account_id IS NOT NULL
        AND v_app.auth_user_id = v_app.immediate_account_id,
      'decisionNote', v_app.decision_note, 'memberId', v_app.member_id,
      'activatedAt', v_app.activated_at, 'documentDeletedAt', v_app.document_deleted_at,
      'revision', v_app.revision, 'document', v_document,
      'enrollment', private.application_enrollment_json(v_app))
      || private.membership_details_json(v_app.category, v_app.institution_id, v_app.institution_name));
END $$;

CREATE OR REPLACE FUNCTION private.admin_committee_enrollment(p_actor uuid, p_committee uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.committees%ROWTYPE;
BEGIN
  IF NOT private.can_view_committee(p_actor, p_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM public.committees WHERE id = p_committee AND slug IS NOT NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'settings', jsonb_build_object('open', c.registration_open, 'nameAr', c.name_ar,
      'description', c.description, 'descriptionAr', c.description_ar),
    'teams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name_en, 'nameAr', t.name_ar,
        'status', t.status, 'open', t.registration_open) ORDER BY t.status <> 'active', t.name_en), '[]'::jsonb)
      FROM private.committee_teams t WHERE t.committee_id = c.id AND t.status <> 'archived'),
    'requests', (SELECT coalesce(jsonb_agg(x.j ORDER BY x.pending DESC, x.at DESC), '[]'::jsonb) FROM (
      SELECT r.status = 'pending' AND a.status <> 'rejected' AS pending, r.created_at AS at,
        private.enrollment_json(r, a.status::text) || jsonb_build_object('revision', r.revision,
          'applicationId', a.id, 'name', coalesce(m.full_name, a.full_name), 'email', coalesce(m.email, a.email),
          'applicationStatus', CASE WHEN a.status = 'verified' THEN 'pending_review' ELSE a.status::text END,
          'memberId', a.member_id, 'onRoster', EXISTS (SELECT 1 FROM private.committee_members cm
            WHERE cm.committee_id = r.committee_id AND cm.member_id = a.member_id),
          'note', r.decision_note, 'decidedByEmail', private.membership_actor_email(r.decided_by)) AS j
      FROM private.committee_join_requests r JOIN private.membership_applications a ON a.id = r.application_id
      LEFT JOIN public.members m ON m.id = a.member_id
      WHERE r.committee_id = c.id AND (r.status = 'pending'
        OR r.id IN (SELECT id FROM private.committee_join_requests WHERE committee_id = c.id AND status <> 'pending'
          ORDER BY decided_at DESC LIMIT 50))) x),
    -- ADR 0038: registrants who chose this committee and join its roster when their membership
    -- starts (nothing to decide).
    'waiting', (SELECT coalesce(jsonb_agg(jsonb_build_object('applicationId', a.id, 'name', a.full_name,
        'email', a.email, 'teamId', a.team_id,
        'team', (SELECT t.name_en FROM private.committee_teams t WHERE t.id = a.team_id),
        'submittedAt', a.submitted_at,
        'applicationStatus', CASE WHEN a.status = 'verified' THEN 'pending_review' ELSE a.status::text END)
        ORDER BY a.submitted_at, a.id), '[]'::jsonb)
      FROM private.membership_applications a
      WHERE a.committee_id = c.id AND a.member_id IS NULL AND a.status <> 'rejected'),
    'pending', (SELECT count(*) FROM private.committee_join_requests r JOIN private.membership_applications a
      ON a.id = r.application_id WHERE r.committee_id = c.id AND r.status = 'pending' AND a.status <> 'rejected'),
    'rosterTeams', (SELECT coalesce(jsonb_object_agg(cm.member_id, jsonb_build_object('id', t.id, 'name', t.name_en)), '{}'::jsonb)
      FROM private.committee_members cm JOIN private.committee_teams t ON t.id = cm.team_id
      WHERE cm.committee_id = c.id));
END $$;

-- =============================================================================================
-- 2. The member's own committee and team
-- =============================================================================================

-- The member's roster places, with whether they lead there, and the committees they may choose.
CREATE FUNCTION private.get_own_committees(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM public.members WHERE id = p_actor) THEN
    RETURN jsonb_build_object('code', 'MEMBER_REQUIRED'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'memberships', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'committeeId', c.id, 'committee', jsonb_build_object('en', c.name, 'ar', c.name_ar),
        'teamId', t.id,
        'team', CASE WHEN t.id IS NULL THEN NULL ELSE jsonb_build_object('en', t.name_en, 'ar', t.name_ar) END,
        'archived', c.archived_at IS NOT NULL, 'joinedAt', cm.added_at,
        -- Leaving or moving away from the committee, or leaving the team, waits for these to end.
        'leadsCommittee', private.member_leads_in(p_actor, c.id, NULL),
        'leadsTeam', t.id IS NOT NULL AND private.member_leads_in(p_actor, c.id, t.id))
        ORDER BY cm.added_at, c.name), '[]'::jsonb)
      FROM private.committee_members cm JOIN public.committees c ON c.id = cm.committee_id
      LEFT JOIN private.committee_teams t ON t.id = cm.team_id
      WHERE cm.member_id = p_actor AND c.slug IS NOT NULL),
    'committees', private.registration_committees());
END $$;

-- A refusal from enrollment_problem, for the member: CLOSED or VALIDATION_ERROR with the field.
CREATE FUNCTION private.own_committee_problem(p_problem jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('code', CASE WHEN p_problem ->> 'reason' = 'closed' THEN 'CLOSED' ELSE 'VALIDATION_ERROR' END,
    'field', p_problem ->> 'field')
$$;

-- Changes one of the member's roster places (p_from), or joins one when they have none:
--   p_from NULL                → join p_committee (and p_team), open for registration;
--   p_committee = p_from       → change the team (NULL leaves the team, keeping the committee);
--   p_committee another one    → move: the old place goes, the new one comes, atomically;
--   p_committee NULL           → leave the committee.
-- The member's row is locked first, so their changes never interleave.
CREATE FUNCTION private.set_own_committee(p_actor uuid, p_from uuid, p_committee uuid, p_team uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old private.committee_members%ROWTYPE; v_problem jsonb; c public.committees%ROWTYPE;
  t private.committee_teams%ROWTYPE; v_change uuid := gen_random_uuid();
BEGIN
  IF p_actor IS NULL THEN RETURN jsonb_build_object('code', 'MEMBER_REQUIRED'); END IF;
  PERFORM 1 FROM public.members WHERE id = p_actor FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'MEMBER_REQUIRED'); END IF;
  IF p_team IS NOT NULL AND p_committee IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'team'); END IF;

  IF p_from IS NULL THEN
    IF p_committee IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'committee'); END IF;
    IF EXISTS (SELECT 1 FROM private.committee_members WHERE member_id = p_actor) THEN
      RETURN jsonb_build_object('code', 'ALREADY_ON_COMMITTEE', 'field', 'committee'); END IF;
    v_problem := private.enrollment_problem(p_committee, p_team);
    IF v_problem IS NOT NULL THEN RETURN private.own_committee_problem(v_problem); END IF;
    INSERT INTO private.committee_members (committee_id, member_id, team_id) VALUES (p_committee, p_actor, p_team);
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (p_committee, 'authenticated', p_actor, 'committee.member_added', jsonb_build_object(
      'memberId', p_actor, 'teamId', p_team, 'source', 'self'));
    RETURN private.get_own_committees(p_actor);
  END IF;

  SELECT * INTO v_old FROM private.committee_members WHERE committee_id = p_from AND member_id = p_actor FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'committee'); END IF;
  SELECT * INTO c FROM public.committees WHERE id = p_from FOR SHARE;
  IF c.slug IS NULL OR c.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'COMMITTEE_ARCHIVED', 'field', 'committee'); END IF;

  IF p_committee IS NULL THEN
    IF private.member_leads_in(p_actor, p_from, NULL) THEN
      RETURN jsonb_build_object('code', 'LEADERSHIP_HELD', 'field', 'committee'); END IF;
    DELETE FROM private.committee_members WHERE committee_id = p_from AND member_id = p_actor;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (p_from, 'authenticated', p_actor, 'committee.member_removed', jsonb_build_object(
      'memberId', p_actor, 'teamId', v_old.team_id, 'source', 'self'));
  ELSIF p_committee = p_from THEN
    IF p_team IS NOT DISTINCT FROM v_old.team_id THEN RETURN private.get_own_committees(p_actor); END IF;
    IF v_old.team_id IS NOT NULL AND private.member_leads_in(p_actor, p_from, v_old.team_id) THEN
      RETURN jsonb_build_object('code', 'LEADERSHIP_HELD', 'field', 'team'); END IF;
    IF p_team IS NOT NULL THEN
      SELECT * INTO t FROM private.committee_teams WHERE id = p_team FOR SHARE;
      IF NOT FOUND OR t.committee_id <> p_from OR t.status <> 'active' THEN
        RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'team'); END IF;
      IF NOT t.registration_open THEN RETURN jsonb_build_object('code', 'CLOSED', 'field', 'team'); END IF;
    END IF;
    UPDATE private.committee_members SET team_id = p_team WHERE committee_id = p_from AND member_id = p_actor;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (p_from, 'authenticated', p_actor, 'committee.member_updated', jsonb_build_object(
      'memberId', p_actor, 'previousTeamId', v_old.team_id, 'teamId', p_team, 'source', 'self'));
  ELSE
    IF private.member_leads_in(p_actor, p_from, NULL) THEN
      RETURN jsonb_build_object('code', 'LEADERSHIP_HELD', 'field', 'committee'); END IF;
    IF EXISTS (SELECT 1 FROM private.committee_members WHERE committee_id = p_committee AND member_id = p_actor) THEN
      RETURN jsonb_build_object('code', 'ALREADY_ON_COMMITTEE', 'field', 'committee'); END IF;
    v_problem := private.enrollment_problem(p_committee, p_team);
    IF v_problem IS NOT NULL THEN RETURN private.own_committee_problem(v_problem); END IF;
    DELETE FROM private.committee_members WHERE committee_id = p_from AND member_id = p_actor;
    INSERT INTO private.committee_members (committee_id, member_id, team_id) VALUES (p_committee, p_actor, p_team);
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (p_from, 'authenticated', p_actor, 'committee.member_removed', jsonb_build_object(
      'memberId', p_actor, 'teamId', v_old.team_id, 'source', 'self', 'changeId', v_change,
      'movedTo', p_committee)),
      (p_committee, 'authenticated', p_actor, 'committee.member_added', jsonb_build_object(
      'memberId', p_actor, 'teamId', p_team, 'source', 'self', 'changeId', v_change, 'movedFrom', p_from));
  END IF;
  RETURN private.get_own_committees(p_actor);
END $$;

-- =============================================================================================
-- 3. Filters and the member's administration page follow the roster
-- =============================================================================================
CREATE OR REPLACE FUNCTION private.audience_member_ids(p_audience jsonb)
RETURNS TABLE (member_id uuid)
LANGUAGE sql STABLE AS $$
  WITH f AS (
    SELECT private.email_text_list(p_audience, 'categories') AS categories,
      private.email_text_list(p_audience, 'institutions') AS institutions,
      (SELECT coalesce(array_agg(y::integer), '{}') FROM unnest(private.email_text_list(p_audience, 'years')) y) AS years,
      private.email_text_list(p_audience, 'disciplines') AS disciplines,
      private.email_text_list(p_audience, 'interests') AS interests,
      coalesce(nullif(private.email_text_list(p_audience, 'statuses'), '{}'), ARRAY['member']) AS statuses,
      private.email_text_list(p_audience, 'squ') AS squ,
      private.email_text_list(p_audience, 'leadership') AS leadership,
      private.email_uuid_list(p_audience, 'committees') AS committees,
      private.email_uuid_list(p_audience, 'teams') AS teams,
      private.email_uuid_list(p_audience, 'include') AS include,
      private.email_uuid_list(p_audience, 'exclude') AS exclude
  ), matched AS (
    SELECT m.id FROM public.members m, f
    WHERE (cardinality(f.categories) = 0 OR m.category = ANY (f.categories))
      AND (cardinality(f.institutions) = 0 OR m.institution_id = ANY (f.institutions))
      AND (cardinality(f.years) = 0 OR m.year = ANY (f.years))
      AND (cardinality(f.disciplines) = 0 OR m.major = ANY (f.disciplines))
      AND (cardinality(f.interests) = 0 OR coalesce(m.interests, (SELECT a.interests FROM private.membership_applications a
            WHERE a.member_id = m.id ORDER BY a.submitted_at DESC LIMIT 1), '{}') && f.interests)
      AND (cardinality(f.squ) = 0
        OR ('verified' = ANY (f.squ) AND EXISTS (SELECT 1 FROM private.squ_verifications v
              WHERE v.member_id = m.id AND v.revoked_at IS NULL))
        OR ('pending' = ANY (f.squ) AND EXISTS (SELECT 1 FROM private.squ_verification_requests r
              WHERE r.member_id = m.id AND r.status = 'pending'))
        OR ('not_verified' = ANY (f.squ) AND NOT EXISTS (SELECT 1 FROM private.squ_verifications v
              WHERE v.member_id = m.id AND v.revoked_at IS NULL)))
      AND (cardinality(f.committees) = 0
        OR EXISTS (SELECT 1 FROM private.committee_members cm WHERE cm.member_id = m.id AND cm.committee_id = ANY (f.committees))
        OR EXISTS (SELECT 1 FROM private.leadership_appointments la LEFT JOIN private.committee_teams t ON t.id = la.team_id
              WHERE la.member_id = m.id AND la.ended_at IS NULL AND coalesce(la.committee_id, t.committee_id) = ANY (f.committees)))
      AND (cardinality(f.teams) = 0
        -- ADR 0038: a team's roster members, and its leaders.
        OR EXISTS (SELECT 1 FROM private.committee_members cm WHERE cm.member_id = m.id AND cm.team_id = ANY (f.teams))
        OR EXISTS (SELECT 1 FROM private.leadership_appointments la WHERE la.member_id = m.id AND la.ended_at IS NULL
              AND la.team_id = ANY (f.teams)))
      AND (cardinality(f.leadership) = 0
        OR EXISTS (SELECT 1 FROM private.leadership_appointments la LEFT JOIN private.committee_teams t ON t.id = la.team_id
              WHERE la.member_id = m.id AND la.ended_at IS NULL
                AND ('any' = ANY (f.leadership) OR la.position_id = ANY (f.leadership))
                AND (cardinality(f.committees) = 0 OR coalesce(la.committee_id, t.committee_id) = ANY (f.committees))
                AND (cardinality(f.teams) = 0 OR la.team_id = ANY (f.teams))))
    UNION
    SELECT unnest(f.include) FROM f
  )
  SELECT DISTINCT m.id
  FROM matched x JOIN public.members m ON m.id = x.id, f
  WHERE m.id <> ALL (f.exclude)
    AND m.status::text = ANY (f.statuses);
$$;

-- admin_get_member (0035): each roster place also names its team. Rewritten from its own
-- definition, changing that one expression.
DO $$ DECLARE v_def text; v_new text; BEGIN
  v_def := pg_get_functiondef('private.admin_get_member(uuid,uuid)'::regprocedure);
  v_new := replace(v_def,
    $old$'responsibility', cm.responsibility, 'archived', c.archived_at IS NOT NULL)$old$,
    $new$'responsibility', cm.responsibility, 'archived', c.archived_at IS NOT NULL,
        'team', (SELECT t.name_en FROM private.committee_teams t WHERE t.id = cm.team_id))$new$);
  IF v_new = v_def THEN RAISE EXCEPTION '0048: admin_get_member does not list roster places as expected'; END IF;
  EXECUTE v_new;
END $$;

-- =============================================================================================
-- 4. Existing join requests: accepted automatically, kept as history
-- =============================================================================================
DO $$ DECLARE r record; BEGIN
  -- Approved earlier: the choice moves to the application, so its status reads from the roster.
  UPDATE private.membership_applications a SET committee_id = q.committee_id, team_id = q.team_id
  FROM private.committee_join_requests q
  WHERE q.application_id = a.id AND q.status = 'approved' AND a.committee_id IS NULL;
  -- Pending, for an application that was rejected: closed with it.
  UPDATE private.committee_join_requests q SET status = 'declined', decided_at = clock_timestamp(),
    decision_note = 'Closed with the rejected application when approval was removed (ADR 0038).',
    revision = q.revision + 1
  FROM private.membership_applications a
  WHERE a.id = q.application_id AND q.status = 'pending' AND a.status = 'rejected';
  -- Pending otherwise: accepted; the choice moves to the application, and a registrant who is
  -- already a member joins the roster now.
  FOR r IN SELECT q.id, q.application_id, q.committee_id, q.team_id, a.member_id
      FROM private.committee_join_requests q JOIN private.membership_applications a ON a.id = q.application_id
      WHERE q.status = 'pending' ORDER BY q.created_at, q.id LOOP
    UPDATE private.membership_applications SET committee_id = r.committee_id, team_id = r.team_id
      WHERE id = r.application_id AND committee_id IS NULL;
    UPDATE private.committee_join_requests SET status = 'approved', decided_at = clock_timestamp(),
      decision_note = 'Accepted automatically when approval was removed (ADR 0038).', revision = revision + 1
      WHERE id = r.id;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, action, changes)
    VALUES (r.committee_id, 'migration', 'committee.join_approved', jsonb_build_object(
      'requestId', r.id, 'applicationId', r.application_id, 'memberId', r.member_id, 'teamId', r.team_id,
      'hasNote', true, 'automatic', true));
    IF r.member_id IS NOT NULL THEN
      PERFORM private.registration_roster_join(r.application_id, r.member_id, NULL);
    END IF;
  END LOOP;
END $$;

-- =============================================================================================
-- Ownership, grants and self-check
-- =============================================================================================
DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.member_leads_in(uuid,uuid,uuid)', 'private.registration_roster_join(uuid,uuid,uuid)',
    'private.application_enrollment_json(private.membership_applications)',
    'private.own_committee_problem(jsonb)',
    'private.get_own_committees(uuid)', 'private.set_own_committee(uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.get_own_committees(uuid) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.set_own_committee(uuid, uuid, uuid, uuid) TO app_runtime;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 48
     OR EXISTS (SELECT 1 FROM private.committee_join_requests WHERE status = 'pending')
     OR NOT has_function_privilege('app_runtime', 'private.get_own_committees(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.set_own_committee(uuid,uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.set_own_committee(uuid,uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.set_own_committee(uuid,uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.registration_roster_join(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.member_leads_in(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_membership_application_status(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_membership_application(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_committee_enrollment(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.admin_get_member(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.membership_complete_activation(uuid,uuid,uuid,text,text)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'private'::regnamespace
          AND proname IN ('submit_membership_application_v3', 'membership_complete_activation', 'get_membership_application_status',
            'get_membership_application', 'admin_committee_enrollment', 'admin_get_member', 'audience_member_ids',
            'get_own_committees', 'set_own_committee', 'registration_roster_join', 'member_leads_in',
            'application_enrollment_json', 'own_committee_problem')
          AND pg_get_userbyid(proowner) <> 'uc02_routine_owner')
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)'::regprocedure)
          LIKE '%committee_join_requests%' THEN
    RAISE EXCEPTION '0048 self-check failed';
  END IF;
END $$;
