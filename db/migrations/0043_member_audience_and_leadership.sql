-- 0043: Certificate recipients chosen with the Email Centre's member filters, and the public
-- leadership tree (owner request 2026-11-28, ADR 0034). Requires 0042.
--
-- 1. One definition of "the members these filters select" (ADR 0028's rules), shared by the Email
--    Centre and certificate issuing. The Email Centre keeps adding its email eligibility on top
--    (subscribed, deliverable, not suppressed); certificates do not, because a certificate is not an
--    announcement. email_audience_members and email_filter_options keep their signatures and output.
-- 2. cert_member_filter_options and cert_member_audience: the same filters for holders of
--    certificates.issue, to find and select members for a certificate.
-- 3. public_leadership and public_leader_photo_key: the Society's current leaders for the public
--    website (names, positions and a photo only while the appointment lasts), superseding ADR
--    0023's "no photo in any public response" for current leaders only.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 43 $$;

-- =============================================================================================
-- 1. The shared member filters
-- =============================================================================================

-- The members an audience's filters select: filters narrow together, values within a filter match
-- any; included members join the filtered set and excluded ones leave it; only the selected
-- statuses (default Member). No email eligibility. Callers have validated the audience.
CREATE FUNCTION private.audience_member_ids(p_audience jsonb)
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

-- The Email Centre's recipients: the shared selection plus email eligibility (a deliverable
-- address, subscribed to announcements, not suppressed), one per address. Same output as 0036.
CREATE OR REPLACE FUNCTION private.email_audience_members(p_audience jsonb)
RETURNS TABLE (member_id uuid, email text, name text)
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (lower(m.email)) m.id, lower(btrim(m.email)), m.full_name
  FROM private.audience_member_ids(p_audience) a JOIN public.members m ON m.id = a.member_id
  WHERE m.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    AND NOT EXISTS (SELECT 1 FROM private.email_preferences p WHERE p.member_id = m.id AND NOT p.announcements)
    AND NOT EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = lower(btrim(m.email)))
  ORDER BY lower(m.email), m.id;
$$;

-- The real values the member filters offer.
CREATE FUNCTION private.audience_filter_options() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'categories', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'label', jsonb_build_object('en', label_en,
        'ar', label_ar), 'academicYear', academic_year_required) ORDER BY sort_order), '[]') FROM private.membership_categories),
    'institutions', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', jsonb_build_object('en', name_en,
        'ar', name_ar)) ORDER BY sort_order), '[]') FROM private.institutions),
    'disciplines', to_jsonb(private.member_discipline_ids()),
    'interests', to_jsonb(private.member_interest_ids()),
    'committees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
        'teams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name_en) ORDER BY t.name_en), '[]')
          FROM private.committee_teams t WHERE t.committee_id = c.id AND t.status <> 'archived'))
        ORDER BY c.name), '[]') FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL),
    'positions', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'label', jsonb_build_object('en', label_en,
        'ar', label_ar)) ORDER BY rank), '[]') FROM private.organizational_positions WHERE active));
$$;

CREATE OR REPLACE FUNCTION private.email_filter_options(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.has_permission(p_actor, 'email.send') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS') || private.audience_filter_options() || jsonb_build_object(
    'unsubscribed', (SELECT count(*) FROM private.email_preferences WHERE NOT announcements),
    'suppressed', (SELECT count(*) FROM private.email_suppressions));
END $$;

-- =============================================================================================
-- 2. Members for a certificate (certificates.issue)
-- =============================================================================================

CREATE FUNCTION private.cert_member_filter_options(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.issue') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS') || private.audience_filter_options();
END $$;

-- The members the filters select, optionally searched by name or email: the count, and one page of
-- 25, or with p_all every match up to 1,000 (the most one issue accepts). Email preferences do not
-- apply. Individual include and exclude lists are the issue page's own selection, so not accepted.
CREATE FUNCTION private.cert_member_audience(p_actor uuid, p_filters jsonb, p_search text, p_offset integer, p_all boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_search, '')), ''); v_pattern text;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.issue') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF NOT private.email_audience_valid(p_filters) OR p_filters ? 'include' OR p_filters ? 'exclude'
     OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR p_all IS NULL
     OR char_length(coalesce(v_search, '')) > 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN (WITH shown AS (
      SELECT m.id, m.full_name, lower(btrim(m.email)) AS email, m.category, m.institution_id, m.year, m.major, m.status
      FROM private.audience_member_ids(p_filters) a JOIN public.members m ON m.id = a.member_id
      WHERE v_search IS NULL OR m.full_name ILIKE v_pattern ESCAPE '\' OR m.email ILIKE v_pattern ESCAPE '\')
    SELECT jsonb_build_object('code', 'SUCCESS', 'matching', (SELECT count(*) FROM shown),
      'members', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'email', s.email,
          'category', s.category, 'institution', s.institution_id, 'year', s.year, 'discipline', s.major,
          'status', s.status) ORDER BY s.full_name, s.email, s.id)
        FROM (SELECT * FROM shown ORDER BY full_name, email, id
          OFFSET CASE WHEN p_all THEN 0 ELSE p_offset END LIMIT CASE WHEN p_all THEN 1000 ELSE 25 END) s), '[]'::jsonb)));
END $$;

-- =============================================================================================
-- 3. The public leadership tree
-- =============================================================================================

-- The Society's current leaders by live committee (a slug, not archived) and active team, from the
-- appointments the dashboard manages: ended appointments and requests never appear. For each
-- leader only the member's name, the position and the version of their photo (the photo itself is
-- served by Core while the appointment lasts); never an email, a note or who appointed them. The
-- Board Administration committee (slug board-administration) is the senior leadership, first.
CREATE FUNCTION private.public_leadership() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH leaders AS (
    SELECT la.committee_id, la.team_id, la.position_id, la.appointed_at, p.rank, m.id AS member_id, m.full_name,
      substring(m.photo_key FROM '^member-photos/([0-9a-f-]{36})\.jpg$') AS photo
    FROM private.leadership_appointments la
    JOIN public.members m ON m.id = la.member_id
    JOIN private.organizational_positions p ON p.id = la.position_id AND p.active
    WHERE la.ended_at IS NULL
  )
  SELECT jsonb_build_object('code', 'SUCCESS',
    'positions', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'label',
        jsonb_build_object('en', label_en, 'ar', label_ar)) ORDER BY rank), '[]')
      FROM private.organizational_positions WHERE active),
    'committees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'slug', c.slug, 'name', c.name,
        'board', c.slug = 'board-administration',
        'leaders', (SELECT coalesce(jsonb_agg(jsonb_build_object('memberId', l.member_id, 'name', l.full_name,
            'position', l.position_id, 'photo', l.photo) ORDER BY l.rank, l.appointed_at, l.member_id), '[]')
          FROM leaders l WHERE l.committee_id = c.id AND l.team_id IS NULL),
        'teams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id,
            'name', jsonb_build_object('en', t.name_en, 'ar', t.name_ar),
            'leaders', (SELECT coalesce(jsonb_agg(jsonb_build_object('memberId', l.member_id, 'name', l.full_name,
                'position', l.position_id, 'photo', l.photo) ORDER BY l.rank, l.appointed_at, l.member_id), '[]')
              FROM leaders l WHERE l.team_id = t.id)) ORDER BY t.name_en, t.id), '[]')
          FROM private.committee_teams t WHERE t.committee_id = c.id AND t.status = 'active'))
        ORDER BY c.slug <> 'board-administration', c.name, c.id), '[]')
      FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL));
$$;

-- A member's photo key, only while they hold an appointment shown on the public tree.
CREATE FUNCTION private.public_leader_photo_key(p_member uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.photo_key FROM public.members m
  WHERE m.id = p_member AND m.photo_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM private.leadership_appointments la
    JOIN private.organizational_positions p ON p.id = la.position_id AND p.active
    LEFT JOIN private.committee_teams t ON t.id = la.team_id
    JOIN public.committees c ON c.id = coalesce(la.committee_id, t.committee_id)
    WHERE la.member_id = m.id AND la.ended_at IS NULL AND c.slug IS NOT NULL AND c.archived_at IS NULL
      AND (la.team_id IS NULL OR t.status = 'active'));
$$;

-- =============================================================================================
-- Ownership and grants
-- =============================================================================================
DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'private'::regnamespace
    AND proname IN ('audience_member_ids', 'email_audience_members', 'audience_filter_options', 'email_filter_options',
      'cert_member_filter_options', 'cert_member_audience', 'public_leadership', 'public_leader_photo_key') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION private.email_filter_options(uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.cert_member_filter_options(uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.cert_member_audience(uuid, jsonb, text, integer, boolean) TO app_runtime;
GRANT EXECUTE ON FUNCTION private.public_leadership() TO app_runtime;
GRANT EXECUTE ON FUNCTION private.public_leader_photo_key(uuid) TO app_runtime;

-- Self-check: the release fails here rather than shipping a wrong grant.
DO $$ BEGIN
  IF private.core_schema_version() <> 43
     OR NOT has_function_privilege('app_runtime', 'private.email_filter_options(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.cert_member_audience(uuid,jsonb,text,integer,boolean)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.public_leadership()', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.audience_member_ids(jsonb)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_audience_members(jsonb)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.audience_filter_options()', 'EXECUTE')
     OR has_function_privilege('anon', 'private.public_leadership()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.public_leader_photo_key(uuid)', 'EXECUTE')
     OR (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'private.email_audience_members(jsonb)'::regprocedure)
        <> 'uc02_routine_owner' THEN
    RAISE EXCEPTION '0043 self-check failed';
  END IF;
END $$;
