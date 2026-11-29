-- 0042: Certificate Management (Development Cycle 3, ADR 0033, owner request 2026-11-24).
-- Requires 0041.
--
-- An independent, society-wide certificate module:
-- 1. Permissions: a "certificates" area with nine permissions, scoped per committee where that makes
--    sense, granted through the existing levels and committee/team configuration (ADR 0027).
-- 2. Templates with a working draft and immutable published versions (designs are JSON documents
--    from the React Konva studio). Committee- (or team-) owned templates, and Society templates.
-- 3. Issuance: one engine for event, project, individual and bulk certificates. Each certificate is a
--    record with a unique number, the template version it uses and a frozen copy of every field, so
--    editing a template never changes a certificate. Core renders the PDF from that record; a
--    certificate is 'issued' once a render succeeded, 'failed' after repeated failures, and can be
--    revoked or reissued (a new number that replaces the old one).
-- 4. Delivery separate from issuance: profile only, or profile and email. External recipients get a
--    time-limited download link by email; they never get an account or a member record.
-- 5. Automatic attendance certificates: a trigger on registrations issues one when attendance is
--    recorded for an event whose automation is on. The attendance routines are unchanged, and an
--    issuance error never blocks attendance.
-- 6. Public verification by number (rate-limited by address), the member's own library, and the
--    history (the certificate.* audit rows).
-- 7. Member erasure revokes and anonymizes the person's certificates; events and projects with
--    certificates cannot be deleted (CERTIFICATES_EXIST).

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 42 $$;

-- =============================================================================================
-- 1. Permissions
-- =============================================================================================
ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates'));
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('certificates.view', 'certificates', 'View certificates', 'See certificates, templates, statistics and the certificate history.', true, 100),
  ('certificates.design', 'certificates', 'Design templates', 'Create, edit and duplicate certificate templates and upload their backgrounds.', true, 101),
  ('certificates.publish', 'certificates', 'Publish templates', 'Publish and archive certificate templates.', true, 102),
  ('certificates.global', 'certificates', 'Society templates', 'Create, edit, publish and archive templates that belong to the whole Society rather than one committee.', false, 103),
  ('certificates.issue', 'certificates', 'Issue certificates', 'Issue certificates to individuals and to recipient lists, including imported lists.', true, 104),
  ('certificates.issue_linked', 'certificates', 'Issue event and project certificates', 'Issue certificates for events and projects.', true, 105),
  ('certificates.automation', 'certificates', 'Automatic certificates', 'Turn automatic attendance certificates on or off and choose their email delivery.', true, 106),
  ('certificates.revoke', 'certificates', 'Revoke and reissue', 'Revoke certificates, reissue them and resend their emails.', true, 107),
  ('certificates.settings', 'certificates', 'Certificate settings', 'Change certificate numbering, issuance policies and delivery defaults.', false, 108);
-- Technical and Board Administration: all of it, society-wide. Committee Managers: their own
-- committee's certificates, event and project issuance, and automation, like its events.
INSERT INTO private.access_level_permissions (access_level, permission, scope)
SELECT l.level::public.administrative_access_level, c.key, 'all'
FROM (VALUES ('TECHNICAL'), ('BOARD_ADMIN')) AS l (level)
CROSS JOIN private.permission_catalog c WHERE c.area = 'certificates';
INSERT INTO private.access_level_permissions (access_level, permission, scope) VALUES
  ('COMMITTEE_MANAGER', 'certificates.view', 'own'),
  ('COMMITTEE_MANAGER', 'certificates.issue_linked', 'own'),
  ('COMMITTEE_MANAGER', 'certificates.automation', 'own');

-- =============================================================================================
-- 2. Tables. All private, forced RLS with the executor-only policy, no grants (section 9).
-- =============================================================================================
CREATE TABLE private.certificate_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  number_prefix text NOT NULL DEFAULT 'ES' CHECK (number_prefix ~ '^[A-Z][A-Z0-9]{0,9}$'),
  sequence_digits smallint NOT NULL DEFAULT 4 CHECK (sequence_digits BETWEEN 3 AND 8),
  default_delivery text NOT NULL DEFAULT 'profile' CHECK (default_delivery IN ('profile', 'profile_email')),
  external_link_days smallint NOT NULL DEFAULT 30 CHECK (external_link_days BETWEEN 1 AND 365),
  allow_external boolean NOT NULL DEFAULT true,
  signatory_name text CHECK (private.note_text_valid(signatory_name, 120)),
  signatory_title text CHECK (private.note_text_valid(signatory_title, 120)),
  updated_at timestamptz,
  updated_by uuid REFERENCES auth.users (id)
);
INSERT INTO private.certificate_settings (id) VALUES (1);

CREATE TABLE private.certificate_sequences (
  year smallint PRIMARY KEY CHECK (year BETWEEN 2000 AND 2999),
  last integer NOT NULL CHECK (last > 0)
);

-- The studio's document (lib/certificates/design.ts validates it fully before saving).
CREATE FUNCTION private.cert_design_valid(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p) = 'object' AND p ->> 'version' = '1'
    AND p -> 'page' ->> 'orientation' IN ('landscape', 'portrait')
    AND jsonb_typeof(p -> 'elements') = 'array' AND jsonb_array_length(p -> 'elements') <= 400
    AND octet_length(p::text) <= 400000
    AND (p -> 'background' ->> 'imageKey' IS NULL
      OR p -> 'background' ->> 'imageKey' ~ '^certificate-backgrounds/[0-9a-f-]{36}\.(png|jpg)$')
$$;

CREATE TABLE private.certificate_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'),
  description text CHECK (private.note_text_valid(description, 500)),
  category text NOT NULL CHECK (category IN ('participation', 'attendance', 'completion', 'appreciation',
    'achievement', 'recognition', 'other')),
  -- NULL: a Society template. A team template also names its committee.
  committee_id uuid REFERENCES public.committees (id),
  team_id uuid REFERENCES private.committee_teams (id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  draft jsonb NOT NULL CHECK (private.cert_design_valid(draft)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  published_version integer CHECK (published_version > 0),
  draft_changed boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES auth.users (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users (id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (team_id IS NULL OR committee_id IS NOT NULL),
  CHECK (status = 'draft' OR published_version IS NOT NULL OR status = 'archived')
);
CREATE INDEX certificate_templates_committee_idx ON private.certificate_templates (committee_id, status, updated_at DESC);

CREATE TABLE private.certificate_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES private.certificate_templates (id),
  version integer NOT NULL CHECK (version > 0),
  design jsonb NOT NULL CHECK (private.cert_design_valid(design)),
  name text NOT NULL,
  category text NOT NULL,
  published_by uuid NOT NULL REFERENCES auth.users (id),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (template_id, version)
);

CREATE TABLE private.certificate_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('event', 'project', 'individual', 'bulk', 'automatic')),
  template_version_id uuid NOT NULL REFERENCES private.certificate_template_versions (id),
  committee_id uuid REFERENCES public.committees (id),
  event_id uuid REFERENCES public.events (id),
  project_id uuid REFERENCES private.projects (id),
  delivery text NOT NULL CHECK (delivery IN ('profile', 'profile_email')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200 AND title !~ '[[:cntrl:]]'),
  "values" jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof("values") = 'object' AND octet_length("values"::text) <= 8000),
  created_by uuid REFERENCES auth.users (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind = 'event') <= (event_id IS NOT NULL)),
  CHECK ((kind = 'project') <= (project_id IS NOT NULL)),
  CHECK ((kind = 'automatic') = (created_by IS NULL))
);
CREATE INDEX certificate_batches_event_idx ON private.certificate_batches (event_id, kind);

CREATE TABLE private.issued_certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE CHECK (number ~ '^[A-Z][A-Z0-9]{0,9}-[0-9]{2}-[0-9]{3,8}-[A-Z2-9]{5}$'),
  batch_id uuid NOT NULL REFERENCES private.certificate_batches (id),
  template_version_id uuid NOT NULL REFERENCES private.certificate_template_versions (id),
  committee_id uuid REFERENCES public.committees (id),
  event_id uuid REFERENCES public.events (id),
  project_id uuid REFERENCES private.projects (id),
  registration_id uuid REFERENCES public.registrations (id),
  member_id uuid REFERENCES public.members (id),
  recipient_name text NOT NULL CHECK (char_length(btrim(recipient_name)) BETWEEN 1 AND 200 AND recipient_name !~ '[[:cntrl:]]'),
  recipient_email text CHECK (recipient_email IS NULL OR (recipient_email = lower(btrim(recipient_email))
    AND char_length(recipient_email) <= 254 AND recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  role text NOT NULL CHECK (role IN ('attendee', 'participant', 'organizer', 'volunteer', 'speaker', 'leader',
    'member', 'contributor', 'recipient')),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 8000),
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) <= 400),
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'issued', 'failed', 'revoked')),
  attempts smallint NOT NULL DEFAULT 0,
  lease_until timestamptz,
  last_error text CHECK (char_length(last_error) <= 300),
  delivery text NOT NULL CHECK (delivery IN ('profile', 'profile_email')),
  email_status text NOT NULL DEFAULT 'none' CHECK (email_status IN ('none', 'queued', 'sent', 'failed', 'skipped')),
  email_attempts smallint NOT NULL DEFAULT 0,
  -- Each resend starts a new round, so the provider's idempotency key differs from the last send.
  email_round smallint NOT NULL DEFAULT 0,
  email_lease_until timestamptz,
  email_error text CHECK (char_length(email_error) <= 300),
  email_sent_at timestamptz,
  issued_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users (id),
  revocation_reason text CHECK (private.note_text_valid(revocation_reason, 300)),
  replaces_id uuid REFERENCES private.issued_certificates (id),
  replaced_by_id uuid REFERENCES private.issued_certificates (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Someone the certificate can reach: a member, or an email address (erasure revokes and clears both).
  CHECK (status = 'revoked' OR member_id IS NOT NULL OR recipient_email IS NOT NULL),
  CHECK ((status = 'issued') <= (issued_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CHECK (replaced_by_id IS NULL OR status = 'revoked'),
  CHECK (replaces_id IS NULL OR replaces_id <> id)
);
-- One active certificate per purpose and person: an event role, a project role, or a template and title.
CREATE UNIQUE INDEX issued_certificates_active_dedupe ON private.issued_certificates (dedupe_key)
  WHERE status IN ('processing', 'issued');
CREATE INDEX issued_certificates_member_idx ON private.issued_certificates (member_id, created_at DESC);
CREATE INDEX issued_certificates_batch_idx ON private.issued_certificates (batch_id, status);
CREATE INDEX issued_certificates_committee_idx ON private.issued_certificates (committee_id, created_at DESC);
CREATE INDEX issued_certificates_processing_idx ON private.issued_certificates (status, lease_until)
  WHERE status = 'processing';
CREATE INDEX issued_certificates_email_idx ON private.issued_certificates (email_status, email_lease_until)
  WHERE email_status = 'queued';
CREATE INDEX issued_certificates_email_lookup_idx ON private.issued_certificates (recipient_email)
  WHERE member_id IS NULL;

-- External delivery: a random token's hash, valid until expires_at.
CREATE TABLE private.certificate_links (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  certificate_id uuid NOT NULL REFERENCES private.issued_certificates (id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX certificate_links_certificate_idx ON private.certificate_links (certificate_id);

-- Automatic attendance certificates for one event.
CREATE TABLE private.certificate_event_settings (
  event_id uuid PRIMARY KEY REFERENCES public.events (id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES private.certificate_templates (id),
  enabled boolean NOT NULL DEFAULT false,
  delivery text NOT NULL CHECK (delivery IN ('profile', 'profile_email')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200 AND title !~ '[[:cntrl:]]'),
  updated_by uuid NOT NULL REFERENCES auth.users (id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Public verification limiter (per address, ten minutes).
CREATE TABLE private.certificate_verification_attempts (
  ip_address inet NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX certificate_verification_attempts_idx ON private.certificate_verification_attempts (ip_address, created_at);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['certificate_settings', 'certificate_sequences', 'certificate_templates',
    'certificate_template_versions', 'certificate_batches', 'issued_certificates', 'certificate_links',
    'certificate_event_settings', 'certificate_verification_attempts'] LOOP
    EXECUTE format('ALTER TABLE private.%I OWNER TO uc02_routine_owner', t);
    EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY routine_owner_all ON private.%I TO uc02_routine_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', t);
  END LOOP;
END $$;

-- Audit vocabulary.
DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check)-8) ||
    ' OR action IN (''certificate.template_created'',''certificate.template_saved'',''certificate.template_published'','
    '''certificate.template_archived'',''certificate.template_restored'',''certificate.template_duplicated'','
    '''certificate.template_version_loaded'',''certificate.batch_created'',''certificate.issued'',''certificate.failed'','
    '''certificate.retried'',''certificate.revoked'',''certificate.reissued'',''certificate.resent'','
    '''certificate.automation_changed'',''certificate.settings_changed'',''certificate.member_linked''))';
END $$;

-- =============================================================================================
-- 3. Internal helpers
-- =============================================================================================
-- A permission in a committee's scope, or society-wide when the committee is NULL (a Society record).
CREATE FUNCTION private.cert_can(p_actor uuid, p_key text, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  IF p_committee IS NULL THEN RETURN private.has_permission(p_actor, p_key); END IF;
  RETURN private.can_in_committee(p_actor, p_key, p_committee);
END $$;

-- Who may change a template: its committee's permission, or certificates.global for Society templates.
CREATE FUNCTION private.cert_template_can(p_actor uuid, p_key text, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_committee IS NULL THEN RETURN private.has_permission(p_actor, 'certificates.global'); END IF;
  RETURN private.can_in_committee(p_actor, p_key, p_committee);
END $$;

-- Visible records: a committee in the actor's certificates.view scope, or Society records for
-- society-wide viewers. Society templates are visible to every certificates.view holder.
CREATE FUNCTION private.cert_visible(p_actor uuid, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_committee IS NULL THEN RETURN private.has_permission(p_actor, 'certificates.view'); END IF;
  RETURN private.can_in_committee(p_actor, 'certificates.view', p_committee);
END $$;

CREATE FUNCTION private.cert_category_label(p_category text, p_lang text DEFAULT 'en') RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_lang = 'ar' THEN CASE p_category
      WHEN 'participation' THEN 'شهادة مشاركة' WHEN 'attendance' THEN 'شهادة حضور'
      WHEN 'completion' THEN 'شهادة إتمام' WHEN 'appreciation' THEN 'شهادة تقدير'
      WHEN 'achievement' THEN 'شهادة إنجاز' WHEN 'recognition' THEN 'شهادة تكريم' ELSE 'شهادة' END
    ELSE CASE p_category
      WHEN 'participation' THEN 'Certificate of Participation' WHEN 'attendance' THEN 'Certificate of Attendance'
      WHEN 'completion' THEN 'Certificate of Completion' WHEN 'appreciation' THEN 'Certificate of Appreciation'
      WHEN 'achievement' THEN 'Certificate of Achievement' WHEN 'recognition' THEN 'Certificate of Recognition'
      ELSE 'Certificate' END END
$$;

-- Five characters from an alphabet without look-alikes (no 0, 1, I or O).
CREATE FUNCTION private.cert_random_suffix() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE v_bytes bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  v_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; v text := ''; i integer;
BEGIN
  FOR i IN 0..4 LOOP
    v := v || substr(v_alphabet, (get_byte(v_bytes, i * 3 + 1) % 32) + 1, 1);
  END LOOP;
  RETURN v;
END $$;

-- The next number: PREFIX-YY-SEQUENCE-RANDOM. The settings row serializes numbering.
CREATE FUNCTION private.cert_next_number() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.certificate_settings%ROWTYPE; v_year smallint; v_seq integer;
BEGIN
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1 FOR UPDATE;
  v_year := extract(year FROM clock_timestamp() AT TIME ZONE 'Asia/Muscat')::smallint;
  INSERT INTO private.certificate_sequences (year, last) VALUES (v_year, 1)
  ON CONFLICT (year) DO UPDATE SET last = private.certificate_sequences.last + 1
  RETURNING last INTO v_seq;
  RETURN s.number_prefix || '-' || lpad((v_year % 100)::text, 2, '0') || '-'
    || lpad(v_seq::text, greatest(s.sequence_digits, char_length(v_seq::text)), '0') || '-' || private.cert_random_suffix();
END $$;

-- The frozen fields of one certificate. Overrides in p_values (activityName, activityDate, issueDate,
-- signatoryName, signatoryTitle, customText) take precedence over the records.
CREATE FUNCTION private.cert_build_fields(p_category text, p_title text, p_values jsonb, p_event uuid,
  p_project uuid, p_committee uuid, p_name text, p_role text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; p private.projects%ROWTYPE; s private.certificate_settings%ROWTYPE;
  v_activity text; v_activity_date text; v_issue text;
BEGIN
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1;
  IF p_event IS NOT NULL THEN SELECT * INTO e FROM public.events WHERE id = p_event; END IF;
  IF p_project IS NOT NULL THEN SELECT * INTO p FROM private.projects WHERE id = p_project; END IF;
  v_activity := coalesce(nullif(btrim(p_values ->> 'activityName'), ''), e.title,
    CASE WHEN p.id IS NOT NULL THEN private.project_label(p) END);
  v_activity_date := coalesce(nullif(p_values ->> 'activityDate', ''),
    to_char(e.event_date AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD'),
    CASE WHEN p.id IS NOT NULL THEN to_char(p.updated_at AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD') END);
  v_issue := coalesce(nullif(p_values ->> 'issueDate', ''), to_char(clock_timestamp() AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD'));
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'recipientName', btrim(p_name),
    'certificateTitle', p_title,
    'certificateType', private.cert_category_label(p_category, 'en'),
    'certificateTypeAr', private.cert_category_label(p_category, 'ar'),
    'activityName', v_activity,
    'activityDate', v_activity_date,
    'committeeName', coalesce((SELECT name FROM public.committees WHERE id = p_committee), 'Engineering Society'),
    'issueDate', v_issue,
    'signatoryName', coalesce(nullif(btrim(p_values ->> 'signatoryName'), ''), s.signatory_name),
    'signatoryTitle', coalesce(nullif(btrim(p_values ->> 'signatoryTitle'), ''), s.signatory_title),
    'customText', nullif(btrim(p_values ->> 'customText'), ''),
    'role', p_role));
END $$;

-- Inserts one certificate. A duplicate (an active certificate for the same purpose and person)
-- raises unique_violation for the caller to report.
CREATE FUNCTION private.cert_create(p_batch uuid, p_version uuid, p_committee uuid, p_event uuid,
  p_project uuid, p_registration uuid, p_member uuid, p_name text, p_email text, p_role text,
  p_fields jsonb, p_dedupe text, p_delivery text, p_replaces uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO private.issued_certificates (number, batch_id, template_version_id, committee_id, event_id,
    project_id, registration_id, member_id, recipient_name, recipient_email, role, fields, dedupe_key,
    delivery, replaces_id)
  VALUES (private.cert_next_number(), p_batch, p_version, p_committee, p_event, p_project, p_registration,
    p_member, btrim(p_name), lower(btrim(p_email)), p_role, p_fields, p_dedupe, p_delivery, p_replaces)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION private.cert_template_json(t private.certificate_templates, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'category', t.category,
    'committeeId', t.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = t.committee_id),
    'teamId', t.team_id, 'team', (SELECT name_en FROM private.committee_teams WHERE id = t.team_id),
    'status', t.status, 'revision', t.revision, 'publishedVersion', t.published_version,
    'draftChanged', t.draft_changed, 'updatedAt', t.updated_at, 'createdAt', t.created_at,
    'canDesign', t.status <> 'archived' AND private.cert_template_can(p_actor, 'certificates.design', t.committee_id),
    'canPublish', private.cert_template_can(p_actor, 'certificates.publish', t.committee_id))
$$;

CREATE FUNCTION private.cert_row_json(c private.issued_certificates) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', c.id, 'number', c.number, 'status', c.status, 'recipientName', c.recipient_name,
    'recipientEmail', c.recipient_email, 'memberId', c.member_id, 'external', c.member_id IS NULL,
    'role', c.role, 'title', c.fields ->> 'certificateTitle', 'activityName', c.fields ->> 'activityName',
    'committeeId', c.committee_id, 'committee', c.fields ->> 'committeeName', 'eventId', c.event_id,
    'projectId', c.project_id, 'batchId', c.batch_id, 'kind', b.kind, 'delivery', c.delivery,
    'emailStatus', c.email_status, 'emailError', c.email_error, 'lastError', c.last_error,
    'issuedAt', c.issued_at, 'createdAt', c.created_at, 'revokedAt', c.revoked_at,
    'revocationReason', c.revocation_reason,
    'replacedBy', (SELECT number FROM private.issued_certificates WHERE id = c.replaced_by_id),
    'replaces', (SELECT number FROM private.issued_certificates WHERE id = c.replaces_id),
    'templateName', v.name, 'templateVersion', v.version, 'templateId', v.template_id)
  FROM private.certificate_batches b, private.certificate_template_versions v
  WHERE b.id = c.batch_id AND v.id = c.template_version_id
$$;

-- What Core needs to render one certificate (never the recipient's email).
CREATE FUNCTION private.cert_render_json(c private.issued_certificates) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', c.id, 'number', c.number, 'status', c.status, 'fields', c.fields,
    'design', v.design, 'issuedAt', c.issued_at)
  FROM private.certificate_template_versions v WHERE v.id = c.template_version_id
$$;

CREATE FUNCTION private.cert_audit(p_actor uuid, p_action text, p_committee uuid, p_event uuid,
  p_registration uuid, p_changes jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (p_committee, p_event, p_registration, CASE WHEN p_actor IS NULL THEN 'anonymous' ELSE 'authenticated' END,
    p_actor, p_action, p_changes)
$$;

-- =============================================================================================
-- 4. Settings, overview and history
-- =============================================================================================
CREATE FUNCTION private.cert_settings_get(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.certificate_settings%ROWTYPE;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1;
  RETURN jsonb_build_object('code', 'SUCCESS', 'numberPrefix', s.number_prefix, 'sequenceDigits', s.sequence_digits,
    'defaultDelivery', s.default_delivery, 'externalLinkDays', s.external_link_days, 'allowExternal', s.allow_external,
    'signatoryName', s.signatory_name, 'signatoryTitle', s.signatory_title, 'updatedAt', s.updated_at,
    'canEdit', private.has_permission(p_actor, 'certificates.settings'),
    'nextNumberExample', s.number_prefix || '-' || to_char(clock_timestamp() AT TIME ZONE 'Asia/Muscat', 'YY') || '-'
      || lpad('1', s.sequence_digits, '0') || '-K7QDX');
END $$;

CREATE FUNCTION private.cert_settings_save(p_actor uuid, p_settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.certificate_settings%ROWTYPE; v_prefix text; v_digits integer; v_delivery text; v_days integer;
  v_external boolean; v_sname text; v_stitle text;
BEGIN
  IF NOT private.lock_permission(p_actor, 'certificates.settings') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_prefix := upper(btrim(coalesce(p_settings ->> 'numberPrefix', '')));
  v_delivery := p_settings ->> 'defaultDelivery';
  v_sname := nullif(btrim(coalesce(p_settings ->> 'signatoryName', '')), '');
  v_stitle := nullif(btrim(coalesce(p_settings ->> 'signatoryTitle', '')), '');
  BEGIN
    v_digits := (p_settings ->> 'sequenceDigits')::integer;
    v_days := (p_settings ->> 'externalLinkDays')::integer;
    v_external := (p_settings ->> 'allowExternal')::boolean;
  EXCEPTION WHEN others THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END;
  IF v_prefix !~ '^[A-Z][A-Z0-9]{0,9}$' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'numberPrefix'); END IF;
  IF v_digits IS NULL OR v_digits NOT BETWEEN 3 AND 8 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'sequenceDigits'); END IF;
  IF v_delivery IS NULL OR v_delivery NOT IN ('profile', 'profile_email') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'defaultDelivery'); END IF;
  IF v_days IS NULL OR v_days NOT BETWEEN 1 AND 365 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'externalLinkDays'); END IF;
  IF v_external IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'allowExternal'); END IF;
  IF NOT private.note_text_valid(v_sname, 120) OR NOT private.note_text_valid(v_stitle, 120) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'signatory'); END IF;
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1 FOR UPDATE;
  UPDATE private.certificate_settings SET number_prefix = v_prefix, sequence_digits = v_digits,
    default_delivery = v_delivery, external_link_days = v_days, allow_external = v_external,
    signatory_name = v_sname, signatory_title = v_stitle, updated_at = clock_timestamp(), updated_by = p_actor
  WHERE id = 1;
  PERFORM private.cert_audit(p_actor, 'certificate.settings_changed', NULL, NULL, NULL, jsonb_build_object(
    'numberPrefix', v_prefix, 'sequenceDigits', v_digits, 'defaultDelivery', v_delivery,
    'externalLinkDays', v_days, 'allowExternal', v_external,
    'previous', jsonb_build_object('numberPrefix', s.number_prefix, 'sequenceDigits', s.sequence_digits,
      'defaultDelivery', s.default_delivery, 'externalLinkDays', s.external_link_days, 'allowExternal', s.allow_external)));
  RETURN private.cert_settings_get(p_actor);
END $$;

CREATE FUNCTION private.cert_overview(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_all boolean; v_scope uuid[];
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_all := private.has_permission(p_actor, 'certificates.view');
  v_scope := private.permission_committees(p_actor, 'certificates.view');
  RETURN jsonb_build_object('code', 'SUCCESS', 'societyWide', v_all,
    'certificates', (SELECT jsonb_build_object('total', count(*),
        'issued', count(*) FILTER (WHERE status = 'issued'), 'processing', count(*) FILTER (WHERE status = 'processing'),
        'failed', count(*) FILTER (WHERE status = 'failed'), 'revoked', count(*) FILTER (WHERE status = 'revoked'),
        'external', count(*) FILTER (WHERE member_id IS NULL AND status = 'issued'),
        'emailQueued', count(*) FILTER (WHERE email_status = 'queued'),
        'emailFailed', count(*) FILTER (WHERE email_status = 'failed'),
        'thisMonth', count(*) FILTER (WHERE status = 'issued' AND issued_at >= date_trunc('month', clock_timestamp())))
      FROM private.issued_certificates c
      WHERE (c.committee_id IS NULL AND v_all) OR c.committee_id = ANY (v_scope)),
    'templates', (SELECT jsonb_build_object('draft', count(*) FILTER (WHERE status = 'draft'),
        'published', count(*) FILTER (WHERE status = 'published'), 'archived', count(*) FILTER (WHERE status = 'archived'))
      FROM private.certificate_templates t WHERE t.committee_id IS NULL OR t.committee_id = ANY (v_scope)),
    'automations', (SELECT count(*) FROM private.certificate_event_settings s JOIN public.events e ON e.id = s.event_id
      WHERE s.enabled AND e.committee_id = ANY (v_scope)),
    'recent', (SELECT coalesce(jsonb_agg(x ORDER BY x."occurredAt" DESC), '[]') FROM (
      SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.changes AS details,
        CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END AS actor
      FROM private.uc02_audit a
      LEFT JOIN public.members m ON m.id = a.actor_user_id
      LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
      WHERE a.action LIKE 'certificate.%' AND ((a.committee_id IS NULL AND v_all) OR a.committee_id = ANY (v_scope))
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT 8) x));
END $$;

CREATE FUNCTION private.cert_history(p_actor uuid, p_offset integer, p_limit integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_all boolean; v_scope uuid[]; v_rows jsonb; v_total integer;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 100000 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_all := private.has_permission(p_actor, 'certificates.view');
  v_scope := private.permission_committees(p_actor, 'certificates.view');
  SELECT count(*) INTO v_total FROM private.uc02_audit a
  WHERE a.action LIKE 'certificate.%' AND ((a.committee_id IS NULL AND v_all) OR a.committee_id = ANY (v_scope));
  SELECT coalesce(jsonb_agg(x ORDER BY x."occurredAt" DESC, x.id DESC), '[]') INTO v_rows FROM (
    SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.changes AS details, a.committee_id AS "committeeId",
      (SELECT name FROM public.committees WHERE id = a.committee_id) AS committee,
      CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END AS actor
    FROM private.uc02_audit a
    LEFT JOIN public.members m ON m.id = a.actor_user_id
    LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
    WHERE a.action LIKE 'certificate.%' AND ((a.committee_id IS NULL AND v_all) OR a.committee_id = ANY (v_scope))
    ORDER BY a.occurred_at DESC, a.id DESC OFFSET p_offset LIMIT p_limit) x;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total);
END $$;

-- =============================================================================================
-- 5. Templates
-- =============================================================================================
CREATE FUNCTION private.cert_templates_list(p_actor uuid, p_status text, p_search text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_scope uuid[];
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_status IS NULL OR p_status NOT IN ('all', 'draft', 'published', 'archived') OR p_search IS NULL OR char_length(p_search) > 120 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_scope := private.permission_committees(p_actor, 'certificates.view');
  RETURN jsonb_build_object('code', 'SUCCESS', 'templates', (SELECT coalesce(jsonb_agg(private.cert_template_json(t, p_actor)
      ORDER BY t.status = 'archived', t.updated_at DESC), '[]')
    FROM private.certificate_templates t
    WHERE (t.committee_id IS NULL OR t.committee_id = ANY (v_scope))
      AND (p_status = 'all' AND t.status <> 'archived' OR t.status = p_status)
      AND (p_search = '' OR position(lower(p_search) IN lower(t.name)) > 0)),
    'committees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
        'canDesign', private.can_in_committee(p_actor, 'certificates.design', c.id)) ORDER BY c.name), '[]')
      FROM public.committees c WHERE c.slug IS NOT NULL AND c.archived_at IS NULL
        AND private.can_in_committee(p_actor, 'certificates.design', c.id)),
    'teams', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name_en, 'committeeId', t.committee_id)
        ORDER BY t.name_en), '[]')
      FROM private.committee_teams t WHERE t.status = 'active'
        AND private.can_in_committee(p_actor, 'certificates.design', t.committee_id)),
    'canGlobal', private.has_permission(p_actor, 'certificates.global'));
END $$;

CREATE FUNCTION private.cert_template_get(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND OR NOT (t.committee_id IS NULL AND private.has_any_permission(p_actor, 'certificates.view')
      OR t.committee_id IS NOT NULL AND private.can_in_committee(p_actor, 'certificates.view', t.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'template', private.cert_template_json(t, p_actor), 'draft', t.draft,
    'versions', (SELECT coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'publishedAt', v.published_at,
        'publishedBy', coalesce(m.full_name, u.email), 'name', v.name,
        'certificates', (SELECT count(*) FROM private.issued_certificates c WHERE c.template_version_id = v.id))
        ORDER BY v.version DESC), '[]')
      FROM private.certificate_template_versions v
      LEFT JOIN public.members m ON m.id = v.published_by
      LEFT JOIN private.access_auth_users u ON u.id = v.published_by
      WHERE v.template_id = t.id));
END $$;

CREATE FUNCTION private.cert_template_version_design(p_actor uuid, p_id uuid, p_version integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v private.certificate_template_versions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND OR NOT (t.committee_id IS NULL AND private.has_any_permission(p_actor, 'certificates.view')
      OR t.committee_id IS NOT NULL AND private.can_in_committee(p_actor, 'certificates.view', t.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO v FROM private.certificate_template_versions WHERE template_id = p_id AND version = p_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'design', v.design, 'version', v.version, 'name', v.name);
END $$;

CREATE FUNCTION private.cert_template_create(p_actor uuid, p_name text, p_category text, p_committee uuid,
  p_team uuid, p_design jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_committee uuid := p_committee;
BEGIN
  IF p_team IS NOT NULL THEN
    SELECT committee_id INTO v_committee FROM private.committee_teams WHERE id = p_team AND status = 'active';
    IF NOT FOUND OR (p_committee IS NOT NULL AND p_committee <> v_committee) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'team'); END IF;
  END IF;
  IF v_committee IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.global') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.design', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF p_name IS NULL OR btrim(p_name) = '' OR char_length(btrim(p_name)) > 120 OR p_name ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'name'); END IF;
  IF p_category IS NULL OR p_category NOT IN ('participation', 'attendance', 'completion', 'appreciation', 'achievement', 'recognition', 'other') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'category'); END IF;
  IF NOT coalesce(private.cert_design_valid(p_design), false) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'design'); END IF;
  INSERT INTO private.certificate_templates (name, category, committee_id, team_id, draft, created_by, updated_by)
  VALUES (btrim(p_name), p_category, v_committee, p_team, p_design, p_actor, p_actor) RETURNING id INTO v_id;
  PERFORM private.cert_audit(p_actor, 'certificate.template_created', v_committee, NULL, NULL,
    jsonb_build_object('templateId', v_id, 'name', btrim(p_name), 'category', p_category, 'teamId', p_team));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

CREATE FUNCTION private.cert_template_save(p_actor uuid, p_id uuid, p_revision integer, p_name text,
  p_description text, p_category text, p_design jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v_description text := nullif(btrim(coalesce(p_description, '')), '');
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF t.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.global') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.design', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id FOR UPDATE;
  IF t.status = 'archived' THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF p_revision IS DISTINCT FROM t.revision THEN
    RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', t.revision); END IF;
  IF p_name IS NULL OR btrim(p_name) = '' OR char_length(btrim(p_name)) > 120 OR p_name ~ '[[:cntrl:]]' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'name'); END IF;
  IF NOT private.note_text_valid(v_description, 500) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'description'); END IF;
  IF p_category IS NULL OR p_category NOT IN ('participation', 'attendance', 'completion', 'appreciation', 'achievement', 'recognition', 'other') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'category'); END IF;
  IF NOT coalesce(private.cert_design_valid(p_design), false) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'design'); END IF;
  UPDATE private.certificate_templates SET name = btrim(p_name), description = v_description, category = p_category,
    draft = p_design, revision = revision + 1, draft_changed = true, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.template_saved', t.committee_id, NULL, NULL,
    jsonb_build_object('templateId', p_id, 'name', btrim(p_name), 'revision', t.revision + 1));
  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', t.revision + 1);
END $$;

CREATE FUNCTION private.cert_template_publish(p_actor uuid, p_id uuid, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v_version integer;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF t.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.global') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.publish', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id FOR UPDATE;
  IF t.status = 'archived' THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF p_revision IS DISTINCT FROM t.revision THEN
    RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', t.revision); END IF;
  IF jsonb_array_length(t.draft -> 'elements') = 0 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'design'); END IF;
  IF t.status = 'published' AND NOT t.draft_changed THEN
    RETURN jsonb_build_object('code', 'SUCCESS', 'version', t.published_version, 'unchanged', true); END IF;
  v_version := coalesce(t.published_version, 0) + 1;
  INSERT INTO private.certificate_template_versions (template_id, version, design, name, category, published_by)
  VALUES (p_id, v_version, t.draft, t.name, t.category, p_actor);
  UPDATE private.certificate_templates SET status = 'published', published_version = v_version, draft_changed = false,
    revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.template_published', t.committee_id, NULL, NULL,
    jsonb_build_object('templateId', p_id, 'name', t.name, 'version', v_version));
  RETURN jsonb_build_object('code', 'SUCCESS', 'version', v_version, 'revision', t.revision + 1);
END $$;

CREATE FUNCTION private.cert_template_archive(p_actor uuid, p_id uuid, p_archive boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v_status text;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF t.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.global') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.publish', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF p_archive IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id FOR UPDATE;
  v_status := CASE WHEN p_archive THEN 'archived' WHEN t.published_version IS NOT NULL THEN 'published' ELSE 'draft' END;
  IF v_status = t.status THEN RETURN jsonb_build_object('code', 'SUCCESS', 'status', t.status, 'unchanged', true); END IF;
  UPDATE private.certificate_templates SET status = v_status, revision = revision + 1, updated_by = p_actor,
    updated_at = clock_timestamp() WHERE id = p_id;
  -- An archived template no longer issues automatically.
  IF p_archive THEN UPDATE private.certificate_event_settings SET enabled = false, updated_by = p_actor,
    updated_at = clock_timestamp() WHERE template_id = p_id AND enabled; END IF;
  PERFORM private.cert_audit(p_actor, CASE WHEN p_archive THEN 'certificate.template_archived' ELSE 'certificate.template_restored' END,
    t.committee_id, NULL, NULL, jsonb_build_object('templateId', p_id, 'name', t.name));
  RETURN jsonb_build_object('code', 'SUCCESS', 'status', v_status);
END $$;

CREATE FUNCTION private.cert_template_duplicate(p_actor uuid, p_id uuid, p_name text, p_committee uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v jsonb;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND OR NOT (t.committee_id IS NULL AND private.has_any_permission(p_actor, 'certificates.view')
      OR t.committee_id IS NOT NULL AND private.can_in_committee(p_actor, 'certificates.view', t.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v := private.cert_template_create(p_actor, p_name, t.category, p_committee, NULL, t.draft);
  IF v ->> 'code' = 'SUCCESS' THEN
    UPDATE private.certificate_templates SET description = t.description WHERE id = (v ->> 'id')::uuid;
    PERFORM private.cert_audit(p_actor, 'certificate.template_duplicated', p_committee, NULL, NULL,
      jsonb_build_object('templateId', v ->> 'id', 'from', p_id, 'name', btrim(p_name)));
  END IF;
  RETURN v;
END $$;

CREATE FUNCTION private.cert_template_load_version(p_actor uuid, p_id uuid, p_version integer, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.certificate_templates%ROWTYPE; v private.certificate_template_versions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF t.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.global') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.design', t.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_id FOR UPDATE;
  IF t.status = 'archived' THEN RETURN jsonb_build_object('code', 'ARCHIVED'); END IF;
  IF p_revision IS DISTINCT FROM t.revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', t.revision); END IF;
  SELECT * INTO v FROM private.certificate_template_versions WHERE template_id = p_id AND version = p_version;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  UPDATE private.certificate_templates SET draft = v.design, revision = revision + 1, draft_changed = true,
    updated_by = p_actor, updated_at = clock_timestamp() WHERE id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.template_version_loaded', t.committee_id, NULL, NULL,
    jsonb_build_object('templateId', p_id, 'version', p_version));
  RETURN jsonb_build_object('code', 'SUCCESS', 'revision', t.revision + 1);
END $$;

-- =============================================================================================
-- 6. Issuance
-- =============================================================================================
-- What the issue page offers: usable templates, the committees, events and projects the actor may
-- issue for, and the delivery default.
CREATE FUNCTION private.cert_issue_options(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_issue uuid[]; v_linked uuid[]; v_auto uuid[]; v_society boolean;
BEGIN
  IF NOT (private.has_any_permission(p_actor, 'certificates.issue') OR private.has_any_permission(p_actor, 'certificates.issue_linked')
      OR private.has_any_permission(p_actor, 'certificates.automation')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_issue := private.permission_committees(p_actor, 'certificates.issue');
  v_linked := private.permission_committees(p_actor, 'certificates.issue_linked');
  v_auto := private.permission_committees(p_actor, 'certificates.automation');
  v_society := private.has_permission(p_actor, 'certificates.issue');
  RETURN jsonb_build_object('code', 'SUCCESS', 'societyIssue', v_society,
    'defaultDelivery', (SELECT default_delivery FROM private.certificate_settings WHERE id = 1),
    'allowExternal', (SELECT allow_external FROM private.certificate_settings WHERE id = 1),
    'committees', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name,
        'issue', c.id = ANY (v_issue), 'linked', c.id = ANY (v_linked)) ORDER BY c.name), '[]')
      FROM public.committees c WHERE c.slug IS NOT NULL AND (c.id = ANY (v_issue) OR c.id = ANY (v_linked))),
    'templates', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'category', t.category,
        'committeeId', t.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = t.committee_id),
        'version', t.published_version,
        'design', (SELECT v.design FROM private.certificate_template_versions v WHERE v.template_id = t.id AND v.version = t.published_version))
        ORDER BY t.name), '[]')
      FROM private.certificate_templates t
      WHERE t.status = 'published' AND (t.committee_id IS NULL OR t.committee_id = ANY (v_issue || v_linked || v_auto))),
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'date', e.event_date,
        'committeeId', e.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = e.committee_id),
        'attended', (SELECT count(*) FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'confirmed' AND r.attended),
        'confirmed', (SELECT count(*) FROM public.registrations r WHERE r.event_id = e.id AND r.status = 'confirmed'),
        'issued', (SELECT count(*) FROM private.issued_certificates c WHERE c.event_id = e.id AND c.status IN ('processing', 'issued')),
        'linked', e.committee_id = ANY (v_linked), 'automation', e.committee_id = ANY (v_auto))
        ORDER BY e.event_date DESC), '[]')
      FROM (SELECT * FROM public.events e WHERE e.status <> 'draft'
          AND (e.committee_id = ANY (v_linked) OR e.committee_id = ANY (v_auto))
        ORDER BY e.event_date DESC LIMIT 200) e),
    'projects', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'title', private.project_label(p),
        'committeeId', p.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = p.committee_id),
        'status', p.status, 'leader', (SELECT full_name FROM public.members WHERE id = p.member_id))
        ORDER BY p.updated_at DESC), '[]')
      FROM (SELECT * FROM private.projects p WHERE (p.status = 'approved' OR p.published_revision IS NOT NULL)
          AND p.committee_id = ANY (v_linked) ORDER BY p.updated_at DESC LIMIT 200) p));
END $$;

-- An event's possible recipients (registrations), with what they already hold.
CREATE FUNCTION private.cert_event_recipients(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR NOT (private.can_in_committee(p_actor, 'certificates.issue_linked', e.committee_id)
      OR private.can_in_committee(p_actor, 'certificates.automation', e.committee_id)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'event', jsonb_build_object('id', e.id, 'title', e.title,
      'date', e.event_date, 'committeeId', e.committee_id, 'status', e.status),
    'automation', (SELECT jsonb_build_object('templateId', s.template_id, 'enabled', s.enabled, 'delivery', s.delivery,
        'title', s.title, 'template', (SELECT name FROM private.certificate_templates WHERE id = s.template_id))
      FROM private.certificate_event_settings s WHERE s.event_id = p_event),
    'recipients', (SELECT coalesce(jsonb_agg(jsonb_build_object('registrationId', r.id, 'name', r.attendee_name,
        'email', r.attendee_email, 'memberId', r.member_id, 'attended', r.attended, 'walkIn', r.walk_in,
        'certificates', (SELECT coalesce(jsonb_agg(jsonb_build_object('role', c.role, 'number', c.number, 'status', c.status)), '[]')
          FROM private.issued_certificates c WHERE c.registration_id = r.id AND c.status IN ('processing', 'issued')))
        ORDER BY lower(r.attendee_name)), '[]')
      FROM public.registrations r WHERE r.event_id = p_event AND r.status = 'confirmed'));
END $$;

CREATE FUNCTION private.cert_project_recipients(p_actor uuid, p_project uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p private.projects%ROWTYPE;
BEGIN
  SELECT * INTO p FROM private.projects WHERE id = p_project;
  IF NOT FOUND OR NOT private.can_in_committee(p_actor, 'certificates.issue_linked', p.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'project', jsonb_build_object('id', p.id, 'title', private.project_label(p),
      'committeeId', p.committee_id, 'status', p.status),
    'recipients', (SELECT coalesce(jsonb_agg(x), '[]') FROM (
      SELECT m.id AS "memberId", m.full_name AS name, m.email, 'leader' AS role FROM public.members m WHERE m.id = p.member_id
      UNION ALL
      SELECT m.id, m.full_name, m.email, 'member' FROM jsonb_array_elements(coalesce(p.content -> 'team', '[]')) t
        JOIN public.members m ON m.id::text = t ->> 'memberId' WHERE m.id <> p.member_id
      UNION ALL
      SELECT NULL, coalesce(nullif(t -> 'name' ->> 'en', ''), t -> 'name' ->> 'ar'), NULL, 'contributor'
        FROM jsonb_array_elements(coalesce(p.content -> 'team', '[]')) t
        WHERE coalesce(t ->> 'memberId', '') = '' AND coalesce(nullif(t -> 'name' ->> 'en', ''), t -> 'name' ->> 'ar') IS NOT NULL) x));
END $$;

-- Members to pick as recipients, for people who may issue.
CREATE FUNCTION private.cert_member_search(p_actor uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (private.has_any_permission(p_actor, 'certificates.issue') OR private.has_any_permission(p_actor, 'certificates.issue_linked')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_query IS NULL OR char_length(btrim(p_query)) NOT BETWEEN 2 AND 100 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id,
      'name', m.full_name, 'email', m.email) ORDER BY lower(m.full_name)), '[]') FROM (
    SELECT * FROM public.members m
    WHERE position(lower(btrim(p_query)) IN lower(m.full_name || ' ' || m.email)) > 0
    ORDER BY lower(m.full_name) LIMIT 20) m));
END $$;

-- The engine. p_spec: {kind, templateId, committeeId, eventId, projectId, delivery, title, values,
-- recipients: [{registrationId?, memberId?, name?, email?, role}]}. Creates one batch and one
-- 'processing' certificate per accepted recipient; reports each skipped recipient by index.
CREATE FUNCTION private.cert_issue(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_kind text := p_spec ->> 'kind'; v_template uuid; v_committee uuid; v_event uuid; v_project uuid;
  t private.certificate_templates%ROWTYPE; v_version uuid; e public.events%ROWTYPE; p private.projects%ROWTYPE;
  s private.certificate_settings%ROWTYPE; v_delivery text; v_title text; v_values jsonb := coalesce(p_spec -> 'values', '{}');
  v_batch uuid; r jsonb; i integer := -1; v_reg public.registrations%ROWTYPE; m public.members%ROWTYPE;
  v_member uuid; v_name text; v_email text; v_role text; v_key text; v_who text; v_id uuid;
  v_created uuid[] := '{}'; v_skipped jsonb := '[]'; v_roles text[]; v_permission text;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR v_kind IS NULL OR v_kind NOT IN ('event', 'project', 'individual', 'bulk')
     OR jsonb_typeof(p_spec -> 'recipients') <> 'array' OR jsonb_array_length(p_spec -> 'recipients') NOT BETWEEN 1 AND 1000
     OR jsonb_typeof(v_values) <> 'object' OR octet_length(v_values::text) > 8000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  BEGIN
    v_template := (p_spec ->> 'templateId')::uuid;
    v_committee := (p_spec ->> 'committeeId')::uuid;
    v_event := (p_spec ->> 'eventId')::uuid;
    v_project := (p_spec ->> 'projectId')::uuid;
    IF v_values ? 'activityDate' AND nullif(v_values ->> 'activityDate', '') IS NOT NULL THEN PERFORM (v_values ->> 'activityDate')::date; END IF;
    IF v_values ? 'issueDate' AND nullif(v_values ->> 'issueDate', '') IS NOT NULL THEN PERFORM (v_values ->> 'issueDate')::date; END IF;
  EXCEPTION WHEN others THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END;
  IF v_kind = 'event' THEN
    SELECT * INTO e FROM public.events WHERE id = v_event;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'event'); END IF;
    v_committee := e.committee_id; v_project := NULL; v_permission := 'certificates.issue_linked';
    v_roles := ARRAY['attendee', 'participant', 'organizer', 'volunteer', 'speaker'];
  ELSIF v_kind = 'project' THEN
    SELECT * INTO p FROM private.projects WHERE id = v_project;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'project'); END IF;
    v_committee := p.committee_id; v_event := NULL; v_permission := 'certificates.issue_linked';
    v_roles := ARRAY['leader', 'member', 'contributor', 'participant'];
  ELSE
    v_permission := 'certificates.issue';
    v_roles := ARRAY['recipient', 'attendee', 'participant', 'organizer', 'volunteer', 'speaker', 'leader', 'member', 'contributor'];
    -- An optional association, checked against the issuing scope.
    IF v_event IS NOT NULL THEN
      SELECT * INTO e FROM public.events WHERE id = v_event;
      IF NOT FOUND OR e.committee_id IS DISTINCT FROM v_committee THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'event'); END IF;
    END IF;
    IF v_project IS NOT NULL THEN
      SELECT * INTO p FROM private.projects WHERE id = v_project;
      IF NOT FOUND OR p.committee_id IS DISTINCT FROM v_committee THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'project'); END IF;
    END IF;
  END IF;
  IF v_committee IS NULL THEN
    IF NOT private.lock_permission(p_actor, v_permission) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, v_permission, v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF v_kind = 'event' AND e.status = 'draft' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'field', 'event'); END IF;
  IF v_kind = 'project' AND NOT (p.status = 'approved' OR p.published_revision IS NOT NULL) THEN
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'field', 'project'); END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = v_template FOR SHARE;
  IF NOT FOUND OR t.status <> 'published' THEN RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
  IF t.committee_id IS NOT NULL AND t.committee_id IS DISTINCT FROM v_committee THEN
    RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
  SELECT id INTO v_version FROM private.certificate_template_versions WHERE template_id = t.id AND version = t.published_version;
  SELECT * INTO s FROM private.certificate_settings WHERE id = 1;
  v_delivery := coalesce(p_spec ->> 'delivery', s.default_delivery);
  IF v_delivery NOT IN ('profile', 'profile_email') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'delivery'); END IF;
  v_title := coalesce(nullif(btrim(p_spec ->> 'title'), ''), private.cert_category_label(t.category, 'en'));
  IF char_length(v_title) > 200 OR v_title ~ '[[:cntrl:]]' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'title'); END IF;
  INSERT INTO private.certificate_batches (kind, template_version_id, committee_id, event_id, project_id, delivery,
    title, "values", created_by)
  VALUES (v_kind, v_version, v_committee, v_event, v_project, v_delivery, v_title, v_values, p_actor)
  RETURNING id INTO v_batch;

  FOR r IN SELECT value FROM jsonb_array_elements(p_spec -> 'recipients') LOOP
    i := i + 1;
    v_member := NULL; v_name := NULL; v_email := NULL; v_reg := NULL;
    v_role := coalesce(r ->> 'role', CASE WHEN v_kind = 'event' THEN 'attendee' WHEN v_kind = 'project' THEN 'member' ELSE 'recipient' END);
    IF jsonb_typeof(r) <> 'object' OR NOT (v_role = ANY (v_roles)) THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_ROLE'); CONTINUE; END IF;
    BEGIN
      IF r ? 'registrationId' AND nullif(r ->> 'registrationId', '') IS NOT NULL THEN
        SELECT * INTO v_reg FROM public.registrations WHERE id = (r ->> 'registrationId')::uuid
          AND event_id = v_event AND status = 'confirmed';
        IF v_reg.id IS NULL THEN v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'NOT_REGISTERED'); CONTINUE; END IF;
        IF v_role = 'attendee' AND NOT v_reg.attended THEN
          v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'NOT_ATTENDED', 'name', v_reg.attendee_name); CONTINUE; END IF;
        v_member := v_reg.member_id; v_name := v_reg.attendee_name; v_email := v_reg.attendee_email;
      ELSIF r ? 'memberId' AND nullif(r ->> 'memberId', '') IS NOT NULL THEN
        SELECT * INTO m FROM public.members WHERE id = (r ->> 'memberId')::uuid;
        IF m.id IS NULL THEN v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'MEMBER_NOT_FOUND'); CONTINUE; END IF;
        v_member := m.id; v_name := m.full_name; v_email := m.email;
      ELSE
        IF NOT s.allow_external THEN v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'EXTERNAL_DISABLED'); CONTINUE; END IF;
        v_email := lower(btrim(coalesce(r ->> 'email', '')));
        IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR char_length(v_email) > 254 THEN
          v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_EMAIL', 'name', r ->> 'name'); CONTINUE; END IF;
        -- An address that belongs to a member is that member's certificate.
        SELECT * INTO m FROM public.members WHERE lower(email) = v_email;
        IF m.id IS NOT NULL THEN v_member := m.id; END IF;
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_RECIPIENT'); CONTINUE;
    END;
    -- A name given in the list or the form (for example, the Arabic spelling) overrides the record.
    IF nullif(btrim(coalesce(r ->> 'name', '')), '') IS NOT NULL THEN v_name := btrim(r ->> 'name'); END IF;
    IF v_name IS NULL OR char_length(btrim(v_name)) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_NAME'); CONTINUE; END IF;
    IF v_email IS NOT NULL AND (v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR char_length(v_email) > 254) THEN
      v_email := NULL; END IF;
    IF v_member IS NULL AND v_email IS NULL THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'INVALID_EMAIL', 'name', v_name); CONTINUE; END IF;
    v_who := coalesce(v_member::text, v_email);
    v_key := CASE v_kind
      WHEN 'event' THEN 'event:' || v_event || ':' || v_role || ':' || v_who
      WHEN 'project' THEN 'project:' || v_project || ':' || v_role || ':' || v_who
      ELSE 'manual:' || t.id || ':' || v_who || ':' || md5(lower(v_title) || '|' || coalesce(v_event::text, v_project::text,
        lower(btrim(v_values ->> 'activityName')), '')) END;
    IF EXISTS (SELECT 1 FROM private.issued_certificates WHERE dedupe_key = v_key AND status IN ('processing', 'issued')) THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'DUPLICATE', 'name', v_name); CONTINUE; END IF;
    BEGIN
      v_id := private.cert_create(v_batch, v_version, v_committee, v_event, v_project, v_reg.id, v_member, v_name, v_email,
        v_role, private.cert_build_fields(t.category, v_title, v_values, v_event, v_project, v_committee, v_name, v_role),
        v_key, v_delivery, NULL);
      v_created := v_created || v_id;
    EXCEPTION WHEN unique_violation THEN
      v_skipped := v_skipped || jsonb_build_object('index', i, 'reason', 'DUPLICATE', 'name', v_name);
    END;
  END LOOP;
  IF cardinality(v_created) = 0 THEN
    -- Nothing to issue: the batch is not kept.
    DELETE FROM private.certificate_batches WHERE id = v_batch;
    RETURN jsonb_build_object('code', 'NOTHING_TO_ISSUE', 'skipped', v_skipped);
  END IF;
  PERFORM private.cert_audit(p_actor, 'certificate.batch_created', v_committee, v_event, NULL, jsonb_build_object(
    'batchId', v_batch, 'kind', v_kind, 'templateId', t.id, 'version', t.published_version, 'title', v_title,
    'projectId', v_project, 'delivery', v_delivery, 'created', cardinality(v_created), 'skipped', jsonb_array_length(v_skipped)));
  RETURN jsonb_build_object('code', 'SUCCESS', 'batchId', v_batch, 'created', cardinality(v_created),
    'certificateIds', to_jsonb(v_created), 'skipped', v_skipped);
END $$;

-- Processing: claim certificates whose PDF has not been rendered yet (leased for two minutes).
CREATE FUNCTION private.cert_process_claim(p_limit integer, p_batch uuid, p_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  WITH claimed AS (
    SELECT c.id FROM private.issued_certificates c
    WHERE c.status = 'processing' AND (c.lease_until IS NULL OR c.lease_until < clock_timestamp())
      AND (p_batch IS NULL OR c.batch_id = p_batch) AND (p_ids IS NULL OR c.id = ANY (p_ids))
    ORDER BY c.created_at, c.id LIMIT p_limit FOR UPDATE SKIP LOCKED),
  leased AS (
    UPDATE private.issued_certificates c SET lease_until = clock_timestamp() + interval '2 minutes', attempts = attempts + 1
    FROM claimed WHERE c.id = claimed.id RETURNING c.*)
  SELECT coalesce(jsonb_agg(private.cert_render_json(l)), '[]') INTO v FROM leased l;
  RETURN jsonb_build_object('code', 'SUCCESS', 'certificates', v);
END $$;

CREATE FUNCTION private.cert_process_complete(p_id uuid, p_ok boolean, p_error text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE; b private.certificate_batches%ROWTYPE;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF c.status <> 'processing' THEN RETURN jsonb_build_object('code', 'SUCCESS', 'status', c.status, 'unchanged', true); END IF;
  SELECT * INTO b FROM private.certificate_batches WHERE id = c.batch_id;
  IF p_ok THEN
    UPDATE private.issued_certificates SET status = 'issued', issued_at = clock_timestamp(), lease_until = NULL, last_error = NULL,
      email_status = CASE WHEN c.delivery = 'profile_email' OR c.member_id IS NULL THEN 'queued' ELSE 'none' END
    WHERE id = p_id;
    PERFORM private.cert_audit(NULL, 'certificate.issued', c.committee_id, c.event_id, c.registration_id, jsonb_build_object(
      'certificateId', c.id, 'number', c.number, 'batchId', c.batch_id, 'source', b.kind, 'recipient', c.recipient_name,
      'external', c.member_id IS NULL));
    RETURN jsonb_build_object('code', 'SUCCESS', 'status', 'issued');
  END IF;
  -- Three render attempts, then failed (an organizer can retry it).
  IF c.attempts >= 3 THEN
    UPDATE private.issued_certificates SET status = 'failed', lease_until = NULL, last_error = left(coalesce(p_error, 'Render failed'), 300)
    WHERE id = p_id;
    PERFORM private.cert_audit(NULL, 'certificate.failed', c.committee_id, c.event_id, c.registration_id, jsonb_build_object(
      'certificateId', c.id, 'number', c.number, 'batchId', c.batch_id, 'error', left(coalesce(p_error, 'Render failed'), 300)));
    RETURN jsonb_build_object('code', 'SUCCESS', 'status', 'failed');
  END IF;
  UPDATE private.issued_certificates SET lease_until = NULL, last_error = left(coalesce(p_error, 'Render failed'), 300) WHERE id = p_id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'status', 'processing');
END $$;

CREATE FUNCTION private.cert_batch_progress(p_actor uuid, p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b private.certificate_batches%ROWTYPE;
BEGIN
  SELECT * INTO b FROM private.certificate_batches WHERE id = p_batch;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, b.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'batch', jsonb_build_object('id', b.id, 'kind', b.kind, 'title', b.title,
      'delivery', b.delivery, 'createdAt', b.created_at),
    'counts', (SELECT jsonb_build_object('total', count(*), 'issued', count(*) FILTER (WHERE status = 'issued'),
        'processing', count(*) FILTER (WHERE status = 'processing'), 'failed', count(*) FILTER (WHERE status = 'failed'),
        'revoked', count(*) FILTER (WHERE status = 'revoked'), 'emailQueued', count(*) FILTER (WHERE email_status = 'queued'),
        'emailSent', count(*) FILTER (WHERE email_status = 'sent'), 'emailFailed', count(*) FILTER (WHERE email_status = 'failed'))
      FROM private.issued_certificates WHERE batch_id = p_batch));
END $$;

-- =============================================================================================
-- 7. Issued certificates: list, detail, revoke, reissue, retry, resend
-- =============================================================================================
CREATE FUNCTION private.cert_list(p_actor uuid, p_status text, p_kind text, p_search text, p_batch uuid,
  p_event uuid, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_all boolean; v_scope uuid[]; v_rows jsonb; v_total integer;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_status IS NULL OR p_status NOT IN ('all', 'processing', 'issued', 'failed', 'revoked')
     OR p_kind IS NULL OR p_kind NOT IN ('all', 'event', 'project', 'individual', 'bulk', 'automatic')
     OR p_search IS NULL OR char_length(p_search) > 120 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_all := private.has_permission(p_actor, 'certificates.view');
  v_scope := private.permission_committees(p_actor, 'certificates.view');
  WITH visible AS (
    SELECT c.* FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
    WHERE ((c.committee_id IS NULL AND v_all) OR c.committee_id = ANY (v_scope))
      AND (p_status = 'all' OR c.status = p_status) AND (p_kind = 'all' OR b.kind = p_kind)
      AND (p_batch IS NULL OR c.batch_id = p_batch) AND (p_event IS NULL OR c.event_id = p_event)
      AND (p_search = '' OR position(lower(p_search) IN lower(c.number || ' ' || c.recipient_name || ' '
        || coalesce(c.recipient_email, '') || ' ' || coalesce(c.fields ->> 'activityName', ''))) > 0))
  SELECT (SELECT count(*) FROM visible), (SELECT coalesce(jsonb_agg(private.cert_row_json(v) ORDER BY v.created_at DESC, v.id), '[]')
    FROM (SELECT * FROM visible ORDER BY created_at DESC, id OFFSET p_offset LIMIT 51) v)
  INTO v_total, v_rows;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', v_total);
END $$;

CREATE FUNCTION private.cert_get(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'certificate', private.cert_row_json(c), 'render', private.cert_render_json(c),
    'canRevoke', private.cert_can(p_actor, 'certificates.revoke', c.committee_id),
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('occurredAt', a.occurred_at, 'action', a.action, 'details', a.changes,
        'actor', CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END) ORDER BY a.occurred_at DESC), '[]')
      FROM private.uc02_audit a LEFT JOIN public.members m ON m.id = a.actor_user_id
      LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
      WHERE a.action LIKE 'certificate.%' AND a.changes ->> 'certificateId' = p_id::text));
END $$;

CREATE FUNCTION private.cert_revoke(p_actor uuid, p_id uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF c.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.revoke') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.revoke', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF v_reason IS NULL OR NOT private.note_text_valid(v_reason, 300) THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'reason'); END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF c.status = 'revoked' THEN RETURN jsonb_build_object('code', 'SUCCESS', 'unchanged', true); END IF;
  UPDATE private.issued_certificates SET status = 'revoked', revoked_at = clock_timestamp(), revoked_by = p_actor,
    revocation_reason = v_reason, lease_until = NULL,
    email_status = CASE WHEN email_status = 'queued' THEN 'skipped' ELSE email_status END
  WHERE id = p_id;
  DELETE FROM private.certificate_links WHERE certificate_id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.revoked', c.committee_id, c.event_id, c.registration_id,
    jsonb_build_object('certificateId', c.id, 'number', c.number, 'reason', v_reason, 'previousStatus', c.status));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- A new certificate (new number) for the same person and purpose; the old one is revoked and
-- points at it. p_latest uses the template's current published version.
CREATE FUNCTION private.cert_reissue(p_actor uuid, p_id uuid, p_reason text, p_latest boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE; v private.certificate_template_versions%ROWTYPE;
  t private.certificate_templates%ROWTYPE; b private.certificate_batches%ROWTYPE; v_version uuid; v_new uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_name text; v_fields jsonb;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF c.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.revoke') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.revoke', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF v_reason IS NULL OR NOT private.note_text_valid(v_reason, 300) THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'reason'); END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF c.replaced_by_id IS NOT NULL THEN RETURN jsonb_build_object('code', 'ALREADY_REPLACED'); END IF;
  IF c.status = 'processing' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF c.member_id IS NULL AND c.recipient_email IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  SELECT * INTO v FROM private.certificate_template_versions WHERE id = c.template_version_id;
  v_version := v.id;
  IF coalesce(p_latest, false) THEN
    SELECT * INTO t FROM private.certificate_templates WHERE id = v.template_id;
    IF t.status <> 'published' THEN RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
    SELECT id INTO v_version FROM private.certificate_template_versions WHERE template_id = t.id AND version = t.published_version;
  END IF;
  SELECT * INTO b FROM private.certificate_batches WHERE id = c.batch_id;
  -- The member's current name (unless the batch gave one) and today's issue date.
  v_name := c.recipient_name;
  v_fields := c.fields || jsonb_build_object('issueDate', to_char(clock_timestamp() AT TIME ZONE 'Asia/Muscat', 'YYYY-MM-DD'));
  UPDATE private.issued_certificates SET status = 'revoked', revoked_at = coalesce(revoked_at, clock_timestamp()),
    revoked_by = coalesce(revoked_by, p_actor), revocation_reason = coalesce(revocation_reason, v_reason), lease_until = NULL,
    email_status = CASE WHEN email_status = 'queued' THEN 'skipped' ELSE email_status END
  WHERE id = p_id;
  DELETE FROM private.certificate_links WHERE certificate_id = p_id;
  v_new := private.cert_create(c.batch_id, v_version, c.committee_id, c.event_id, c.project_id, c.registration_id,
    c.member_id, v_name, c.recipient_email, c.role, v_fields, c.dedupe_key, c.delivery, c.id);
  UPDATE private.issued_certificates SET replaced_by_id = v_new WHERE id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.reissued', c.committee_id, c.event_id, c.registration_id, jsonb_build_object(
    'certificateId', c.id, 'number', c.number, 'newCertificateId', v_new,
    'newNumber', (SELECT number FROM private.issued_certificates WHERE id = v_new), 'reason', v_reason,
    'latestVersion', coalesce(p_latest, false)));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_new);
END $$;

CREATE FUNCTION private.cert_retry(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE; b private.certificate_batches%ROWTYPE; v_key text;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO b FROM private.certificate_batches WHERE id = c.batch_id;
  v_key := CASE WHEN b.kind IN ('event', 'project', 'automatic') THEN 'certificates.issue_linked' ELSE 'certificates.issue' END;
  IF c.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, v_key) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, v_key, c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF c.status <> 'failed' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  BEGIN
    UPDATE private.issued_certificates SET status = 'processing', attempts = 0, lease_until = NULL WHERE id = p_id;
  EXCEPTION WHEN unique_violation THEN RETURN jsonb_build_object('code', 'DUPLICATE'); END;
  PERFORM private.cert_audit(p_actor, 'certificate.retried', c.committee_id, c.event_id, c.registration_id,
    jsonb_build_object('certificateId', c.id, 'number', c.number));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

CREATE FUNCTION private.cert_resend(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF c.committee_id IS NULL THEN
    IF NOT private.lock_permission(p_actor, 'certificates.revoke') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  ELSIF NOT private.lock_committee_permission(p_actor, 'certificates.revoke', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF c.status <> 'issued' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF c.recipient_email IS NULL THEN RETURN jsonb_build_object('code', 'NO_EMAIL'); END IF;
  UPDATE private.issued_certificates SET email_status = 'queued', email_attempts = 0, email_error = NULL,
    email_lease_until = NULL, email_round = email_round + 1 WHERE id = p_id;
  PERFORM private.cert_audit(p_actor, 'certificate.resent', c.committee_id, c.event_id, c.registration_id,
    jsonb_build_object('certificateId', c.id, 'number', c.number));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 8. Delivery: email queue, external links, member library, public verification
-- =============================================================================================
CREATE FUNCTION private.cert_email_claim(p_limit integer) RETURNS jsonb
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
    'committee', l.fields ->> 'committeeName', 'external', l.member_id IS NULL)), '[]') INTO v FROM leased l;
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v,
    'linkDays', (SELECT external_link_days FROM private.certificate_settings WHERE id = 1));
END $$;

CREATE FUNCTION private.cert_email_complete(p_id uuid, p_outcome text, p_error text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'temporary', 'permanent') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR c.email_status <> 'queued' THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  UPDATE private.issued_certificates SET
    email_status = CASE WHEN p_outcome = 'sent' THEN 'sent'
      WHEN p_outcome = 'permanent' OR c.email_attempts >= 5 THEN 'failed' ELSE 'queued' END,
    email_sent_at = CASE WHEN p_outcome = 'sent' THEN clock_timestamp() ELSE email_sent_at END,
    email_error = CASE WHEN p_outcome = 'sent' THEN NULL ELSE left(coalesce(p_error, 'Delivery failed'), 300) END,
    email_lease_until = CASE WHEN p_outcome = 'temporary' THEN clock_timestamp() + interval '5 minutes' ELSE NULL END
  WHERE id = p_id;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- A download link for one certificate: Core keeps the token, the database its hash.
CREATE FUNCTION private.cert_link_create(p_id uuid, p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_days integer; v_expires timestamptz;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF NOT EXISTS (SELECT 1 FROM private.issued_certificates WHERE id = p_id AND status = 'issued') THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT external_link_days INTO v_days FROM private.certificate_settings WHERE id = 1;
  v_expires := clock_timestamp() + make_interval(days => v_days);
  DELETE FROM private.certificate_links WHERE expires_at < clock_timestamp();
  INSERT INTO private.certificate_links (token_hash, certificate_id, expires_at) VALUES (p_token_hash, p_id, v_expires);
  RETURN jsonb_build_object('code', 'SUCCESS', 'expiresAt', v_expires);
END $$;

CREATE FUNCTION private.cert_link_resolve(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l private.certificate_links%ROWTYPE; c private.issued_certificates%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO l FROM private.certificate_links WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF l.expires_at < clock_timestamp() THEN RETURN jsonb_build_object('code', 'EXPIRED'); END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE id = l.certificate_id;
  IF c.status <> 'issued' THEN RETURN jsonb_build_object('code', 'REVOKED'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'render', private.cert_render_json(c), 'expiresAt', l.expires_at);
END $$;

-- The member's own certificates. Certificates issued to the member's confirmed sign-in email before
-- they joined are linked to them here (audited).
CREATE FUNCTION private.cert_member_list(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; v_email text; v_linked record;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT lower(email) INTO v_email FROM private.access_auth_users WHERE id = p_actor AND email_confirmed_at IS NOT NULL;
  FOR v_linked IN UPDATE private.issued_certificates SET member_id = p_actor
      WHERE member_id IS NULL AND recipient_email = v_email AND status <> 'revoked' RETURNING id, number, committee_id, event_id LOOP
    PERFORM private.cert_audit(p_actor, 'certificate.member_linked', v_linked.committee_id, v_linked.event_id, NULL,
      jsonb_build_object('certificateId', v_linked.id, 'number', v_linked.number, 'via', 'confirmed_email'));
  END LOOP;
  RETURN jsonb_build_object('code', 'SUCCESS', 'certificates', (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'number', c.number, 'status', c.status, 'title', c.fields ->> 'certificateTitle',
      'certificateType', c.fields ->> 'certificateType', 'category', v.category, 'role', c.role,
      'activityName', c.fields ->> 'activityName', 'activityDate', c.fields ->> 'activityDate',
      'committee', c.fields ->> 'committeeName', 'eventId', c.event_id, 'kind', b.kind,
      'issuedAt', c.issued_at, 'createdAt', c.created_at, 'revokedAt', c.revoked_at,
      'replacedBy', (SELECT number FROM private.issued_certificates WHERE id = c.replaced_by_id))
      ORDER BY coalesce(c.issued_at, c.created_at) DESC), '[]')
    FROM private.issued_certificates c
    JOIN private.certificate_batches b ON b.id = c.batch_id
    JOIN private.certificate_template_versions v ON v.id = c.template_version_id
    WHERE c.member_id = p_actor AND c.status IN ('processing', 'issued', 'revoked')));
END $$;

CREATE FUNCTION private.cert_member_render(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id AND member_id = p_actor;
  IF NOT FOUND OR c.status <> 'issued' THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'render', private.cert_render_json(c));
END $$;

-- Anyone, by full number; limited to 60 look-ups per address per ten minutes. Only issued or
-- revoked certificates are known, with what a certificate itself shows (never an email).
CREATE FUNCTION private.cert_verify(p_number text, p_ip inet) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE; v_recent integer; v_number text := upper(btrim(coalesce(p_number, '')));
BEGIN
  IF p_ip IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('cert-verify:' || p_ip::text));
    DELETE FROM private.certificate_verification_attempts WHERE created_at < clock_timestamp() - interval '1 hour';
    SELECT count(*) INTO v_recent FROM private.certificate_verification_attempts
    WHERE ip_address = p_ip AND created_at > clock_timestamp() - interval '10 minutes';
    INSERT INTO private.certificate_verification_attempts (ip_address) VALUES (p_ip);
    IF v_recent >= 60 THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  END IF;
  IF v_number !~ '^[A-Z][A-Z0-9]{0,9}-[0-9]{2}-[0-9]{3,8}-[A-Z2-9]{5}$' THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO c FROM private.issued_certificates WHERE number = v_number AND status IN ('issued', 'revoked');
  IF NOT FOUND OR (c.status = 'revoked' AND c.issued_at IS NULL) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'number', c.number,
    'status', CASE WHEN c.status = 'issued' THEN 'valid' WHEN c.replaced_by_id IS NOT NULL THEN 'replaced' ELSE 'revoked' END,
    'recipientName', c.recipient_name, 'title', c.fields ->> 'certificateTitle', 'certificateType', c.fields ->> 'certificateType',
    'activityName', c.fields ->> 'activityName', 'activityDate', c.fields ->> 'activityDate',
    'issuer', c.fields ->> 'committeeName', 'issuedAt', c.issued_at, 'revokedAt', c.revoked_at,
    'replacedBy', (SELECT number FROM private.issued_certificates WHERE id = c.replaced_by_id AND status = 'issued'));
END $$;

-- =============================================================================================
-- 9. Automatic attendance certificates
-- =============================================================================================
CREATE FUNCTION private.cert_event_settings_save(p_actor uuid, p_event uuid, p_template uuid, p_enabled boolean,
  p_delivery text, p_title text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; t private.certificate_templates%ROWTYPE; v_title text := nullif(btrim(coalesce(p_title, '')), '');
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR NOT private.lock_committee_permission(p_actor, 'certificates.automation', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF p_enabled IS NULL OR p_delivery IS NULL OR p_delivery NOT IN ('profile', 'profile_email') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO t FROM private.certificate_templates WHERE id = p_template;
  IF NOT FOUND OR t.status <> 'published' OR (t.committee_id IS NOT NULL AND t.committee_id <> e.committee_id) THEN
    RETURN jsonb_build_object('code', 'TEMPLATE_UNAVAILABLE'); END IF;
  v_title := coalesce(v_title, private.cert_category_label(t.category, 'en'));
  IF char_length(v_title) > 200 OR v_title ~ '[[:cntrl:]]' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'title'); END IF;
  INSERT INTO private.certificate_event_settings (event_id, template_id, enabled, delivery, title, updated_by)
  VALUES (p_event, p_template, p_enabled, p_delivery, v_title, p_actor)
  ON CONFLICT (event_id) DO UPDATE SET template_id = excluded.template_id, enabled = excluded.enabled,
    delivery = excluded.delivery, title = excluded.title, updated_by = excluded.updated_by, updated_at = clock_timestamp();
  PERFORM private.cert_audit(p_actor, 'certificate.automation_changed', e.committee_id, p_event, NULL, jsonb_build_object(
    'templateId', p_template, 'enabled', p_enabled, 'delivery', p_delivery, 'title', v_title));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Recorded attendance → an attendance certificate, when the event's automation is on. Every path that
-- records attendance (event QR, member pass, manual, walk-in) passes through this trigger. Any error
-- is recorded and swallowed: attendance always succeeds.
CREATE FUNCTION private.cert_after_attendance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.certificate_event_settings%ROWTYPE; t private.certificate_templates%ROWTYPE;
  e public.events%ROWTYPE; v_version uuid; v_batch uuid; v_key text; v_member uuid; v_email text;
BEGIN
  IF NOT NEW.attended OR NEW.status <> 'confirmed' OR (TG_OP = 'UPDATE' AND OLD.attended) THEN RETURN NULL; END IF;
  SELECT * INTO s FROM private.certificate_event_settings WHERE event_id = NEW.event_id AND enabled;
  IF NOT FOUND THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO t FROM private.certificate_templates WHERE id = s.template_id;
    IF t.status <> 'published' THEN RAISE EXCEPTION 'template % is not published', t.id; END IF;
    SELECT * INTO e FROM public.events WHERE id = NEW.event_id;
    SELECT id INTO v_version FROM private.certificate_template_versions WHERE template_id = t.id AND version = t.published_version;
    v_member := NEW.member_id;
    v_email := NEW.attendee_email;
    v_key := 'event:' || NEW.event_id || ':attendee:' || coalesce(v_member::text, v_email);
    IF EXISTS (SELECT 1 FROM private.issued_certificates WHERE dedupe_key = v_key AND status IN ('processing', 'issued')) THEN
      RETURN NULL; END IF;
    SELECT id INTO v_batch FROM private.certificate_batches
    WHERE kind = 'automatic' AND event_id = NEW.event_id AND template_version_id = v_version AND delivery = s.delivery
      AND title = s.title LIMIT 1;
    IF v_batch IS NULL THEN
      INSERT INTO private.certificate_batches (kind, template_version_id, committee_id, event_id, delivery, title, created_by)
      VALUES ('automatic', v_version, e.committee_id, NEW.event_id, s.delivery, s.title, NULL) RETURNING id INTO v_batch;
    END IF;
    PERFORM private.cert_create(v_batch, v_version, e.committee_id, NEW.event_id, NULL, NEW.id, v_member,
      NEW.attendee_name, v_email, 'attendee',
      private.cert_build_fields(t.category, s.title, '{}', NEW.event_id, NULL, e.committee_id, NEW.attendee_name, 'attendee'),
      v_key, s.delivery, NULL);
  EXCEPTION WHEN unique_violation THEN
    NULL; -- Issued concurrently: one certificate is enough.
  WHEN others THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, action, changes)
    VALUES (e.committee_id, NEW.event_id, NEW.id, 'anonymous', 'certificate.failed',
      jsonb_build_object('source', 'automatic', 'error', left(SQLERRM, 200)));
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER registrations_certificate_after_attendance
  AFTER INSERT OR UPDATE OF attended ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION private.cert_after_attendance();

-- =============================================================================================
-- 10. Erasure and deletion
-- =============================================================================================
-- 0033's purge, plus: the person's certificates are revoked and anonymized, and their links removed.
CREATE OR REPLACE FUNCTION private.purge_member_data(p_user uuid, p_photo_bucket text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_emails text[] := private.person_emails(p_user); v_photo text;
  v_registrations integer; v_applications integer; v_requests integer; v_roster integer;
  v_verifications integer; v_leadership integer; v_appointments integer; v_certificates integer;
BEGIN
  SELECT photo_key INTO v_photo FROM public.members WHERE id = p_user;
  IF v_photo IS NOT NULL THEN
    INSERT INTO private.membership_storage_deletions (storage_bucket, storage_key, reason)
    VALUES (p_photo_bucket, v_photo, 'record_deleted') ON CONFLICT (storage_bucket, storage_key) DO NOTHING;
  END IF;
  DELETE FROM private.certificate_links WHERE certificate_id IN (SELECT id FROM private.issued_certificates
    WHERE member_id = p_user OR recipient_email = ANY (v_emails));
  UPDATE private.issued_certificates SET member_id = NULL, recipient_name = 'Deleted member', recipient_email = NULL,
    fields = fields || jsonb_build_object('recipientName', 'Deleted member'),
    status = 'revoked', revoked_at = coalesce(revoked_at, clock_timestamp()),
    revocation_reason = coalesce(revocation_reason, 'Account erased'), lease_until = NULL,
    email_status = CASE WHEN email_status = 'queued' THEN 'skipped' ELSE email_status END
  WHERE member_id = p_user OR recipient_email = ANY (v_emails);
  GET DIAGNOSTICS v_certificates = ROW_COUNT;
  UPDATE public.registrations SET member_id = NULL, attendee_name = 'Deleted member',
    attendee_email = 'deleted-' || id || '@erased.invalid', attendee_phone = NULL
  WHERE member_id = p_user OR attendee_email = ANY (v_emails);
  GET DIAGNOSTICS v_registrations = ROW_COUNT;
  DELETE FROM private.member_registration_attempts WHERE member_id = p_user;
  DELETE FROM private.committee_members WHERE member_id = p_user;
  GET DIAGNOSTICS v_roster = ROW_COUNT;
  DELETE FROM private.member_change_requests WHERE member_id = p_user;
  GET DIAGNOSTICS v_requests = ROW_COUNT;
  DELETE FROM private.leadership_requests WHERE member_id = p_user;
  GET DIAGNOSTICS v_leadership = ROW_COUNT;
  DELETE FROM private.leadership_appointments WHERE member_id = p_user;
  GET DIAGNOSTICS v_appointments = ROW_COUNT;
  DELETE FROM private.squ_verifications WHERE member_id = p_user;
  DELETE FROM private.squ_verification_requests WHERE member_id = p_user;
  GET DIAGNOSTICS v_verifications = ROW_COUNT;
  DELETE FROM private.membership_applications
  WHERE member_id = p_user OR auth_user_id = p_user OR lower(email) = ANY (v_emails);
  GET DIAGNOSTICS v_applications = ROW_COUNT;
  DELETE FROM public.members WHERE id = p_user;
  RETURN jsonb_build_object('registrationsAnonymized', v_registrations, 'applicationsDeleted', v_applications,
    'changeRequestsDeleted', v_requests, 'rosterRemoved', v_roster, 'photoQueued', v_photo IS NOT NULL,
    'verificationRequestsDeleted', v_verifications, 'leadershipRequestsDeleted', v_leadership,
    'appointmentsDeleted', v_appointments, 'certificatesRevoked', v_certificates);
END $$;

-- Events and projects with certificates are permanent records (the blocker existed for the original
-- certificates table; it now counts the issued certificates of this module too).
CREATE OR REPLACE FUNCTION private.event_deletion_summary(p_event uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH e AS (SELECT * FROM public.events WHERE id = p_event),
  r AS (SELECT count(*) AS total,
      count(*) FILTER (WHERE status = 'confirmed') AS confirmed,
      count(*) FILTER (WHERE status = 'waitlisted') AS waitlisted,
      count(*) FILTER (WHERE attended) AS attended,
      count(*) FILTER (WHERE member_id IS NOT NULL) AS members
    FROM public.registrations WHERE event_id = p_event),
  cert AS (SELECT (SELECT count(*) FROM public.certificates ct
      JOIN public.registrations rg ON rg.id = ct.registration_id WHERE rg.event_id = p_event)
    + (SELECT count(*) FROM private.issued_certificates ic WHERE ic.event_id = p_event)
    + (SELECT count(*) FROM private.certificate_batches cb WHERE cb.event_id = p_event) AS n)
  SELECT jsonb_build_object('id', e.id, 'title', e.title, 'confirmation', e.title,
    'committeeId', e.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = e.committee_id),
    'status', e.status, 'archived', e.archived_at IS NOT NULL, 'eventDate', e.event_date,
    'registrations', r.total, 'confirmed', r.confirmed, 'waitlisted', r.waitlisted,
    'attended', r.attended, 'memberRegistrations', r.members,
    'checkinSessions', (SELECT count(*) FROM private.event_checkin_sessions WHERE event_id = p_event),
    'coverImage', e.cover_image_key IS NOT NULL, 'certificates', cert.n,
    'auditEntries', (SELECT count(*) FROM private.uc02_audit WHERE event_id = p_event),
    'blockers', to_jsonb(array_remove(ARRAY[
      CASE WHEN e.archived_at IS NULL AND e.status <> 'draft' THEN 'EVENT_ACTIVE' END,
      CASE WHEN e.archived_at IS NULL AND e.status = 'draft' AND r.total > 0 THEN 'EVENT_HAS_REGISTRATIONS' END,
      CASE WHEN cert.n > 0 THEN 'CERTIFICATES_EXIST' END], NULL)))
  FROM e, r, cert
$$;

CREATE OR REPLACE FUNCTION private.project_deletion_summary(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', p.id, 'title', private.project_label(p), 'confirmation', private.project_label(p),
    'status', p.status, 'published', p.published_revision IS NOT NULL,
    'author', (SELECT full_name FROM public.members WHERE id = p.member_id),
    'committee', (SELECT name FROM public.committees WHERE id = p.committee_id),
    'media', (SELECT count(*) FROM private.project_media WHERE project_id = p.id),
    'history', (SELECT count(*) FROM private.project_history WHERE project_id = p.id),
    'certificates', cert.n,
    'blockers', to_jsonb(array_remove(ARRAY[
      CASE WHEN p.published_revision IS NOT NULL THEN 'PROJECT_PUBLISHED' END,
      CASE WHEN cert.n > 0 THEN 'CERTIFICATES_EXIST' END], NULL)))
  FROM private.projects p,
    LATERAL (SELECT (SELECT count(*) FROM private.issued_certificates WHERE project_id = p.id)
      + (SELECT count(*) FROM private.certificate_batches WHERE project_id = p.id) AS n) cert
  WHERE p.id = p_project
$$;

-- =============================================================================================
-- 11. Ownership and grants
-- =============================================================================================
DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'private'::regnamespace
    AND (proname LIKE 'cert\_%' OR proname IN ('purge_member_data', 'event_deletion_summary', 'project_deletion_summary')) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
END $$;
DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.cert_settings_get(uuid)', 'private.cert_settings_save(uuid,jsonb)', 'private.cert_overview(uuid)',
    'private.cert_history(uuid,integer,integer)', 'private.cert_templates_list(uuid,text,text)',
    'private.cert_template_get(uuid,uuid)', 'private.cert_template_version_design(uuid,uuid,integer)',
    'private.cert_template_create(uuid,text,text,uuid,uuid,jsonb)',
    'private.cert_template_save(uuid,uuid,integer,text,text,text,jsonb)', 'private.cert_template_publish(uuid,uuid,integer)',
    'private.cert_template_archive(uuid,uuid,boolean)', 'private.cert_template_duplicate(uuid,uuid,text,uuid)',
    'private.cert_template_load_version(uuid,uuid,integer,integer)', 'private.cert_issue_options(uuid)',
    'private.cert_event_recipients(uuid,uuid)', 'private.cert_project_recipients(uuid,uuid)',
    'private.cert_member_search(uuid,text)', 'private.cert_issue(uuid,jsonb)',
    'private.cert_process_claim(integer,uuid,uuid[])', 'private.cert_process_complete(uuid,boolean,text)',
    'private.cert_batch_progress(uuid,uuid)',
    'private.cert_list(uuid,text,text,text,uuid,uuid,integer)', 'private.cert_get(uuid,uuid)',
    'private.cert_revoke(uuid,uuid,text)', 'private.cert_reissue(uuid,uuid,text,boolean)', 'private.cert_retry(uuid,uuid)',
    'private.cert_resend(uuid,uuid)', 'private.cert_email_claim(integer)', 'private.cert_email_complete(uuid,text,text)',
    'private.cert_link_create(uuid,text)', 'private.cert_link_resolve(text)', 'private.cert_member_list(uuid)',
    'private.cert_member_render(uuid,uuid)', 'private.cert_verify(text,inet)',
    'private.cert_event_settings_save(uuid,uuid,uuid,boolean,text,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

-- Self-check: the release fails here rather than shipping a wrong grant.
DO $$ BEGIN
  IF private.core_schema_version() <> 42
     OR (SELECT count(*) FROM private.permission_catalog WHERE area = 'certificates') <> 9
     OR NOT has_function_privilege('app_runtime', 'private.cert_issue(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.cert_verify(text,inet)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.cert_create(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,jsonb,text,text,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.cert_next_number()', 'EXECUTE')
     OR has_function_privilege('anon', 'private.cert_verify(text,inet)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.cert_member_list(uuid)', 'EXECUTE')
     OR has_table_privilege('app_runtime', 'private.issued_certificates', 'SELECT')
     OR has_table_privilege('authenticated', 'private.certificate_templates', 'SELECT')
     OR NOT (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'private.issued_certificates'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'registrations_certificate_after_attendance') THEN
    RAISE EXCEPTION '0042 self-check failed';
  END IF;
END $$;
