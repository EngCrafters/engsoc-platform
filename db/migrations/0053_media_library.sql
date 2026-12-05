-- 0053: the shared media library, recipient selection and certificate email delivery (owner request
-- 2026-12-05, Development Cycle 5, ADR 0043). Requires 0052.
--
-- 1. Permissions: media.view, media.upload, media.edit, media.delete (scopable) and
--    media.settings (Society-wide), and certificates.email_send (scopable), each backfilled from
--    the closest existing design or issuing permission with the same scope.
-- 2. The media library: private.media_assets (metadata of images stored in Vercel Blob; uploaded
--    email images become library entries), private.media_settings (the application's own storage
--    limit, upload size, warning threshold, formats and switch) and private.media_deletions (storage
--    objects still to delete). An asset used by a live template, a waiting email or an issued
--    certificate cannot be deleted.
-- 3. Recipients: a selection mode ("everyone matching" or "only those chosen") and a preview that
--    lists every match with whether it is selected.
-- 4. Certificates: the delivered time of a certificate email (from the provider's webhook), a
--    bounce or complaint marks it failed, and choosing "Profile and email" needs
--    certificates.email_send.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 53 $$;

-- =============================================================================================
-- 1. Permissions and audit
-- =============================================================================================

ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates', 'statistics', 'event_communications', 'media'));
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('certificates.email_send', 'certificates', 'Send certificate emails',
    'Issue certificates by profile and email, so that each recipient is emailed their certificate.', true, 111),
  ('media.view', 'media', 'View media',
    'See the shared media library and choose its images in the email and certificate studios.', true, 140),
  ('media.upload', 'media', 'Upload media',
    'Add images to the media library for the Society or the committee.', true, 141),
  ('media.edit', 'media', 'Edit media details',
    'Rename images, change their category and their description.', true, 142),
  ('media.delete', 'media', 'Delete media',
    'Delete images nothing uses any more.', true, 143),
  ('media.settings', 'media', 'Storage settings',
    'Set the storage limit, the largest upload, the warning level, the allowed formats, and turn uploads on or off.',
    false, 144);
-- Images now come from the media library, whose own permissions govern uploading them.
UPDATE private.permission_catalog SET description_en =
    'Create, edit and duplicate the committee''s or team''s email templates, with images from the media library.'
  WHERE key = 'email.templates';
UPDATE private.permission_catalog SET description_en =
    'Create, edit and duplicate certificate templates, with backgrounds and images from the media library.'
  WHERE key = 'certificates.design';

-- Whoever designs email or certificate templates works with their images; whoever publishes them
-- may delete unused ones; whoever issues certificates may send them by email; Society template
-- managers hold the storage settings. A level or group holds each permission once: when several of
-- its sources lead to the same new key, the broadest scope wins (all over own).
CREATE TEMP TABLE media_backfill (old_key text, new_key text);
INSERT INTO media_backfill VALUES ('certificates.issue', 'certificates.email_send'),
  ('certificates.issue_linked', 'certificates.email_send'),
  ('email.templates', 'media.view'), ('certificates.design', 'media.view'), ('email.manage', 'media.view'),
  ('certificates.global', 'media.view'),
  ('email.templates', 'media.upload'), ('certificates.design', 'media.upload'), ('email.manage', 'media.upload'),
  ('certificates.global', 'media.upload'),
  ('email.templates', 'media.edit'), ('certificates.design', 'media.edit'), ('email.manage', 'media.edit'),
  ('certificates.global', 'media.edit'),
  ('email.templates_publish', 'media.delete'), ('certificates.publish', 'media.delete'), ('email.manage', 'media.delete'),
  ('certificates.global', 'media.delete'),
  ('email.manage', 'media.settings'), ('certificates.global', 'media.settings');
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, b.new_key, CASE WHEN bool_or(a.scope = 'all') THEN 'all' ELSE 'own' END
  FROM private.access_level_permissions a JOIN media_backfill b ON b.old_key = a.permission
  -- Storage settings are Society-wide: only Society-wide holders of the sources receive them.
  WHERE b.new_key <> 'media.settings' OR a.scope = 'all'
  GROUP BY a.access_level, b.new_key
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, b.new_key, CASE WHEN bool_or(g.scope = 'all') THEN 'all' ELSE 'own' END,
    (array_agg(g.granted_by ORDER BY g.scope))[1]
  FROM private.group_permissions g JOIN media_backfill b ON b.old_key = g.permission
  WHERE b.new_key <> 'media.settings' OR g.scope = 'all'
  GROUP BY g.committee_id, g.team_id, b.new_key
  ON CONFLICT DO NOTHING;
DROP TABLE media_backfill;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''media.uploaded'', ''media.updated'', ''media.deleted'', ''media.settings_changed''))';
END $$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

-- One row: the Society's own limits, independent of (and meant to stay below) the provider's.
CREATE TABLE private.media_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  storage_limit_bytes bigint NOT NULL DEFAULT 524288000
    CHECK (storage_limit_bytes BETWEEN 10485760 AND 107374182400),
  -- The largest file a person may upload. Core also caps it at 3.5 MB (a server action's body).
  max_upload_bytes integer NOT NULL DEFAULT 3670016 CHECK (max_upload_bytes BETWEEN 102400 AND 3670016),
  warning_percent smallint NOT NULL DEFAULT 80 CHECK (warning_percent BETWEEN 50 AND 99),
  allowed_formats text[] NOT NULL DEFAULT ARRAY['png', 'jpeg', 'webp', 'svg']
    CHECK (cardinality(allowed_formats) BETWEEN 1 AND 4 AND allowed_formats <@ ARRAY['png', 'jpeg', 'webp', 'svg']),
  uploads_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz
);
INSERT INTO private.media_settings (id) VALUES (true);

-- An image in the library. Its files (the original up to A4 at 300 dpi, a web copy up to 1200 px
-- wide when the original is larger, and a thumbnail) live in Vercel Blob (storage 'blob'), on the
-- test adapter's disk ('test', never in production), or, for email images uploaded before 0053,
-- in the event bucket ('supabase', served by /v1/email/images/{id}). bytes is every file together.
CREATE TABLE private.media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  storage text NOT NULL CHECK (storage IN ('blob', 'test', 'supabase')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'),
  category text NOT NULL DEFAULT 'other' CHECK (category IN ('logo', 'photo', 'background', 'frame', 'signature',
    'graphic', 'header', 'other')),
  alt_en text CHECK (alt_en IS NULL OR (char_length(alt_en) <= 300 AND alt_en !~ '[[:cntrl:]]')),
  alt_ar text CHECK (alt_ar IS NULL OR (char_length(alt_ar) <= 300 AND alt_ar !~ '[[:cntrl:]]')),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg')),
  source_format text NOT NULL CHECK (source_format IN ('png', 'jpeg', 'webp', 'svg')),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 10000),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 10000),
  bytes bigint NOT NULL CHECK (bytes BETWEEN 1 AND 52428800),
  source_sha256 text CHECK (source_sha256 IS NULL OR source_sha256 ~ '^[0-9a-f]{64}$'),
  url text CHECK (url IS NULL OR char_length(url) <= 600),
  pathname text CHECK (pathname IS NULL OR char_length(pathname) <= 300),
  web_url text CHECK (web_url IS NULL OR char_length(web_url) <= 600),
  web_pathname text CHECK (web_pathname IS NULL OR char_length(web_pathname) <= 300),
  thumb_url text CHECK (thumb_url IS NULL OR char_length(thumb_url) <= 600),
  thumb_pathname text CHECK (thumb_pathname IS NULL OR char_length(thumb_pathname) <= 300),
  -- The owner: NULL is the Society.
  committee_id uuid REFERENCES public.committees (id),
  uploaded_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz,
  CHECK (status = 'uploading' OR (url IS NOT NULL AND web_url IS NOT NULL AND thumb_url IS NOT NULL))
);
CREATE INDEX media_assets_recent_idx ON private.media_assets (created_at DESC, id) WHERE status = 'ready';
CREATE INDEX media_assets_owner_idx ON private.media_assets (committee_id);
CREATE INDEX media_assets_sha_idx ON private.media_assets (source_sha256) WHERE source_sha256 IS NOT NULL;
COMMENT ON TABLE private.media_assets IS
  'The shared media library (ADR 0043): metadata, ownership and storage of images used by email and certificate templates.';

-- Storage objects to delete after their asset was deleted or an upload abandoned. Core's worker
-- deletes them and removes the row; a failure stays for the next pass.
CREATE TABLE private.media_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage text NOT NULL CHECK (storage IN ('blob', 'test', 'supabase')),
  -- Blob and test: the file URLs; supabase: the object keys.
  targets text[] NOT NULL CHECK (cardinality(targets) BETWEEN 1 AND 10),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.media_settings', 'private.media_assets', 'private.media_deletions'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- Email images uploaded with the Template Studio (0051) join the library under the same id, so
-- the templates that use them are found and they are counted in the storage total.
INSERT INTO private.media_assets (id, status, storage, name, category, mime, source_format, width, height, bytes,
    url, pathname, web_url, web_pathname, thumb_url, thumb_pathname, committee_id, uploaded_by, created_at)
  SELECT i.id, 'ready', 'supabase', 'Email image ' || to_char(i.created_at AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD HH24:MI'),
    'other', CASE WHEN i.storage_key LIKE '%.png' THEN 'image/png' ELSE 'image/jpeg' END,
    CASE WHEN i.storage_key LIKE '%.png' THEN 'png' ELSE 'jpeg' END, i.width, i.height, i.bytes,
    '/v1/email/images/' || i.id, i.storage_key, '/v1/email/images/' || i.id, i.storage_key,
    '/v1/email/images/' || i.id, i.storage_key, i.committee_id, i.uploaded_by, i.created_at
  FROM private.email_images i;

-- =============================================================================================
-- 3. Helpers (not callable by the application)
-- =============================================================================================

-- A Society asset needs the permission society-wide; a committee's, in that committee.
CREATE FUNCTION private.media_can(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS NOT NULL AND CASE WHEN p_committee IS NULL THEN private.has_permission(p_actor, p_permission)
    ELSE private.can_in_committee(p_actor, p_permission, p_committee) END;
$$;

CREATE FUNCTION private.media_lock(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  PERFORM private.lock_access_sources(p_actor, false);
  RETURN private.media_can(p_actor, p_permission, p_committee);
END $$;

-- Anyone who may see the library in some scope (it is shared: every asset is visible to them).
CREATE FUNCTION private.media_reader(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS NOT NULL AND (private.has_any_permission(p_actor, 'media.view')
    OR private.has_any_permission(p_actor, 'media.upload') OR private.has_any_permission(p_actor, 'media.edit')
    OR private.has_any_permission(p_actor, 'media.delete') OR private.has_permission(p_actor, 'media.settings'));
$$;

-- Where an asset is used, as a list. Blocking uses: a template's working copy or published version
-- (email templates not archived; certificate templates not archived), a certificate version that
-- issued certificates render from, and an email still waiting to be sent. Past versions nobody
-- renders any more do not block (emails already sent keep their image only while it exists).
CREATE FUNCTION private.media_usage(p_asset uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(u ORDER BY u ->> 'kind', u ->> 'name'), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('kind', 'email_template', 'id', t.id, 'name', t.name,
      'status', CASE WHEN t.published_version_id IS NULL THEN 'draft' ELSE 'published' END) AS u
    FROM private.email_templates t
    WHERE t.archived_at IS NULL AND (t.design::text LIKE '%' || p_asset::text || '%'
      OR EXISTS (SELECT 1 FROM private.email_template_versions v WHERE v.id = t.published_version_id
        AND v.design::text LIKE '%' || p_asset::text || '%'))
    UNION ALL
    SELECT jsonb_build_object('kind', 'certificate_template', 'id', t.id, 'name', t.name, 'status', t.status)
    FROM private.certificate_templates t
    WHERE t.status <> 'archived' AND (t.draft::text LIKE '%' || p_asset::text || '%'
      OR EXISTS (SELECT 1 FROM private.certificate_template_versions v WHERE v.template_id = t.id
        AND v.version = t.published_version AND v.design::text LIKE '%' || p_asset::text || '%'))
    UNION ALL
    SELECT jsonb_build_object('kind', 'issued_certificates', 'id', v.template_id, 'name', v.name, 'version', v.version,
      'count', (SELECT count(*) FROM private.issued_certificates i WHERE i.template_version_id = v.id
        AND i.status IN ('processing', 'issued')))
    FROM private.certificate_template_versions v
    WHERE v.design::text LIKE '%' || p_asset::text || '%'
      AND EXISTS (SELECT 1 FROM private.issued_certificates i WHERE i.template_version_id = v.id
        AND i.status IN ('processing', 'issued'))
    UNION ALL
    SELECT jsonb_build_object('kind', 'waiting_email', 'id', c.id, 'name', coalesce(c.subject_en, c.subject_ar, 'Email'),
      'status', c.status)
    FROM private.email_campaigns c JOIN private.email_template_versions v ON v.id = c.template_version_id
    WHERE c.status IN ('scheduled', 'queued', 'sending') AND v.design::text LIKE '%' || p_asset::text || '%'
  ) x;
$$;

CREATE FUNCTION private.media_json(a private.media_assets, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', a.id, 'name', a.name, 'category', a.category, 'storage', a.storage,
    'mime', a.mime, 'sourceFormat', a.source_format, 'width', a.width, 'height', a.height, 'bytes', a.bytes,
    'altEn', a.alt_en, 'altAr', a.alt_ar, 'url', a.url, 'webUrl', a.web_url, 'thumbUrl', a.thumb_url,
    'committeeId', a.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = a.committee_id),
    'uploadedByEmail', private.membership_actor_email(a.uploaded_by), 'createdAt', a.created_at,
    'updatedAt', a.updated_at,
    'abilities', jsonb_build_object('edit', private.media_can(p_actor, 'media.edit', a.committee_id),
      'delete', private.media_can(p_actor, 'media.delete', a.committee_id)));
$$;

-- Storage in use: every asset, uploads in progress included (they hold their reservation).
CREATE FUNCTION private.media_used_bytes() RETURNS bigint
LANGUAGE sql STABLE AS $$ SELECT coalesce(sum(bytes), 0)::bigint FROM private.media_assets $$;

-- A file URL the application may store: a public Vercel Blob URL, or the test adapter's path.
CREATE FUNCTION private.media_url_valid(p_storage text, p_url text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_url IS NOT NULL AND char_length(p_url) <= 600 AND CASE p_storage
    WHEN 'blob' THEN p_url ~ '^https://[a-z0-9]+\.public\.blob\.vercel-storage\.com/media/[A-Za-z0-9/_.-]+$'
    WHEN 'test' THEN p_url ~ '^/v1/media/test/media/[A-Za-z0-9/_.-]+$'
    ELSE false END;
$$;

-- Removes uploads abandoned for more than an hour, queuing whatever files they had.
CREATE FUNCTION private.media_sweep() RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN DELETE FROM private.media_assets WHERE status = 'uploading' AND created_at < clock_timestamp() - interval '1 hour'
      RETURNING storage, array_remove(ARRAY[url, web_url, thumb_url], NULL) AS targets LOOP
    IF cardinality(r.targets) > 0 THEN
      INSERT INTO private.media_deletions (storage, targets) VALUES (r.storage, r.targets);
    END IF;
  END LOOP;
END $$;

-- =============================================================================================
-- 4. Routines for the dashboard
-- =============================================================================================

-- The storage page: settings, use against the limit, categories, the largest and newest files,
-- and where the actor may upload.
CREATE FUNCTION private.media_overview(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.media_settings%ROWTYPE; v_used bigint;
BEGIN
  IF NOT private.media_reader(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO s FROM private.media_settings WHERE id;
  v_used := private.media_used_bytes();
  RETURN jsonb_build_object('code', 'SUCCESS',
    'settings', jsonb_build_object('storageLimitBytes', s.storage_limit_bytes, 'maxUploadBytes', s.max_upload_bytes,
      'warningPercent', s.warning_percent, 'allowedFormats', to_jsonb(s.allowed_formats),
      'uploadsEnabled', s.uploads_enabled, 'updatedAt', s.updated_at,
      'updatedByEmail', private.membership_actor_email(s.updated_by)),
    'usage', jsonb_build_object('usedBytes', v_used,
      'files', (SELECT count(*) FROM private.media_assets WHERE status = 'ready'),
      'uploading', (SELECT count(*) FROM private.media_assets WHERE status = 'uploading'),
      'percent', round(100.0 * v_used / s.storage_limit_bytes, 1),
      'warning', v_used >= s.storage_limit_bytes * s.warning_percent / 100,
      'full', v_used >= s.storage_limit_bytes),
    'categories', coalesce((SELECT jsonb_agg(jsonb_build_object('category', category, 'files', n, 'bytes', b)
        ORDER BY b DESC) FROM (SELECT category, count(*) AS n, sum(bytes) AS b FROM private.media_assets
        WHERE status = 'ready' GROUP BY category) x), '[]'::jsonb),
    'largest', coalesce((SELECT jsonb_agg(private.media_json(a, p_actor) ORDER BY a.bytes DESC, a.id)
      FROM (SELECT * FROM private.media_assets WHERE status = 'ready' ORDER BY bytes DESC, id LIMIT 5) a), '[]'::jsonb),
    'recent', coalesce((SELECT jsonb_agg(private.media_json(a, p_actor) ORDER BY a.created_at DESC, a.id)
      FROM (SELECT * FROM private.media_assets WHERE status = 'ready' ORDER BY created_at DESC, id LIMIT 5) a), '[]'::jsonb),
    'abilities', jsonb_build_object('settings', private.has_permission(p_actor, 'media.settings'),
      'uploadSociety', private.has_permission(p_actor, 'media.upload'),
      'uploadCommittees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]')
        FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL
          AND private.can_in_committee(p_actor, 'media.upload', c.id))));
END $$;

-- The library, searched and filtered: {search, category, owner ('society' or a committee id),
-- sort ('recent', 'largest', 'name'), offset, limit (at most 60)}. Each asset with its use count.
CREATE FUNCTION private.media_list(p_actor uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_filter ->> 'search', '')), ''); v_pattern text;
  v_category text := nullif(p_filter ->> 'category', ''); v_owner text := nullif(p_filter ->> 'owner', '');
  v_sort text := coalesce(p_filter ->> 'sort', 'recent'); v_offset integer; v_limit integer;
BEGIN
  IF NOT private.media_reader(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object' OR char_length(coalesce(v_search, '')) > 100
     OR v_category IS NOT NULL AND v_category NOT IN ('logo', 'photo', 'background', 'frame', 'signature', 'graphic', 'header', 'other')
     OR v_owner IS NOT NULL AND v_owner <> 'society' AND v_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_sort NOT IN ('recent', 'largest', 'name')
     OR coalesce(p_filter ->> 'offset', '0') !~ '^[0-9]{1,6}$' OR coalesce(p_filter ->> 'limit', '30') !~ '^[0-9]{1,2}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_offset := coalesce(p_filter ->> 'offset', '0')::integer;
  v_limit := least(60, greatest(1, coalesce(p_filter ->> 'limit', '30')::integer));
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN (WITH found AS (
      SELECT * FROM private.media_assets a WHERE a.status = 'ready'
        AND (v_search IS NULL OR a.name ILIKE v_pattern ESCAPE '\')
        AND (v_category IS NULL OR a.category = v_category)
        AND (v_owner IS NULL OR v_owner = 'society' AND a.committee_id IS NULL OR a.committee_id::text = v_owner))
    SELECT jsonb_build_object('code', 'SUCCESS', 'total', (SELECT count(*) FROM found),
      'assets', coalesce((SELECT jsonb_agg(private.media_json(a, p_actor)
          || jsonb_build_object('usageCount', jsonb_array_length(private.media_usage(a.id))) ORDER BY p.n)
        FROM (SELECT f.id, row_number() OVER (ORDER BY
            CASE WHEN v_sort = 'largest' THEN f.bytes END DESC NULLS LAST,
            CASE WHEN v_sort = 'name' THEN lower(f.name) END,
            f.created_at DESC, f.id) AS n
          FROM found f ORDER BY n OFFSET v_offset LIMIT v_limit) p
          JOIN private.media_assets a ON a.id = p.id), '[]'::jsonb)));
END $$;

CREATE FUNCTION private.media_get(p_actor uuid, p_asset uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE;
BEGIN
  IF NOT private.media_reader(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset AND status = 'ready';
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'asset', private.media_json(a, p_actor),
    'usage', private.media_usage(a.id));
END $$;

-- Reserves room for an upload Core has checked and processed: the permission in the owner's
-- scope, uploads switched on, the format, the size limit and the storage limit (serialized on the
-- settings row). A file already in the library (same source hash) is offered instead. The asset
-- stays 'uploading' (and counts) until its files are stored.
CREATE FUNCTION private.media_begin_upload(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.media_settings%ROWTYPE; v_committee uuid; v_bytes bigint; v_upload bigint; v_used bigint;
  v_id uuid; v_duplicate private.media_assets%ROWTYPE;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object'
     OR jsonb_typeof(p_spec -> 'name') IS DISTINCT FROM 'string' OR char_length(btrim(p_spec ->> 'name')) NOT BETWEEN 1 AND 120
     OR (p_spec ->> 'name') ~ '[[:cntrl:]]'
     OR coalesce(p_spec ->> 'category', 'other') NOT IN ('logo', 'photo', 'background', 'frame', 'signature', 'graphic', 'header', 'other')
     OR p_spec ->> 'storage' NOT IN ('blob', 'test')
     OR p_spec ->> 'mime' NOT IN ('image/png', 'image/jpeg')
     OR p_spec ->> 'sourceFormat' NOT IN ('png', 'jpeg', 'webp', 'svg')
     OR coalesce(p_spec ->> 'bytes', '') !~ '^[0-9]{1,9}$' OR coalesce(p_spec ->> 'uploadBytes', '') !~ '^[0-9]{1,9}$'
     OR coalesce(p_spec ->> 'width', '') !~ '^[0-9]{1,5}$' OR coalesce(p_spec ->> 'height', '') !~ '^[0-9]{1,5}$'
     OR coalesce(p_spec ->> 'sha256', '') !~ '^[0-9a-f]{64}$'
     OR coalesce(jsonb_typeof(p_spec -> 'committeeId'), 'null') NOT IN ('null', 'string')
     OR jsonb_typeof(p_spec -> 'committeeId') = 'string'
       AND (p_spec ->> 'committeeId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_committee := (p_spec ->> 'committeeId')::uuid;
  v_bytes := (p_spec ->> 'bytes')::bigint;
  v_upload := (p_spec ->> 'uploadBytes')::bigint;
  IF v_bytes NOT BETWEEN 1 AND 52428800 OR (p_spec ->> 'width')::integer NOT BETWEEN 1 AND 10000
     OR (p_spec ->> 'height')::integer NOT BETWEEN 1 AND 10000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF v_committee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.committees WHERE id = v_committee
      AND slug IS NOT NULL AND archived_at IS NULL) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'owner'); END IF;
  IF NOT private.media_lock(p_actor, 'media.upload', v_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO s FROM private.media_settings WHERE id FOR UPDATE;
  IF NOT s.uploads_enabled THEN RETURN jsonb_build_object('code', 'UPLOADS_DISABLED'); END IF;
  IF (p_spec ->> 'sourceFormat') <> ALL (s.allowed_formats) THEN
    RETURN jsonb_build_object('code', 'FORMAT_NOT_ALLOWED', 'allowed', to_jsonb(s.allowed_formats)); END IF;
  IF v_upload > s.max_upload_bytes THEN
    RETURN jsonb_build_object('code', 'FILE_TOO_LARGE', 'maxBytes', s.max_upload_bytes); END IF;
  PERFORM private.media_sweep();
  SELECT * INTO v_duplicate FROM private.media_assets WHERE status = 'ready' AND source_sha256 = p_spec ->> 'sha256'
    ORDER BY created_at LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('code', 'DUPLICATE', 'asset', private.media_json(v_duplicate, p_actor)); END IF;
  v_used := private.media_used_bytes();
  IF v_used + v_bytes > s.storage_limit_bytes THEN
    RETURN jsonb_build_object('code', 'STORAGE_FULL', 'usedBytes', v_used, 'limitBytes', s.storage_limit_bytes); END IF;
  INSERT INTO private.media_assets (status, storage, name, category, alt_en, alt_ar, mime, source_format, width, height,
      bytes, source_sha256, committee_id, uploaded_by)
  VALUES ('uploading', p_spec ->> 'storage', btrim(p_spec ->> 'name'), coalesce(p_spec ->> 'category', 'other'),
    nullif(btrim(left(coalesce(p_spec ->> 'altEn', ''), 300)), ''), nullif(btrim(left(coalesce(p_spec ->> 'altAr', ''), 300)), ''),
    p_spec ->> 'mime', p_spec ->> 'sourceFormat', (p_spec ->> 'width')::integer, (p_spec ->> 'height')::integer, v_bytes,
    p_spec ->> 'sha256', v_committee, p_actor)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

-- The uploader records the stored files: the asset becomes ready and is audited.
CREATE FUNCTION private.media_finish_upload(p_actor uuid, p_asset uuid, p_files jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE;
BEGIN
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset FOR UPDATE;
  IF NOT FOUND OR a.status <> 'uploading' OR a.uploaded_by IS DISTINCT FROM p_actor THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_files IS NULL OR jsonb_typeof(p_files) <> 'object'
     OR NOT private.media_url_valid(a.storage, p_files ->> 'url') OR NOT private.media_url_valid(a.storage, p_files ->> 'webUrl')
     OR NOT private.media_url_valid(a.storage, p_files ->> 'thumbUrl')
     OR char_length(coalesce(p_files ->> 'pathname', '')) NOT BETWEEN 1 AND 300
     OR char_length(coalesce(p_files ->> 'webPathname', '')) NOT BETWEEN 1 AND 300
     OR char_length(coalesce(p_files ->> 'thumbPathname', '')) NOT BETWEEN 1 AND 300 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  UPDATE private.media_assets SET status = 'ready', url = p_files ->> 'url', pathname = p_files ->> 'pathname',
    web_url = p_files ->> 'webUrl', web_pathname = p_files ->> 'webPathname', thumb_url = p_files ->> 'thumbUrl',
    thumb_pathname = p_files ->> 'thumbPathname', created_at = clock_timestamp()
    WHERE id = a.id RETURNING * INTO a;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (a.committee_id, 'authenticated', p_actor, 'media.uploaded', jsonb_build_object('assetId', a.id, 'name', a.name,
    'category', a.category, 'bytes', a.bytes, 'width', a.width, 'height', a.height, 'sourceFormat', a.source_format,
    'storage', a.storage));
  RETURN jsonb_build_object('code', 'SUCCESS', 'asset', private.media_json(a, p_actor));
END $$;

-- An upload that could not be stored: its reservation is released and any stored file queued.
CREATE FUNCTION private.media_abort_upload(p_actor uuid, p_asset uuid, p_targets jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE; v_targets text[];
BEGIN
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset FOR UPDATE;
  IF NOT FOUND OR a.status <> 'uploading' OR a.uploaded_by IS DISTINCT FROM p_actor THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT coalesce(array_agg(t), '{}') INTO v_targets FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(p_targets) = 'array' THEN p_targets ELSE '[]'::jsonb END) t
    WHERE private.media_url_valid(a.storage, t);
  DELETE FROM private.media_assets WHERE id = a.id;
  IF cardinality(v_targets) BETWEEN 1 AND 10 THEN
    INSERT INTO private.media_deletions (storage, targets) VALUES (a.storage, v_targets);
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Rename, recategorize or describe an asset ({name, category, altEn, altAr}).
CREATE FUNCTION private.media_update(p_actor uuid, p_asset uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE;
BEGIN
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset AND status = 'ready';
  IF NOT FOUND OR NOT private.media_reader(p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.media_lock(p_actor, 'media.edit', a.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object'
     OR jsonb_typeof(p_spec -> 'name') IS DISTINCT FROM 'string' OR char_length(btrim(p_spec ->> 'name')) NOT BETWEEN 1 AND 120
     OR (p_spec ->> 'name') ~ '[[:cntrl:]]'
     OR coalesce(p_spec ->> 'category', '') NOT IN ('logo', 'photo', 'background', 'frame', 'signature', 'graphic', 'header', 'other')
     OR char_length(coalesce(p_spec ->> 'altEn', '')) > 300 OR char_length(coalesce(p_spec ->> 'altAr', '')) > 300
     OR coalesce(p_spec ->> 'altEn', '') ~ '[[:cntrl:]]' OR coalesce(p_spec ->> 'altAr', '') ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  UPDATE private.media_assets SET name = btrim(p_spec ->> 'name'), category = p_spec ->> 'category',
    alt_en = nullif(btrim(coalesce(p_spec ->> 'altEn', '')), ''), alt_ar = nullif(btrim(coalesce(p_spec ->> 'altAr', '')), ''),
    updated_by = p_actor, updated_at = clock_timestamp()
    WHERE id = a.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (a.committee_id, 'authenticated', p_actor, 'media.updated', jsonb_build_object('assetId', a.id,
    'before', jsonb_build_object('name', a.name, 'category', a.category),
    'after', jsonb_build_object('name', btrim(p_spec ->> 'name'), 'category', p_spec ->> 'category')));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Deletes an unused asset; its files are queued for deletion. Refused (IN_USE, with the uses) while
-- anything listed by media_usage uses it.
CREATE FUNCTION private.media_delete(p_actor uuid, p_asset uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a private.media_assets%ROWTYPE; v_usage jsonb; v_targets text[];
BEGIN
  SELECT * INTO a FROM private.media_assets WHERE id = p_asset AND status = 'ready';
  IF NOT FOUND OR NOT private.media_reader(p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.media_lock(p_actor, 'media.delete', a.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO a FROM private.media_assets WHERE id = a.id FOR UPDATE;
  v_usage := private.media_usage(a.id);
  IF jsonb_array_length(v_usage) > 0 THEN
    RETURN jsonb_build_object('code', 'IN_USE', 'count', jsonb_array_length(v_usage), 'usage', v_usage); END IF;
  DELETE FROM private.media_assets WHERE id = a.id;
  IF a.storage = 'supabase' THEN
    DELETE FROM private.email_images WHERE id = a.id;
    v_targets := ARRAY[a.pathname];
  ELSE
    v_targets := array_remove(ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[a.url, a.web_url, a.thumb_url]) x), NULL);
  END IF;
  INSERT INTO private.media_deletions (storage, targets) VALUES (a.storage, v_targets);
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (a.committee_id, 'authenticated', p_actor, 'media.deleted', jsonb_build_object('assetId', a.id, 'name', a.name,
    'category', a.category, 'bytes', a.bytes, 'storage', a.storage));
  RETURN jsonb_build_object('code', 'SUCCESS', 'freedBytes', a.bytes);
END $$;

-- {storageLimitBytes, maxUploadBytes, warningPercent, allowedFormats, uploadsEnabled}.
CREATE FUNCTION private.media_settings_save(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.media_settings%ROWTYPE; v_formats text[];
BEGIN
  IF p_actor IS NULL OR NOT private.lock_permission(p_actor, 'media.settings') THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object'
     OR coalesce(p_spec ->> 'storageLimitBytes', '') !~ '^[0-9]{1,12}$'
     OR coalesce(p_spec ->> 'maxUploadBytes', '') !~ '^[0-9]{1,9}$'
     OR coalesce(p_spec ->> 'warningPercent', '') !~ '^[0-9]{1,3}$'
     OR jsonb_typeof(p_spec -> 'allowedFormats') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_spec -> 'uploadsEnabled') IS DISTINCT FROM 'boolean' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT coalesce(array_agg(DISTINCT f ORDER BY f), '{}') INTO v_formats FROM jsonb_array_elements_text(p_spec -> 'allowedFormats') f;
  IF (p_spec ->> 'storageLimitBytes')::bigint NOT BETWEEN 10485760 AND 107374182400
     OR (p_spec ->> 'maxUploadBytes')::bigint NOT BETWEEN 102400 AND 3670016
     OR (p_spec ->> 'warningPercent')::integer NOT BETWEEN 50 AND 99
     OR cardinality(v_formats) NOT BETWEEN 1 AND 4 OR NOT v_formats <@ ARRAY['png', 'jpeg', 'webp', 'svg'] THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO s FROM private.media_settings WHERE id FOR UPDATE;
  UPDATE private.media_settings SET storage_limit_bytes = (p_spec ->> 'storageLimitBytes')::bigint,
    max_upload_bytes = (p_spec ->> 'maxUploadBytes')::integer, warning_percent = (p_spec ->> 'warningPercent')::smallint,
    allowed_formats = v_formats, uploads_enabled = (p_spec ->> 'uploadsEnabled')::boolean,
    updated_by = p_actor, updated_at = clock_timestamp()
    WHERE id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (NULL, 'authenticated', p_actor, 'media.settings_changed', jsonb_build_object(
    'before', jsonb_build_object('storageLimitBytes', s.storage_limit_bytes, 'maxUploadBytes', s.max_upload_bytes,
      'warningPercent', s.warning_percent, 'allowedFormats', to_jsonb(s.allowed_formats), 'uploadsEnabled', s.uploads_enabled),
    'after', jsonb_build_object('storageLimitBytes', (p_spec ->> 'storageLimitBytes')::bigint,
      'maxUploadBytes', (p_spec ->> 'maxUploadBytes')::integer, 'warningPercent', (p_spec ->> 'warningPercent')::integer,
      'allowedFormats', to_jsonb(v_formats), 'uploadsEnabled', (p_spec ->> 'uploadsEnabled')::boolean)));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- The stored files of assets a design names (Core saves designs with the library's URLs only).
-- For anyone who may read the library or design email or certificate templates.
CREATE FUNCTION private.media_resolve(p_actor uuid, p_ids jsonb) RETURNS jsonb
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
      'url', a.url, 'webUrl', a.web_url, 'thumbUrl', a.thumb_url, 'storage', a.storage, 'width', a.width,
      'height', a.height, 'mime', a.mime, 'name', a.name))
    FROM private.media_assets a WHERE a.status = 'ready'
      AND a.id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(p_ids) x)), '{}'::jsonb));
END $$;

-- Storage objects to delete (Core's worker, after its own authorization), and their outcome.
CREATE FUNCTION private.media_deletions_due(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  PERFORM private.media_sweep();
  RETURN jsonb_build_object('code', 'SUCCESS', 'deletions', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id,
      'storage', d.storage, 'targets', to_jsonb(d.targets)) ORDER BY d.created_at)
    FROM (SELECT * FROM private.media_deletions WHERE next_attempt_at <= clock_timestamp() AND attempts < 100
      ORDER BY created_at LIMIT p_limit) d), '[]'::jsonb));
END $$;

CREATE FUNCTION private.media_deletion_done(p_id uuid, p_ok boolean, p_error text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_ok THEN
    DELETE FROM private.media_deletions WHERE id = p_id;
  ELSE
    UPDATE private.media_deletions SET attempts = attempts + 1, last_error = left(coalesce(p_error, 'failed'), 300),
      next_attempt_at = clock_timestamp() + make_interval(mins => least(1440, (2 ^ least(attempts, 10))::integer))
      WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 5. Recipients: a selection mode, and every match listed with whether it is selected
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.email_audience_valid(p_audience jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE v_key text; v_value jsonb;
BEGIN
  IF p_audience IS NULL OR jsonb_typeof(p_audience) <> 'object' THEN RETURN false; END IF;
  FOR v_key, v_value IN SELECT * FROM jsonb_each(p_audience) LOOP
    IF v_key NOT IN ('categories', 'institutions', 'years', 'disciplines', 'interests', 'statuses', 'squ',
        'leadership', 'committees', 'teams', 'include', 'exclude', 'events', 'participation', 'selection')
       OR jsonb_typeof(v_value) <> 'array'
       OR jsonb_array_length(v_value) > (CASE WHEN v_key IN ('include', 'exclude') THEN 500 WHEN v_key = 'events' THEN 20
         WHEN v_key = 'selection' THEN 1 ELSE 50 END) THEN
      RETURN false; END IF;
  END LOOP;
  RETURN private.email_text_list(p_audience, 'categories') <@ (SELECT array_agg(id) FROM private.membership_categories)
    AND private.email_text_list(p_audience, 'institutions') <@ (SELECT array_agg(id) FROM private.institutions)
    AND private.email_text_list(p_audience, 'years') <@ ARRAY['1', '2', '3', '4', '5', '6', '7']
    AND private.email_text_list(p_audience, 'disciplines') <@ private.member_discipline_ids()
    AND private.email_text_list(p_audience, 'interests') <@ private.member_interest_ids()
    AND private.email_text_list(p_audience, 'statuses') <@ ARRAY['member', 'graduate']
    AND private.email_text_list(p_audience, 'squ') <@ ARRAY['verified', 'pending', 'not_verified']
    AND private.email_text_list(p_audience, 'leadership') <@ ARRAY['chief', 'assistant_chief', 'any']
    AND private.email_text_list(p_audience, 'participation')
      <@ ARRAY['registered', 'attended', 'registered_not_attended', 'open_attendance', 'all']
    AND private.email_text_list(p_audience, 'selection') <@ ARRAY['all', 'chosen']
    AND (jsonb_array_length(coalesce(p_audience -> 'participation', '[]')) = 0
      OR jsonb_array_length(coalesce(p_audience -> 'events', '[]')) > 0)
    AND cardinality(private.email_uuid_list(p_audience, 'committees')) = jsonb_array_length(coalesce(p_audience -> 'committees', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'teams')) = jsonb_array_length(coalesce(p_audience -> 'teams', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'events')) = jsonb_array_length(coalesce(p_audience -> 'events', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'include')) = jsonb_array_length(coalesce(p_audience -> 'include', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'exclude')) = jsonb_array_length(coalesce(p_audience -> 'exclude', '[]'));
END $$;

-- "chosen": only the members chosen one by one (include), still eligible by status; the filters
-- only help find them. "all" (the default): everyone matching, plus include, minus exclude.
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
      private.email_uuid_list(p_audience, 'events') AS events,
      private.email_text_list(p_audience, 'participation') AS participation,
      private.email_uuid_list(p_audience, 'include') AS include,
      private.email_uuid_list(p_audience, 'exclude') AS exclude,
      coalesce((private.email_text_list(p_audience, 'selection'))[1], 'all') AS selection
  ), matched AS (
    SELECT m.id FROM public.members m, f
    WHERE f.selection = 'all'
      AND (cardinality(f.categories) = 0 OR m.category = ANY (f.categories))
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
        OR EXISTS (SELECT 1 FROM private.committee_members cm WHERE cm.member_id = m.id AND cm.team_id = ANY (f.teams))
        OR EXISTS (SELECT 1 FROM private.leadership_appointments la WHERE la.member_id = m.id AND la.ended_at IS NULL
              AND la.team_id = ANY (f.teams)))
      AND (cardinality(f.leadership) = 0
        OR EXISTS (SELECT 1 FROM private.leadership_appointments la LEFT JOIN private.committee_teams t ON t.id = la.team_id
              WHERE la.member_id = m.id AND la.ended_at IS NULL
                AND ('any' = ANY (f.leadership) OR la.position_id = ANY (f.leadership))
                AND (cardinality(f.committees) = 0 OR coalesce(la.committee_id, t.committee_id) = ANY (f.committees))
                AND (cardinality(f.teams) = 0 OR la.team_id = ANY (f.teams))))
      AND (cardinality(f.events) = 0
        OR EXISTS (SELECT 1 FROM public.registrations r
              WHERE r.member_id = m.id AND r.event_id = ANY (f.events) AND r.status <> 'superseded'
                AND (cardinality(f.participation) = 0 OR 'all' = ANY (f.participation)
                  OR ('registered' = ANY (f.participation) AND NOT r.walk_in)
                  OR ('attended' = ANY (f.participation) AND r.attended)
                  OR ('registered_not_attended' = ANY (f.participation) AND r.status = 'confirmed'
                    AND NOT r.walk_in AND NOT r.attended)
                  OR ('open_attendance' = ANY (f.participation) AND r.walk_in))))
    UNION
    SELECT unnest(f.include) FROM f
  )
  SELECT DISTINCT m.id
  FROM matched x JOIN public.members m ON m.id = x.id, f
  WHERE m.id <> ALL (f.exclude)
    AND m.status::text = ANY (f.statuses);
$$;

-- The preview lists every member the filters match (and anyone chosen besides), with whether
-- each is selected, so one can be ticked or unticked; count is the final number of recipients.
-- p_show: 'all', 'selected' (the exact final list) or 'unselected'.
DROP FUNCTION private.email_audience_preview(uuid, jsonb, text, integer, uuid);
CREATE FUNCTION private.email_audience_preview(p_actor uuid, p_audience jsonb, p_search text, p_offset integer,
  p_committee uuid, p_show text DEFAULT 'all') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_search, '')), ''); v_pattern text; v_refused text; v_base jsonb;
BEGIN
  IF NOT private.email_visible(p_actor, p_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF NOT private.email_audience_valid(p_audience) OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000
     OR char_length(coalesce(v_search, '')) > 100 OR coalesce(p_show, 'all') NOT IN ('all', 'selected', 'unselected') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_refused := private.email_audience_allowed(p_actor, p_audience, p_committee);
  IF v_refused IS DISTINCT FROM 'SOCIETY_AUDIENCE_FORBIDDEN' AND v_refused IS NOT NULL THEN
    RETURN jsonb_build_object('code', v_refused); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  -- The filters alone (everyone they match), whatever the selection.
  v_base := p_audience - 'include' - 'exclude' - 'selection';
  RETURN (WITH final AS (SELECT member_id FROM private.email_scope_members(p_audience, p_committee)),
    listed AS (
      SELECT b.member_id, b.email, b.name FROM private.email_scope_members(v_base, p_committee) b
      UNION
      SELECT c.member_id, c.email, c.name FROM private.email_scope_members(
        jsonb_build_object('include', coalesce(p_audience -> 'include', '[]'::jsonb), 'selection', '["chosen"]'::jsonb)
          || CASE WHEN p_audience ? 'statuses' THEN jsonb_build_object('statuses', p_audience -> 'statuses') ELSE '{}'::jsonb END,
        p_committee) c),
    marked AS (SELECT l.*, EXISTS (SELECT 1 FROM final x WHERE x.member_id = l.member_id) AS selected FROM listed l),
    shown AS (SELECT a.* FROM marked a WHERE (v_search IS NULL OR a.name ILIKE v_pattern ESCAPE '\'
        OR a.email ILIKE v_pattern ESCAPE '\')
      AND (coalesce(p_show, 'all') = 'all' OR p_show = 'selected' AND a.selected OR p_show = 'unselected' AND NOT a.selected))
  SELECT jsonb_build_object('code', 'SUCCESS', 'count', (SELECT count(*) FROM final),
    'listed', (SELECT count(*) FROM marked), 'matching', (SELECT count(*) FROM shown),
    'recipients', coalesce((SELECT jsonb_agg(r.j ORDER BY r.name, r.email) FROM (
      SELECT s.name, s.email, jsonb_build_object('id', m.id, 'name', m.full_name, 'email', s.email,
        'category', m.category, 'institution', m.institution_id, 'year', m.year, 'discipline', m.major,
        'status', m.status, 'selected', s.selected, 'squVerified', EXISTS (SELECT 1 FROM private.squ_verifications v
          WHERE v.member_id = m.id AND v.revoked_at IS NULL),
        'leader', EXISTS (SELECT 1 FROM private.leadership_appointments la WHERE la.member_id = m.id AND la.ended_at IS NULL)) AS j
      FROM shown s JOIN public.members m ON m.id = s.member_id
      ORDER BY s.name, s.email OFFSET p_offset LIMIT 25) r), '[]'::jsonb)));
END $$;

-- =============================================================================================
-- 6. Certificate emails: delivery reported by the provider, and the permission to send them
-- =============================================================================================

ALTER TABLE private.issued_certificates ADD COLUMN email_delivered_at timestamptz;

CREATE OR REPLACE FUNCTION private.email_record_provider_event(p_provider_id text, p_event text, p_detail text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.email_provider_sends%ROWTYPE; v_detail text := left(nullif(btrim(coalesce(p_detail, '')), ''), 300);
BEGIN
  IF p_event IS NULL OR p_event NOT IN ('delivered', 'bounced', 'complained')
     OR nullif(btrim(coalesce(p_provider_id, '')), '') IS NULL OR char_length(p_provider_id) > 200 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO s FROM private.email_provider_sends WHERE provider_message_id = p_provider_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN private.email_record_event(p_provider_id, p_event, v_detail);
  END IF;
  IF (p_event = 'delivered' AND s.delivered_at IS NOT NULL) OR (p_event = 'bounced' AND s.bounced_at IS NOT NULL)
     OR (p_event = 'complained' AND s.complained_at IS NOT NULL) THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'repeated', true); END IF;
  UPDATE private.email_provider_sends SET
    delivered_at = CASE WHEN p_event = 'delivered' THEN clock_timestamp() ELSE delivered_at END,
    bounced_at = CASE WHEN p_event = 'bounced' THEN clock_timestamp() ELSE bounced_at END,
    complained_at = CASE WHEN p_event = 'complained' THEN clock_timestamp() ELSE complained_at END,
    event_detail = CASE WHEN p_event = 'delivered' THEN event_detail ELSE coalesce(v_detail, initcap(p_event)) END
    WHERE id = s.id;
  IF s.source = 'campaign' THEN
    PERFORM private.email_record_event(p_provider_id, p_event, v_detail);
  ELSE
    -- ADR 0043: a certificate's email shows delivery, and a bounce or complaint marks it failed
    -- (retryable without reissuing).
    IF s.source = 'certificate' THEN
      UPDATE private.issued_certificates SET
        email_delivered_at = CASE WHEN p_event = 'delivered' THEN clock_timestamp() ELSE NULL END,
        email_status = CASE WHEN p_event = 'delivered' THEN email_status ELSE 'failed' END,
        email_error = CASE WHEN p_event = 'delivered' THEN email_error
          ELSE left(coalesce(v_detail, initcap(p_event)), 300) END
        WHERE id = s.source_id AND email_status = 'sent';
    END IF;
    IF p_event IN ('bounced', 'complained') THEN
      INSERT INTO private.email_suppressions (email, reason, detail) VALUES (s.email, p_event, v_detail)
      ON CONFLICT (email) DO NOTHING;
      INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
      VALUES (NULL, 'migration', NULL, 'email.suppressed', jsonb_build_object('source', s.source,
        'sourceId', s.source_id, 'reason', p_event));
    END IF;
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

CREATE OR REPLACE FUNCTION private.cert_row_json(c private.issued_certificates) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', c.id, 'number', c.number, 'status', c.status, 'recipientName', c.recipient_name,
    'recipientEmail', c.recipient_email, 'memberId', c.member_id, 'external', c.member_id IS NULL,
    'role', c.role, 'title', c.fields ->> 'certificateTitle', 'activityName', c.fields ->> 'activityName',
    'committeeId', c.committee_id, 'committee', c.fields ->> 'committeeName', 'eventId', c.event_id,
    'projectId', c.project_id, 'batchId', c.batch_id, 'kind', b.kind, 'delivery', c.delivery,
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

-- Issuing with "Profile and email" also needs certificates.email_send in the batch's scope: checked
-- here, in the same subtransaction as the issuance (a refusal issues nothing). The application
-- issues only through this routine.
CREATE OR REPLACE FUNCTION private.cert_issue_with_email(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; b private.certificate_batches%ROWTYPE; v_result jsonb;
  v_missing text[]; v_template boolean;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_template := coalesce(jsonb_typeof(p_spec -> 'emailTemplateId') = 'string', false);
  IF v_template THEN
    IF p_spec ->> 'emailTemplateId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'emailTemplate'); END IF;
    SELECT * INTO t FROM private.email_templates WHERE id = (p_spec ->> 'emailTemplateId')::uuid;
    IF NOT FOUND OR t.archived_at IS NOT NULL OR t.published_version_id IS NULL OR t.purpose = 'section'
       OR NOT private.email_template_visible(p_actor, t.committee_id)
       OR NOT EXISTS (SELECT 1 FROM private.email_template_versions WHERE id = t.published_version_id AND design IS NOT NULL) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'emailTemplate'); END IF;
  END IF;
  BEGIN
    v_result := private.cert_issue(p_actor, p_spec - 'emailTemplateId');
    IF v_result ->> 'code' IS DISTINCT FROM 'SUCCESS' THEN RETURN v_result; END IF;
    SELECT * INTO b FROM private.certificate_batches WHERE id = (v_result ->> 'batchId')::uuid;
    IF b.delivery = 'profile_email' AND NOT (CASE WHEN b.committee_id IS NULL
         THEN private.lock_permission(p_actor, 'certificates.email_send')
         ELSE private.lock_committee_permission(p_actor, 'certificates.email_send', b.committee_id) END) THEN
      RAISE EXCEPTION 'EMAIL_SEND_FORBIDDEN';
    END IF;
    IF NOT v_template THEN RETURN v_result; END IF;
    IF b.delivery <> 'profile_email' THEN RAISE EXCEPTION 'EMAIL_TEMPLATE_DELIVERY'; END IF;
    IF NOT (CASE WHEN b.committee_id IS NULL THEN private.lock_permission(p_actor, 'certificates.email_templates')
         ELSE private.lock_committee_permission(p_actor, 'certificates.email_templates', b.committee_id) END)
       OR t.committee_id IS NOT NULL AND t.committee_id IS DISTINCT FROM b.committee_id THEN
      RAISE EXCEPTION 'EMAIL_TEMPLATE_FORBIDDEN';
    END IF;
    SELECT array_agg(f ORDER BY f) INTO v_missing FROM private.email_template_versions v, unnest(v.fields) f
    WHERE v.id = t.published_version_id AND f <> ALL (private.cert_email_fields(b.kind));
    IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'EMAIL_TEMPLATE_FIELDS'; END IF;
    UPDATE private.certificate_batches SET email_template_version_id = t.published_version_id WHERE id = b.id;
    RETURN v_result || jsonb_build_object('emailTemplateVersionId', t.published_version_id);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'EMAIL_TEMPLATE_FIELDS' THEN
      RETURN jsonb_build_object('code', 'FIELDS_UNAVAILABLE', 'field', 'emailTemplate', 'fields', to_jsonb(v_missing));
    END IF;
    IF SQLERRM = 'EMAIL_SEND_FORBIDDEN' THEN
      RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'delivery');
    END IF;
    RETURN jsonb_build_object('code', CASE WHEN SQLERRM = 'EMAIL_TEMPLATE_DELIVERY' THEN 'VALIDATION_ERROR' ELSE 'FORBIDDEN' END,
      'field', 'emailTemplate');
  END;
END $$;

-- =============================================================================================
-- Ownership and privileges
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.media_can(uuid,text,uuid)', 'private.media_lock(uuid,text,uuid)', 'private.media_reader(uuid)',
    'private.media_usage(uuid)', 'private.media_json(private.media_assets,uuid)', 'private.media_used_bytes()',
    'private.media_url_valid(text,text)', 'private.media_sweep()',
    'private.media_overview(uuid)', 'private.media_list(uuid,jsonb)', 'private.media_get(uuid,uuid)',
    'private.media_begin_upload(uuid,jsonb)', 'private.media_finish_upload(uuid,uuid,jsonb)',
    'private.media_abort_upload(uuid,uuid,jsonb)', 'private.media_update(uuid,uuid,jsonb)',
    'private.media_delete(uuid,uuid)', 'private.media_settings_save(uuid,jsonb)', 'private.media_resolve(uuid,jsonb)',
    'private.media_deletions_due(integer)', 'private.media_deletion_done(uuid,boolean,text)',
    'private.email_audience_preview(uuid,jsonb,text,integer,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.media_overview(uuid)', 'private.media_list(uuid,jsonb)', 'private.media_get(uuid,uuid)',
    'private.media_begin_upload(uuid,jsonb)', 'private.media_finish_upload(uuid,uuid,jsonb)',
    'private.media_abort_upload(uuid,uuid,jsonb)', 'private.media_update(uuid,uuid,jsonb)',
    'private.media_delete(uuid,uuid)', 'private.media_settings_save(uuid,jsonb)', 'private.media_resolve(uuid,jsonb)',
    'private.media_deletions_due(integer)', 'private.media_deletion_done(uuid,boolean,text)',
    'private.email_audience_preview(uuid,jsonb,text,integer,uuid,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
  -- Certificates are issued only through cert_issue_with_email (it checks certificates.email_send).
  EXECUTE 'REVOKE EXECUTE ON FUNCTION private.cert_issue(uuid,jsonb) FROM app_runtime';
  -- New images go through the library (its checks, limits and usage); images registered before
  -- are still served by email_image_get.
  EXECUTE 'REVOKE EXECUTE ON FUNCTION private.email_image_register(uuid,uuid,text,text,integer,integer,integer) FROM app_runtime';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION private.email_images_list(uuid,uuid) FROM app_runtime';
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 53
     OR (SELECT count(*) FROM private.permission_catalog WHERE key IN ('media.view', 'media.upload', 'media.edit',
          'media.delete', 'media.settings', 'certificates.email_send')) <> 6
     OR (SELECT count(*) FROM private.media_settings) <> 1
     OR EXISTS (SELECT 1 FROM private.email_images i WHERE NOT EXISTS (SELECT 1 FROM private.media_assets a WHERE a.id = i.id))
     OR NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN
          ('private.media_settings'::regclass, 'private.media_assets'::regclass, 'private.media_deletions'::regclass))
     OR has_table_privilege('app_runtime', 'private.media_assets', 'SELECT')
     OR has_function_privilege('app_runtime', 'private.media_usage(uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.cert_issue(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_image_register(uuid,uuid,text,text,integer,integer,integer)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_images_list(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_image_get(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.cert_issue_with_email(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.media_begin_upload(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_audience_preview(uuid,jsonb,text,integer,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0053 self-check failed';
  END IF;
END $$;
