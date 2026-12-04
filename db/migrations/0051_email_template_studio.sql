-- 0051: the Email Template Studio, event recipients and certificate email templates (owner request
-- 2026-12-04, ADR 0041). Requires 0050.
--
-- 1. Permissions: email.templates, email.templates_publish, email.audience_society,
--    email.audience_events, email.history, certificates.email_templates and
--    certificates.email_retry, each backfilled to the holders of the closest existing permission
--    with the same scope; email.manage becomes "Society email templates".
-- 2. Templates: an owner (the Society, a committee or a team), a purpose, a block design, and
--    immutable published versions (private.email_template_versions). Existing templates become
--    version 1. A default certificate-delivery template is seeded.
-- 3. Images uploaded for templates (private.email_images), served publicly by Core.
-- 4. Recipients: event registration and attendance filters in the shared audience; the sender's
--    permission for Society-wide and event recipients, checked when previewing, saving and queuing.
-- 5. Campaigns: a template version, custom text, and the fields a version needs, checked when queuing.
-- 6. Certificates: a batch's email template version, issuing with a template in one transaction,
--    the certificate's fields in the email claim, and retrying failed emails.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 51 $$;

-- =============================================================================================
-- 1. Permissions
-- =============================================================================================

UPDATE private.permission_catalog SET label_en = 'Society email templates',
  description_en = 'Create, edit, publish and archive the email templates that belong to the whole Society.'
  WHERE key = 'email.manage';
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('email.templates', 'communications', 'Design email templates',
    'Create, edit and duplicate the committee''s or team''s email templates and upload their images.', true, 94),
  ('email.templates_publish', 'communications', 'Publish email templates',
    'Publish, archive and restore the committee''s or team''s email templates.', true, 95),
  ('email.audience_society', 'communications', 'Society-wide recipients',
    'Write to members across the whole Society, not only a committee''s own members.', false, 96),
  ('email.audience_events', 'communications', 'Event recipient filters',
    'Choose recipients by their registration and attendance at events.', true, 97),
  ('email.history', 'communications', 'Delivery history',
    'See the recipients whose emails failed or were skipped, and why.', true, 98),
  ('certificates.email_templates', 'certificates', 'Certificate email templates',
    'Choose an email template when issuing certificates by email.', true, 109),
  ('certificates.email_retry', 'certificates', 'Retry certificate emails',
    'Send failed certificate emails again without issuing the certificate again.', true, 110);

-- Each new permission goes to every holder of the closest existing one, with the same scope, so
-- nobody loses what they could do (personal levels and committee or team configurations alike).
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, b.new_key, a.scope FROM private.access_level_permissions a
  JOIN (VALUES ('email.manage', 'email.templates'), ('email.manage', 'email.templates_publish'),
    ('email.send', 'email.audience_events'), ('email.view', 'email.history'),
    ('certificates.issue', 'certificates.email_templates'), ('certificates.revoke', 'certificates.email_retry')) AS b(old_key, new_key) ON b.old_key = a.permission
  ON CONFLICT DO NOTHING;
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT access_level, 'email.audience_society', 'all' FROM private.access_level_permissions
  WHERE permission = 'email.compose' AND scope = 'all'
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, b.new_key, g.scope, g.granted_by FROM private.group_permissions g
  JOIN (VALUES ('email.manage', 'email.templates'), ('email.manage', 'email.templates_publish'),
    ('email.send', 'email.audience_events'), ('email.view', 'email.history'),
    ('certificates.issue', 'certificates.email_templates'), ('certificates.revoke', 'certificates.email_retry')) AS b(old_key, new_key) ON b.old_key = g.permission
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, 'email.audience_society', 'all', g.granted_by FROM private.group_permissions g
  WHERE g.permission = 'email.compose' AND g.scope = 'all'
  ON CONFLICT DO NOTHING;

-- Any Email Centre permission opens the Email Centre (ADR 0035), the template ones included.
CREATE OR REPLACE FUNCTION private.email_any(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT private.has_any_permission(p_actor, 'email.view') OR private.has_any_permission(p_actor, 'email.compose')
    OR private.has_any_permission(p_actor, 'email.send') OR private.has_any_permission(p_actor, 'email.manage')
    OR private.has_any_permission(p_actor, 'email.templates') OR private.has_any_permission(p_actor, 'email.templates_publish')
    OR private.has_any_permission(p_actor, 'email.history');
$$;

-- =============================================================================================
-- 2. Templates and their versions
-- =============================================================================================

ALTER TABLE private.email_templates
  ADD COLUMN committee_id uuid REFERENCES public.committees (id),
  ADD COLUMN team_id uuid REFERENCES private.committee_teams (id),
  ADD COLUMN purpose text NOT NULL DEFAULT 'general'
    CHECK (purpose IN ('general', 'event', 'membership', 'project', 'certificate', 'other', 'section')),
  ADD COLUMN description text CHECK (description IS NULL OR char_length(description) <= 300),
  ADD COLUMN design jsonb CHECK (design IS NULL OR (jsonb_typeof(design) = 'object' AND octet_length(design::text) <= 300000)),
  ADD COLUMN published_version_id uuid,
  ADD COLUMN published_revision integer,
  ADD CONSTRAINT email_templates_team_check CHECK (team_id IS NULL OR committee_id IS NOT NULL),
  ADD CONSTRAINT email_templates_section_check CHECK (purpose <> 'section' OR design IS NOT NULL);
CREATE INDEX email_templates_owner_idx ON private.email_templates (committee_id, team_id);

CREATE TABLE private.email_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES private.email_templates (id),
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  purpose text NOT NULL,
  subject_en text CHECK (subject_en IS NULL OR char_length(subject_en) <= 200),
  subject_ar text CHECK (subject_ar IS NULL OR char_length(subject_ar) <= 200),
  body_en text CHECK (body_en IS NULL OR char_length(body_en) <= 20000),
  body_ar text CHECK (body_ar IS NULL OR char_length(body_ar) <= 20000),
  design jsonb CHECK (design IS NULL OR (jsonb_typeof(design) = 'object' AND octet_length(design::text) <= 300000)),
  -- The dynamic fields this version uses (Core reads them from the design when publishing).
  fields text[] NOT NULL DEFAULT '{}' CHECK (cardinality(fields) <= 40),
  published_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (template_id, version),
  CHECK (design IS NOT NULL OR body_en IS NOT NULL OR body_ar IS NOT NULL)
);
COMMENT ON TABLE private.email_template_versions IS
  'Published email templates, immutable: campaigns and certificate batches always send a version.';
ALTER TABLE private.email_templates ADD CONSTRAINT email_templates_published_version_fk
  FOREIGN KEY (published_version_id) REFERENCES private.email_template_versions (id);

-- Existing templates (ADR 0028, Society-wide Markdown) become their published version 1.
INSERT INTO private.email_template_versions (template_id, version, name, purpose, subject_en, subject_ar, body_en, body_ar,
    fields, published_by, published_at)
  SELECT t.id, 1, t.name, t.purpose, t.subject_en, t.subject_ar, t.body_en, t.body_ar,
    CASE WHEN concat(t.subject_en, t.subject_ar, t.body_en, t.body_ar) ~ '\{\{\s*name\s*\}\}' THEN ARRAY['recipientName'] ELSE '{}' END,
    coalesce(t.updated_by, t.created_by), coalesce(t.updated_at, t.created_at)
  FROM private.email_templates t
  WHERE t.archived_at IS NULL AND (t.body_en IS NOT NULL OR t.body_ar IS NOT NULL);
UPDATE private.email_templates t SET published_version_id = v.id, published_revision = t.revision
  FROM private.email_template_versions v WHERE v.template_id = t.id AND v.version = 1;

-- The default certificate-delivery template (lib/email/design.ts CERTIFICATE_DESIGN).
INSERT INTO private.email_templates (id, name, purpose, description, subject_en, subject_ar, design)
VALUES ('0e000000-0000-4000-8000-000000000001', 'Certificate delivery', 'certificate',
  'The default email for certificates issued by email.',
  'Your certificate: {{certificateTitle}}', 'شهادتك: {{certificateTitle}}',
  '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Your certificate is ready","ar":"شهادتك جاهزة"}},{"id":"greeting","type":"text","text":{"en":"Dear {{recipientName}},\n\nThe {{committeeName}} has issued you the **{{certificateTitle}}**. Congratulations, and thank you for being part of the Engineering Society.","ar":"عزيزنا {{recipientName}}،\n\nأصدرت لك {{committeeName}} **{{certificateTitle}}**. نهنئك ونشكرك على مشاركتك مع الجماعة الهندسية."}},{"id":"button","type":"button","label":{"en":"View your certificate","ar":"اعرض شهادتك"},"url":"{{certificateLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"details","type":"text","size":14,"color":"#475569","text":{"en":"Certificate number: {{certificateNumber}}\nIssued on {{issueDate}}. Anyone can check it at {{verificationLink}}","ar":"رقم الشهادة: {{certificateNumber}}\nتاريخ الإصدار: {{issueDate}}. يمكن لأي شخص التحقق منها عبر {{verificationLink}}"}}]}]}'::jsonb);
INSERT INTO private.email_template_versions (id, template_id, version, name, purpose, subject_en, subject_ar, design, fields)
VALUES ('0e000000-0000-4000-8000-000000000002', '0e000000-0000-4000-8000-000000000001', 1, 'Certificate delivery',
  'certificate', 'Your certificate: {{certificateTitle}}', 'شهادتك: {{certificateTitle}}', '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Your certificate is ready","ar":"شهادتك جاهزة"}},{"id":"greeting","type":"text","text":{"en":"Dear {{recipientName}},\n\nThe {{committeeName}} has issued you the **{{certificateTitle}}**. Congratulations, and thank you for being part of the Engineering Society.","ar":"عزيزنا {{recipientName}}،\n\nأصدرت لك {{committeeName}} **{{certificateTitle}}**. نهنئك ونشكرك على مشاركتك مع الجماعة الهندسية."}},{"id":"button","type":"button","label":{"en":"View your certificate","ar":"اعرض شهادتك"},"url":"{{certificateLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"details","type":"text","size":14,"color":"#475569","text":{"en":"Certificate number: {{certificateNumber}}\nIssued on {{issueDate}}. Anyone can check it at {{verificationLink}}","ar":"رقم الشهادة: {{certificateNumber}}\nتاريخ الإصدار: {{issueDate}}. يمكن لأي شخص التحقق منها عبر {{verificationLink}}"}}]}]}'::jsonb,
  ARRAY['certificateLink', 'certificateNumber', 'certificateTitle', 'committeeName', 'issueDate', 'recipientName',
    'verificationLink']);
UPDATE private.email_templates SET published_version_id = '0e000000-0000-4000-8000-000000000002', published_revision = 1
  WHERE id = '0e000000-0000-4000-8000-000000000001';

-- =============================================================================================
-- 3. Template images
-- =============================================================================================

CREATE TABLE private.email_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^email-images/[0-9a-f-]{36}\.(png|jpg)$'),
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg')),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1200),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 4000),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2097152),
  committee_id uuid REFERENCES public.committees (id),
  uploaded_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE private.email_images IS
  'Images uploaded for email templates; served publicly by Core (mail clients must load them).';

-- The audit records the studio's template events and certificate email retries (as 0049 extends it).
DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''email.template_created'', ''email.template_published'', ''email.template_restored'','
    ' ''certificate.email_retried''))';
END $$;

-- =============================================================================================
-- 4. Campaign and certificate columns
-- =============================================================================================

ALTER TABLE private.email_campaigns
  ADD COLUMN template_version_id uuid REFERENCES private.email_template_versions (id),
  ADD COLUMN custom_text_en text CHECK (custom_text_en IS NULL OR char_length(custom_text_en) <= 2000),
  ADD COLUMN custom_text_ar text CHECK (custom_text_ar IS NULL OR char_length(custom_text_ar) <= 2000),
  -- What the fields of a queued campaign resolve to (committee, team, event), fixed when queued.
  ADD COLUMN context jsonb CHECK (context IS NULL OR jsonb_typeof(context) = 'object');

ALTER TABLE private.certificate_batches
  ADD COLUMN email_template_version_id uuid REFERENCES private.email_template_versions (id);

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.email_template_versions', 'private.email_images'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- =============================================================================================
-- 5. Template permissions, visibility and representation
-- =============================================================================================

-- Society templates need email.manage; committee and team templates need p_permission in their
-- committee (society-wide holders included), or email.manage.
CREATE FUNCTION private.email_template_can(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS NOT NULL AND (private.has_permission(p_actor, 'email.manage')
    OR p_committee IS NOT NULL AND private.can_in_committee(p_actor, p_permission, p_committee));
$$;

CREATE FUNCTION private.email_template_lock(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  PERFORM private.lock_access_sources(p_actor, false);
  RETURN private.email_template_can(p_actor, p_permission, p_committee);
END $$;

-- Society templates: every Email Centre user. A committee's or team's: whoever works with that
-- committee's email, or designs or publishes its templates.
CREATE FUNCTION private.email_template_visible(p_actor uuid, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS NOT NULL AND (p_committee IS NULL AND private.email_any(p_actor)
    OR p_committee IS NOT NULL AND (private.email_visible(p_actor, p_committee)
      OR private.email_template_can(p_actor, 'email.templates', p_committee)
      OR private.email_template_can(p_actor, 'email.templates_publish', p_committee)));
$$;

CREATE FUNCTION private.email_template_json(t private.email_templates, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'purpose', t.purpose,
    'committeeId', t.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = t.committee_id),
    'teamId', t.team_id, 'team', (SELECT name_en FROM private.committee_teams WHERE id = t.team_id),
    'status', CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
      WHEN t.published_version_id IS NOT NULL THEN 'published' ELSE 'draft' END,
    'changed', t.published_version_id IS NOT NULL AND t.revision IS DISTINCT FROM t.published_revision,
    'kind', CASE WHEN t.design IS NULL THEN 'plain' ELSE 'designed' END,
    'revision', t.revision, 'updatedAt', coalesce(t.updated_at, t.created_at),
    'publishedVersionId', t.published_version_id,
    'publishedVersion', (SELECT version FROM private.email_template_versions WHERE id = t.published_version_id),
    'abilities', jsonb_build_object(
      'edit', t.archived_at IS NULL AND private.email_template_can(p_actor, 'email.templates', t.committee_id),
      'publish', private.email_template_can(p_actor, 'email.templates_publish', t.committee_id)));
$$;

CREATE FUNCTION private.email_template_content(p_content jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  -- NULL when the content is well formed; otherwise the field at fault.
  SELECT CASE
    WHEN p_content IS NULL OR jsonb_typeof(p_content) <> 'object' THEN 'content'
    WHEN char_length(btrim(coalesce(p_content ->> 'name', ''))) NOT BETWEEN 1 AND 120
      OR coalesce(p_content ->> 'name', '') ~ '[\x01-\x1f\x7f]' THEN 'name'
    WHEN char_length(coalesce(p_content ->> 'description', '')) > 300 THEN 'description'
    WHEN coalesce(p_content ->> 'purpose', 'general') NOT IN ('general', 'event', 'membership', 'project', 'certificate', 'other', 'section')
      THEN 'purpose'
    WHEN char_length(coalesce(p_content ->> 'subjectEn', '')) > 200 OR char_length(coalesce(p_content ->> 'subjectAr', '')) > 200
      OR coalesce(p_content ->> 'subjectEn', '') ~ '[\x01-\x1f\x7f]' OR coalesce(p_content ->> 'subjectAr', '') ~ '[\x01-\x1f\x7f]'
      THEN 'subject'
    WHEN char_length(coalesce(p_content ->> 'bodyEn', '')) > 20000 OR char_length(coalesce(p_content ->> 'bodyAr', '')) > 20000
      THEN 'body'
    WHEN p_content ? 'design' AND jsonb_typeof(p_content -> 'design') NOT IN ('null', 'object') THEN 'design'
    WHEN jsonb_typeof(p_content -> 'design') = 'object' AND ((p_content -> 'design' ->> 'version') IS DISTINCT FROM '1'
      OR jsonb_typeof(p_content -> 'design' -> 'sections') IS DISTINCT FROM 'array'
      OR octet_length((p_content -> 'design')::text) > 300000) THEN 'design'
    WHEN coalesce(p_content ->> 'purpose', 'general') = 'section' AND jsonb_typeof(p_content -> 'design') IS DISTINCT FROM 'object'
      THEN 'design'
  END;
$$;

-- =============================================================================================
-- 6. Template routines (runtime, each checking the live actor)
-- =============================================================================================

CREATE FUNCTION private.email_templates_list(p_actor uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_filter ->> 'search', '')), '');
  v_status text := coalesce(nullif(p_filter ->> 'status', ''), 'active');
  v_purpose text := nullif(p_filter ->> 'purpose', '');
  v_owner text := nullif(p_filter ->> 'owner', '');
  v_pattern text;
BEGIN
  IF p_actor IS NULL OR NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object'
     OR v_status NOT IN ('active', 'draft', 'published', 'archived', 'all') OR char_length(coalesce(v_search, '')) > 100
     OR v_purpose IS NOT NULL AND v_purpose NOT IN ('general', 'event', 'membership', 'project', 'certificate', 'other', 'section', 'messages')
     OR v_owner IS NOT NULL AND v_owner <> 'society'
       AND v_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object('code', 'SUCCESS', 'templates', coalesce((
    SELECT jsonb_agg(private.email_template_json(t, p_actor) ORDER BY coalesce(t.updated_at, t.created_at) DESC, t.id)
    FROM private.email_templates t WHERE t.id IN (
      SELECT x.id FROM private.email_templates x
      WHERE private.email_template_visible(p_actor, x.committee_id)
        AND (v_search IS NULL OR x.name ILIKE v_pattern ESCAPE '\' OR coalesce(x.description, '') ILIKE v_pattern ESCAPE '\')
        AND CASE v_status WHEN 'active' THEN x.archived_at IS NULL
          WHEN 'draft' THEN x.archived_at IS NULL AND x.published_version_id IS NULL
          WHEN 'published' THEN x.archived_at IS NULL AND x.published_version_id IS NOT NULL
          WHEN 'archived' THEN x.archived_at IS NOT NULL ELSE true END
        AND (v_purpose IS NULL OR v_purpose = 'messages' AND x.purpose <> 'section' OR x.purpose = v_purpose)
        AND (v_owner IS NULL OR v_owner = 'society' AND x.committee_id IS NULL OR x.committee_id::text = v_owner)
      ORDER BY coalesce(x.updated_at, x.created_at) DESC, x.id LIMIT 200)), '[]'::jsonb));
END $$;

CREATE FUNCTION private.email_template_get(p_actor uuid, p_template uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'template', private.email_template_json(t, p_actor) || jsonb_build_object(
      'subjectEn', t.subject_en, 'subjectAr', t.subject_ar, 'bodyEn', t.body_en, 'bodyAr', t.body_ar, 'design', t.design,
      'createdByEmail', private.membership_actor_email(t.created_by),
      'updatedByEmail', private.membership_actor_email(t.updated_by)),
    'versions', coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'version', v.version, 'name', v.name,
        'publishedAt', v.published_at, 'publishedByEmail', private.membership_actor_email(v.published_by), 'fields', v.fields)
        ORDER BY v.version DESC) FROM private.email_template_versions v WHERE v.template_id = t.id), '[]'::jsonb));
END $$;

CREATE FUNCTION private.email_template_create(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_problem text := private.email_template_content(p_spec); v_committee uuid; v_team uuid; v_id uuid;
BEGIN
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  IF jsonb_typeof(p_spec -> 'committeeId') = 'string' THEN
    IF p_spec ->> 'committeeId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'owner'); END IF;
    v_committee := (p_spec ->> 'committeeId')::uuid;
  END IF;
  IF jsonb_typeof(p_spec -> 'teamId') = 'string' THEN
    IF p_spec ->> 'teamId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'owner'); END IF;
    v_team := (p_spec ->> 'teamId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM private.committee_teams WHERE id = v_team AND committee_id = v_committee AND status = 'active') THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'owner'); END IF;
  END IF;
  IF v_committee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.committees WHERE id = v_committee AND archived_at IS NULL) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'owner'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  INSERT INTO private.email_templates (name, description, purpose, subject_en, subject_ar, body_en, body_ar, design,
      committee_id, team_id, created_by, updated_by, updated_at)
  VALUES (btrim(p_spec ->> 'name'), nullif(btrim(coalesce(p_spec ->> 'description', '')), ''),
    coalesce(p_spec ->> 'purpose', 'general'),
    nullif(btrim(coalesce(p_spec ->> 'subjectEn', '')), ''), nullif(btrim(coalesce(p_spec ->> 'subjectAr', '')), ''),
    nullif(btrim(coalesce(p_spec ->> 'bodyEn', '')), ''), nullif(btrim(coalesce(p_spec ->> 'bodyAr', '')), ''),
    CASE WHEN jsonb_typeof(p_spec -> 'design') = 'object' THEN p_spec -> 'design' END,
    v_committee, v_team, p_actor, p_actor, clock_timestamp())
  RETURNING id INTO v_id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_committee, 'authenticated', p_actor, 'email.template_created', jsonb_build_object('templateId', v_id,
    'name', btrim(p_spec ->> 'name'), 'teamId', v_team));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id, 'revision', 1);
END $$;

CREATE FUNCTION private.email_template_save(p_actor uuid, p_template uuid, p_revision integer, p_content jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; v_problem text := private.email_template_content(p_content);
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template FOR UPDATE;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF t.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF t.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  UPDATE private.email_templates SET name = btrim(p_content ->> 'name'),
    description = nullif(btrim(coalesce(p_content ->> 'description', '')), ''),
    purpose = coalesce(p_content ->> 'purpose', 'general'),
    subject_en = nullif(btrim(coalesce(p_content ->> 'subjectEn', '')), ''),
    subject_ar = nullif(btrim(coalesce(p_content ->> 'subjectAr', '')), ''),
    body_en = nullif(btrim(coalesce(p_content ->> 'bodyEn', '')), ''),
    body_ar = nullif(btrim(coalesce(p_content ->> 'bodyAr', '')), ''),
    design = CASE WHEN jsonb_typeof(p_content -> 'design') = 'object' THEN p_content -> 'design' END,
    updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1
  WHERE id = t.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', t.revision + 1);
END $$;

-- Publishes the working copy as it is at p_revision (what the publisher saw). p_fields are the
-- dynamic fields Core found in it.
CREATE FUNCTION private.email_template_publish(p_actor uuid, p_template uuid, p_revision integer, p_fields text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; v_version integer; v_id uuid;
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template FOR UPDATE;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates_publish', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF t.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF t.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF p_fields IS NULL OR cardinality(p_fields) > 40
     OR EXISTS (SELECT 1 FROM unnest(p_fields) f WHERE f !~ '^[A-Za-z]{1,40}$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'fields'); END IF;
  IF t.design IS NULL AND t.body_en IS NULL AND t.body_ar IS NULL
     OR t.purpose <> 'section' AND t.subject_en IS NULL AND t.subject_ar IS NULL THEN
    RETURN jsonb_build_object('code', 'CONTENT_INCOMPLETE'); END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM private.email_template_versions WHERE template_id = t.id;
  INSERT INTO private.email_template_versions (template_id, version, name, purpose, subject_en, subject_ar, body_en, body_ar,
      design, fields, published_by)
  VALUES (t.id, v_version, t.name, t.purpose, t.subject_en, t.subject_ar, t.body_en, t.body_ar, t.design,
    (SELECT coalesce(array_agg(DISTINCT f ORDER BY f), '{}') FROM unnest(p_fields) f), p_actor)
  RETURNING id INTO v_id;
  UPDATE private.email_templates SET published_version_id = v_id, published_revision = t.revision WHERE id = t.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (t.committee_id, 'authenticated', p_actor, 'email.template_published', jsonb_build_object('templateId', t.id,
    'version', v_version, 'name', t.name));
  RETURN jsonb_build_object('code', 'SUCCESS', 'versionId', v_id, 'version', v_version);
END $$;

CREATE FUNCTION private.email_template_set_archived(p_actor uuid, p_template uuid, p_archived boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE;
BEGIN
  IF p_archived IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO t FROM private.email_templates WHERE id = p_template FOR UPDATE;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates_publish', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF (t.archived_at IS NOT NULL) = p_archived THEN RETURN jsonb_build_object('code', 'SUCCESS'); END IF;
  UPDATE private.email_templates SET archived_at = CASE WHEN p_archived THEN clock_timestamp() END,
    updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1 WHERE id = t.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (t.committee_id, 'authenticated', p_actor, CASE WHEN p_archived THEN 'email.template_archived' ELSE 'email.template_restored' END,
    jsonb_build_object('templateId', t.id, 'name', t.name));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- A copy of a visible template's working copy, as a new draft owned by p_spec's owner.
CREATE FUNCTION private.email_template_duplicate(p_actor uuid, p_template uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN private.email_template_create(p_actor, jsonb_build_object('name', left(coalesce(nullif(btrim(p_spec ->> 'name'), ''),
      t.name || ' (copy)'), 120), 'description', t.description, 'purpose', t.purpose,
    'subjectEn', t.subject_en, 'subjectAr', t.subject_ar, 'bodyEn', t.body_en, 'bodyAr', t.body_ar, 'design', t.design,
    'committeeId', p_spec -> 'committeeId', 'teamId', p_spec -> 'teamId'));
END $$;

-- Copies a published version back into the working copy.
CREATE FUNCTION private.email_template_restore_version(p_actor uuid, p_template uuid, p_revision integer, p_version uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; v private.email_template_versions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template FOR UPDATE;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF t.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF t.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  SELECT * INTO v FROM private.email_template_versions WHERE id = p_version AND template_id = t.id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  UPDATE private.email_templates SET name = v.name, purpose = v.purpose, subject_en = v.subject_en,
    subject_ar = v.subject_ar, body_en = v.body_en, body_ar = v.body_ar, design = v.design,
    updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1 WHERE id = t.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', t.revision + 1);
END $$;

-- A visible, published template's current version, for the composer and the issue wizard.
CREATE FUNCTION private.email_template_published(p_actor uuid, p_template uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; v private.email_template_versions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.email_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.email_template_visible(p_actor, t.committee_id) OR t.archived_at IS NOT NULL
     OR t.published_version_id IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO v FROM private.email_template_versions WHERE id = t.published_version_id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'version', private.email_version_json(v));
END $$;

CREATE FUNCTION private.email_version_json(v private.email_template_versions) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', v.id, 'templateId', v.template_id, 'version', v.version, 'name', v.name,
    'purpose', v.purpose, 'subjectEn', v.subject_en, 'subjectAr', v.subject_ar, 'bodyEn', v.body_en, 'bodyAr', v.body_ar,
    'design', v.design, 'fields', v.fields,
    'committeeId', (SELECT committee_id FROM private.email_templates WHERE id = v.template_id));
$$;

-- A version for sending (runtime without an actor, after Core authorized the worker).
CREATE FUNCTION private.email_template_version_for_send(p_version uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v private.email_template_versions%ROWTYPE;
BEGIN
  SELECT * INTO v FROM private.email_template_versions WHERE id = p_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'version', private.email_version_json(v));
END $$;

-- The published designs of shared header and footer templates (not sensitive: layout only).
CREATE FUNCTION private.email_shared_sections(p_templates jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_templates IS NULL OR jsonb_typeof(p_templates) <> 'array' OR jsonb_array_length(p_templates) > 12 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'sections', coalesce((
    SELECT jsonb_object_agg(t.id, v.design -> 'sections') FROM private.email_templates t
    JOIN private.email_template_versions v ON v.id = t.published_version_id
    WHERE t.purpose = 'section' AND t.id IN (SELECT value::uuid FROM jsonb_array_elements_text(p_templates)
      WHERE value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')), '{}'::jsonb));
END $$;

-- =============================================================================================
-- 7. Images
-- =============================================================================================

CREATE FUNCTION private.email_image_register(p_actor uuid, p_committee uuid, p_key text, p_type text, p_width integer,
  p_height integer, p_bytes integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF p_key IS NULL OR p_key !~ '^email-images/[0-9a-f-]{36}\.(png|jpg)$' OR p_type NOT IN ('image/png', 'image/jpeg')
     OR p_width NOT BETWEEN 1 AND 1200 OR p_height NOT BETWEEN 1 AND 4000 OR p_bytes NOT BETWEEN 1 AND 2097152 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF NOT private.email_template_lock(p_actor, 'email.templates', p_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  INSERT INTO private.email_images (storage_key, content_type, width, height, bytes, committee_id, uploaded_by)
  VALUES (p_key, p_type, p_width, p_height, p_bytes, p_committee, p_actor) RETURNING id INTO v_id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

CREATE FUNCTION private.email_images_list(p_actor uuid, p_committee uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT private.email_template_can(p_actor, 'email.templates', p_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'images', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id,
      'width', i.width, 'height', i.height, 'createdAt', i.created_at) ORDER BY i.created_at DESC)
    FROM (SELECT * FROM private.email_images WHERE committee_id IS NOT DISTINCT FROM p_committee
      ORDER BY created_at DESC LIMIT 60) i), '[]'::jsonb));
END $$;

-- A registered image for Core's public image route: only what the studio registered is served.
CREATE FUNCTION private.email_image_get(p_image uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT jsonb_build_object('code', 'SUCCESS', 'key', storage_key, 'type', content_type)
    FROM private.email_images WHERE id = p_image), jsonb_build_object('code', 'NOT_FOUND'));
$$;

-- =============================================================================================
-- 8. Recipients: event filters and the sender's audience permissions
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.email_audience_valid(p_audience jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE v_key text; v_value jsonb;
BEGIN
  IF p_audience IS NULL OR jsonb_typeof(p_audience) <> 'object' THEN RETURN false; END IF;
  FOR v_key, v_value IN SELECT * FROM jsonb_each(p_audience) LOOP
    IF v_key NOT IN ('categories', 'institutions', 'years', 'disciplines', 'interests', 'statuses', 'squ',
        'leadership', 'committees', 'teams', 'include', 'exclude', 'events', 'participation') OR jsonb_typeof(v_value) <> 'array'
       OR jsonb_array_length(v_value) > (CASE WHEN v_key IN ('include', 'exclude') THEN 500 WHEN v_key = 'events' THEN 20 ELSE 50 END) THEN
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
    AND (jsonb_array_length(coalesce(p_audience -> 'participation', '[]')) = 0
      OR jsonb_array_length(coalesce(p_audience -> 'events', '[]')) > 0)
    AND cardinality(private.email_uuid_list(p_audience, 'committees')) = jsonb_array_length(coalesce(p_audience -> 'committees', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'teams')) = jsonb_array_length(coalesce(p_audience -> 'teams', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'events')) = jsonb_array_length(coalesce(p_audience -> 'events', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'include')) = jsonb_array_length(coalesce(p_audience -> 'include', '[]'))
    AND cardinality(private.email_uuid_list(p_audience, 'exclude')) = jsonb_array_length(coalesce(p_audience -> 'exclude', '[]'));
END $$;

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
      -- ADR 0041: the member's own registration records for the chosen events (never guests').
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

-- What an audience asks of the sender: event filters need email.audience_events in the
-- campaign's scope, and a committee campaign may use only its own committee's events; writing to a
-- Society campaign needs email.audience_society. NULL when allowed, else the refusal code. The
-- event rules come first: previewing (reading) ignores only the Society rule.
CREATE FUNCTION private.email_audience_allowed(p_actor uuid, p_audience jsonb, p_committee uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN cardinality(private.email_uuid_list(p_audience, 'events')) > 0
      AND NOT private.email_can(p_actor, 'email.audience_events', p_committee) THEN 'EVENT_FILTER_FORBIDDEN'
    WHEN p_committee IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(private.email_uuid_list(p_audience, 'events')) e(id)
        WHERE NOT EXISTS (SELECT 1 FROM public.events ev WHERE ev.id = e.id AND ev.committee_id = p_committee))
      THEN 'EVENT_FILTER_FORBIDDEN'
    WHEN p_committee IS NULL AND NOT private.has_permission(p_actor, 'email.audience_society') THEN 'SOCIETY_AUDIENCE_FORBIDDEN'
  END;
$$;

CREATE OR REPLACE FUNCTION private.email_audience_preview(p_actor uuid, p_audience jsonb, p_search text, p_offset integer,
  p_committee uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_search, '')), ''); v_pattern text; v_refused text;
BEGIN
  IF NOT private.email_visible(p_actor, p_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF NOT private.email_audience_valid(p_audience) OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000
     OR char_length(coalesce(v_search, '')) > 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  -- Reading a Society audience stays with email.view (0044); event recipients need their permission.
  v_refused := private.email_audience_allowed(p_actor, p_audience, p_committee);
  IF v_refused IS DISTINCT FROM 'SOCIETY_AUDIENCE_FORBIDDEN' AND v_refused IS NOT NULL THEN
    RETURN jsonb_build_object('code', v_refused); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN (WITH audience AS (SELECT * FROM private.email_scope_members(p_audience, p_committee)),
    shown AS (SELECT a.* FROM audience a WHERE v_search IS NULL OR a.name ILIKE v_pattern ESCAPE '\'
      OR a.email ILIKE v_pattern ESCAPE '\')
  SELECT jsonb_build_object('code', 'SUCCESS', 'count', (SELECT count(*) FROM audience),
    'matching', (SELECT count(*) FROM shown),
    'recipients', coalesce((SELECT jsonb_agg(r.j ORDER BY r.name, r.email) FROM (
      SELECT s.name, s.email, jsonb_build_object('id', m.id, 'name', m.full_name, 'email', s.email,
        'category', m.category, 'institution', m.institution_id, 'year', m.year, 'discipline', m.major,
        'status', m.status, 'squVerified', EXISTS (SELECT 1 FROM private.squ_verifications v
          WHERE v.member_id = m.id AND v.revoked_at IS NULL),
        'leader', EXISTS (SELECT 1 FROM private.leadership_appointments la WHERE la.member_id = m.id AND la.ended_at IS NULL)) AS j
      FROM shown s JOIN public.members m ON m.id = s.member_id
      ORDER BY s.name, s.email OFFSET p_offset LIMIT 25) r), '[]'::jsonb)));
END $$;

-- Events a sender may filter by: the committee's own for a committee campaign, every event for a
-- Society campaign; newest first. Titles and dates only.
CREATE FUNCTION private.email_event_options(p_actor uuid, p_committee uuid, p_search text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_search text := nullif(btrim(coalesce(p_search, '')), ''); v_pattern text;
BEGIN
  IF NOT private.email_can(p_actor, 'email.audience_events', p_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF char_length(coalesce(v_search, '')) > 100 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_pattern := '%' || replace(replace(replace(coalesce(v_search, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object('code', 'SUCCESS', 'events', coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id,
      'title', e.title, 'date', e.event_date, 'committee', (SELECT name FROM public.committees WHERE id = e.committee_id))
      ORDER BY e.event_date DESC, e.id)
    FROM (SELECT * FROM public.events ev WHERE (p_committee IS NULL OR ev.committee_id = p_committee)
      AND (v_search IS NULL OR ev.title ILIKE v_pattern ESCAPE '\')
      ORDER BY ev.event_date DESC, ev.id LIMIT 40) e), '[]'::jsonb));
END $$;

-- =============================================================================================
-- 9. Campaigns: templates, custom text, fields and audience permissions
-- =============================================================================================

-- The fields a campaign can supply (ADR 0041).
CREATE FUNCTION private.email_campaign_fields(c private.email_campaigns) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT ARRAY['recipientName', 'recipientEmail']
    || CASE WHEN (c.language = 'en' AND c.custom_text_en IS NOT NULL) OR (c.language = 'ar' AND c.custom_text_ar IS NOT NULL)
         OR (c.language = 'both' AND c.custom_text_en IS NOT NULL AND c.custom_text_ar IS NOT NULL)
       THEN ARRAY['customText'] ELSE '{}' END
    || CASE WHEN c.committee_id IS NOT NULL THEN ARRAY['committeeName'] ELSE '{}' END
    || CASE WHEN cardinality(private.email_uuid_list(c.audience, 'teams')) = 1 THEN ARRAY['teamName'] ELSE '{}' END
    || CASE WHEN cardinality(private.email_uuid_list(c.audience, 'events')) = 1
       THEN ARRAY['eventName', 'eventDate', 'eventLink'] ELSE '{}' END;
$$;

-- The fields a campaign uses: its template version's, and any in its subjects.
CREATE FUNCTION private.email_campaign_used_fields(c private.email_campaigns) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT f ORDER BY f), '{}') FROM (
    SELECT unnest(v.fields) AS f FROM private.email_template_versions v WHERE v.id = c.template_version_id
    UNION ALL
    SELECT CASE WHEN m[1] = 'name' THEN 'recipientName' ELSE m[1] END
    FROM regexp_matches(concat_ws(' ', c.subject_en, c.subject_ar), '\{\{\s*([A-Za-z]+)\s*\}\}', 'g') AS m
    WHERE c.template_version_id IS NOT NULL) x;
$$;

CREATE OR REPLACE FUNCTION private.email_save_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_content jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_id uuid;
  v_language text := coalesce(p_content ->> 'language', 'en');
  v_subject_en text := nullif(btrim(coalesce(p_content ->> 'subjectEn', '')), '');
  v_subject_ar text := nullif(btrim(coalesce(p_content ->> 'subjectAr', '')), '');
  v_body_en text := nullif(btrim(coalesce(p_content ->> 'bodyEn', '')), '');
  v_body_ar text := nullif(btrim(coalesce(p_content ->> 'bodyAr', '')), '');
  v_custom_en text := nullif(btrim(coalesce(p_content ->> 'customTextEn', '')), '');
  v_custom_ar text := nullif(btrim(coalesce(p_content ->> 'customTextAr', '')), '');
  v_audience jsonb := coalesce(p_content -> 'audience', '{}'::jsonb);
  v_scope_given boolean := p_content IS NOT NULL AND jsonb_typeof(p_content) = 'object' AND p_content ? 'committeeId';
  v_committee uuid; v_template private.email_templates%ROWTYPE; v_version uuid; v_refused text;
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' OR v_language NOT IN ('en', 'ar', 'both')
     OR char_length(coalesce(v_subject_en, '')) > 200 OR char_length(coalesce(v_subject_ar, '')) > 200
     OR char_length(coalesce(v_body_en, '')) > 20000 OR char_length(coalesce(v_body_ar, '')) > 20000
     OR char_length(coalesce(v_custom_en, '')) > 2000 OR char_length(coalesce(v_custom_ar, '')) > 2000
     OR coalesce(v_subject_en, '') ~ '[\x01-\x1f\x7f]' OR coalesce(v_subject_ar, '') ~ '[\x01-\x1f\x7f]'
     OR v_scope_given AND jsonb_typeof(p_content -> 'committeeId') NOT IN ('null', 'string')
     OR v_scope_given AND jsonb_typeof(p_content -> 'committeeId') = 'string'
        AND p_content ->> 'committeeId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR p_content ? 'templateId' AND jsonb_typeof(p_content -> 'templateId') NOT IN ('null', 'string')
     OR jsonb_typeof(p_content -> 'templateId') = 'string'
        AND p_content ->> 'templateId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'content'); END IF;
  IF NOT private.email_audience_valid(v_audience) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'audience'); END IF;
  v_committee := (p_content ->> 'committeeId')::uuid;
  IF p_campaign IS NOT NULL THEN
    SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
    IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
    IF NOT v_scope_given THEN v_committee := c.committee_id; END IF;
  END IF;
  -- A template: a visible, published, designed one, of the Society or of the campaign's committee.
  IF jsonb_typeof(p_content -> 'templateId') = 'string' THEN
    SELECT * INTO v_template FROM private.email_templates WHERE id = (p_content ->> 'templateId')::uuid;
    IF NOT FOUND OR v_template.archived_at IS NOT NULL OR v_template.published_version_id IS NULL
       OR v_template.purpose = 'section' OR NOT private.email_template_visible(p_actor, v_template.committee_id)
       OR v_template.committee_id IS NOT NULL AND v_template.committee_id IS DISTINCT FROM v_committee
       OR NOT EXISTS (SELECT 1 FROM private.email_template_versions WHERE id = v_template.published_version_id
         AND design IS NOT NULL) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'template'); END IF;
    v_version := v_template.published_version_id;
  END IF;
  IF p_campaign IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'email.compose', v_committee)
       OR v_committee IS NOT NULL AND NOT private.can_in_committee(p_actor, 'email.compose', v_committee) THEN
      RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    v_refused := private.email_audience_allowed(p_actor, v_audience, v_committee);
    IF v_refused IS NOT NULL THEN RETURN jsonb_build_object('code', v_refused, 'field', 'audience'); END IF;
    INSERT INTO private.email_campaigns (language, subject_en, subject_ar, body_en, body_ar, audience, created_by, committee_id,
        template_version_id, custom_text_en, custom_text_ar)
    VALUES (v_language, v_subject_en, v_subject_ar, v_body_en, v_body_ar, v_audience, p_actor, v_committee,
      v_version, v_custom_en, v_custom_ar) RETURNING id INTO v_id;
    RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id, 'revision', 1);
  END IF;
  IF NOT private.lock_permission(p_actor, 'email.compose', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.compose', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.compose', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF c.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  v_refused := private.email_audience_allowed(p_actor, v_audience, v_committee);
  IF v_refused IS NOT NULL THEN RETURN jsonb_build_object('code', v_refused, 'field', 'audience'); END IF;
  UPDATE private.email_campaigns SET language = v_language, subject_en = v_subject_en, subject_ar = v_subject_ar,
    body_en = v_body_en, body_ar = v_body_ar, audience = v_audience, committee_id = v_committee,
    template_version_id = v_version, custom_text_en = v_custom_en, custom_text_ar = v_custom_ar,
    updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1
  WHERE id = c.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', c.id, 'revision', c.revision + 1);
END $$;

CREATE OR REPLACE FUNCTION private.email_queue_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_count integer; v_refused text; v_missing text[]; v_context jsonb := '{}';
  v_team uuid; v_event uuid;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_permission(p_actor, 'email.send', c.committee_id)
     OR NOT private.email_can(p_actor, 'email.send', c.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'ALREADY_QUEUED'); END IF;
  IF c.revision IS DISTINCT FROM p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION'); END IF;
  IF (c.language IN ('en', 'both') AND (c.subject_en IS NULL OR c.template_version_id IS NULL AND c.body_en IS NULL))
     OR (c.language IN ('ar', 'both') AND (c.subject_ar IS NULL OR c.template_version_id IS NULL AND c.body_ar IS NULL)) THEN
    RETURN jsonb_build_object('code', 'CONTENT_INCOMPLETE'); END IF;
  IF NOT private.email_audience_valid(c.audience) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'audience'); END IF;
  v_refused := private.email_audience_allowed(p_actor, c.audience, c.committee_id);
  IF v_refused IS NOT NULL THEN RETURN jsonb_build_object('code', v_refused); END IF;
  -- Every field the template uses must have a value for every recipient.
  SELECT coalesce(array_agg(f ORDER BY f), '{}') INTO v_missing FROM unnest(private.email_campaign_used_fields(c)) f
    WHERE f <> ALL (private.email_campaign_fields(c));
  IF cardinality(v_missing) > 0 THEN RETURN jsonb_build_object('code', 'FIELDS_UNAVAILABLE', 'fields', to_jsonb(v_missing)); END IF;
  SELECT count(*) INTO v_count FROM private.email_scope_members(c.audience, c.committee_id);
  IF v_count = 0 THEN RETURN jsonb_build_object('code', 'EMPTY_AUDIENCE'); END IF;
  IF p_expected IS DISTINCT FROM v_count THEN RETURN jsonb_build_object('code', 'AUDIENCE_CHANGED', 'count', v_count); END IF;
  -- What the fields resolve to, fixed now.
  IF c.committee_id IS NOT NULL THEN
    v_context := v_context || jsonb_build_object('committeeName', (SELECT name FROM public.committees WHERE id = c.committee_id),
      'committeeNameAr', (SELECT name_ar FROM public.committees WHERE id = c.committee_id));
  END IF;
  IF cardinality(private.email_uuid_list(c.audience, 'teams')) = 1 THEN
    v_team := (private.email_uuid_list(c.audience, 'teams'))[1];
    v_context := v_context || (SELECT jsonb_build_object('teamName', name_en, 'teamNameAr', name_ar)
      FROM private.committee_teams WHERE id = v_team);
  END IF;
  IF cardinality(private.email_uuid_list(c.audience, 'events')) = 1 THEN
    v_event := (private.email_uuid_list(c.audience, 'events'))[1];
    v_context := v_context || coalesce((SELECT jsonb_build_object('eventId', id, 'eventName', title, 'eventDate', event_date)
      FROM public.events WHERE id = v_event), '{}');
  END IF;
  INSERT INTO private.email_deliveries (campaign_id, member_id, email, name)
    SELECT c.id, a.member_id, a.email, a.name FROM private.email_scope_members(c.audience, c.committee_id) a
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  UPDATE private.email_campaigns SET status = 'queued', queued_by = p_actor, queued_at = clock_timestamp(),
    recipient_count = v_count, context = v_context, revision = revision + 1 WHERE id = c.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, 'authenticated', p_actor, 'email.campaign_queued', jsonb_build_object(
    'campaignId', c.id, 'recipients', v_count, 'language', c.language, 'audience', c.audience,
    'templateVersionId', c.template_version_id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'recipients', v_count);
END $$;

CREATE OR REPLACE FUNCTION private.email_claim_deliveries(p_limit integer, p_lease_seconds integer, p_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; d record; v_out jsonb := '[]'::jsonb; v_skip text;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  FOR c IN SELECT id, queued_by, committee_id FROM private.email_campaigns
      WHERE status IN ('queued', 'sending') AND (p_campaign IS NULL OR id = p_campaign) FOR UPDATE SKIP LOCKED LOOP
    IF c.queued_by IS NULL OR NOT private.email_can(c.queued_by, 'email.send', c.committee_id) THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'sender_not_authorized',
        lease_until = NULL, updated_at = clock_timestamp()
        WHERE campaign_id = c.id AND status IN ('pending', 'sending');
      UPDATE private.email_campaigns SET status = 'halted', halted_at = clock_timestamp(),
        halt_reason = 'SENDER_NOT_AUTHORIZED' WHERE id = c.id;
      INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
      VALUES (c.committee_id, 'migration', NULL, 'email.campaign_halted', jsonb_build_object(
        'campaignId', c.id, 'reason', 'SENDER_NOT_AUTHORIZED', 'queuedBy', c.queued_by));
    END IF;
  END LOOP;
  FOR d IN SELECT dl.id, dl.campaign_id, dl.member_id, dl.email, dl.name, dl.attempts, cp.audience, cp.language,
        cp.subject_en, cp.subject_ar, cp.body_en, cp.body_ar, cp.committee_id, cp.template_version_id,
        cp.custom_text_en, cp.custom_text_ar, cp.context
      FROM private.email_deliveries dl JOIN private.email_campaigns cp ON cp.id = dl.campaign_id
      WHERE cp.status IN ('queued', 'sending') AND (p_campaign IS NULL OR cp.id = p_campaign)
        AND ((dl.status = 'pending' AND dl.next_attempt_at <= clock_timestamp())
          OR (dl.status = 'sending' AND dl.lease_until < clock_timestamp()))
      ORDER BY dl.next_attempt_at, dl.id LIMIT p_limit
      FOR UPDATE OF dl SKIP LOCKED LOOP
    v_skip := CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = d.member_id
          AND m.status::text = ANY (coalesce(nullif(private.email_text_list(d.audience, 'statuses'), '{}'), ARRAY['member'])))
        THEN 'not_eligible'
      WHEN d.committee_id IS NOT NULL AND NOT private.email_in_committees(d.member_id, ARRAY[d.committee_id])
        THEN 'not_eligible'
      WHEN EXISTS (SELECT 1 FROM private.email_preferences p WHERE p.member_id = d.member_id AND NOT p.announcements)
        THEN 'unsubscribed'
      WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    IF v_skip IS NOT NULL THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = v_skip, lease_until = NULL,
        updated_at = clock_timestamp() WHERE id = d.id;
      CONTINUE;
    END IF;
    UPDATE private.email_deliveries SET status = 'sending', attempts = attempts + 1,
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
      WHERE id = d.id;
    UPDATE private.email_campaigns SET status = 'sending' WHERE id = d.campaign_id AND status = 'queued';
    v_out := v_out || jsonb_build_object('id', d.id, 'campaignId', d.campaign_id, 'email', d.email, 'name', d.name,
      'attempt', d.attempts + 1, 'language', d.language, 'subjectEn', d.subject_en, 'subjectAr', d.subject_ar,
      'bodyEn', d.body_en, 'bodyAr', d.body_ar, 'templateVersionId', d.template_version_id,
      'customTextEn', d.custom_text_en, 'customTextAr', d.custom_text_ar, 'context', coalesce(d.context, '{}'::jsonb));
  END LOOP;
  PERFORM private.email_finish_campaigns(p_campaign);
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v_out);
END $$;

CREATE OR REPLACE FUNCTION private.email_get_campaign(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_history boolean;
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign;
  IF NOT FOUND OR NOT private.email_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_history := private.email_can(p_actor, 'email.history', c.committee_id);
  RETURN jsonb_build_object('code', 'SUCCESS', 'campaign', jsonb_build_object('id', c.id, 'status', c.status,
      'language', c.language, 'subjectEn', c.subject_en, 'subjectAr', c.subject_ar, 'bodyEn', c.body_en,
      'bodyAr', c.body_ar, 'audience', c.audience, 'revision', c.revision, 'createdAt', c.created_at,
      'createdByEmail', private.membership_actor_email(c.created_by), 'updatedAt', c.updated_at,
      'queuedAt', c.queued_at, 'queuedByEmail', private.membership_actor_email(c.queued_by),
      'recipientCount', c.recipient_count, 'testSentAt', c.test_sent_at, 'completedAt', c.completed_at,
      'cancelledAt', c.cancelled_at, 'haltedAt', c.halted_at, 'haltReason', c.halt_reason,
      'committeeId', c.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = c.committee_id),
      'templateVersionId', c.template_version_id,
      'template', (SELECT jsonb_build_object('id', v.template_id, 'name', v.name, 'version', v.version, 'fields', v.fields)
        FROM private.email_template_versions v WHERE v.id = c.template_version_id),
      'customTextEn', c.custom_text_en, 'customTextAr', c.custom_text_ar, 'context', c.context,
      'availableFields', to_jsonb(private.email_campaign_fields(c)), 'usedFields', to_jsonb(private.email_campaign_used_fields(c))),
    'abilities', private.email_abilities(p_actor, c) || jsonb_build_object('history', v_history,
      'events', private.email_can(p_actor, 'email.audience_events', c.committee_id),
      'society', private.has_permission(p_actor, 'email.audience_society')),
    'counts', private.email_campaign_counts(c.id),
    'problems', CASE WHEN v_history THEN coalesce((SELECT jsonb_agg(jsonb_build_object('email', d.email, 'name', d.name,
        'status', d.status, 'attempts', d.attempts, 'error', d.last_error, 'skipReason', d.skip_reason, 'at', d.updated_at)
        ORDER BY d.updated_at DESC)
      FROM (SELECT * FROM private.email_deliveries WHERE campaign_id = c.id AND status IN ('failed', 'skipped')
        ORDER BY updated_at DESC LIMIT 100) d), '[]'::jsonb) ELSE '[]'::jsonb END);
END $$;

-- =============================================================================================
-- 10. Certificates: the batch's email template, the certificate's fields, retrying failed emails
-- =============================================================================================

-- Issues through cert_issue (unchanged) and attaches the chosen published template in the same
-- transaction; refused templates roll the issuance back. Without a template, cert_issue alone.
-- The fields a certificate email can supply, by batch kind (lib/email/certificate-email.ts
-- certificateFieldsAvailable).
CREATE FUNCTION private.cert_email_fields(p_kind text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['recipientName', 'recipientEmail', 'certificateTitle', 'certificateNumber', 'certificateType',
    'certificateLink', 'verificationLink', 'committeeName', 'issueDate', 'customText']
    || CASE WHEN p_kind IN ('event', 'automatic') THEN ARRAY['eventName', 'eventDate']
            WHEN p_kind = 'project' THEN ARRAY['projectName', 'projectDate'] ELSE ARRAY[]::text[] END;
$$;

CREATE FUNCTION private.cert_issue_with_email(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.email_templates%ROWTYPE; b private.certificate_batches%ROWTYPE; v_result jsonb;
  v_missing text[];
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF jsonb_typeof(p_spec -> 'emailTemplateId') IS DISTINCT FROM 'string' THEN
    RETURN private.cert_issue(p_actor, p_spec - 'emailTemplateId'); END IF;
  IF p_spec ->> 'emailTemplateId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'emailTemplate'); END IF;
  SELECT * INTO t FROM private.email_templates WHERE id = (p_spec ->> 'emailTemplateId')::uuid;
  IF NOT FOUND OR t.archived_at IS NOT NULL OR t.published_version_id IS NULL OR t.purpose = 'section'
     OR NOT private.email_template_visible(p_actor, t.committee_id)
     OR NOT EXISTS (SELECT 1 FROM private.email_template_versions WHERE id = t.published_version_id AND design IS NOT NULL) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'emailTemplate'); END IF;
  BEGIN
    v_result := private.cert_issue(p_actor, p_spec - 'emailTemplateId');
    IF v_result ->> 'code' IS DISTINCT FROM 'SUCCESS' THEN RETURN v_result; END IF;
    SELECT * INTO b FROM private.certificate_batches WHERE id = (v_result ->> 'batchId')::uuid;
    IF b.delivery <> 'profile_email' THEN RAISE EXCEPTION 'EMAIL_TEMPLATE_DELIVERY'; END IF;
    IF NOT (CASE WHEN b.committee_id IS NULL THEN private.lock_permission(p_actor, 'certificates.email_templates')
         ELSE private.lock_committee_permission(p_actor, 'certificates.email_templates', b.committee_id) END)
       OR t.committee_id IS NOT NULL AND t.committee_id IS DISTINCT FROM b.committee_id THEN
      RAISE EXCEPTION 'EMAIL_TEMPLATE_FORBIDDEN';
    END IF;
    -- A template needing a field these certificates cannot supply is refused, as for campaigns.
    SELECT array_agg(f ORDER BY f) INTO v_missing FROM private.email_template_versions v, unnest(v.fields) f
    WHERE v.id = t.published_version_id AND f <> ALL (private.cert_email_fields(b.kind));
    IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'EMAIL_TEMPLATE_FIELDS'; END IF;
    UPDATE private.certificate_batches SET email_template_version_id = t.published_version_id WHERE id = b.id;
    RETURN v_result || jsonb_build_object('emailTemplateVersionId', t.published_version_id);
  EXCEPTION WHEN raise_exception THEN
    -- Nothing was issued: the block's work is rolled back. PL/pgSQL variables keep their values.
    IF SQLERRM = 'EMAIL_TEMPLATE_FIELDS' THEN
      RETURN jsonb_build_object('code', 'FIELDS_UNAVAILABLE', 'field', 'emailTemplate', 'fields', to_jsonb(v_missing));
    END IF;
    RETURN jsonb_build_object('code', CASE WHEN SQLERRM = 'EMAIL_TEMPLATE_DELIVERY' THEN 'VALIDATION_ERROR' ELSE 'FORBIDDEN' END,
      'field', 'emailTemplate');
  END;
END $$;

CREATE OR REPLACE FUNCTION private.cert_email_claim(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  WITH claimed AS (
    SELECT c.id FROM private.issued_certificates c
    WHERE c.status = 'issued' AND c.email_status = 'queued' AND c.recipient_email IS NOT NULL
      AND (c.email_lease_until IS NULL OR c.email_lease_until < clock_timestamp())
    ORDER BY c.issued_at, c.id LIMIT p_limit FOR UPDATE SKIP LOCKED),
  leased AS (
    UPDATE private.issued_certificates c SET email_lease_until = clock_timestamp() + interval '2 minutes',
      email_attempts = email_attempts + 1
    FROM claimed WHERE c.id = claimed.id RETURNING c.*)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'number', l.number, 'email', l.recipient_email,
    'round', l.email_round, 'attempt', l.email_attempts,
    'name', l.recipient_name, 'title', l.fields ->> 'certificateTitle', 'activityName', l.fields ->> 'activityName',
    'committee', l.fields ->> 'committeeName', 'external', l.member_id IS NULL,
    -- ADR 0041: the batch's template and what its fields need.
    'fields', l.fields, 'issuedAt', l.issued_at, 'batchKind', b.kind,
    'templateVersionId', b.email_template_version_id)), '[]') INTO v
  FROM leased l JOIN private.certificate_batches b ON b.id = l.batch_id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v,
    'linkDays', (SELECT external_link_days FROM private.certificate_settings WHERE id = 1));
END $$;

-- Sends failed certificate emails again (a new round: a new idempotency key and download link),
-- without touching the certificates. Each needs certificates.email_retry in its scope.
CREATE FUNCTION private.cert_email_retry(p_actor uuid, p_ids jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; c private.issued_certificates%ROWTYPE; v_retried integer := 0; v_skipped integer := 0;
BEGIN
  IF p_ids IS NULL OR jsonb_typeof(p_ids) <> 'array' OR jsonb_array_length(p_ids) NOT BETWEEN 1 AND 200
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_ids) e WHERE jsonb_typeof(e) <> 'string'
       OR NOT (e #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  FOR v_id IN SELECT DISTINCT (e #>> '{}')::uuid FROM jsonb_array_elements(p_ids) e LOOP
    SELECT * INTO c FROM private.issued_certificates WHERE id = v_id FOR UPDATE;
    IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id)
       OR NOT (CASE WHEN c.committee_id IS NULL THEN private.lock_permission(p_actor, 'certificates.email_retry')
         ELSE private.lock_committee_permission(p_actor, 'certificates.email_retry', c.committee_id) END)
       OR c.status <> 'issued' OR c.email_status <> 'failed' OR c.recipient_email IS NULL THEN
      v_skipped := v_skipped + 1; CONTINUE;
    END IF;
    UPDATE private.issued_certificates SET email_status = 'queued', email_attempts = 0, email_error = NULL,
      email_lease_until = NULL, email_round = email_round + 1 WHERE id = c.id;
    PERFORM private.cert_audit(p_actor, 'certificate.email_retried', c.committee_id, c.event_id, c.registration_id,
      jsonb_build_object('certificateId', c.id, 'number', c.number));
    v_retried := v_retried + 1;
  END LOOP;
  RETURN jsonb_build_object('code', CASE WHEN v_retried = 0 THEN 'NOTHING_TO_RETRY' ELSE 'SUCCESS' END,
    'retried', v_retried, 'skipped', v_skipped);
END $$;

-- =============================================================================================
-- Ownership and privileges: every new routine runs as uc02_routine_owner; app_runtime executes only
-- the entry points. Replaced routines keep their owner and grants.
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.email_template_can(uuid,text,uuid)', 'private.email_template_lock(uuid,text,uuid)',
    'private.email_template_visible(uuid,uuid)', 'private.email_template_json(private.email_templates,uuid)',
    'private.email_template_content(jsonb)', 'private.email_version_json(private.email_template_versions)',
    'private.email_audience_allowed(uuid,jsonb,uuid)', 'private.email_campaign_fields(private.email_campaigns)',
    'private.email_campaign_used_fields(private.email_campaigns)',
    'private.email_templates_list(uuid,jsonb)', 'private.email_template_get(uuid,uuid)',
    'private.email_template_create(uuid,jsonb)', 'private.email_template_save(uuid,uuid,integer,jsonb)',
    'private.email_template_publish(uuid,uuid,integer,text[])', 'private.email_template_set_archived(uuid,uuid,boolean)',
    'private.email_template_duplicate(uuid,uuid,jsonb)', 'private.email_template_restore_version(uuid,uuid,integer,uuid)',
    'private.email_template_published(uuid,uuid)', 'private.email_template_version_for_send(uuid)',
    'private.email_shared_sections(jsonb)', 'private.email_image_register(uuid,uuid,text,text,integer,integer,integer)',
    'private.email_images_list(uuid,uuid)', 'private.email_image_get(uuid)', 'private.email_event_options(uuid,uuid,text)',
    'private.cert_email_fields(text)', 'private.cert_issue_with_email(uuid,jsonb)', 'private.cert_email_retry(uuid,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.email_templates_list(uuid,jsonb)', 'private.email_template_get(uuid,uuid)',
    'private.email_template_create(uuid,jsonb)', 'private.email_template_save(uuid,uuid,integer,jsonb)',
    'private.email_template_publish(uuid,uuid,integer,text[])', 'private.email_template_set_archived(uuid,uuid,boolean)',
    'private.email_template_duplicate(uuid,uuid,jsonb)', 'private.email_template_restore_version(uuid,uuid,integer,uuid)',
    'private.email_template_published(uuid,uuid)', 'private.email_template_version_for_send(uuid)',
    'private.email_shared_sections(jsonb)', 'private.email_image_register(uuid,uuid,text,text,integer,integer,integer)',
    'private.email_images_list(uuid,uuid)', 'private.email_image_get(uuid)', 'private.email_event_options(uuid,uuid,text)',
    'private.cert_issue_with_email(uuid,jsonb)', 'private.cert_email_retry(uuid,jsonb)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 51
     OR (SELECT count(*) FROM private.permission_catalog WHERE key IN ('email.templates', 'email.templates_publish',
          'email.audience_society', 'email.audience_events', 'email.history', 'certificates.email_templates',
          'certificates.email_retry')) <> 7
     OR (SELECT published_version_id FROM private.email_templates WHERE id = '0e000000-0000-4000-8000-000000000001')
        IS DISTINCT FROM '0e000000-0000-4000-8000-000000000002'
     OR EXISTS (SELECT 1 FROM private.email_templates WHERE archived_at IS NULL AND published_version_id IS NULL
          AND (body_en IS NOT NULL OR body_ar IS NOT NULL))
     OR NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN
          ('private.email_template_versions'::regclass, 'private.email_images'::regclass))
     OR has_table_privilege('app_runtime', 'private.email_template_versions', 'SELECT')
     OR has_table_privilege('app_runtime', 'private.email_images', 'SELECT')
     OR has_function_privilege('anon', 'private.email_image_get(uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_template_can(uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_templates_list(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.cert_issue_with_email(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_claim_deliveries(integer,integer,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0051 self-check failed';
  END IF;
END $$;
