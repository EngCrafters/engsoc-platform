-- 0045: committee and team enrollment at registration (owner request 2026-11-29, ADR 0036).
-- Requires 0044.
--
-- 1. Every committee and team is open or closed for registration, independently: a closed
--    committee does not close its teams. Board Administration starts closed. Committees gain an
--    Arabic name and an Arabic description beside the English description they already had.
-- 2. A registration may choose one committee and, optionally, one of its teams, or the Society
--    only. The choice is checked in the same transaction as the application (the committee or
--    team must still be open, the team must belong to the committee and be active) and stored as
--    one join request per application, separate from the Society membership.
-- 3. Committee managers (committees.manage) approve or decline each request once the applicant is
--    a member; approval puts the member on the committee's roster, with the team. Nothing here
--    grants a position, a level or a dashboard permission.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 45 $$;

-- =============================================================================================
-- 1. Registration settings
-- =============================================================================================
ALTER TABLE public.committees
  ADD COLUMN name_ar text CHECK (name_ar IS NULL OR (name_ar = btrim(name_ar)
    AND char_length(name_ar) BETWEEN 2 AND 80 AND name_ar !~ '[[:cntrl:]]')),
  ADD COLUMN description_ar text CHECK (description_ar IS NULL OR (char_length(description_ar) <= 1000
    AND description_ar !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f]')),
  ADD COLUMN registration_open boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.committees.description IS
  'What the committee does, in English: shown in the dashboard and on the registration page.';
COMMENT ON COLUMN public.committees.registration_open IS
  'Whether new registrants may ask to join the committee itself (ADR 0036). Teams decide for themselves.';
-- The routines change committees through column grants only (0032); these three are added to them.
GRANT UPDATE (name_ar, description_ar, registration_open) ON public.committees TO uc02_routine_owner;
ALTER TABLE private.committee_teams ADD COLUMN registration_open boolean NOT NULL DEFAULT true;

-- The Arabic names migration 0016 seeded with these committees (it kept only the English ones).
UPDATE public.committees c SET name_ar = v.name_ar
FROM (VALUES ('support-logistics', 'لجنة الدعم والخدمات اللوجستية'), ('relations', 'لجنة العلاقات'),
  ('society-affairs', 'لجنة شؤون الجمعية'), ('finance', 'اللجنة المالية'), ('forum', 'لجنة المنتدى'),
  ('evening', 'اللجنة المسائية'), ('media', 'اللجنة الإعلامية'), ('technical-team', 'الفريق التقني')) AS v (slug, name_ar)
WHERE c.slug = v.slug AND c.name_ar IS NULL;

-- Board Administration is closed for registration by default, whenever it is created.
UPDATE public.committees SET registration_open = false WHERE slug = 'board-administration';
CREATE FUNCTION private.committee_registration_default() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.slug = 'board-administration' THEN NEW.registration_open := false; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER committees_registration_default BEFORE INSERT ON public.committees
  FOR EACH ROW EXECUTE FUNCTION private.committee_registration_default();

-- =============================================================================================
-- 2. The roster records the team, and join requests
-- =============================================================================================
ALTER TABLE private.committee_members
  ADD COLUMN team_id uuid REFERENCES private.committee_teams (id) ON DELETE SET NULL;
COMMENT ON COLUMN private.committee_members.team_id IS
  'The team within the committee, when the member joined through a team (ADR 0036). Grants nothing.';

CREATE TABLE private.committee_join_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- One choice per registration; it goes with the application (and with the member's purge).
  application_id uuid NOT NULL UNIQUE REFERENCES private.membership_applications (id) ON DELETE CASCADE,
  committee_id uuid NOT NULL REFERENCES public.committees (id),
  -- A deleted team leaves a request for the committee itself.
  team_id uuid REFERENCES private.committee_teams (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 500
    AND decision_note !~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f]')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX committee_join_requests_committee ON private.committee_join_requests (committee_id, status, created_at);
CREATE INDEX committee_join_requests_team ON private.committee_join_requests (team_id) WHERE team_id IS NOT NULL;
ALTER TABLE private.committee_join_requests OWNER TO uc02_routine_owner;
ALTER TABLE private.committee_join_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.committee_join_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.committee_join_requests FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance;
CREATE POLICY routine_owner ON private.committee_join_requests TO uc02_routine_owner USING (true) WITH CHECK (true);

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''committee.join_requested'', ''committee.join_approved'', ''committee.join_declined'','
    ' ''committee.registration_changed'', ''team.registration_changed''))';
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
    'committee.registration_changed', 'team.registration_changed']
$$;

-- =============================================================================================
-- 3. Eligibility and the registration form's committees
-- =============================================================================================

-- NULL when the choice may be made now; otherwise {field: committee|team, reason: invalid|closed}.
-- The committee itself needs to be open only when no team is chosen; a chosen team must be open,
-- active and the committee's. Rows are locked FOR SHARE, so a concurrent close waits.
CREATE FUNCTION private.enrollment_problem(p_committee uuid, p_team uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c public.committees%ROWTYPE; t private.committee_teams%ROWTYPE;
BEGIN
  IF p_committee IS NULL THEN
    RETURN CASE WHEN p_team IS NULL THEN NULL ELSE jsonb_build_object('field', 'committee', 'reason', 'invalid') END;
  END IF;
  SELECT * INTO c FROM public.committees WHERE id = p_committee AND slug IS NOT NULL AND archived_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('field', 'committee', 'reason', 'invalid'); END IF;
  IF p_team IS NULL THEN
    RETURN CASE WHEN c.registration_open THEN NULL ELSE jsonb_build_object('field', 'committee', 'reason', 'closed') END;
  END IF;
  SELECT * INTO t FROM private.committee_teams WHERE id = p_team FOR SHARE;
  IF NOT FOUND OR t.committee_id <> c.id OR t.status <> 'active' THEN
    RETURN jsonb_build_object('field', 'team', 'reason', 'invalid'); END IF;
  RETURN CASE WHEN t.registration_open THEN NULL ELSE jsonb_build_object('field', 'team', 'reason', 'closed') END;
END $$;

-- Every live committee and its active teams, for the registration page (public data only).
CREATE FUNCTION private.registration_committees() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'slug', c.slug,
      'name', jsonb_build_object('en', c.name, 'ar', c.name_ar),
      'description', jsonb_build_object('en', c.description, 'ar', c.description_ar),
      'open', c.registration_open,
      'teams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id,
          'name', jsonb_build_object('en', t.name_en, 'ar', t.name_ar),
          'description', jsonb_build_object('en', t.description_en, 'ar', t.description_ar),
          'open', t.registration_open) ORDER BY t.name_en), '[]'::jsonb)
        FROM private.committee_teams t WHERE t.committee_id = c.id AND t.status = 'active'))
      ORDER BY c.slug = 'board-administration' DESC, c.name), '[]'::jsonb)
  FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL;
$$;

-- 0038's options, plus the committees (wording and choices only; the submission decides).
CREATE OR REPLACE FUNCTION private.get_membership_options() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('code', 'SUCCESS',
    'categories', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id,
        'label', jsonb_build_object('en', label_en, 'ar', label_ar),
        'institution', institution_mode, 'academicYear', academic_year_required)
        ORDER BY sort_order, id), '[]'::jsonb)
      FROM private.membership_categories WHERE active),
    'institutions', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id,
        'name', jsonb_build_object('en', name_en, 'ar', name_ar), 'country', country_code)
        ORDER BY sort_order, name_en), '[]'::jsonb)
      FROM private.institutions WHERE active),
    'consentVersion', '2026-11-v2',
    'approval', (SELECT CASE WHEN approval_policy = 'automatic' THEN 'automatic' ELSE 'review' END
      FROM private.membership_settings),
    'accountActivation', (SELECT account_activation FROM private.membership_settings),
    'committees', private.registration_committees())
$$;

-- =============================================================================================
-- 4. Submission: 0038's v2, with the committee choice (v2 itself stays for the previous Core)
-- =============================================================================================
CREATE FUNCTION private.submit_membership_application_v3(
  p_full_name text, p_email text, p_category text, p_institution_id text, p_institution_name text,
  p_academic_year integer, p_discipline text, p_interests text[], p_consent_version text,
  p_status_token_hash text, p_ip inet, p_committee uuid, p_team uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_name text := btrim(coalesce(p_full_name, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_institution_name text := nullif(btrim(coalesce(p_institution_name, '')), '');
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
  IF p_discipline IS NULL OR NOT (p_discipline = ANY (private.member_discipline_ids())) THEN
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
    VALUES (v_name, v_email, NULL, p_academic_year, p_discipline, v_interests, p_consent_version,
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

-- What the applicant sees of a join request: its committee and team names and where it stands.
-- A request whose application was rejected is shown as cancelled.
CREATE FUNCTION private.enrollment_json(r private.committee_join_requests, p_application_status text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('requestId', r.id, 'committeeId', r.committee_id,
    'committee', (SELECT jsonb_build_object('en', c.name, 'ar', c.name_ar) FROM public.committees c WHERE c.id = r.committee_id),
    'teamId', r.team_id,
    'team', (SELECT jsonb_build_object('en', t.name_en, 'ar', t.name_ar) FROM private.committee_teams t WHERE t.id = r.team_id),
    'status', CASE WHEN r.status = 'pending' AND p_application_status = 'rejected' THEN 'cancelled' ELSE r.status END,
    'createdAt', r.created_at, 'decidedAt', r.decided_at)
$$;

-- 0025's status, plus how the account is activated and the committee request.
CREATE OR REPLACE FUNCTION private.get_membership_application_status(p_status_token_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_app private.membership_applications%ROWTYPE; r private.committee_join_requests%ROWTYPE;
BEGIN
  IF p_status_token_hash IS NULL OR p_status_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  SELECT * INTO v_app FROM private.membership_applications WHERE status_token_hash = p_status_token_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO r FROM private.committee_join_requests WHERE application_id = v_app.id;
  -- Verification is an internal stage: to the applicant it is still "under review".
  RETURN jsonb_build_object('code', 'SUCCESS',
    'status', CASE WHEN v_app.status = 'verified' THEN 'pending_review' ELSE v_app.status::text END,
    'submittedAt', v_app.submitted_at, 'decidedAt', v_app.decided_at,
    'activated', v_app.activated_at IS NOT NULL,
    'accountActivation', coalesce(v_app.account_activation, 'email_confirmation'),
    'enrollment', CASE WHEN r.id IS NULL THEN NULL ELSE private.enrollment_json(r, v_app.status::text) END);
END $$;

-- 0038's dashboard view of an application, plus the committee request.
CREATE OR REPLACE FUNCTION private.get_membership_application(p_actor uuid, p_application_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_kind text := private.membership_reviewer_kind(p_actor, false);
  v_app private.membership_applications%ROWTYPE;
  v_document jsonb;
  r private.committee_join_requests%ROWTYPE;
BEGIN
  IF v_kind IS NULL THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO v_app FROM private.membership_applications WHERE id = p_application_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT jsonb_build_object('mediaType', media_type, 'byteSize', byte_size) INTO v_document
  FROM private.membership_documents WHERE application_id = v_app.id;
  SELECT * INTO r FROM private.committee_join_requests WHERE application_id = v_app.id;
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
      'enrollment', CASE WHEN r.id IS NULL THEN NULL ELSE private.enrollment_json(r, v_app.status::text)
        || jsonb_build_object('decidedByEmail', private.membership_actor_email(r.decided_by)) END)
      || private.membership_details_json(v_app.category, v_app.institution_id, v_app.institution_name));
END $$;

-- =============================================================================================
-- 5. Administration
-- =============================================================================================

-- The committee's details with the Arabic name and description (committees.manage). The 0032
-- four-argument form stays for the previous Core and leaves the Arabic fields as they are.
CREATE FUNCTION private.admin_update_committee(p_actor uuid, p_committee uuid, p_name text, p_name_ar text,
  p_description text, p_description_ar text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old public.committees%ROWTYPE; v_name text := btrim(coalesce(p_name, ''));
  v_name_ar text := nullif(btrim(coalesce(p_name_ar, '')), '');
  v_description text := nullif(btrim(coalesce(p_description, '')), '');
  v_description_ar text := nullif(btrim(coalesce(p_description_ar, '')), '');
BEGIN
  IF NOT private.lock_permission(p_actor, 'committees.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF NOT private.committee_name_valid(v_name) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'name'); END IF;
  IF v_name_ar IS NOT NULL AND (char_length(v_name_ar) NOT BETWEEN 2 AND 80 OR v_name_ar ~ '[[:cntrl:]]') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'nameAr'); END IF;
  IF NOT private.committee_description_valid(v_description) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'description'); END IF;
  IF NOT private.committee_description_valid(v_description_ar) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'descriptionAr'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('committee-catalog', 0));
  SELECT * INTO v_old FROM public.committees WHERE id = p_committee AND slug IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF EXISTS (SELECT 1 FROM public.committees WHERE lower(name) = lower(v_name) AND id <> p_committee) THEN
    RETURN jsonb_build_object('code', 'NAME_TAKEN'); END IF;
  IF v_old.name = v_name AND v_old.name_ar IS NOT DISTINCT FROM v_name_ar
     AND v_old.description IS NOT DISTINCT FROM v_description
     AND v_old.description_ar IS NOT DISTINCT FROM v_description_ar THEN
    RETURN jsonb_build_object('code', 'UNCHANGED'); END IF;
  UPDATE public.committees SET name = v_name, name_ar = v_name_ar, description = v_description,
    description_ar = v_description_ar, updated_at = clock_timestamp()
  WHERE id = p_committee;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (p_committee, 'authenticated', p_actor, 'committee.updated', jsonb_build_object(
    'previousName', v_old.name, 'name', v_name,
    'arabicNameChanged', v_old.name_ar IS DISTINCT FROM v_name_ar,
    'descriptionChanged', v_old.description IS DISTINCT FROM v_description,
    'arabicDescriptionChanged', v_old.description_ar IS DISTINCT FROM v_description_ar));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Open or close a committee (committees.manage) or a team (teams.manage for its committee) for
-- registration. It applies to new registrations; pending requests stay as they are.
CREATE FUNCTION private.admin_set_registration_open(p_actor uuid, p_kind text, p_id uuid, p_open boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c public.committees%ROWTYPE; t private.committee_teams%ROWTYPE;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('committee', 'team') OR p_open IS NULL OR p_id IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF p_kind = 'committee' THEN
    IF NOT private.lock_permission(p_actor, 'committees.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    SELECT * INTO c FROM public.committees WHERE id = p_id AND slug IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
    IF c.registration_open = p_open THEN RETURN jsonb_build_object('code', 'SUCCESS', 'open', p_open); END IF;
    UPDATE public.committees SET registration_open = p_open, updated_at = clock_timestamp() WHERE id = p_id;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (p_id, 'authenticated', p_actor, 'committee.registration_changed', jsonb_build_object('open', p_open));
    RETURN jsonb_build_object('code', 'SUCCESS', 'open', p_open);
  END IF;
  SELECT * INTO t FROM private.committee_teams WHERE id = p_id;
  IF NOT FOUND OR NOT private.lock_committee_permission(p_actor, 'teams.manage', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO t FROM private.committee_teams WHERE id = p_id FOR UPDATE;
  IF t.registration_open = p_open THEN RETURN jsonb_build_object('code', 'SUCCESS', 'open', p_open); END IF;
  UPDATE private.committee_teams SET registration_open = p_open, updated_at = clock_timestamp() WHERE id = p_id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (t.committee_id, 'authenticated', p_actor, 'team.registration_changed', jsonb_build_object(
    'teamId', t.id, 'team', t.name_en, 'open', p_open));
  RETURN jsonb_build_object('code', 'SUCCESS', 'open', p_open);
END $$;

-- A committee's registration settings, its teams' settings, its join requests (pending first,
-- then the latest 50 decided) and the team of each roster member (can_view_committee).
CREATE FUNCTION private.admin_committee_enrollment(p_actor uuid, p_committee uuid) RETURNS jsonb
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
    'pending', (SELECT count(*) FROM private.committee_join_requests r JOIN private.membership_applications a
      ON a.id = r.application_id WHERE r.committee_id = c.id AND r.status = 'pending' AND a.status <> 'rejected'),
    'rosterTeams', (SELECT coalesce(jsonb_object_agg(cm.member_id, jsonb_build_object('id', t.id, 'name', t.name_en)), '{}'::jsonb)
      FROM private.committee_members cm JOIN private.committee_teams t ON t.id = cm.team_id
      WHERE cm.committee_id = c.id));
END $$;

-- Approve (the member joins the roster, with the team) or decline a join request
-- (committees.manage). Approval needs the applicant to be a member already.
CREATE FUNCTION private.decide_committee_join_request(p_actor uuid, p_request uuid, p_revision integer,
  p_decision text, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r private.committee_join_requests%ROWTYPE; a private.membership_applications%ROWTYPE;
  c public.committees%ROWTYPE; v_team uuid; v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_added boolean := false;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'decline') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF v_note IS NOT NULL AND (char_length(v_note) > 500 OR v_note ~ '[\x01-\x09\x0b\x0c\x0e-\x1f\x7f]') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'note'); END IF;
  IF NOT private.lock_permission(p_actor, 'committees.manage') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO r FROM private.committee_join_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF r.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF r.status <> 'pending' THEN RETURN jsonb_build_object('code', 'ALREADY_DECIDED', 'status', r.status); END IF;
  SELECT * INTO a FROM private.membership_applications WHERE id = r.application_id FOR SHARE;
  IF p_decision = 'approve' THEN
    IF a.status = 'rejected' THEN RETURN jsonb_build_object('code', 'APPLICATION_REJECTED'); END IF;
    IF a.member_id IS NULL THEN RETURN jsonb_build_object('code', 'MEMBERSHIP_PENDING'); END IF;
    SELECT * INTO c FROM public.committees WHERE id = r.committee_id FOR SHARE;
    IF c.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'COMMITTEE_ARCHIVED'); END IF;
    SELECT id INTO v_team FROM private.committee_teams
      WHERE id = r.team_id AND committee_id = r.committee_id AND status = 'active';
    IF r.team_id IS NOT NULL AND v_team IS NULL THEN RETURN jsonb_build_object('code', 'TEAM_INACTIVE'); END IF;
    PERFORM 1 FROM public.members WHERE id = a.member_id FOR SHARE;
    INSERT INTO private.committee_members (committee_id, member_id, team_id)
    VALUES (r.committee_id, a.member_id, v_team)
    ON CONFLICT (committee_id, member_id) DO UPDATE
      SET team_id = coalesce(private.committee_members.team_id, excluded.team_id)
    RETURNING (xmax = 0) INTO v_added;
    IF v_added THEN
      INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
      VALUES (r.committee_id, 'authenticated', p_actor, 'committee.member_added', jsonb_build_object(
        'memberId', a.member_id, 'teamId', v_team, 'requestId', r.id));
    END IF;
  END IF;
  UPDATE private.committee_join_requests SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'declined' END,
    decided_by = p_actor, decided_at = clock_timestamp(), decision_note = v_note, revision = revision + 1
  WHERE id = r.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (r.committee_id, 'authenticated', p_actor,
    CASE WHEN p_decision = 'approve' THEN 'committee.join_approved' ELSE 'committee.join_declined' END,
    jsonb_build_object('requestId', r.id, 'applicationId', r.application_id, 'memberId', a.member_id,
      'teamId', r.team_id, 'hasNote', v_note IS NOT NULL, 'alreadyOnRoster', p_decision = 'approve' AND NOT v_added));
  RETURN jsonb_build_object('code', 'SUCCESS', 'status', CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'declined' END,
    'addedToRoster', v_added);
END $$;

-- =============================================================================================
-- Ownership, grants and self-check
-- =============================================================================================
DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.committee_registration_default()',
    'private.enrollment_problem(uuid,uuid)', 'private.registration_committees()',
    'private.enrollment_json(private.committee_join_requests,text)',
    'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)',
    'private.admin_update_committee(uuid,uuid,text,text,text,text)',
    'private.admin_set_registration_open(uuid,text,uuid,boolean)',
    'private.admin_committee_enrollment(uuid,uuid)',
    'private.decide_committee_join_request(uuid,uuid,integer,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)',
    'private.admin_update_committee(uuid,uuid,text,text,text,text)',
    'private.admin_set_registration_open(uuid,text,uuid,boolean)',
    'private.admin_committee_enrollment(uuid,uuid)',
    'private.decide_committee_join_request(uuid,uuid,integer,text,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 45
     OR EXISTS (SELECT 1 FROM public.committees WHERE slug = 'board-administration' AND registration_open)
     OR NOT has_column_privilege('uc02_routine_owner', 'public.committees', 'registration_open', 'UPDATE')
     OR has_column_privilege('app_runtime', 'public.committees', 'registration_open', 'UPDATE')
     OR NOT (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'private.committee_join_requests'::regclass)
     OR has_table_privilege('app_runtime', 'private.committee_join_requests', 'SELECT')
     OR has_table_privilege('anon', 'private.committee_join_requests', 'SELECT')
     OR has_function_privilege('app_runtime', 'private.enrollment_problem(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.submit_membership_application_v3(text,text,text,text,text,integer,text,text[],text,text,inet,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.submit_membership_application_v2(text,text,text,text,text,integer,text,text[],text,text,inet)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_membership_options()', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_membership_application_status(text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.get_membership_application(uuid,uuid)', 'EXECUTE')
     OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'private.get_membership_options()'::regprocedure) <> 'uc02_routine_owner' THEN
    RAISE EXCEPTION '0045 self-check failed';
  END IF;
END $$;
