-- 0054: the media library on a private Vercel Blob store (owner request 2026-12-09, ADR 0045).
-- Requires 0053.
--
-- The production Blob store is private: its files have no public address and are read only with
-- the store's token, which only Core holds. Core therefore serves library files itself:
--
--   /v1/media/<asset id>/web                         the web copy, public: mail clients load it
--   /admin/media/<asset id>/<original|web|thumb>     the dashboard (a signed-in person who may
--                                                    see library images)
--
-- and its renderers read originals by asset id. The database keeps each file's storage URL (now a
-- private Blob URL) for reading and deleting, and hands out only those delivery paths.
--
-- 1. media_url_valid also accepts private Blob URLs (public ones stay valid).
-- 2. media_delivery_url, used by media_json and media_resolve, which now hand out delivery paths
--    instead of storage URLs. Email images from before 0053 keep their /v1/email/images/<id> path.
-- 3. media_file: one ready asset's stored file and type for Core's routes and renderers.
--
-- No table, column, row or permission changes.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 54 $$;

-- =============================================================================================
-- 1. Storage URLs: public or private Vercel Blob, or the test adapter's path
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.media_url_valid(p_storage text, p_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_url IS NOT NULL AND char_length(p_url) <= 600 AND CASE p_storage
    WHEN 'blob' THEN p_url ~ '^https://[a-z0-9]+\.(public|private)\.blob\.vercel-storage\.com/media/[A-Za-z0-9/_.-]+$'
    WHEN 'test' THEN p_url ~ '^/v1/media/test/media/[A-Za-z0-9/_.-]+$'
    ELSE false END;
$$;

-- =============================================================================================
-- 2. Delivery paths instead of storage URLs
-- =============================================================================================

-- Where the dashboard, the studios and emails load one of an asset's files. Storage URLs never
-- leave the database: a private Blob file cannot be loaded without the token anyway.
CREATE FUNCTION private.media_delivery_url(a private.media_assets, p_variant text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN a.status <> 'ready' THEN NULL
    WHEN a.storage = 'supabase' THEN
      CASE p_variant WHEN 'original' THEN a.url WHEN 'web' THEN a.web_url ELSE a.thumb_url END
    WHEN p_variant = 'web' THEN '/v1/media/' || a.id || '/web'
    ELSE '/admin/media/' || a.id || '/' || p_variant END;
$$;

-- The 0053 definition, with delivery paths for url, webUrl and thumbUrl.
CREATE OR REPLACE FUNCTION private.media_json(a private.media_assets, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', a.id, 'name', a.name, 'category', a.category, 'storage', a.storage,
    'mime', a.mime, 'sourceFormat', a.source_format, 'width', a.width, 'height', a.height, 'bytes', a.bytes,
    'altEn', a.alt_en, 'altAr', a.alt_ar, 'url', private.media_delivery_url(a, 'original'),
    'webUrl', private.media_delivery_url(a, 'web'), 'thumbUrl', private.media_delivery_url(a, 'thumb'),
    'committeeId', a.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = a.committee_id),
    'uploadedByEmail', private.membership_actor_email(a.uploaded_by), 'createdAt', a.created_at,
    'updatedAt', a.updated_at,
    'abilities', jsonb_build_object('edit', private.media_can(p_actor, 'media.edit', a.committee_id),
      'delete', private.media_can(p_actor, 'media.delete', a.committee_id)));
$$;

-- The 0053 definition, with delivery paths: designs store these (emails the web copy,
-- certificates the original).
CREATE OR REPLACE FUNCTION private.media_resolve(p_actor uuid, p_ids jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (private.media_reader(p_actor) OR private.has_any_permission(p_actor, 'email.templates')
      OR private.has_permission(p_actor, 'email.manage') OR private.has_any_permission(p_actor, 'certificates.design')
      OR private.has_permission(p_actor, 'certificates.global')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_ids IS NULL OR jsonb_typeof(p_ids) <> 'array' OR jsonb_array_length(p_ids) > 200
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_ids) x WHERE jsonb_typeof(x) <> 'string'
       OR NOT (x #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'assets', coalesce((SELECT jsonb_object_agg(a.id, jsonb_build_object(
      'url', private.media_delivery_url(a, 'original'), 'webUrl', private.media_delivery_url(a, 'web'),
      'thumbUrl', private.media_delivery_url(a, 'thumb'), 'storage', a.storage, 'width', a.width,
      'height', a.height, 'mime', a.mime, 'name', a.name))
    FROM private.media_assets a WHERE a.status = 'ready'
      AND a.id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(p_ids) x)), '{}'::jsonb));
END $$;

-- =============================================================================================
-- 3. One stored file, for Core's routes and renderers
-- =============================================================================================

-- A ready library file in Blob or test storage: its storage URL and content type. Core's public
-- route asks only for web copies and its renderers for originals, without an actor. Its dashboard
-- route passes the signed-in person, who must be someone who sees library images: the media
-- permissions, the email template studio, or the certificate studio and issuing. Email images
-- from before 0053 are served by email_image_get.
CREATE FUNCTION private.media_file(p_actor uuid, p_asset uuid, p_variant text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE;
BEGIN
  IF p_asset IS NULL OR p_variant IS NULL OR p_variant NOT IN ('original', 'web', 'thumb') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF p_actor IS NOT NULL AND NOT (private.media_reader(p_actor)
      OR private.has_any_permission(p_actor, 'email.templates') OR private.has_any_permission(p_actor, 'email.manage')
      OR private.has_any_permission(p_actor, 'certificates.view') OR private.has_any_permission(p_actor, 'certificates.design')
      OR private.has_any_permission(p_actor, 'certificates.global') OR private.has_any_permission(p_actor, 'certificates.issue')
      OR private.has_any_permission(p_actor, 'certificates.issue_linked')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset AND status = 'ready' AND storage IN ('blob', 'test');
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'storage', a.storage,
    'url', CASE p_variant WHEN 'original' THEN a.url WHEN 'web' THEN a.web_url ELSE a.thumb_url END,
    'type', CASE p_variant WHEN 'thumb' THEN 'image/webp' ELSE a.mime END);
END $$;

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY['private.media_delivery_url(private.media_assets,text)',
      'private.media_file(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  EXECUTE 'GRANT EXECUTE ON FUNCTION private.media_file(uuid,uuid,text) TO app_runtime';
END $$;

-- =============================================================================================
-- Self-check
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 54 THEN RAISE EXCEPTION '0054 self-check failed: version'; END IF;
  IF NOT private.media_url_valid('blob', 'https://abc123.private.blob.vercel-storage.com/media/x/original-k.png')
     OR NOT private.media_url_valid('blob', 'https://abc123.public.blob.vercel-storage.com/media/x/original-k.png')
     OR private.media_url_valid('blob', 'https://evil.example/media/x.png') THEN
    RAISE EXCEPTION '0054 self-check failed: storage URLs';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.media_resolve(uuid,jsonb)', 'private.media_file(uuid,uuid,text)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0054 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['private.media_delivery_url(private.media_assets,text)',
      'private.media_json(private.media_assets,uuid)', 'private.media_url_valid(text,text)'] LOOP
    IF has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
         AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner') THEN
      RAISE EXCEPTION '0054 self-check failed: %', v_fn;
    END IF;
  END LOOP;
END $$;
