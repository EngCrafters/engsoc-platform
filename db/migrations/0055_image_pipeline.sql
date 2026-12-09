-- 0055: one image pipeline for profile photos, event covers and project images (owner request
-- 2026-12-09, ADR 0044). Requires 0054.
--
-- Core now makes every new profile photo, event cover and project image with its shared image
-- pipeline: a WebP without metadata, with card and thumbnail copies beside event covers and project
-- images. The copies are found from the image's own key and are never recorded, and the database
-- still keeps only one key per image. This migration lets those keys end in .webp as well as .jpg or
-- .png, so every image stored before stays valid exactly as it is. Nothing is converted, and no
-- column or table is added.
--
-- 1. The key checks: events.cover_image_key, private.project_media.object_key, members.photo_key and
--    the Storage deletion queue (Core's worker deletes a queued image's copies with it).
-- 2. The routines that check those keys before saving one (save_event_details, project_media_change,
--    set_own_photo), and public_leadership, which reads a leader's photo version from the key.
--    Each is the current definition with only its key pattern widened: same owner, same grants.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 55 $$;

-- =============================================================================================
-- 1. Key checks
-- =============================================================================================

ALTER TABLE public.events DROP CONSTRAINT events_cover_key_check;
ALTER TABLE public.events ADD CONSTRAINT events_cover_key_check CHECK (cover_image_key IS NULL OR
  cover_image_key ~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$');

ALTER TABLE private.project_media DROP CONSTRAINT project_media_object_key_check;
ALTER TABLE private.project_media ADD CONSTRAINT project_media_object_key_check
  CHECK (object_key ~ '^project-images/[0-9a-f-]{36}\.(jpg|png|webp)$');

ALTER TABLE public.members DROP CONSTRAINT members_photo_key_check;
ALTER TABLE public.members ADD CONSTRAINT members_photo_key_check
  CHECK (photo_key IS NULL OR photo_key ~ '^member-photos/[0-9a-f-]{36}\.(jpg|webp)$');

ALTER TABLE private.membership_storage_deletions DROP CONSTRAINT membership_storage_deletion_key_shape;
ALTER TABLE private.membership_storage_deletions ADD CONSTRAINT membership_storage_deletion_key_shape CHECK (
  storage_key ~ '^membership-id-cards/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'
  OR storage_key ~ '^squ-verification/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'
  OR storage_key ~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$'
  OR storage_key ~ '^project-images/[0-9a-f-]{36}\.(jpg|png|webp)$'
  OR storage_key ~ '^member-photos/[0-9a-f-]{36}\.(jpg|webp)$');

-- =============================================================================================
-- 2. Routines (definitions from 0044, 0029, 0031 and 0043; only the key patterns differ)
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.save_event_details(p_actor uuid, p_event uuid, p_committee uuid, p_revision integer,
  p_title text, p_description text, p_date timestamptz, p_location text, p_capacity integer, p_cover text, p_phone boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result jsonb; v_event public.events%ROWTYPE; v_id uuid;
  v_cover_changed boolean; v_phone_changed boolean; v_notices integer := 0;
BEGIN
  IF p_phone IS NULL OR (p_cover IS NOT NULL AND p_cover !~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$') THEN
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

CREATE OR REPLACE FUNCTION private.project_media_change(p_actor uuid,p_project uuid,p_operation text,p_media uuid,p_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p private.projects%ROWTYPE; m private.project_media%ROWTYPE; BEGIN
 IF NOT private.project_member(p_actor) THEN RETURN jsonb_build_object('code','MEMBER_REQUIRED'); END IF;
 PERFORM 1 FROM public.members WHERE id=p_actor AND status='member' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','MEMBER_REQUIRED'); END IF;
 SELECT * INTO p FROM private.projects WHERE id=p_project AND member_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','NOT_FOUND'); END IF;
 IF p.status IN ('submitted','under_review') OR p.status='approved' AND p.published_revision IS DISTINCT FROM p.revision THEN RETURN jsonb_build_object('code','INVALID_TRANSITION'); END IF;
 IF p_operation='add' THEN
   -- Six images per snapshot plus six replacements, so editing a full gallery
   -- never requires taking the approved gallery offline.
   IF (SELECT count(*) FROM private.project_media WHERE project_id=p.id)>=12 THEN RETURN jsonb_build_object('code','MEDIA_LIMIT'); END IF;
   IF NOT coalesce(p_key ~ '^project-images/[0-9a-f-]{36}\.(jpg|png|webp)$',false) THEN RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
   INSERT INTO private.project_media(project_id,object_key) VALUES(p.id,p_key) RETURNING * INTO m;
 ELSIF p_operation='remove' THEN
   IF p.content->'mediaIds' ? p_media::text OR p.published_content->'mediaIds' ? p_media::text THEN RETURN jsonb_build_object('code','MEDIA_IN_USE'); END IF;
   DELETE FROM private.project_media WHERE project_id=p.id AND id=p_media RETURNING * INTO m;
   IF NOT FOUND THEN RETURN jsonb_build_object('code','NOT_FOUND'); END IF;
 ELSE RETURN jsonb_build_object('code','VALIDATION_ERROR'); END IF;
 INSERT INTO private.project_history(project_id,actor_id,revision,action) VALUES(p.id,p_actor,p.revision,CASE p_operation WHEN 'add' THEN 'media_added' ELSE 'media_removed' END);
 RETURN jsonb_build_object('code','SUCCESS','id',m.id,'key',CASE WHEN p_operation='remove' THEN m.object_key END);
END $$;

-- The photo: a private object Core stored and optimized; the database keeps only its key.
CREATE OR REPLACE FUNCTION private.set_own_photo(p_actor uuid, p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_previous text;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile->>'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  IF p_key IS NOT NULL AND p_key !~ '^member-photos/[0-9a-f-]{36}\.(jpg|webp)$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT photo_key INTO v_previous FROM public.members WHERE id = p_actor FOR UPDATE;
  IF v_previous IS NOT DISTINCT FROM p_key THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'previousKey', NULL); END IF;
  UPDATE public.members SET photo_key = p_key, updated_at = clock_timestamp() WHERE id = p_actor;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'member.photo_changed', jsonb_build_object('removed', p_key IS NULL));
  RETURN jsonb_build_object('code', 'SUCCESS', 'previousKey', v_previous);
END $$;

-- The Society's current leaders by live committee (a slug, not archived) and active team, from the
-- appointments the dashboard manages: ended appointments and requests never appear. For each
-- leader only the member's name, the position and the version of their photo (the photo itself is
-- served by Core while the appointment lasts); never an email, a note or who appointed them. The
-- Board Administration committee (slug board-administration) is the senior leadership, first.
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
-- Self-check
-- =============================================================================================

DO $$
DECLARE v_fn text; v_key text := '0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
BEGIN
  IF private.core_schema_version() <> 55 THEN RAISE EXCEPTION '0055 self-check failed: version'; END IF;
  -- Each replaced routine keeps its owner, its fixed search path and the runtime's grant only.
  FOREACH v_fn IN ARRAY ARRAY[
      'private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)',
      'private.project_media_change(uuid,uuid,text,uuid,text)',
      'private.set_own_photo(uuid,text)',
      'private.public_leadership()'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0055 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  -- New keys are accepted beside the old ones; copies and foreign keys are not.
  IF NOT ('event-covers/' || v_key || '.webp') ~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$'
     OR (SELECT count(*) FROM pg_constraint WHERE conname IN ('events_cover_key_check',
          'project_media_object_key_check', 'members_photo_key_check', 'membership_storage_deletion_key_shape')
          AND pg_get_constraintdef(oid) LIKE '%webp%') <> 4
     OR (SELECT count(*) FROM pg_constraint WHERE conname IN ('events_cover_key_check',
          'project_media_object_key_check', 'members_photo_key_check')
          AND pg_get_constraintdef(oid) LIKE '%card%') <> 0 THEN
    RAISE EXCEPTION '0055 self-check failed: key checks';
  END IF;
END $$;
