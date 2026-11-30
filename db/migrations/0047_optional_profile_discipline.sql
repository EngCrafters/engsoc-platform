-- 0047: the discipline is optional in the member's own profile (owner request 2026-11-30, ADR 0037).
-- Requires 0046.
--
-- Registration no longer asks for a discipline (0046), so members add it later in their profile,
-- and may change or clear it there. update_own_profile_v2 (0033) is replaced with the same
-- signature: no discipline (NULL or blank) clears it; a value must still be one of the seven.
-- No data changes: members.major is already nullable and keeps every value it holds. The 0031
-- routine for the previous Core is unchanged (it always sends a discipline).

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 47 $$;

CREATE OR REPLACE FUNCTION private.update_own_profile_v2(p_actor uuid, p_phone text, p_category text,
  p_institution_id text, p_institution_name text, p_year integer, p_discipline text, p_interests text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_member public.members%ROWTYPE; v_current text[]; v_changed text[] := '{}';
  v_name text := nullif(btrim(coalesce(p_institution_name, '')), ''); v_field text;
  v_discipline text := nullif(btrim(coalesce(p_discipline, '')), '');
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  IF p_phone IS NOT NULL AND p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'phone'); END IF;
  v_field := private.membership_details_invalid_field(p_category, p_institution_id, v_name, p_year);
  IF v_field IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_field); END IF;
  -- Optional: none clears it; a value must be one of the seven.
  IF v_discipline IS NOT NULL AND NOT (v_discipline = ANY (private.member_discipline_ids())) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'discipline'); END IF;
  IF p_interests IS NULL OR cardinality(p_interests) > 4 OR array_position(p_interests, NULL) IS NOT NULL
     OR NOT (p_interests <@ private.member_interest_ids())
     OR (SELECT count(DISTINCT x) FROM unnest(p_interests) x) <> cardinality(p_interests) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'interests'); END IF;
  SELECT * INTO v_member FROM public.members WHERE id = p_actor FOR UPDATE;
  v_current := coalesce(v_member.interests, (SELECT interests FROM private.membership_applications
    WHERE member_id = p_actor OR auth_user_id = p_actor ORDER BY submitted_at DESC LIMIT 1), '{}');
  IF v_member.phone IS DISTINCT FROM p_phone THEN v_changed := array_append(v_changed, 'phone'); END IF;
  IF v_member.category IS DISTINCT FROM p_category THEN v_changed := array_append(v_changed, 'category'); END IF;
  IF (v_member.institution_id, v_member.institution_name) IS DISTINCT FROM (p_institution_id, v_name) THEN
    v_changed := array_append(v_changed, 'institution'); END IF;
  IF v_member.year IS DISTINCT FROM p_year THEN v_changed := array_append(v_changed, 'academicYear'); END IF;
  IF v_member.major IS DISTINCT FROM v_discipline THEN v_changed := array_append(v_changed, 'discipline'); END IF;
  IF v_current IS DISTINCT FROM p_interests THEN v_changed := array_append(v_changed, 'interests'); END IF;
  IF cardinality(v_changed) > 0 THEN
    UPDATE public.members SET phone = p_phone, category = p_category, institution_id = p_institution_id,
      institution_name = v_name, year = p_year, major = v_discipline, interests = p_interests,
      updated_at = clock_timestamp()
    WHERE id = p_actor;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (NULL, 'authenticated', p_actor, 'member.profile_updated', jsonb_build_object('fields', to_jsonb(v_changed)));
  END IF;
  RETURN private.get_own_profile(p_actor);
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 47
     OR (SELECT pg_get_userbyid(proowner) FROM pg_proc
          WHERE oid = 'private.update_own_profile_v2(uuid,text,text,text,text,integer,text,text[])'::regprocedure) <> 'uc02_routine_owner'
     OR NOT has_function_privilege('app_runtime', 'private.update_own_profile_v2(uuid,text,text,text,text,integer,text,text[])', 'EXECUTE')
     OR has_function_privilege('anon', 'private.update_own_profile_v2(uuid,text,text,text,text,integer,text,text[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.update_own_profile_v2(uuid,text,text,text,text,integer,text,text[])', 'EXECUTE')
     OR (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.members'::regclass AND attname = 'major') THEN
    RAISE EXCEPTION '0047 self-check failed';
  END IF;
END $$;
