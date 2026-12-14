-- 0065: committee names from the database everywhere (owner request 2026-12-14, ADR 0054).
-- Requires 0064. Changes no table, column, row or permission: only what four readers return.
--
-- Every reader that sends a committee's name as text also sends its Arabic name (public.committees
-- .name_ar, ADR 0036), null when it has none. The English name keeps its key and meaning, so an
-- older client that ignores the addition reads what it read before.
--
-- 1. public_leadership (GET /v1/leadership): each committee gains nameAr.
-- 2. public_event_options (the website's events): committee_name_ar beside the English name that
--    list_public_events and get_public_event already return (a new return type, so it is created
--    again with the same owner and grant).
-- 3. leadership_scope_json (a member's own appointments and requests) and get_leadership_options
--    (what a member may request): each committee gains nameAr.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 65 $$;

-- =============================================================================================
-- 1. The public leadership tree
-- =============================================================================================

-- As 0055, with each committee's Arabic name.
CREATE OR REPLACE FUNCTION private.public_leadership() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH leaders AS (
    SELECT la.committee_id, la.team_id, la.position_id, la.appointed_at, p.rank, m.id AS member_id, m.full_name,
      substring(m.photo_key FROM '^member-photos/([0-9a-f-]{36})\.(?:jpg|webp)$') AS photo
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
        'nameAr', c.name_ar,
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

-- =============================================================================================
-- 2. The website's event options
-- =============================================================================================

-- As 0064, with the organising committee's Arabic name.
DROP FUNCTION private.public_event_options(uuid[]);
CREATE FUNCTION private.public_event_options(p_ids uuid[])
 RETURNS TABLE(id uuid, cover_image_key text, phone_required boolean, title_en text, title_ar text, description_en text, description_ar text, ends_at timestamp with time zone, registration jsonb, committee_name_ar text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT e.id, e.cover_image_key, e.phone_required, t ->> 'titleEn', t ->> 'titleAr', t ->> 'descriptionEn',
    t ->> 'descriptionAr', e.ends_at, private.event_registration(e.id), c.name_ar
  FROM public.events e CROSS JOIN LATERAL private.event_text(e) t
  LEFT JOIN public.committees c ON c.id = e.committee_id
  WHERE e.id = ANY(p_ids) AND cardinality(p_ids) <= 50
    AND e.archived_at IS NULL AND e.status IN ('published','full');
$function$;

-- =============================================================================================
-- 3. A member's own leadership and what they may request
-- =============================================================================================

-- As 0034, with the committee's Arabic name.
CREATE OR REPLACE FUNCTION private.leadership_scope_json(p_committee uuid, p_team_row private.committee_teams)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'committee', (SELECT jsonb_build_object('id', c.id, 'name', c.name, 'nameAr', c.name_ar,
        'archived', c.archived_at IS NOT NULL)
      FROM public.committees c WHERE c.id = p_committee),
    'team', CASE WHEN p_team_row.id IS NULL THEN NULL ELSE private.team_json(p_team_row) END,
    'level', CASE WHEN p_team_row.id IS NULL THEN 'committee' ELSE 'team' END)
$$;

-- As 0034, with each committee's Arabic name.
CREATE OR REPLACE FUNCTION private.get_leadership_options(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN jsonb_build_object('code', v_profile->>'code'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'requestsOpen', (SELECT leadership_requests_open FROM private.verification_settings),
    'committees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'nameAr', c.name_ar,
        'teams', (SELECT coalesce(jsonb_agg(private.team_json(t) ORDER BY t.name_en), '[]'::jsonb)
          FROM private.committee_teams t WHERE t.committee_id = c.id AND t.status = 'active'))
        ORDER BY c.name), '[]'::jsonb)
      FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL),
    'positions', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id,
        'label', jsonb_build_object('en', label_en, 'ar', label_ar)) ORDER BY rank), '[]'::jsonb)
      FROM private.organizational_positions WHERE active AND requestable));
END $$;

-- =============================================================================================
-- 4. Ownership, grants and self-check
-- =============================================================================================

ALTER FUNCTION private.public_event_options(uuid[]) OWNER TO uc02_routine_owner;
REVOKE ALL ON FUNCTION private.public_event_options(uuid[])
  FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role;
GRANT EXECUTE ON FUNCTION private.public_event_options(uuid[]) TO app_runtime;

DO $$ DECLARE v_fn text; v_owner text; BEGIN
  IF private.core_schema_version() <> 65 THEN RAISE EXCEPTION '0065 self-check failed: version'; END IF;
  -- The readers Core calls: owned by the routine owner, definer rights, a fixed search path, and
  -- callable by Core's runtime login only.
  FOREACH v_fn IN ARRAY ARRAY['private.public_leadership()', 'private.public_event_options(uuid[])',
      'private.get_leadership_options(uuid)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0065 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  -- The internal helper stays internal.
  SELECT pg_get_userbyid(proowner) INTO v_owner FROM pg_proc
    WHERE oid = 'private.leadership_scope_json(uuid,private.committee_teams)'::regprocedure;
  IF v_owner IS DISTINCT FROM 'uc02_routine_owner'
     OR has_function_privilege('app_runtime', 'private.leadership_scope_json(uuid,private.committee_teams)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.leadership_scope_json(uuid,private.committee_teams)', 'EXECUTE') THEN
    RAISE EXCEPTION '0065 self-check failed: leadership_scope_json';
  END IF;
  -- Every live committee's names reach the tree as the database holds them.
  IF EXISTS (SELECT 1 FROM public.committees c
      WHERE c.slug IS NOT NULL AND c.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(private.public_leadership() -> 'committees') x
          WHERE x ->> 'id' = c.id::text AND x ->> 'name' = c.name
            AND x -> 'nameAr' = coalesce(to_jsonb(c.name_ar), 'null'::jsonb))) THEN
    RAISE EXCEPTION '0065 self-check failed: committee names in the leadership tree';
  END IF;
END $$;
