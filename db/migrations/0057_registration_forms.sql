-- 0057: registration forms (owner request 2026-12-09, ADR 0046, phase 1). Requires 0056.
--
-- A registration form becomes the platform's own object: questions in English and Arabic,
-- conditional sections, team entries, approval or automatic acceptance, capacity and waitlist,
-- members-only or open registration, immutable published versions, and a template library. It
-- may be linked to an event (every event has exactly one form) or a project, or stand alone.
-- public.registrations stays the one registration table: each row now names its form and the
-- version it answered, and event_id is set exactly for an event's form.
--
-- 1. Permissions (area "forms") and audit actions.
-- 2. Validation of structures, answers and template settings.
-- 3. Tables: forms, versions, templates, answers, teams, team members, uploads.
-- 4. Every existing event receives its form (version 1, no extra questions) and every
--    registration joins it; triggers keep both true for new events and registrations.
-- 5. The eight starter templates.
-- 6. Routines: management, templates, responses and review, the public form, registration
--    (the event registration routines become wrappers), uploads, members' own registrations.
-- 7. Account erasure also removes answers, teams and files.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 57 $$;

-- =============================================================================================
-- 1. Permissions and audit
-- =============================================================================================

ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates', 'statistics', 'event_communications', 'media',
    'forms'));
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('forms.view', 'forms', 'View registration forms',
    'See registration forms, their questions and settings.', true, 150),
  ('forms.create', 'forms', 'Create registration forms',
    'Create registration forms from scratch or from a template.', true, 151),
  ('forms.edit', 'forms', 'Edit registration forms',
    'Change a form''s questions, logic and settings.', true, 152),
  ('forms.publish', 'forms', 'Publish registration forms',
    'Publish a form''s questions, and close, reopen or archive it.', true, 153),
  ('forms.responses', 'forms', 'View responses',
    'See every response to a form, with its answers, team and files.', true, 154),
  ('forms.export', 'forms', 'Export responses',
    'Download a form''s responses as CSV or Excel.', true, 155),
  ('forms.review', 'forms', 'Review responses',
    'Approve or reject responses and promote people from the waitlist.', true, 156),
  ('forms.templates', 'forms', 'Manage registration templates',
    'Save forms as templates, and edit, publish and archive the template library.', true, 157);

-- Whoever works on events works on their registration forms, with the same scope; a level or
-- group holds each new key once, with the broadest scope of its sources.
CREATE TEMP TABLE forms_backfill (old_key text, new_key text);
INSERT INTO forms_backfill VALUES ('events.view', 'forms.view'), ('events.create', 'forms.create'),
  ('events.edit', 'forms.edit'), ('events.publish', 'forms.publish'), ('registrations.view', 'forms.responses'),
  ('registrations.view', 'forms.export'), ('registrations.manage', 'forms.review'), ('events.edit', 'forms.templates');
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, b.new_key, CASE WHEN bool_or(a.scope = 'all') THEN 'all' ELSE 'own' END
  FROM private.access_level_permissions a JOIN forms_backfill b ON b.old_key = a.permission
  GROUP BY a.access_level, b.new_key
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, b.new_key, CASE WHEN bool_or(g.scope = 'all') THEN 'all' ELSE 'own' END,
    (array_agg(g.granted_by ORDER BY g.scope))[1]
  FROM private.group_permissions g JOIN forms_backfill b ON b.old_key = g.permission
  GROUP BY g.committee_id, g.team_id, b.new_key
  ON CONFLICT DO NOTHING;
DROP TABLE forms_backfill;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''form.created'', ''form.saved'', ''form.published'', ''form.status_changed'', ''form.duplicated'',' ||
    ' ''form.deleted'', ''form.template_saved'', ''form.template_status_changed'', ''form.responses_exported'',' ||
    ' ''registration.submitted'', ''registration.approved'', ''registration.rejected'', ''registration.withdrawn'',' ||
    ' ''registration.answers_edited''))';
END $$;

-- =============================================================================================
-- 2. Validation
-- =============================================================================================

-- {"en": "...", "ar": "..."}, either may be empty or missing; NULL is no text at all.
CREATE FUNCTION private.form_text_ok(p jsonb, p_max integer, p_multiline boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p IS NULL OR (jsonb_typeof(p) = 'object'
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('en', 'ar'))
    AND coalesce(jsonb_typeof(p -> 'en'), 'string') = 'string' AND coalesce(jsonb_typeof(p -> 'ar'), 'string') = 'string'
    AND char_length(coalesce(p ->> 'en', '')) <= p_max AND char_length(coalesce(p ->> 'ar', '')) <= p_max
    AND coalesce(p ->> 'en', '') !~ CASE WHEN p_multiline THEN '[\x01-\x09\x0b-\x1f\x7f]' ELSE '[[:cntrl:]]' END
    AND coalesce(p ->> 'ar', '') !~ CASE WHEN p_multiline THEN '[\x01-\x09\x0b-\x1f\x7f]' ELSE '[[:cntrl:]]' END);
$$;

CREATE FUNCTION private.form_text_present(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p IS NOT NULL AND (btrim(coalesce(p ->> 'en', '')) <> '' OR btrim(coalesce(p ->> 'ar', '')) <> '');
$$;

-- A form's structure: {"items": [...]}. Each item has a stable id, a type, English and Arabic
-- label and help, and for questions "required", choice options, type-specific validation and at
-- most one condition on an earlier choice or yes/no question (or the built-in $participation).
-- Labels may still be empty while a draft is edited; publishing requires them
-- (form_structure_problems).
CREATE FUNCTION private.form_structure_valid(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_item jsonb; v_type text; v_id text; v_ids text[] := '{}'; v_refs jsonb := '{}'::jsonb;
  v_option jsonb; v_options text[]; v_val jsonb; v_cond jsonb; v_ref jsonb; v_op text; v_value jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' OR jsonb_typeof(p -> 'items') <> 'array'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k <> 'items')
     OR jsonb_array_length(p -> 'items') > 150 OR octet_length(p::text) > 300000 THEN
    RETURN false;
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p -> 'items') LOOP
    IF jsonb_typeof(v_item) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_item) k
         WHERE k NOT IN ('id', 'type', 'label', 'help', 'required', 'options', 'validation', 'condition')) THEN
      RETURN false;
    END IF;
    v_id := v_item ->> 'id';
    v_type := v_item ->> 'type';
    IF jsonb_typeof(v_item -> 'id') IS DISTINCT FROM 'string' OR v_id !~ '^q_[a-z0-9]{8,24}$' OR v_id = ANY (v_ids)
       OR jsonb_typeof(v_item -> 'type') IS DISTINCT FROM 'string'
       OR v_type NOT IN ('short_text', 'long_text', 'email', 'phone', 'number', 'date', 'dropdown', 'single_choice',
         'multiple_choice', 'yes_no', 'consent', 'file', 'section', 'description', 'page_break')
       OR NOT private.form_text_ok(v_item -> 'label', 300, false)
       OR NOT private.form_text_ok(v_item -> 'help', 2000, true) THEN
      RETURN false;
    END IF;
    IF v_item ? 'required' AND (jsonb_typeof(v_item -> 'required') <> 'boolean'
         OR v_type IN ('section', 'description', 'page_break')) THEN
      RETURN false;
    END IF;
    IF v_type = 'page_break' AND (v_item ? 'label' OR v_item ? 'help' OR v_item ? 'condition') THEN RETURN false; END IF;
    -- Options of choice questions.
    v_options := '{}';
    IF v_type IN ('dropdown', 'single_choice', 'multiple_choice') THEN
      IF jsonb_typeof(v_item -> 'options') IS DISTINCT FROM 'array' OR jsonb_array_length(v_item -> 'options') > 50 THEN
        RETURN false;
      END IF;
      FOR v_option IN SELECT value FROM jsonb_array_elements(v_item -> 'options') LOOP
        IF jsonb_typeof(v_option) <> 'object'
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_option) k WHERE k NOT IN ('id', 'label'))
           OR jsonb_typeof(v_option -> 'id') IS DISTINCT FROM 'string'
           OR (v_option ->> 'id') !~ '^o_[a-z0-9]{4,24}$' OR (v_option ->> 'id') = ANY (v_options)
           OR NOT private.form_text_ok(v_option -> 'label', 200, false) THEN
          RETURN false;
        END IF;
        v_options := v_options || (v_option ->> 'id');
      END LOOP;
    ELSIF v_item ? 'options' THEN
      RETURN false;
    END IF;
    -- Validation, by type.
    v_val := v_item -> 'validation';
    IF v_val IS NOT NULL THEN
      IF jsonb_typeof(v_val) <> 'object' THEN RETURN false; END IF;
      CASE v_type
        WHEN 'short_text', 'long_text' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k <> 'maxLength')
             OR (v_val ? 'maxLength' AND (jsonb_typeof(v_val -> 'maxLength') <> 'number'
               OR (v_val ->> 'maxLength')::numeric <> trunc((v_val ->> 'maxLength')::numeric)
               OR (v_val ->> 'maxLength')::numeric NOT BETWEEN 1 AND CASE v_type WHEN 'short_text' THEN 500 ELSE 5000 END)) THEN
            RETURN false;
          END IF;
        WHEN 'number' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('min', 'max', 'integer'))
             OR (v_val ? 'min' AND jsonb_typeof(v_val -> 'min') <> 'number')
             OR (v_val ? 'max' AND jsonb_typeof(v_val -> 'max') <> 'number')
             OR (v_val ? 'integer' AND jsonb_typeof(v_val -> 'integer') <> 'boolean')
             OR (v_val ? 'min' AND v_val ? 'max' AND (v_val ->> 'min')::numeric > (v_val ->> 'max')::numeric)
             OR abs(coalesce((v_val ->> 'min')::numeric, 0)) > 1e12 OR abs(coalesce((v_val ->> 'max')::numeric, 0)) > 1e12 THEN
            RETURN false;
          END IF;
        WHEN 'date' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('min', 'max'))
             OR (v_val ? 'min' AND (jsonb_typeof(v_val -> 'min') <> 'string' OR (v_val ->> 'min') !~ '^\d{4}-\d{2}-\d{2}$'
               OR to_char((v_val ->> 'min')::date, 'YYYY-MM-DD') <> v_val ->> 'min'))
             OR (v_val ? 'max' AND (jsonb_typeof(v_val -> 'max') <> 'string' OR (v_val ->> 'max') !~ '^\d{4}-\d{2}-\d{2}$'
               OR to_char((v_val ->> 'max')::date, 'YYYY-MM-DD') <> v_val ->> 'max'))
             OR (v_val ? 'min' AND v_val ? 'max' AND (v_val ->> 'min')::date > (v_val ->> 'max')::date) THEN
            RETURN false;
          END IF;
        WHEN 'multiple_choice' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k NOT IN ('minSelected', 'maxSelected'))
             OR (v_val ? 'minSelected' AND (jsonb_typeof(v_val -> 'minSelected') <> 'number'
               OR (v_val ->> 'minSelected')::numeric <> trunc((v_val ->> 'minSelected')::numeric)
               OR (v_val ->> 'minSelected')::numeric NOT BETWEEN 0 AND 50))
             OR (v_val ? 'maxSelected' AND (jsonb_typeof(v_val -> 'maxSelected') <> 'number'
               OR (v_val ->> 'maxSelected')::numeric <> trunc((v_val ->> 'maxSelected')::numeric)
               OR (v_val ->> 'maxSelected')::numeric NOT BETWEEN 1 AND 50))
             OR (v_val ? 'minSelected' AND v_val ? 'maxSelected'
               AND (v_val ->> 'minSelected')::numeric > (v_val ->> 'maxSelected')::numeric) THEN
            RETURN false;
          END IF;
        WHEN 'file' THEN
          IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_val) k WHERE k <> 'types')
             OR (v_val ? 'types' AND (jsonb_typeof(v_val -> 'types') <> 'array' OR jsonb_array_length(v_val -> 'types') = 0
               OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_val -> 'types') t
                 WHERE jsonb_typeof(t) <> 'string' OR t #>> '{}' NOT IN ('pdf', 'image'))
               OR (SELECT count(DISTINCT t #>> '{}') FROM jsonb_array_elements(v_val -> 'types') t)
                 <> jsonb_array_length(v_val -> 'types'))) THEN
            RETURN false;
          END IF;
        ELSE
          RETURN false;
      END CASE;
    END IF;
    -- One condition, on an earlier question (never itself or a later one, so logic cannot loop).
    v_cond := v_item -> 'condition';
    IF v_cond IS NOT NULL THEN
      IF jsonb_typeof(v_cond) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_cond) k WHERE k NOT IN ('question', 'op', 'value'))
         OR jsonb_typeof(v_cond -> 'question') IS DISTINCT FROM 'string' OR NOT v_cond ? 'value' THEN
        RETURN false;
      END IF;
      v_op := v_cond ->> 'op';
      v_value := v_cond -> 'value';
      IF v_cond ->> 'question' = '$participation' THEN
        IF v_op IS DISTINCT FROM 'equals' OR v_value NOT IN ('"individual"'::jsonb, '"team"'::jsonb) THEN RETURN false; END IF;
      ELSE
        v_ref := v_refs -> (v_cond ->> 'question');
        IF v_ref IS NULL THEN RETURN false; END IF;
        IF v_ref ->> 'type' = 'yes_no' THEN
          IF v_op IS DISTINCT FROM 'equals' OR jsonb_typeof(v_value) <> 'boolean' THEN RETURN false; END IF;
        ELSIF v_ref ->> 'type' = 'multiple_choice' THEN
          IF v_op IS DISTINCT FROM 'includes' OR jsonb_typeof(v_value) <> 'string'
             OR NOT (v_ref -> 'options') ? (v_value #>> '{}') THEN RETURN false; END IF;
        ELSE
          IF v_op IS NULL OR v_op NOT IN ('equals', 'not_equals') OR jsonb_typeof(v_value) <> 'string'
             OR NOT (v_ref -> 'options') ? (v_value #>> '{}') THEN RETURN false; END IF;
        END IF;
      END IF;
    END IF;
    IF v_type IN ('dropdown', 'single_choice', 'multiple_choice') THEN
      v_refs := v_refs || jsonb_build_object(v_id, jsonb_build_object('type', v_type, 'options', to_jsonb(v_options)));
    ELSIF v_type = 'yes_no' THEN
      v_refs := v_refs || jsonb_build_object(v_id, jsonb_build_object('type', 'yes_no'));
    END IF;
    v_ids := v_ids || v_id;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END $$;

-- What publishing still needs (structure already valid): each question, section and option a
-- label in at least one language, each description some text, each choice question an option,
-- and at most 100 questions.
CREATE FUNCTION private.form_structure_problems(p jsonb) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_item jsonb; v_out text[] := '{}'; v_questions integer := 0;
BEGIN
  FOR v_item IN SELECT value FROM jsonb_array_elements(p -> 'items') LOOP
    IF v_item ->> 'type' IN ('section', 'description', 'page_break') THEN
      IF v_item ->> 'type' = 'description' AND NOT private.form_text_present(v_item -> 'help') THEN
        v_out := v_out || ('text:' || (v_item ->> 'id'));
      END IF;
      CONTINUE;
    END IF;
    v_questions := v_questions + 1;
    IF NOT private.form_text_present(v_item -> 'label') THEN v_out := v_out || ('label:' || (v_item ->> 'id')); END IF;
    IF v_item ->> 'type' IN ('dropdown', 'single_choice', 'multiple_choice') THEN
      IF jsonb_array_length(v_item -> 'options') = 0 THEN v_out := v_out || ('options:' || (v_item ->> 'id')); END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_item -> 'options') o WHERE NOT private.form_text_present(o -> 'label')) THEN
        v_out := v_out || ('option_label:' || (v_item ->> 'id'));
      END IF;
    END IF;
  END LOOP;
  IF v_questions > 100 THEN v_out := v_out || 'too_many_questions'::text; END IF;
  RETURN v_out;
END $$;

-- Whether an item's condition holds, given the visible answers so far. An unanswered or hidden
-- question satisfies no condition.
CREATE FUNCTION private.form_condition_holds(p_cond jsonb, p_values jsonb, p_participation text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_answer jsonb;
BEGIN
  IF p_cond IS NULL THEN RETURN true; END IF;
  IF p_cond ->> 'question' = '$participation' THEN RETURN p_participation = p_cond ->> 'value'; END IF;
  v_answer := p_values -> (p_cond ->> 'question');
  IF v_answer IS NULL THEN RETURN false; END IF;
  RETURN CASE p_cond ->> 'op'
    WHEN 'equals' THEN v_answer = p_cond -> 'value'
    WHEN 'not_equals' THEN v_answer <> p_cond -> 'value'
    WHEN 'includes' THEN jsonb_typeof(v_answer) = 'array' AND v_answer @> jsonb_build_array(p_cond -> 'value')
    ELSE false END;
END $$;

-- Checks answers against a frozen structure: {"problems": [{question, code}], "answers": {...}}.
-- Only visible questions are kept (answers to hidden ones are dropped); empty answers count as
-- unanswered; required visible questions must be answered. Codes: unknown, required, invalid,
-- too_long, out_of_range, not_whole, unknown_option, too_few, too_many.
CREATE FUNCTION private.form_answers(p_structure jsonb, p_participation text, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_item jsonb; v_type text; v_id text; v_section boolean := true; v_values jsonb := '{}'::jsonb;
  v_problems jsonb := '[]'::jsonb; v_answer jsonb; v_val jsonb; v_text text; v_number numeric; v_code text;
  v_options jsonb; v_count integer; v_key text;
BEGIN
  IF p_answers IS NULL OR jsonb_typeof(p_answers) = 'null' THEN p_answers := '{}'::jsonb; END IF;
  IF jsonb_typeof(p_answers) <> 'object' THEN
    RETURN jsonb_build_object('problems', jsonb_build_array(jsonb_build_object('question', NULL, 'code', 'invalid')),
      'answers', '{}'::jsonb);
  END IF;
  FOR v_key IN SELECT k FROM jsonb_object_keys(p_answers) k WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_structure -> 'items') i
      WHERE i ->> 'id' = k AND i ->> 'type' NOT IN ('section', 'description', 'page_break')) LOOP
    v_problems := v_problems || jsonb_build_object('question', v_key, 'code', 'unknown');
  END LOOP;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_structure -> 'items') LOOP
    v_type := v_item ->> 'type';
    v_id := v_item ->> 'id';
    IF v_type = 'section' THEN
      v_section := private.form_condition_holds(v_item -> 'condition', v_values, p_participation);
      CONTINUE;
    END IF;
    IF v_type IN ('description', 'page_break') OR NOT v_section
       OR NOT private.form_condition_holds(v_item -> 'condition', v_values, p_participation) THEN
      CONTINUE;
    END IF;
    v_answer := p_answers -> v_id;
    IF v_answer IS NULL OR jsonb_typeof(v_answer) = 'null'
       OR (jsonb_typeof(v_answer) = 'string' AND btrim(v_answer #>> '{}') = '')
       OR (jsonb_typeof(v_answer) = 'array' AND jsonb_array_length(v_answer) = 0) THEN
      IF coalesce((v_item ->> 'required')::boolean, false) THEN
        v_problems := v_problems || jsonb_build_object('question', v_id, 'code', 'required');
      END IF;
      CONTINUE;
    END IF;
    v_val := coalesce(v_item -> 'validation', '{}'::jsonb);
    v_code := NULL;
    CASE v_type
      WHEN 'short_text', 'long_text' THEN
        IF jsonb_typeof(v_answer) <> 'string' THEN v_code := 'invalid';
        ELSE
          v_text := btrim(v_answer #>> '{}');
          IF char_length(v_text) > coalesce((v_val ->> 'maxLength')::integer,
               CASE v_type WHEN 'short_text' THEN 200 ELSE 2000 END) THEN v_code := 'too_long';
          ELSIF v_text ~ (CASE v_type WHEN 'short_text' THEN '[[:cntrl:]]' ELSE '[\x01-\x09\x0b-\x1f\x7f]' END) THEN
            v_code := 'invalid';
          END IF;
          v_answer := to_jsonb(v_text);
        END IF;
      WHEN 'email' THEN
        v_text := lower(btrim(coalesce(v_answer #>> '{}', '')));
        IF jsonb_typeof(v_answer) <> 'string' OR char_length(v_text) > 254
           OR v_text !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR v_text ~ '[[:cntrl:]]' THEN
          v_code := 'invalid';
        END IF;
        v_answer := to_jsonb(v_text);
      WHEN 'phone' THEN
        v_text := btrim(coalesce(v_answer #>> '{}', ''));
        IF jsonb_typeof(v_answer) <> 'string' OR v_text !~ '^\+[1-9][0-9]{6,14}$' THEN v_code := 'invalid'; END IF;
        v_answer := to_jsonb(v_text);
      WHEN 'number' THEN
        IF jsonb_typeof(v_answer) <> 'number' THEN v_code := 'invalid';
        ELSE
          v_number := (v_answer #>> '{}')::numeric;
          IF coalesce((v_val ->> 'integer')::boolean, false) AND v_number <> trunc(v_number) THEN v_code := 'not_whole';
          ELSIF (v_val ? 'min' AND v_number < (v_val ->> 'min')::numeric)
             OR (v_val ? 'max' AND v_number > (v_val ->> 'max')::numeric) OR abs(v_number) > 1e12 THEN
            v_code := 'out_of_range';
          END IF;
        END IF;
      WHEN 'date' THEN
        v_text := v_answer #>> '{}';
        IF jsonb_typeof(v_answer) <> 'string' OR v_text !~ '^\d{4}-\d{2}-\d{2}$' THEN v_code := 'invalid';
        ELSE
          BEGIN
            IF to_char(v_text::date, 'YYYY-MM-DD') <> v_text THEN v_code := 'invalid';
            ELSIF (v_val ? 'min' AND v_text::date < (v_val ->> 'min')::date)
               OR (v_val ? 'max' AND v_text::date > (v_val ->> 'max')::date) THEN v_code := 'out_of_range';
            END IF;
          EXCEPTION WHEN OTHERS THEN
            v_code := 'invalid';
          END;
        END IF;
      WHEN 'dropdown', 'single_choice' THEN
        IF jsonb_typeof(v_answer) <> 'string' THEN v_code := 'invalid';
        ELSIF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_item -> 'options') o WHERE o ->> 'id' = v_answer #>> '{}') THEN
          v_code := 'unknown_option';
        END IF;
      WHEN 'multiple_choice' THEN
        v_options := v_item -> 'options';
        IF jsonb_typeof(v_answer) <> 'array'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_answer) a WHERE jsonb_typeof(a) <> 'string') THEN
          v_code := 'invalid';
        ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_answer) a
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_options) o WHERE o ->> 'id' = a)) THEN
          v_code := 'unknown_option';
        ELSIF (SELECT count(DISTINCT a) FROM jsonb_array_elements_text(v_answer) a) <> jsonb_array_length(v_answer) THEN
          v_code := 'invalid';
        ELSE
          v_count := jsonb_array_length(v_answer);
          IF v_count < coalesce((v_val ->> 'minSelected')::integer, 0) THEN v_code := 'too_few';
          ELSIF v_count > coalesce((v_val ->> 'maxSelected')::integer, 50) THEN v_code := 'too_many';
          END IF;
        END IF;
      WHEN 'yes_no' THEN
        IF jsonb_typeof(v_answer) <> 'boolean' THEN v_code := 'invalid'; END IF;
      WHEN 'consent' THEN
        IF jsonb_typeof(v_answer) <> 'boolean' THEN v_code := 'invalid';
        ELSIF NOT (v_answer #>> '{}')::boolean AND coalesce((v_item ->> 'required')::boolean, false) THEN v_code := 'required';
        END IF;
      WHEN 'file' THEN
        IF jsonb_typeof(v_answer) <> 'string'
           OR (v_answer #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          v_code := 'invalid';
        END IF;
    END CASE;
    IF v_code IS NULL THEN
      v_values := v_values || jsonb_build_object(v_id, v_answer);
    ELSE
      v_problems := v_problems || jsonb_build_object('question', v_id, 'code', v_code);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('problems', v_problems, 'answers', v_values);
END $$;

-- A template's behaviour settings, each optional, with the same rules as a form's columns.
CREATE FUNCTION private.form_template_settings_valid(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN
      ('capacity', 'waitlist', 'acceptance', 'participation', 'teamMin', 'teamMax', 'teamMembers', 'audience',
       'phoneMode', 'allowEdit', 'allowWithdraw', 'confirmationEn', 'confirmationAr')) THEN
    RETURN false;
  END IF;
  RETURN (NOT p ? 'capacity' OR jsonb_typeof(p -> 'capacity') = 'null' OR (jsonb_typeof(p -> 'capacity') = 'number'
      AND (p ->> 'capacity')::numeric = trunc((p ->> 'capacity')::numeric) AND (p ->> 'capacity')::numeric BETWEEN 1 AND 100000))
    AND (NOT p ? 'waitlist' OR jsonb_typeof(p -> 'waitlist') = 'boolean')
    AND (NOT p ? 'acceptance' OR p ->> 'acceptance' IN ('automatic', 'manual'))
    AND (NOT p ? 'participation' OR p ->> 'participation' IN ('individual', 'team', 'either'))
    AND (NOT p ? 'teamMin' OR jsonb_typeof(p -> 'teamMin') = 'null' OR (jsonb_typeof(p -> 'teamMin') = 'number'
      AND (p ->> 'teamMin')::numeric = trunc((p ->> 'teamMin')::numeric) AND (p ->> 'teamMin')::numeric BETWEEN 2 AND 50))
    AND (NOT p ? 'teamMax' OR jsonb_typeof(p -> 'teamMax') = 'null' OR (jsonb_typeof(p -> 'teamMax') = 'number'
      AND (p ->> 'teamMax')::numeric = trunc((p ->> 'teamMax')::numeric) AND (p ->> 'teamMax')::numeric BETWEEN 2 AND 50))
    AND (NOT p ? 'teamMembers' OR p ->> 'teamMembers' IN ('anyone', 'members'))
    AND (NOT p ? 'audience' OR p ->> 'audience' IN ('anyone', 'members'))
    AND (NOT p ? 'phoneMode' OR p ->> 'phoneMode' IN ('hidden', 'optional', 'required'))
    AND (NOT p ? 'allowEdit' OR jsonb_typeof(p -> 'allowEdit') = 'boolean')
    AND (NOT p ? 'allowWithdraw' OR jsonb_typeof(p -> 'allowWithdraw') = 'boolean')
    AND (NOT p ? 'confirmationEn' OR (jsonb_typeof(p -> 'confirmationEn') = 'string' AND char_length(p ->> 'confirmationEn') <= 2000))
    AND (NOT p ? 'confirmationAr' OR (jsonb_typeof(p -> 'confirmationAr') = 'string' AND char_length(p ->> 'confirmationAr') <= 2000));
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END $$;

-- =============================================================================================
-- 3. Tables
-- =============================================================================================

-- A registration form. NULL committee is the Society. An event's form takes its capacity, phone
-- requirement and closing time (the event's start) from the event (phase 1), so those columns
-- stay empty for it; everything else is the form's own.
CREATE TABLE private.registration_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id uuid REFERENCES public.committees (id),
  event_id uuid UNIQUE REFERENCES public.events (id) ON DELETE CASCADE,
  project_id uuid REFERENCES private.projects (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed', 'archived')),
  title_en text NOT NULL DEFAULT '' CHECK (char_length(title_en) <= 200 AND title_en !~ '[[:cntrl:]]'),
  title_ar text NOT NULL DEFAULT '' CHECK (char_length(title_ar) <= 200 AND title_ar !~ '[[:cntrl:]]'),
  description_en text NOT NULL DEFAULT '' CHECK (char_length(description_en) <= 5000
    AND description_en !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  description_ar text NOT NULL DEFAULT '' CHECK (char_length(description_ar) <= 5000
    AND description_ar !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  opens_at timestamptz,
  closes_at timestamptz,
  capacity integer CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 100000),
  waitlist boolean NOT NULL DEFAULT true,
  acceptance text NOT NULL DEFAULT 'automatic' CHECK (acceptance IN ('automatic', 'manual')),
  participation text NOT NULL DEFAULT 'individual' CHECK (participation IN ('individual', 'team', 'either')),
  team_min smallint,
  team_max smallint,
  team_members text NOT NULL DEFAULT 'anyone' CHECK (team_members IN ('anyone', 'members')),
  audience text NOT NULL DEFAULT 'anyone' CHECK (audience IN ('anyone', 'members')),
  phone_mode text CHECK (phone_mode IN ('hidden', 'optional', 'required')),
  allow_edit boolean NOT NULL DEFAULT false,
  allow_withdraw boolean NOT NULL DEFAULT false,
  confirmation_en text NOT NULL DEFAULT '' CHECK (char_length(confirmation_en) <= 2000
    AND confirmation_en !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  confirmation_ar text NOT NULL DEFAULT '' CHECK (char_length(confirmation_ar) <= 2000
    AND confirmation_ar !~ '[\x01-\x09\x0b-\x1f\x7f]'),
  draft jsonb NOT NULL DEFAULT '{"items": []}'::jsonb CHECK (private.form_structure_valid(draft)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  published_version integer CHECK (published_version > 0),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz,
  CHECK (opens_at IS NULL OR closes_at IS NULL OR opens_at < closes_at),
  CHECK ((participation = 'individual' AND team_min IS NULL AND team_max IS NULL)
    OR (participation <> 'individual' AND team_min BETWEEN 2 AND 50 AND team_max BETWEEN team_min AND 50)),
  CHECK (event_id IS NULL OR project_id IS NULL),
  CHECK ((event_id IS NULL) = (phone_mode IS NOT NULL)),
  CHECK (event_id IS NULL OR capacity IS NULL),
  CHECK (event_id IS NULL OR status IN ('published', 'closed')),
  -- A form never published has no version, also once archived.
  CHECK (status IN ('draft', 'archived') OR published_version IS NOT NULL),
  CHECK (event_id IS NOT NULL OR status IN ('draft', 'archived') OR btrim(title_en) <> '' OR btrim(title_ar) <> '')
);
CREATE INDEX registration_forms_list_idx ON private.registration_forms (committee_id, status, created_at DESC);
CREATE INDEX registration_forms_project_idx ON private.registration_forms (project_id) WHERE project_id IS NOT NULL;
COMMENT ON TABLE private.registration_forms IS
  'Registration forms (ADR 0046): questions, settings and links; every event has exactly one.';

-- A published version: the structure registrations answered. Never updated.
CREATE TABLE private.registration_form_versions (
  form_id uuid NOT NULL REFERENCES private.registration_forms (id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  structure jsonb NOT NULL CHECK (private.form_structure_valid(structure)),
  published_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (form_id, version)
);
ALTER TABLE private.registration_forms ADD CONSTRAINT registration_forms_published_version_fkey
  FOREIGN KEY (id, published_version) REFERENCES private.registration_form_versions (form_id, version)
  DEFERRABLE INITIALLY DEFERRED;

-- The template library: a structure and behaviour settings, owned by the Society or a committee.
CREATE TABLE private.registration_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id uuid REFERENCES public.committees (id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]'),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500 AND description !~ '[[:cntrl:]]'),
  category text NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'workshop', 'competition', 'conference',
    'training', 'volunteering', 'recruitment', 'project', 'other')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  structure jsonb NOT NULL DEFAULT '{"items": []}'::jsonb CHECK (private.form_structure_valid(structure)),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (private.form_template_settings_valid(settings)),
  built_in boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz,
  CHECK (NOT built_in OR committee_id IS NULL)
);
CREATE INDEX registration_templates_list_idx ON private.registration_templates (status, committee_id, name);

-- Registrations now belong to a form and name the version they answered; event_id is set exactly
-- for an event's form (registration_form_default keeps it consistent).
ALTER TABLE public.registrations ADD COLUMN form_id uuid REFERENCES private.registration_forms (id);
ALTER TABLE public.registrations ADD COLUMN form_version integer;
ALTER TABLE public.registrations ADD COLUMN reviewed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;
ALTER TABLE public.registrations ADD COLUMN reviewed_at timestamptz;
ALTER TABLE public.registrations ALTER COLUMN event_id DROP NOT NULL;

-- One row per answered question; the value's JSON shape is fixed by the question's type.
CREATE TABLE private.registration_answers (
  registration_id uuid NOT NULL REFERENCES public.registrations (id) ON DELETE CASCADE,
  question_id text NOT NULL CHECK (question_id ~ '^q_[a-z0-9]{8,24}$'),
  value jsonb NOT NULL CHECK (jsonb_typeof(value) IN ('string', 'number', 'boolean', 'array')
    AND octet_length(value::text) <= 12000),
  PRIMARY KEY (registration_id, question_id)
);

-- A team entry: the registrant leads; the other members follow, linked to Society members by email.
CREATE TABLE private.registration_teams (
  registration_id uuid PRIMARY KEY REFERENCES public.registrations (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120 AND name !~ '[[:cntrl:]]')
);
CREATE TABLE private.registration_team_members (
  registration_id uuid NOT NULL REFERENCES private.registration_teams (registration_id) ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 49),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200 AND name !~ '[[:cntrl:]]'),
  email text NOT NULL CHECK (char_length(email) <= 254 AND email = lower(email) AND email !~ '[[:space:][:cntrl:]]'),
  member_id uuid REFERENCES public.members (id) ON DELETE SET NULL,
  PRIMARY KEY (registration_id, position),
  UNIQUE (registration_id, email)
);
CREATE INDEX registration_team_members_email_idx ON private.registration_team_members (email);
CREATE INDEX registration_team_members_member_idx ON private.registration_team_members (member_id) WHERE member_id IS NOT NULL;

-- A file answer: uploaded before submitting (status uploading, then ready), attached by the
-- registration. Deleting a row queues its object (registration_upload_removed).
CREATE TABLE private.registration_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id uuid NOT NULL REFERENCES private.registration_forms (id) ON DELETE CASCADE,
  question_id text NOT NULL CHECK (question_id ~ '^q_[a-z0-9]{8,24}$'),
  registration_id uuid REFERENCES public.registrations (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  storage_bucket text NOT NULL CHECK (storage_bucket ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$'),
  storage_key text NOT NULL UNIQUE CHECK (storage_key ~ '^form-uploads/[0-9a-f-]{36}\.(pdf|jpg|png)$'),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 4194304),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200 AND file_name !~ '[[:cntrl:]/\\]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (registration_id IS NULL OR status = 'ready')
);
CREATE INDEX registration_uploads_registration_idx ON private.registration_uploads (registration_id) WHERE registration_id IS NOT NULL;
CREATE INDEX registration_uploads_loose_idx ON private.registration_uploads (created_at) WHERE registration_id IS NULL;

-- Upload rate limit: one row per attempt, kept an hour.
CREATE TABLE private.form_upload_attempts (
  subject text NOT NULL CHECK (char_length(subject) <= 80),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX form_upload_attempts_idx ON private.form_upload_attempts (subject, created_at);

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.registration_forms', 'private.registration_form_versions',
      'private.registration_templates', 'private.registration_answers', 'private.registration_teams',
      'private.registration_team_members', 'private.registration_uploads', 'private.form_upload_attempts'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- The Storage deletion queue also takes form files.
ALTER TABLE private.membership_storage_deletions DROP CONSTRAINT membership_storage_deletion_key_shape;
ALTER TABLE private.membership_storage_deletions ADD CONSTRAINT membership_storage_deletion_key_shape CHECK (
  storage_key ~ '^membership-id-cards/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'
  OR storage_key ~ '^squ-verification/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$'
  OR storage_key ~ '^event-covers/[0-9a-f-]{36}\.(jpg|png|webp)$'
  OR storage_key ~ '^project-images/[0-9a-f-]{36}\.(jpg|png|webp)$'
  OR storage_key ~ '^member-photos/[0-9a-f-]{36}\.(jpg|webp)$'
  OR storage_key ~ '^form-uploads/[0-9a-f-]{36}\.(pdf|jpg|png)$');

-- =============================================================================================
-- 4. Existing events and registrations
-- =============================================================================================

-- Each event's form: published, version 1, no questions beyond the standard name, email and phone.
INSERT INTO private.registration_forms (id, committee_id, event_id, status, published_version, created_at)
  SELECT gen_random_uuid(), e.committee_id, e.id, 'published', 1, e.created_at FROM public.events e;
INSERT INTO private.registration_form_versions (form_id, version, structure, published_at)
  SELECT f.id, 1, '{"items": []}'::jsonb, f.created_at FROM private.registration_forms f;
UPDATE public.registrations r SET form_id = f.id, form_version = 1
  FROM private.registration_forms f WHERE f.event_id = r.event_id;
ALTER TABLE public.registrations ALTER COLUMN form_id SET NOT NULL;
ALTER TABLE public.registrations ALTER COLUMN form_version SET NOT NULL;
ALTER TABLE public.registrations ADD CONSTRAINT registrations_form_version_fkey
  FOREIGN KEY (form_id, form_version) REFERENCES private.registration_form_versions (form_id, version);
-- One active registration per person and form (pending ones included).
CREATE UNIQUE INDEX registrations_active_form_email_idx ON public.registrations (form_id, attendee_email)
  WHERE status IN ('pending', 'confirmed', 'waitlisted');
CREATE UNIQUE INDEX registrations_active_form_member_idx ON public.registrations (form_id, member_id)
  WHERE member_id IS NOT NULL AND status IN ('pending', 'confirmed', 'waitlisted');
CREATE INDEX registrations_form_order_idx ON public.registrations (form_id, status, registered_at, id);

-- A new event receives its form.
CREATE FUNCTION private.event_create_form() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid := gen_random_uuid();
BEGIN
  INSERT INTO private.registration_forms (id, committee_id, event_id, status, published_version)
  VALUES (v_form, NEW.committee_id, NEW.id, 'published', 1);
  INSERT INTO private.registration_form_versions (form_id, version, structure) VALUES (v_form, 1, '{"items": []}'::jsonb);
  RETURN NULL;
END $$;
CREATE TRIGGER events_registration_form AFTER INSERT ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.event_create_form();

-- The form follows its event's committee.
CREATE FUNCTION private.event_sync_form_committee() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE private.registration_forms SET committee_id = NEW.committee_id WHERE event_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER events_registration_form_committee AFTER UPDATE OF committee_id ON public.events
  FOR EACH ROW WHEN (OLD.committee_id IS DISTINCT FROM NEW.committee_id)
  EXECUTE FUNCTION private.event_sync_form_committee();

-- Registrations made by the event paths (guest, member, walk-in) join the event's form and its
-- published version; a registration always agrees with its form's event.
CREATE FUNCTION private.registration_form_default() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event uuid; v_version integer;
BEGIN
  IF NEW.form_id IS NULL THEN
    SELECT id, published_version INTO NEW.form_id, v_version FROM private.registration_forms WHERE event_id = NEW.event_id;
    IF NEW.form_id IS NULL THEN RAISE EXCEPTION 'registration % has no form', NEW.id USING ERRCODE = '23502'; END IF;
    NEW.form_version := coalesce(NEW.form_version, v_version);
  END IF;
  SELECT event_id, published_version INTO v_event, v_version FROM private.registration_forms WHERE id = NEW.form_id;
  NEW.form_version := coalesce(NEW.form_version, v_version);
  IF NEW.event_id IS DISTINCT FROM v_event THEN
    RAISE EXCEPTION 'registration % does not match its form''s event', NEW.id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER registrations_form_default BEFORE INSERT OR UPDATE OF form_id, event_id ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION private.registration_form_default();

-- A removed file's object is queued for deletion (abandoned before use, or with its registration).
CREATE FUNCTION private.registration_upload_removed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO private.membership_storage_deletions (storage_bucket, storage_key, reason)
  VALUES (OLD.storage_bucket, OLD.storage_key,
    CASE WHEN OLD.registration_id IS NULL THEN 'upload_abandoned' ELSE 'record_deleted' END)
  ON CONFLICT (storage_bucket, storage_key) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER registration_uploads_removed AFTER DELETE ON private.registration_uploads
  FOR EACH ROW EXECUTE FUNCTION private.registration_upload_removed();

-- =============================================================================================
-- 5. Starter templates (the Society's, published)
-- =============================================================================================

INSERT INTO private.registration_templates (id, committee_id, name, description, category, status, structure, settings, built_in)
VALUES
('0f000000-0000-4000-8000-000000000301', NULL, 'Simple Registration',
  'Name, email and phone only. For talks, visits and open sessions.', 'general', 'published',
  '{"items": []}'::jsonb,
  '{"acceptance": "automatic", "participation": "individual", "waitlist": true, "audience": "anyone", "phoneMode": "optional"}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000302', NULL, 'Workshop',
  'Experience level and learning goals; automatic acceptance with a capacity and a waitlist.', 'workshop', 'published',
  '{"items": [
    {"id": "q_wslevel001", "type": "single_choice", "required": true,
     "label": {"en": "Your experience with the topic", "ar": "خبرتك في الموضوع"},
     "options": [{"id": "o_wsbeg", "label": {"en": "Beginner", "ar": "مبتدئ"}},
                 {"id": "o_wsint", "label": {"en": "Intermediate", "ar": "متوسط"}},
                 {"id": "o_wsadv", "label": {"en": "Advanced", "ar": "متقدم"}}]},
    {"id": "q_wslearn001", "type": "long_text", "required": false, "validation": {"maxLength": 1000},
     "label": {"en": "What do you hope to learn?", "ar": "ماذا تأمل أن تتعلم؟"}},
    {"id": "q_wsneeds001", "type": "short_text", "required": false,
     "label": {"en": "Accessibility or dietary needs", "ar": "احتياجات الوصول أو الطعام"},
     "help": {"en": "Leave empty if none.", "ar": "اتركه فارغًا إن لم يكن هناك شيء."}}
  ]}'::jsonb,
  '{"capacity": 30, "waitlist": true, "acceptance": "automatic", "participation": "individual", "audience": "anyone", "phoneMode": "optional"}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000303', NULL, 'Competition (individual)',
  'Applicants enter on their own; the organizers review every entry.', 'competition', 'published',
  '{"items": [
    {"id": "q_cisect0001", "type": "section", "label": {"en": "About you", "ar": "عنك"}},
    {"id": "q_ciinst0001", "type": "short_text", "required": true,
     "label": {"en": "University or institution", "ar": "الجامعة أو المؤسسة"}},
    {"id": "q_cimajor001", "type": "short_text", "required": true, "label": {"en": "Major", "ar": "التخصص"}},
    {"id": "q_ciyear0001", "type": "dropdown", "required": true, "label": {"en": "Year of study", "ar": "السنة الدراسية"},
     "options": [{"id": "o_year1", "label": {"en": "First year", "ar": "السنة الأولى"}},
                 {"id": "o_year2", "label": {"en": "Second year", "ar": "السنة الثانية"}},
                 {"id": "o_year3", "label": {"en": "Third year", "ar": "السنة الثالثة"}},
                 {"id": "o_year4", "label": {"en": "Fourth year", "ar": "السنة الرابعة"}},
                 {"id": "o_year5", "label": {"en": "Fifth year", "ar": "السنة الخامسة"}},
                 {"id": "o_yeargrad", "label": {"en": "Graduate", "ar": "خريج"}}]},
    {"id": "q_ciprev0001", "type": "long_text", "required": false,
     "label": {"en": "Previous competitions or relevant experience", "ar": "المسابقات السابقة أو الخبرة ذات الصلة"}},
    {"id": "q_cirules001", "type": "consent", "required": true,
     "label": {"en": "I have read and agree to the competition rules", "ar": "قرأت قواعد المسابقة وأوافق عليها"}}
  ]}'::jsonb,
  '{"acceptance": "manual", "participation": "individual", "waitlist": false, "audience": "anyone", "phoneMode": "required"}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000304', NULL, 'Competition (team)',
  'One entry per team, with its members; the organizers review every entry.', 'competition', 'published',
  '{"items": [
    {"id": "q_ctsect0001", "type": "section", "label": {"en": "Your entry", "ar": "مشاركتكم"}},
    {"id": "q_ctidea0001", "type": "short_text", "required": true,
     "label": {"en": "Project or idea title", "ar": "عنوان المشروع أو الفكرة"}},
    {"id": "q_ctdesc0001", "type": "long_text", "required": true, "validation": {"maxLength": 2000},
     "label": {"en": "Describe your idea", "ar": "صف فكرتكم"}},
    {"id": "q_ctsuper001", "type": "short_text", "required": false,
     "label": {"en": "Supervisor, if any", "ar": "المشرف، إن وجد"}},
    {"id": "q_ctrules001", "type": "consent", "required": true,
     "label": {"en": "Our team agrees to the competition rules", "ar": "يوافق فريقنا على قواعد المسابقة"}}
  ]}'::jsonb,
  '{"acceptance": "manual", "participation": "team", "teamMin": 2, "teamMax": 5, "teamMembers": "anyone", "waitlist": false, "audience": "anyone", "phoneMode": "required"}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000305', NULL, 'Conference',
  'Role, organization and sessions of interest; automatic acceptance.', 'conference', 'published',
  '{"items": [
    {"id": "q_cfrole0001", "type": "single_choice", "required": true,
     "label": {"en": "You are attending as", "ar": "تحضر بصفتك"},
     "options": [{"id": "o_cfstudent", "label": {"en": "Student", "ar": "طالب"}},
                 {"id": "o_cfacademic", "label": {"en": "Academic", "ar": "أكاديمي"}},
                 {"id": "o_cfpro", "label": {"en": "Professional", "ar": "مهني"}},
                 {"id": "o_cfother", "label": {"en": "Other", "ar": "أخرى"}}]},
    {"id": "q_cforg00001", "type": "short_text", "required": false,
     "label": {"en": "Organization or university", "ar": "المؤسسة أو الجامعة"}},
    {"id": "q_cfsess0001", "type": "multiple_choice", "required": false,
     "label": {"en": "Sessions you plan to attend", "ar": "الجلسات التي تنوي حضورها"},
     "options": [{"id": "o_cfkeynote", "label": {"en": "Keynote", "ar": "الكلمة الرئيسية"}},
                 {"id": "o_cfpanel", "label": {"en": "Panel discussion", "ar": "حلقة النقاش"}},
                 {"id": "o_cfworkshop", "label": {"en": "Workshops", "ar": "ورش العمل"}},
                 {"id": "o_cfnetwork", "label": {"en": "Networking", "ar": "التواصل"}}]}
  ]}'::jsonb,
  '{"capacity": 200, "waitlist": true, "acceptance": "automatic", "participation": "individual", "audience": "anyone", "phoneMode": "optional"}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000306', NULL, 'Training Program',
  'Level, availability and motivation; the organizers choose the participants.', 'training', 'published',
  '{"items": [
    {"id": "q_trlevel001", "type": "single_choice", "required": true,
     "label": {"en": "Your current level", "ar": "مستواك الحالي"},
     "options": [{"id": "o_trbeg", "label": {"en": "Beginner", "ar": "مبتدئ"}},
                 {"id": "o_trint", "label": {"en": "Intermediate", "ar": "متوسط"}},
                 {"id": "o_tradv", "label": {"en": "Advanced", "ar": "متقدم"}}]},
    {"id": "q_trall00001", "type": "yes_no", "required": true,
     "label": {"en": "Can you attend every session?", "ar": "هل يمكنك حضور جميع الجلسات؟"}},
    {"id": "q_trmiss0001", "type": "long_text", "required": false,
     "condition": {"question": "q_trall00001", "op": "equals", "value": false},
     "label": {"en": "Which sessions might you miss?", "ar": "ما الجلسات التي قد تفوتك؟"}},
    {"id": "q_trwhy00001", "type": "long_text", "required": true, "validation": {"maxLength": 1500},
     "label": {"en": "Why do you want to join?", "ar": "لماذا تريد الانضمام؟"}}
  ]}'::jsonb,
  '{"capacity": 25, "waitlist": true, "acceptance": "manual", "participation": "individual", "audience": "anyone", "phoneMode": "required", "allowWithdraw": true}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000307', NULL, 'Volunteering',
  'Areas and availability; everyone who offers help is accepted.', 'volunteering', 'published',
  '{"items": [
    {"id": "q_vlarea0001", "type": "multiple_choice", "required": true, "validation": {"minSelected": 1},
     "label": {"en": "Where would you like to help?", "ar": "أين تود المساعدة؟"},
     "options": [{"id": "o_vllogistics", "label": {"en": "Logistics", "ar": "التنظيم اللوجستي"}},
                 {"id": "o_vlmedia", "label": {"en": "Media", "ar": "الإعلام"}},
                 {"id": "o_vldesk", "label": {"en": "Registration desk", "ar": "مكتب التسجيل"}},
                 {"id": "o_vltech", "label": {"en": "Technical support", "ar": "الدعم الفني"}}]},
    {"id": "q_vlavail001", "type": "multiple_choice", "required": true,
     "label": {"en": "When are you available?", "ar": "متى تكون متاحًا؟"},
     "options": [{"id": "o_vlweekdays", "label": {"en": "Weekdays", "ar": "أيام الأسبوع"}},
                 {"id": "o_vlweekends", "label": {"en": "Weekends", "ar": "عطلة نهاية الأسبوع"}},
                 {"id": "o_vlevenings", "label": {"en": "Evenings", "ar": "المساء"}}]},
    {"id": "q_vlexp00001", "type": "long_text", "required": false,
     "label": {"en": "Previous volunteering experience", "ar": "خبرة تطوعية سابقة"}}
  ]}'::jsonb,
  '{"waitlist": false, "acceptance": "automatic", "participation": "individual", "audience": "anyone", "phoneMode": "optional", "allowEdit": true, "allowWithdraw": true}'::jsonb,
  true),
('0f000000-0000-4000-8000-000000000308', NULL, 'Blank Form',
  'Start from nothing.', 'other', 'published', '{"items": []}'::jsonb, '{}'::jsonb, true);

-- =============================================================================================
-- 6a. Shared helpers
-- =============================================================================================

-- A permission for the Society's records (Society-wide grants only) or a committee's.
CREATE FUNCTION private.form_can(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_actor IS NOT NULL AND CASE WHEN p_committee IS NULL THEN private.has_permission(p_actor, p_permission)
    ELSE private.can_in_committee(p_actor, p_permission, p_committee) END;
$$;

-- The same, serialized with changes to the actor's permission sources.
CREATE FUNCTION private.form_lock(p_actor uuid, p_permission text, p_committee uuid) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
  IF p_actor IS NULL THEN RETURN false; END IF;
  PERFORM private.lock_access_sources(p_actor, false);
  RETURN private.form_can(p_actor, p_permission, p_committee);
END $$;

-- What a form links to: an event, a project, or nothing.
CREATE FUNCTION private.form_context(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN f.event_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'event', 'eventId', e.id,
        'title', jsonb_build_object('en', e.title, 'ar', e.title), 'date', e.event_date, 'location', e.location,
        'eventStatus', e.status, 'archived', e.archived_at IS NOT NULL)
      FROM public.events e WHERE e.id = f.event_id)
    WHEN f.project_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'project', 'projectId', p.id,
        'title', coalesce(p.published_content -> 'title', p.content -> 'title', '{}'::jsonb))
      FROM private.projects p WHERE p.id = f.project_id)
    ELSE jsonb_build_object('kind', 'standalone') END;
$$;

-- The title people see: the form's own, or for an event's form the event's.
CREATE FUNCTION private.form_title(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN btrim(f.title_en) <> '' OR btrim(f.title_ar) <> '' OR f.event_id IS NULL
    THEN jsonb_build_object('en', f.title_en, 'ar', f.title_ar)
    ELSE (SELECT jsonb_build_object('en', e.title, 'ar', e.title) FROM public.events e WHERE e.id = f.event_id) END;
$$;

-- What applies now: capacity, phone and closing time (an event's form takes them from its event),
-- whether registration is open and why not, and the counts that decide seats.
CREATE FUNCTION private.form_state(f private.registration_forms) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE e public.events%ROWTYPE; v_capacity integer; v_phone text; v_closes timestamptz; v_reason text;
  v_confirmed integer; v_waitlisted integer; v_pending integer; v_full boolean;
BEGIN
  IF f.event_id IS NOT NULL THEN SELECT * INTO e FROM public.events WHERE id = f.event_id; END IF;
  v_capacity := CASE WHEN f.event_id IS NULL THEN f.capacity ELSE e.capacity END;
  v_phone := CASE WHEN f.event_id IS NULL THEN f.phone_mode WHEN e.phone_required THEN 'required' ELSE 'optional' END;
  v_closes := CASE WHEN f.event_id IS NULL THEN f.closes_at ELSE least(coalesce(f.closes_at, e.event_date), e.event_date) END;
  SELECT count(*) FILTER (WHERE status = 'confirmed'), count(*) FILTER (WHERE status = 'waitlisted'),
      count(*) FILTER (WHERE status = 'pending')
    INTO v_confirmed, v_waitlisted, v_pending FROM public.registrations WHERE form_id = f.id;
  -- Nobody overtakes the waitlist; an organizer may hold an event full.
  v_full := (f.event_id IS NOT NULL AND e.status = 'full')
    OR (v_capacity IS NOT NULL AND v_confirmed >= v_capacity) OR v_waitlisted > 0;
  v_reason := CASE
    WHEN f.status <> 'published' THEN f.status
    WHEN f.event_id IS NOT NULL AND (e.archived_at IS NOT NULL OR e.status NOT IN ('published', 'full')) THEN 'event_unavailable'
    WHEN f.opens_at IS NOT NULL AND clock_timestamp() < f.opens_at THEN 'not_open'
    WHEN v_closes IS NOT NULL AND clock_timestamp() >= v_closes THEN 'ended'
    END;
  RETURN jsonb_build_object('capacity', v_capacity, 'phoneMode', v_phone, 'opensAt', f.opens_at, 'closesAt', v_closes,
    'open', v_reason IS NULL, 'reason', v_reason, 'full', v_full, 'waitlistAvailable', f.waitlist AND v_full,
    'confirmed', v_confirmed, 'waitlisted', v_waitlisted, 'pending', v_pending);
END $$;

-- The behaviour settings, as a template stores them.
CREATE FUNCTION private.form_settings_json(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('capacity', CASE WHEN f.event_id IS NULL THEN f.capacity END, 'waitlist', f.waitlist,
    'acceptance', f.acceptance, 'participation', f.participation, 'teamMin', f.team_min, 'teamMax', f.team_max,
    'teamMembers', f.team_members, 'audience', f.audience,
    'phoneMode', coalesce(f.phone_mode, private.form_state(f) ->> 'phoneMode'), 'allowEdit', f.allow_edit,
    'allowWithdraw', f.allow_withdraw, 'confirmationEn', f.confirmation_en, 'confirmationAr', f.confirmation_ar);
$$;

-- A form for the dashboard.
CREATE FUNCTION private.form_json(f private.registration_forms, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', f.id, 'committeeId', f.committee_id,
    'committee', (SELECT name FROM public.committees WHERE id = f.committee_id), 'status', f.status,
    'context', private.form_context(f), 'title', private.form_title(f),
    'titleEn', f.title_en, 'titleAr', f.title_ar, 'descriptionEn', f.description_en, 'descriptionAr', f.description_ar,
    'opensAt', f.opens_at, 'closesAt', f.closes_at, 'capacity', f.capacity, 'waitlist', f.waitlist,
    'acceptance', f.acceptance, 'participation', f.participation, 'teamMin', f.team_min, 'teamMax', f.team_max,
    'teamMembers', f.team_members, 'audience', f.audience, 'phoneMode', f.phone_mode, 'allowEdit', f.allow_edit,
    'allowWithdraw', f.allow_withdraw, 'confirmationEn', f.confirmation_en, 'confirmationAr', f.confirmation_ar,
    'draft', f.draft, 'revision', f.revision, 'publishedVersion', f.published_version,
    'published', (SELECT v.structure FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version),
    'state', private.form_state(f), 'createdAt', f.created_at, 'updatedAt', f.updated_at,
    'hasRegistrations', EXISTS (SELECT 1 FROM public.registrations r WHERE r.form_id = f.id),
    'abilities', jsonb_build_object('edit', private.form_can(p_actor, 'forms.edit', f.committee_id),
      'publish', private.form_can(p_actor, 'forms.publish', f.committee_id),
      'responses', private.form_can(p_actor, 'forms.responses', f.committee_id),
      'export', private.form_can(p_actor, 'forms.export', f.committee_id),
      'review', private.form_can(p_actor, 'forms.review', f.committee_id),
      'templates', private.has_any_permission(p_actor, 'forms.templates'),
      'create', private.form_can(p_actor, 'forms.create', f.committee_id)));
$$;

-- A form in a list.
CREATE FUNCTION private.form_summary_json(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', f.id, 'status', f.status, 'title', private.form_title(f),
    'context', private.form_context(f), 'committeeId', f.committee_id,
    'committee', (SELECT name FROM public.committees WHERE id = f.committee_id), 'acceptance', f.acceptance,
    'participation', f.participation, 'publishedVersion', f.published_version,
    'changed', f.draft IS DISTINCT FROM (SELECT v.structure FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version),
    'state', private.form_state(f), 'createdAt', f.created_at, 'updatedAt', f.updated_at);
$$;

-- A template for the dashboard.
CREATE FUNCTION private.form_template_json(t private.registration_templates, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', t.id, 'committeeId', t.committee_id,
    'committee', (SELECT name FROM public.committees WHERE id = t.committee_id), 'name', t.name,
    'description', t.description, 'category', t.category, 'status', t.status, 'structure', t.structure,
    'settings', t.settings, 'builtIn', t.built_in, 'revision', t.revision, 'createdAt', t.created_at,
    'updatedAt', t.updated_at,
    'abilities', jsonb_build_object('edit', NOT t.built_in AND private.form_can(p_actor, 'forms.templates', t.committee_id),
      'status', private.form_can(p_actor, 'forms.templates', t.committee_id)));
$$;

-- Who may see a template: published ones of the Society or the committees the actor sees forms of;
-- drafts and archived ones only to their template managers.
CREATE FUNCTION private.form_template_visible(t private.registration_templates, p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN t.status = 'published' THEN t.committee_id IS NULL
      OR private.form_can(p_actor, 'forms.view', t.committee_id) OR private.form_can(p_actor, 'forms.create', t.committee_id)
    ELSE private.form_can(p_actor, 'forms.templates', t.committee_id) END;
$$;

-- =============================================================================================
-- 6b. Forms: list, read, create, save, publish, status, duplicate, delete
-- =============================================================================================

-- {search, status (active, all, draft, published, closed, archived), link (event, project,
-- standalone), committee, offset, limit (1-60)}
CREATE FUNCTION private.forms_list(p_actor uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_scope uuid[]; v_society boolean; v_search text; v_status text; v_link text; v_committee uuid;
  v_offset integer; v_limit integer; v_total integer; v_rows jsonb;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'forms.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_filter) k
       WHERE k NOT IN ('search', 'status', 'link', 'committee', 'offset', 'limit')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_search := nullif(btrim(coalesce(p_filter ->> 'search', '')), '');
  v_status := coalesce(nullif(p_filter ->> 'status', ''), 'active');
  v_link := nullif(p_filter ->> 'link', '');
  v_offset := coalesce((p_filter ->> 'offset')::integer, 0);
  v_limit := coalesce((p_filter ->> 'limit')::integer, 30);
  IF char_length(coalesce(v_search, '')) > 100
     OR v_status NOT IN ('active', 'all', 'draft', 'published', 'closed', 'archived')
     OR (v_link IS NOT NULL AND v_link NOT IN ('event', 'project', 'standalone'))
     OR v_offset NOT BETWEEN 0 AND 100000 OR v_limit NOT BETWEEN 1 AND 60 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  IF nullif(p_filter ->> 'committee', '') IS NOT NULL THEN v_committee := (p_filter ->> 'committee')::uuid; END IF;
  v_scope := private.permission_committees(p_actor, 'forms.view');
  v_society := private.has_permission(p_actor, 'forms.view');
  WITH matched AS (
    SELECT f.* FROM private.registration_forms f
    LEFT JOIN public.events e ON e.id = f.event_id
    WHERE ((f.committee_id IS NULL AND v_society) OR f.committee_id = ANY (v_scope))
      AND (v_committee IS NULL OR f.committee_id = v_committee)
      AND CASE v_status WHEN 'active' THEN f.status <> 'archived' AND (e.id IS NULL OR e.archived_at IS NULL)
        WHEN 'all' THEN true ELSE f.status = v_status END
      AND (v_link IS NULL OR (v_link = 'event' AND f.event_id IS NOT NULL) OR (v_link = 'project' AND f.project_id IS NOT NULL)
        OR (v_link = 'standalone' AND f.event_id IS NULL AND f.project_id IS NULL))
      AND (v_search IS NULL OR f.title_en ILIKE '%' || v_search || '%' OR f.title_ar ILIKE '%' || v_search || '%'
        OR e.title ILIKE '%' || v_search || '%'))
  SELECT (SELECT count(*) FROM matched),
    coalesce((SELECT jsonb_agg(private.form_summary_json(p) ORDER BY coalesce(p.updated_at, p.created_at) DESC, p.id)
      FROM (SELECT * FROM matched ORDER BY coalesce(updated_at, created_at) DESC, id OFFSET v_offset LIMIT v_limit) p),
      '[]'::jsonb)
    INTO v_total, v_rows;
  RETURN jsonb_build_object('code', 'SUCCESS', 'total', v_total, 'forms', v_rows);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

CREATE FUNCTION private.form_get(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_json(f, p_actor));
END $$;

-- An event's form, for someone who sees forms of the event's committee.
CREATE FUNCTION private.form_for_event(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE event_id = p_event;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', f.id, 'custom', f.acceptance <> 'automatic'
    OR f.participation <> 'individual' OR f.audience <> 'anyone' OR f.status <> 'published'
    OR jsonb_array_length(f.draft -> 'items') > 0);
END $$;

-- Copies a template's behaviour settings onto a form.
CREATE FUNCTION private.form_apply_settings(p_form uuid, s jsonb) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE private.registration_forms SET
    capacity = CASE WHEN event_id IS NULL AND s ? 'capacity' THEN (s ->> 'capacity')::integer ELSE capacity END,
    waitlist = coalesce((s ->> 'waitlist')::boolean, waitlist),
    acceptance = coalesce(s ->> 'acceptance', acceptance),
    participation = coalesce(s ->> 'participation', participation),
    team_min = CASE WHEN coalesce(s ->> 'participation', participation) = 'individual' THEN NULL
      ELSE coalesce((s ->> 'teamMin')::smallint, team_min, 2) END,
    team_max = CASE WHEN coalesce(s ->> 'participation', participation) = 'individual' THEN NULL
      ELSE coalesce((s ->> 'teamMax')::smallint, team_max, 5) END,
    team_members = coalesce(s ->> 'teamMembers', team_members),
    audience = coalesce(s ->> 'audience', audience),
    phone_mode = CASE WHEN event_id IS NULL THEN coalesce(s ->> 'phoneMode', phone_mode) END,
    allow_edit = coalesce((s ->> 'allowEdit')::boolean, allow_edit),
    allow_withdraw = coalesce((s ->> 'allowWithdraw')::boolean, allow_withdraw),
    confirmation_en = coalesce(s ->> 'confirmationEn', confirmation_en),
    confirmation_ar = coalesce(s ->> 'confirmationAr', confirmation_ar)
  WHERE id = p_form;
END $$;

-- {committeeId (NULL: the Society), titleEn, titleAr, projectId, templateId}: a standalone or
-- project form, as a draft. An event's form exists with the event and is opened from it.
CREATE FUNCTION private.form_create(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_committee uuid; v_project uuid; v_template private.registration_templates%ROWTYPE; v_id uuid := gen_random_uuid();
  v_title_en text; v_title_ar text;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('committeeId', 'titleEn', 'titleAr', 'projectId', 'templateId')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_committee := nullif(p_spec ->> 'committeeId', '')::uuid;
  v_project := nullif(p_spec ->> 'projectId', '')::uuid;
  v_title_en := btrim(coalesce(p_spec ->> 'titleEn', ''));
  v_title_ar := btrim(coalesce(p_spec ->> 'titleAr', ''));
  IF v_title_en = '' AND v_title_ar = '' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'title');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.create', v_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF v_project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM private.projects WHERE id = v_project) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'projectId');
  END IF;
  IF nullif(p_spec ->> 'templateId', '') IS NOT NULL THEN
    SELECT * INTO v_template FROM private.registration_templates WHERE id = (p_spec ->> 'templateId')::uuid;
    IF NOT FOUND OR v_template.status = 'archived' OR NOT private.form_template_visible(v_template, p_actor) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'templateId');
    END IF;
  END IF;
  INSERT INTO private.registration_forms (id, committee_id, project_id, title_en, title_ar, phone_mode, draft, created_by)
  VALUES (v_id, v_committee, v_project, v_title_en, v_title_ar, 'optional',
    coalesce(v_template.structure, '{"items": []}'::jsonb), p_actor);
  IF v_template.id IS NOT NULL THEN PERFORM private.form_apply_settings(v_id, v_template.settings); END IF;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_committee, 'authenticated', p_actor, 'form.created', jsonb_build_object('formId', v_id,
    'templateId', v_template.id, 'projectId', v_project));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
EXCEPTION
  WHEN invalid_text_representation THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  WHEN check_violation THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- Saves the working copy and the settings; the questions people answer change only when
-- published. A missing key keeps its value; null clears an optional one.
CREATE FUNCTION private.form_save(p_actor uuid, p_form uuid, p_revision integer, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_participation text;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('titleEn', 'titleAr', 'descriptionEn', 'descriptionAr', 'opensAt', 'closesAt', 'capacity',
         'waitlist', 'acceptance', 'participation', 'teamMin', 'teamMax', 'teamMembers', 'audience', 'phoneMode',
         'allowEdit', 'allowWithdraw', 'confirmationEn', 'confirmationAr', 'draft', 'projectId')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.edit', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF f.revision <> p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', f.revision); END IF;
  IF f.status = 'archived' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  -- An event's form takes its capacity and phone requirement from the event, and stays its event's.
  IF f.event_id IS NOT NULL AND ((p_spec ? 'capacity' AND jsonb_typeof(p_spec -> 'capacity') <> 'null')
       OR (p_spec ? 'phoneMode' AND jsonb_typeof(p_spec -> 'phoneMode') <> 'null')
       OR (p_spec ? 'projectId' AND jsonb_typeof(p_spec -> 'projectId') <> 'null')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'event');
  END IF;
  IF p_spec ? 'draft' AND NOT private.form_structure_valid(p_spec -> 'draft') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'draft');
  END IF;
  IF nullif(p_spec ->> 'projectId', '') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM private.projects WHERE id = (p_spec ->> 'projectId')::uuid) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'projectId');
  END IF;
  v_participation := coalesce(p_spec ->> 'participation', f.participation);
  UPDATE private.registration_forms SET
    title_en = CASE WHEN p_spec ? 'titleEn' THEN btrim(coalesce(p_spec ->> 'titleEn', '')) ELSE title_en END,
    title_ar = CASE WHEN p_spec ? 'titleAr' THEN btrim(coalesce(p_spec ->> 'titleAr', '')) ELSE title_ar END,
    description_en = CASE WHEN p_spec ? 'descriptionEn' THEN btrim(coalesce(p_spec ->> 'descriptionEn', '')) ELSE description_en END,
    description_ar = CASE WHEN p_spec ? 'descriptionAr' THEN btrim(coalesce(p_spec ->> 'descriptionAr', '')) ELSE description_ar END,
    opens_at = CASE WHEN p_spec ? 'opensAt' THEN (p_spec ->> 'opensAt')::timestamptz ELSE opens_at END,
    closes_at = CASE WHEN p_spec ? 'closesAt' THEN (p_spec ->> 'closesAt')::timestamptz ELSE closes_at END,
    capacity = CASE WHEN f.event_id IS NULL AND p_spec ? 'capacity' THEN (p_spec ->> 'capacity')::integer ELSE capacity END,
    waitlist = coalesce((p_spec ->> 'waitlist')::boolean, waitlist),
    acceptance = coalesce(p_spec ->> 'acceptance', acceptance),
    participation = v_participation,
    team_min = CASE WHEN v_participation = 'individual' THEN NULL
      WHEN p_spec ? 'teamMin' THEN (p_spec ->> 'teamMin')::smallint ELSE coalesce(team_min, 2) END,
    team_max = CASE WHEN v_participation = 'individual' THEN NULL
      WHEN p_spec ? 'teamMax' THEN (p_spec ->> 'teamMax')::smallint ELSE coalesce(team_max, 5) END,
    team_members = coalesce(p_spec ->> 'teamMembers', team_members),
    audience = coalesce(p_spec ->> 'audience', audience),
    phone_mode = CASE WHEN f.event_id IS NULL THEN coalesce(p_spec ->> 'phoneMode', phone_mode) END,
    allow_edit = coalesce((p_spec ->> 'allowEdit')::boolean, allow_edit),
    allow_withdraw = coalesce((p_spec ->> 'allowWithdraw')::boolean, allow_withdraw),
    confirmation_en = CASE WHEN p_spec ? 'confirmationEn' THEN btrim(coalesce(p_spec ->> 'confirmationEn', '')) ELSE confirmation_en END,
    confirmation_ar = CASE WHEN p_spec ? 'confirmationAr' THEN btrim(coalesce(p_spec ->> 'confirmationAr', '')) ELSE confirmation_ar END,
    draft = coalesce(p_spec -> 'draft', draft),
    project_id = CASE WHEN f.event_id IS NULL AND p_spec ? 'projectId' THEN nullif(p_spec ->> 'projectId', '')::uuid ELSE project_id END,
    revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = p_form RETURNING * INTO f;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.saved',
    jsonb_build_object('formId', f.id, 'revision', f.revision));
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_json(f, p_actor));
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow
    OR numeric_value_out_of_range OR check_violation THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- Freezes the working copy as the next version (when it changed) and publishes a draft form.
CREATE FUNCTION private.form_publish(p_actor uuid, p_form uuid, p_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_problems text[]; v_current jsonb; v_version integer;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.publish', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF f.revision <> p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', f.revision); END IF;
  IF f.status = 'archived' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  v_problems := private.form_structure_problems(f.draft);
  IF f.event_id IS NULL AND btrim(f.title_en) = '' AND btrim(f.title_ar) = '' THEN v_problems := v_problems || 'title'::text; END IF;
  IF cardinality(v_problems) > 0 THEN RETURN jsonb_build_object('code', 'NOT_READY', 'problems', to_jsonb(v_problems)); END IF;
  SELECT structure INTO v_current FROM private.registration_form_versions WHERE form_id = f.id AND version = f.published_version;
  v_version := f.published_version;
  IF v_current IS DISTINCT FROM f.draft THEN
    v_version := coalesce(f.published_version, 0) + 1;
    INSERT INTO private.registration_form_versions (form_id, version, structure, published_by)
    VALUES (f.id, v_version, f.draft, p_actor);
  END IF;
  UPDATE private.registration_forms SET published_version = v_version,
    status = CASE WHEN status = 'draft' THEN 'published' ELSE status END,
    revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = f.id RETURNING * INTO f;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.published',
    jsonb_build_object('formId', f.id, 'version', v_version));
  RETURN jsonb_build_object('code', 'SUCCESS', 'version', v_version, 'form', private.form_json(f, p_actor));
END $$;

-- close, reopen (published), archive, restore (closed, or draft if never published). An event's
-- form only closes and reopens; it is archived with its event.
CREATE FUNCTION private.form_set_status(p_actor uuid, p_form uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_to text;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.publish', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  v_to := CASE
    WHEN p_action = 'close' AND f.status = 'published' THEN 'closed'
    WHEN p_action = 'reopen' AND f.status = 'closed' THEN 'published'
    WHEN p_action = 'archive' AND f.event_id IS NULL AND f.status IN ('draft', 'published', 'closed') THEN 'archived'
    WHEN p_action = 'restore' AND f.status = 'archived' THEN
      CASE WHEN f.published_version IS NULL THEN 'draft' ELSE 'closed' END
    END;
  IF v_to IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  UPDATE private.registration_forms SET status = v_to, revision = revision + 1, updated_by = p_actor,
    updated_at = clock_timestamp() WHERE id = f.id RETURNING * INTO f;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.status_changed',
    jsonb_build_object('formId', f.id, 'action', p_action, 'status', v_to));
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_json(f, p_actor));
END $$;

-- A standalone draft copy of a form (its working questions and settings), for the same owner.
CREATE FUNCTION private.form_duplicate(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_id uuid := gen_random_uuid(); v_title jsonb; v_state jsonb;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.create', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_title := private.form_title(f);
  v_state := private.form_state(f);
  INSERT INTO private.registration_forms (id, committee_id, project_id, title_en, title_ar, description_en, description_ar,
      capacity, waitlist, acceptance, participation, team_min, team_max, team_members, audience, phone_mode, allow_edit,
      allow_withdraw, confirmation_en, confirmation_ar, draft, created_by)
  VALUES (v_id, f.committee_id, f.project_id,
    left(CASE WHEN btrim(v_title ->> 'en') = '' THEN '' ELSE 'Copy of ' || (v_title ->> 'en') END, 200),
    left(CASE WHEN btrim(v_title ->> 'ar') = '' THEN '' ELSE 'نسخة من ' || (v_title ->> 'ar') END, 200),
    f.description_en, f.description_ar, (v_state ->> 'capacity')::integer, f.waitlist, f.acceptance, f.participation,
    f.team_min, f.team_max, f.team_members, f.audience, v_state ->> 'phoneMode', f.allow_edit, f.allow_withdraw,
    f.confirmation_en, f.confirmation_ar, f.draft, p_actor);
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, 'authenticated', p_actor, 'form.duplicated', jsonb_build_object('formId', v_id, 'from', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id);
END $$;

-- Deletes a standalone or project form nobody has registered with.
CREATE FUNCTION private.form_delete(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.edit', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  IF f.event_id IS NOT NULL THEN RETURN jsonb_build_object('code', 'EVENT_FORM'); END IF;
  IF EXISTS (SELECT 1 FROM public.registrations WHERE form_id = f.id) THEN
    RETURN jsonb_build_object('code', 'HAS_REGISTRATIONS');
  END IF;
  DELETE FROM private.registration_forms WHERE id = f.id;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, 'authenticated', p_actor, 'form.deleted', jsonb_build_object('formId', f.id,
    'title', private.form_title(f)));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 6c. Templates
-- =============================================================================================

-- {status (usable, all, draft, published, archived), category, search}
CREATE FUNCTION private.form_templates_list(p_actor uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_status text; v_category text; v_search text;
BEGIN
  IF NOT (private.has_any_permission(p_actor, 'forms.view') OR private.has_any_permission(p_actor, 'forms.create')
      OR private.has_any_permission(p_actor, 'forms.templates')) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_filter) k
       WHERE k NOT IN ('status', 'category', 'search')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_status := coalesce(nullif(p_filter ->> 'status', ''), 'usable');
  v_category := nullif(p_filter ->> 'category', '');
  v_search := nullif(btrim(coalesce(p_filter ->> 'search', '')), '');
  IF v_status NOT IN ('usable', 'all', 'draft', 'published', 'archived') OR char_length(coalesce(v_search, '')) > 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'templates', coalesce((SELECT jsonb_agg(private.form_template_json(t, p_actor)
      ORDER BY t.built_in DESC, t.name, t.id)
    FROM private.registration_templates t
    WHERE private.form_template_visible(t, p_actor)
      AND CASE v_status WHEN 'usable' THEN t.status = 'published' WHEN 'all' THEN true ELSE t.status = v_status END
      AND (v_category IS NULL OR t.category = v_category)
      AND (v_search IS NULL OR t.name ILIKE '%' || v_search || '%' OR t.description ILIKE '%' || v_search || '%')),
    '[]'::jsonb));
END $$;

CREATE FUNCTION private.form_template_get(p_actor uuid, p_template uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.registration_templates%ROWTYPE;
BEGIN
  SELECT * INTO t FROM private.registration_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.form_template_visible(t, p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'template', private.form_template_json(t, p_actor));
END $$;

-- Creates (p_template NULL; {committeeId, name, description, category, structure, settings}) or
-- updates a template. Starter templates are not edited (duplicate them instead).
CREATE FUNCTION private.form_template_save(p_actor uuid, p_template uuid, p_revision integer, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.registration_templates%ROWTYPE; v_committee uuid;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('committeeId', 'name', 'description', 'category', 'structure', 'settings')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  IF (p_spec ? 'structure' AND NOT private.form_structure_valid(p_spec -> 'structure'))
     OR (p_spec ? 'settings' AND NOT private.form_template_settings_valid(p_spec -> 'settings')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  IF p_template IS NULL THEN
    v_committee := nullif(p_spec ->> 'committeeId', '')::uuid;
    IF NOT private.form_lock(p_actor, 'forms.templates', v_committee) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    INSERT INTO private.registration_templates (committee_id, name, description, category, structure, settings, created_by)
    VALUES (v_committee, btrim(coalesce(p_spec ->> 'name', '')), btrim(coalesce(p_spec ->> 'description', '')),
      coalesce(p_spec ->> 'category', 'general'), coalesce(p_spec -> 'structure', '{"items": []}'::jsonb),
      coalesce(p_spec -> 'settings', '{}'::jsonb), p_actor)
    RETURNING * INTO t;
  ELSE
    SELECT * INTO t FROM private.registration_templates WHERE id = p_template;
    IF NOT FOUND OR NOT private.form_template_visible(t, p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
    IF NOT private.form_lock(p_actor, 'forms.templates', t.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
    SELECT * INTO t FROM private.registration_templates WHERE id = p_template FOR UPDATE;
    IF t.built_in THEN RETURN jsonb_build_object('code', 'BUILT_IN'); END IF;
    IF t.revision <> p_revision THEN RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', t.revision); END IF;
    UPDATE private.registration_templates SET
      name = CASE WHEN p_spec ? 'name' THEN btrim(coalesce(p_spec ->> 'name', '')) ELSE name END,
      description = CASE WHEN p_spec ? 'description' THEN btrim(coalesce(p_spec ->> 'description', '')) ELSE description END,
      category = coalesce(p_spec ->> 'category', category), structure = coalesce(p_spec -> 'structure', structure),
      settings = coalesce(p_spec -> 'settings', settings), revision = revision + 1, updated_by = p_actor,
      updated_at = clock_timestamp()
    WHERE id = t.id RETURNING * INTO t;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (t.committee_id, 'authenticated', p_actor, 'form.template_saved',
    jsonb_build_object('templateId', t.id, 'name', t.name, 'revision', t.revision));
  RETURN jsonb_build_object('code', 'SUCCESS', 'template', private.form_template_json(t, p_actor));
EXCEPTION
  WHEN invalid_text_representation OR check_violation THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- publish, unpublish (to draft), archive, restore (to draft).
CREATE FUNCTION private.form_template_set_status(p_actor uuid, p_template uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.registration_templates%ROWTYPE; v_to text;
BEGIN
  SELECT * INTO t FROM private.registration_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.form_template_visible(t, p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.form_lock(p_actor, 'forms.templates', t.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO t FROM private.registration_templates WHERE id = p_template FOR UPDATE;
  v_to := CASE
    WHEN p_action = 'publish' AND t.status = 'draft' THEN 'published'
    WHEN p_action = 'unpublish' AND t.status = 'published' AND NOT t.built_in THEN 'draft'
    WHEN p_action = 'archive' AND t.status IN ('draft', 'published') THEN 'archived'
    WHEN p_action = 'restore' AND t.status = 'archived' THEN CASE WHEN t.built_in THEN 'published' ELSE 'draft' END
    END;
  IF v_to IS NULL THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  IF v_to = 'published' AND cardinality(private.form_structure_problems(t.structure)) > 0 THEN
    RETURN jsonb_build_object('code', 'NOT_READY', 'problems', to_jsonb(private.form_structure_problems(t.structure)));
  END IF;
  UPDATE private.registration_templates SET status = v_to, revision = revision + 1, updated_by = p_actor,
    updated_at = clock_timestamp() WHERE id = t.id RETURNING * INTO t;
  INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
  VALUES (t.committee_id, 'authenticated', p_actor, 'form.template_status_changed',
    jsonb_build_object('templateId', t.id, 'action', p_action, 'status', v_to));
  RETURN jsonb_build_object('code', 'SUCCESS', 'template', private.form_template_json(t, p_actor));
END $$;

-- A draft copy of a template, for {committeeId}.
CREATE FUNCTION private.form_template_duplicate(p_actor uuid, p_template uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t private.registration_templates%ROWTYPE; v_committee uuid;
BEGIN
  SELECT * INTO t FROM private.registration_templates WHERE id = p_template;
  IF NOT FOUND OR NOT private.form_template_visible(t, p_actor) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_committee := nullif(coalesce(p_spec, '{}'::jsonb) ->> 'committeeId', '')::uuid;
  RETURN private.form_template_save(p_actor, NULL, NULL, jsonb_build_object('committeeId', v_committee,
    'name', left('Copy of ' || t.name, 120), 'description', t.description, 'category', t.category,
    'structure', t.structure, 'settings', t.settings));
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- Saves a form's working questions and settings as a new template {committeeId, name,
-- description, category, publish}. The template keeps no link to the form.
CREATE FUNCTION private.form_template_from_form(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_result jsonb; v_settings jsonb;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('committeeId', 'name', 'description', 'category', 'publish')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  v_settings := jsonb_strip_nulls(private.form_settings_json(f));
  v_result := private.form_template_save(p_actor, NULL, NULL, jsonb_build_object('committeeId', p_spec -> 'committeeId',
    'name', p_spec -> 'name', 'description', coalesce(p_spec -> 'description', '""'::jsonb),
    'category', coalesce(p_spec -> 'category', '"general"'::jsonb), 'structure', f.draft, 'settings', v_settings));
  IF v_result ->> 'code' = 'SUCCESS' AND coalesce((p_spec ->> 'publish')::boolean, false) THEN
    RETURN private.form_template_set_status(p_actor, (v_result #>> '{template,id}')::uuid, 'publish');
  END IF;
  RETURN v_result;
END $$;

-- =============================================================================================
-- 6d. Submissions: shared checks and storage
-- =============================================================================================

-- Checks everything a submission carries besides identity: participation, the team, the answers
-- against the frozen structure, and the files. p_exclude is the registration being edited (its
-- own team members and files are not conflicts). Returns {problems, answers, participation,
-- team: {name, members: [{name, email, memberId}]} | null, uploads: [ids]}.
CREATE FUNCTION private.form_check_submission(f private.registration_forms, p_structure jsonb, p_spec jsonb,
  p_email text, p_exclude uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE v_participation text; v_problems jsonb := '[]'::jsonb; v_checked jsonb; v_answers jsonb; v_team jsonb;
  v_members jsonb := '[]'::jsonb; v_m jsonb; v_index integer; v_name text; v_email text; v_member uuid;
  v_seen text[] := ARRAY[p_email]; v_item jsonb; v_upload private.registration_uploads%ROWTYPE; v_types text[];
  v_uploads uuid[] := '{}';
BEGIN
  IF f.participation = 'either' THEN
    v_participation := p_spec ->> 'participation';
    IF v_participation IS NULL OR v_participation NOT IN ('individual', 'team') THEN
      v_problems := v_problems || jsonb_build_object('question', 'participation', 'code', 'required');
      v_participation := 'individual';
    END IF;
  ELSE
    v_participation := f.participation;
    IF jsonb_typeof(p_spec -> 'participation') = 'string' AND p_spec ->> 'participation' <> f.participation THEN
      v_problems := v_problems || jsonb_build_object('question', 'participation', 'code', 'invalid');
    END IF;
  END IF;
  IF v_participation = 'team' THEN
    IF jsonb_typeof(p_spec -> 'team') IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec -> 'team') k WHERE k NOT IN ('name', 'members'))
       OR jsonb_typeof(p_spec #> '{team,members}') IS DISTINCT FROM 'array' THEN
      v_problems := v_problems || jsonb_build_object('question', 'team', 'code', 'required');
    ELSE
      v_name := btrim(coalesce(p_spec #>> '{team,name}', ''));
      IF v_name = '' THEN v_problems := v_problems || jsonb_build_object('question', 'team.name', 'code', 'required');
      ELSIF char_length(v_name) > 120 OR v_name ~ '[[:cntrl:]]' THEN
        v_problems := v_problems || jsonb_build_object('question', 'team.name', 'code', 'invalid');
      END IF;
      IF jsonb_array_length(p_spec #> '{team,members}') + 1 NOT BETWEEN f.team_min AND f.team_max THEN
        v_problems := v_problems || jsonb_build_object('question', 'team.members', 'code', 'team_size',
          'min', f.team_min, 'max', f.team_max);
      END IF;
      FOR v_m, v_index IN SELECT value, ordinality - 1 FROM jsonb_array_elements(p_spec #> '{team,members}') WITH ORDINALITY LOOP
        IF jsonb_typeof(v_m) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_m) k WHERE k NOT IN ('name', 'email')) THEN
          v_problems := v_problems || jsonb_build_object('question', 'team.members.' || v_index, 'code', 'invalid');
          CONTINUE;
        END IF;
        v_email := lower(btrim(coalesce(v_m ->> 'email', '')));
        IF char_length(btrim(coalesce(v_m ->> 'name', ''))) NOT BETWEEN 1 AND 200 OR (v_m ->> 'name') ~ '[[:cntrl:]]'
           OR char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
           OR v_email ~ '[[:cntrl:]]' THEN
          v_problems := v_problems || jsonb_build_object('question', 'team.members.' || v_index, 'code', 'invalid');
          CONTINUE;
        END IF;
        IF v_email = ANY (v_seen) THEN
          v_problems := v_problems || jsonb_build_object('question', 'team.members.' || v_index, 'code', 'duplicate');
          CONTINUE;
        END IF;
        v_seen := v_seen || v_email;
        SELECT id INTO v_member FROM public.members WHERE lower(email) = v_email;
        IF f.team_members = 'members' AND v_member IS NULL THEN
          v_problems := v_problems || jsonb_build_object('question', 'team.members.' || v_index, 'code', 'not_member');
          CONTINUE;
        END IF;
        -- Nobody is in two active registrations of one form.
        IF EXISTS (SELECT 1 FROM public.registrations r WHERE r.form_id = f.id
              AND r.status IN ('pending', 'confirmed', 'waitlisted') AND r.id IS DISTINCT FROM p_exclude
              AND (r.attendee_email = v_email OR (v_member IS NOT NULL AND r.member_id = v_member)))
           OR EXISTS (SELECT 1 FROM private.registration_team_members m JOIN public.registrations r ON r.id = m.registration_id
              WHERE r.form_id = f.id AND r.status IN ('pending', 'confirmed', 'waitlisted') AND r.id IS DISTINCT FROM p_exclude
                AND m.email = v_email) THEN
          v_problems := v_problems || jsonb_build_object('question', 'team.members.' || v_index, 'code', 'already_registered');
          CONTINUE;
        END IF;
        v_members := v_members || jsonb_build_object('name', btrim(v_m ->> 'name'), 'email', v_email, 'memberId', v_member);
      END LOOP;
      v_team := jsonb_build_object('name', v_name, 'members', v_members);
    END IF;
  ELSIF jsonb_typeof(p_spec -> 'team') IS NOT NULL AND jsonb_typeof(p_spec -> 'team') <> 'null' THEN
    v_problems := v_problems || jsonb_build_object('question', 'team', 'code', 'not_allowed');
  END IF;
  v_checked := private.form_answers(p_structure, v_participation, p_spec -> 'answers');
  v_problems := v_problems || (v_checked -> 'problems');
  v_answers := v_checked -> 'answers';
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_structure -> 'items')
      WHERE value ->> 'type' = 'file' AND v_answers ? (value ->> 'id') LOOP
    SELECT * INTO v_upload FROM private.registration_uploads WHERE id = (v_answers ->> (v_item ->> 'id'))::uuid;
    v_types := CASE WHEN v_item -> 'validation' ? 'types'
      THEN ARRAY(SELECT jsonb_array_elements_text(v_item #> '{validation,types}')) ELSE ARRAY['pdf', 'image'] END;
    IF NOT FOUND OR v_upload.form_id <> f.id OR v_upload.question_id <> v_item ->> 'id' OR v_upload.status <> 'ready'
       OR (v_upload.registration_id IS NOT NULL AND v_upload.registration_id IS DISTINCT FROM p_exclude)
       OR NOT ((v_upload.media_type = 'application/pdf' AND 'pdf' = ANY (v_types))
         OR (v_upload.media_type IN ('image/jpeg', 'image/png') AND 'image' = ANY (v_types))) THEN
      v_problems := v_problems || jsonb_build_object('question', v_item ->> 'id', 'code', 'file');
    ELSE
      v_uploads := v_uploads || v_upload.id;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('problems', v_problems, 'answers', v_answers, 'participation', v_participation,
    'team', v_team, 'uploads', to_jsonb(v_uploads));
END $$;

-- Stores a checked submission's answers, team and files for a registration (replacing any).
CREATE FUNCTION private.form_store_submission(p_registration uuid, p_checked jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_m jsonb; v_position integer := 0; v_uploads uuid[];
BEGIN
  v_uploads := ARRAY(SELECT jsonb_array_elements_text(p_checked -> 'uploads'))::uuid[];
  DELETE FROM private.registration_answers WHERE registration_id = p_registration;
  INSERT INTO private.registration_answers (registration_id, question_id, value)
    SELECT p_registration, key, value FROM jsonb_each(p_checked -> 'answers');
  DELETE FROM private.registration_teams WHERE registration_id = p_registration;
  IF jsonb_typeof(p_checked -> 'team') = 'object' THEN
    INSERT INTO private.registration_teams (registration_id, name) VALUES (p_registration, p_checked #>> '{team,name}');
    FOR v_m IN SELECT value FROM jsonb_array_elements(p_checked #> '{team,members}') LOOP
      v_position := v_position + 1;
      INSERT INTO private.registration_team_members (registration_id, position, name, email, member_id)
      VALUES (p_registration, v_position, v_m ->> 'name', v_m ->> 'email', (v_m ->> 'memberId')::uuid);
    END LOOP;
  END IF;
  -- Files no longer answered are removed (their objects queued); the answered ones are attached.
  DELETE FROM private.registration_uploads WHERE registration_id = p_registration AND NOT (id = ANY (v_uploads));
  UPDATE private.registration_uploads SET registration_id = p_registration
    WHERE id = ANY (v_uploads) AND registration_id IS NULL;
END $$;

-- One registration, with its answers, team and files. p_detail adds the linked members' names.
CREATE FUNCTION private.form_registration_json(r public.registrations, p_detail boolean) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', r.id, 'status', r.status, 'name', r.attendee_name, 'email', r.attendee_email,
    'phone', r.attendee_phone, 'memberId', CASE WHEN p_detail THEN r.member_id END, 'member', r.member_id IS NOT NULL,
    'registeredAt', r.registered_at, 'reviewedAt', r.reviewed_at, 'formVersion', r.form_version, 'walkIn', r.walk_in,
    'attended', r.attended, 'checkedInAt', r.checked_in_at,
    'answers', coalesce((SELECT jsonb_object_agg(a.question_id, a.value) FROM private.registration_answers a
      WHERE a.registration_id = r.id), '{}'::jsonb),
    'team', (SELECT jsonb_build_object('name', t.name, 'members', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'name', m.name, 'email', m.email, 'member', m.member_id IS NOT NULL,
        'memberName', CASE WHEN p_detail THEN (SELECT full_name FROM public.members WHERE id = m.member_id) END)
        ORDER BY m.position) FROM private.registration_team_members m WHERE m.registration_id = r.id), '[]'::jsonb))
      FROM private.registration_teams t WHERE t.registration_id = r.id),
    'uploads', coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'questionId', u.question_id,
        'fileName', u.file_name, 'mediaType', u.media_type, 'byteSize', u.byte_size) ORDER BY u.created_at)
      FROM private.registration_uploads u WHERE u.registration_id = r.id), '[]'::jsonb));
$$;

-- =============================================================================================
-- 6e. Registering: the one engine, and the event routines as its wrappers
-- =============================================================================================

-- {name, email, phone (guests), intent (register or join_waitlist), participation, answers, team}.
-- p_actor is a signed-in member (identity from the profile) or NULL for a guest (p_ip required).
-- p_legacy: called by the event registration routines, which carry no answers or team, so a form
-- that needs them answers FORM_REQUIRED.
CREATE FUNCTION private.form_register_core(p_form uuid, p_actor uuid, p_ip inet, p_spec jsonb, p_legacy boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_event uuid; v_state jsonb; v_profile jsonb; v_structure jsonb;
  v_name text; v_email text; v_phone text; v_intent text; v_checked jsonb; v_status public.registration_status;
  v_id uuid; v_recent integer; v_existing text; v_linked uuid;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('name', 'email', 'phone', 'intent', 'participation', 'answers', 'team')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_intent := coalesce(p_spec ->> 'intent', 'register');
  IF v_intent NOT IN ('register', 'join_waitlist') THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  -- Rate limits first; the canonical lock order is limiter, event, form, registrations.
  IF p_actor IS NULL THEN
    IF p_ip IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
    PERFORM pg_advisory_xact_lock(hashtext(p_ip::text));
    PERFORM private.purge_rate_limit_attempts();
    SELECT count(*) INTO v_recent FROM public.registration_attempts
      WHERE ip_address = p_ip AND created_at > clock_timestamp() - interval '10 minutes';
    INSERT INTO public.registration_attempts (ip_address) VALUES (p_ip);
    IF v_recent >= private.guest_registration_limit() THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  ELSE
    v_profile := private.get_member_profile(p_actor);
    IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('member-registration:' || p_actor::text, 0));
    PERFORM private.purge_rate_limit_attempts();
    SELECT count(*) INTO v_recent FROM private.member_registration_attempts
      WHERE member_id = p_actor AND created_at > clock_timestamp() - interval '10 minutes';
    INSERT INTO private.member_registration_attempts (member_id) VALUES (p_actor);
    IF v_recent >= private.member_registration_limit() THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  END IF;
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'FORM_NOT_FOUND'); END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  v_state := private.form_state(f);
  IF f.status IN ('draft', 'archived') OR v_state ->> 'reason' = 'event_unavailable' THEN
    RETURN jsonb_build_object('code', 'FORM_NOT_FOUND');
  END IF;
  SELECT structure INTO v_structure FROM private.registration_form_versions
    WHERE form_id = f.id AND version = f.published_version;
  IF p_legacy AND (f.acceptance = 'manual' OR f.participation = 'team' OR (f.audience = 'members' AND p_actor IS NULL)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_structure -> 'items') i
         WHERE coalesce((i ->> 'required')::boolean, false))) THEN
    RETURN jsonb_build_object('code', 'FORM_REQUIRED', 'formId', f.id);
  END IF;
  IF f.audience = 'members' AND p_actor IS NULL THEN RETURN jsonb_build_object('code', 'MEMBERS_ONLY'); END IF;
  -- Who is registering.
  IF p_actor IS NULL THEN
    v_name := btrim(coalesce(p_spec ->> 'name', ''));
    v_email := lower(btrim(coalesce(p_spec ->> 'email', '')));
    v_phone := nullif(btrim(coalesce(p_spec ->> 'phone', '')), '');
    IF char_length(v_name) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
        jsonb_build_array(jsonb_build_object('question', 'name', 'code', 'invalid')));
    END IF;
    IF char_length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR v_email ~ '[[:cntrl:]]' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
        jsonb_build_array(jsonb_build_object('question', 'email', 'code', 'invalid')));
    END IF;
  ELSE
    v_name := v_profile ->> 'name';
    v_email := lower(v_profile ->> 'email');
    v_phone := v_profile ->> 'phone';
    -- A registration made with this member's email before signing in becomes theirs.
    IF NOT EXISTS (SELECT 1 FROM public.registrations WHERE form_id = f.id AND member_id = p_actor
        AND status IN ('pending', 'confirmed', 'waitlisted')) THEN
      UPDATE public.registrations SET member_id = p_actor
      WHERE id = (SELECT id FROM public.registrations WHERE form_id = f.id AND member_id IS NULL
          AND attendee_email = v_email AND status IN ('pending', 'confirmed', 'waitlisted') LIMIT 1)
      RETURNING id INTO v_linked;
      IF v_linked IS NOT NULL THEN
        INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
        VALUES (f.committee_id, f.event_id, v_linked, 'authenticated', p_actor, 'registration.member_linked',
          jsonb_build_object('via', 'confirmed_email', 'formId', f.id));
      END IF;
    END IF;
  END IF;
  SELECT status::text INTO v_existing FROM public.registrations WHERE form_id = f.id
    AND (attendee_email = v_email OR (p_actor IS NOT NULL AND member_id = p_actor))
    AND status IN ('pending', 'confirmed', 'waitlisted') LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('code', CASE v_existing WHEN 'confirmed' THEN 'ALREADY_REGISTERED'
      WHEN 'waitlisted' THEN 'ALREADY_WAITLISTED' ELSE 'ALREADY_PENDING' END);
  END IF;
  IF EXISTS (SELECT 1 FROM private.registration_team_members m JOIN public.registrations r ON r.id = m.registration_id
      WHERE r.form_id = f.id AND r.status IN ('pending', 'confirmed', 'waitlisted') AND m.email = v_email) THEN
    RETURN jsonb_build_object('code', 'ALREADY_IN_TEAM');
  END IF;
  IF f.status = 'closed' OR v_state ->> 'reason' = 'ended' THEN RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED'); END IF;
  IF v_state ->> 'reason' = 'not_open' THEN RETURN jsonb_build_object('code', 'NOT_OPEN', 'opensAt', f.opens_at); END IF;
  IF v_state ->> 'phoneMode' = 'hidden' THEN
    v_phone := NULL;
  ELSIF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems',
      jsonb_build_array(jsonb_build_object('question', 'phone', 'code', 'invalid')));
  ELSIF v_phone IS NULL AND v_state ->> 'phoneMode' = 'required' THEN
    RETURN jsonb_build_object('code', 'PHONE_REQUIRED');
  END IF;
  v_checked := private.form_check_submission(f, v_structure, p_spec, v_email, NULL);
  IF jsonb_array_length(v_checked -> 'problems') > 0 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems', v_checked -> 'problems');
  END IF;
  -- The seat: organizers decide under manual acceptance; otherwise first come, first served.
  IF f.acceptance = 'manual' THEN
    v_status := 'pending';
  ELSIF (v_state ->> 'full')::boolean THEN
    IF NOT f.waitlist OR v_intent = 'register' THEN
      RETURN jsonb_build_object('code', 'FULL', 'waitlist', f.waitlist);
    END IF;
    v_status := 'waitlisted';
  ELSE
    IF v_intent = 'join_waitlist' THEN RETURN jsonb_build_object('code', 'REGISTRATION_AVAILABLE'); END IF;
    v_status := 'confirmed';
  END IF;
  INSERT INTO public.registrations (id, event_id, form_id, form_version, member_id, attendee_name, attendee_email,
      attendee_phone, status)
  VALUES (gen_random_uuid(), f.event_id, f.id, f.published_version, p_actor, v_name, v_email, v_phone, v_status)
  RETURNING id INTO v_id;
  PERFORM private.form_store_submission(v_id, v_checked);
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, v_id, CASE WHEN p_actor IS NULL THEN 'anonymous' ELSE 'authenticated' END, p_actor,
    CASE v_status WHEN 'confirmed' THEN 'registration.created' WHEN 'waitlisted' THEN 'registration.waitlisted'
      ELSE 'registration.submitted' END,
    jsonb_build_object('status', v_status, 'formId', f.id, 'version', f.published_version,
      'participation', v_checked ->> 'participation'));
  RETURN jsonb_build_object('code', CASE v_status WHEN 'confirmed' THEN 'SUCCESS' WHEN 'waitlisted' THEN 'WAITLISTED'
    ELSE 'PENDING' END, 'registrationId', v_id, 'status', v_status);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('code', 'ALREADY_REGISTERED');
END $$;

CREATE FUNCTION private.form_register(p_form uuid, p_actor uuid, p_ip inet, p_spec jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT private.form_register_core(p_form, p_actor, p_ip, p_spec, false);
$$;

-- The event routines' answers, in their own vocabulary.
CREATE FUNCTION private.form_legacy_result(r jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE r ->> 'code'
    WHEN 'FORM_NOT_FOUND' THEN jsonb_build_object('code', 'EVENT_NOT_FOUND')
    WHEN 'FULL' THEN jsonb_build_object('code', 'EVENT_FULL')
    WHEN 'ALREADY_PENDING' THEN jsonb_build_object('code', 'ALREADY_REGISTERED')
    WHEN 'ALREADY_IN_TEAM' THEN jsonb_build_object('code', 'ALREADY_REGISTERED')
    WHEN 'NOT_OPEN' THEN jsonb_build_object('code', 'FORM_REQUIRED')
    WHEN 'MEMBERS_ONLY' THEN jsonb_build_object('code', 'FORM_REQUIRED')
    WHEN 'VALIDATION_ERROR' THEN jsonb_build_object('code', 'VALIDATION_ERROR')
    ELSE r END;
$$;

-- POST /v1/events/{id}/registrations keeps its contract, through the event's form.
CREATE OR REPLACE FUNCTION private.register_event_guest(p_event uuid, p_name text, p_email text, p_intent text,
  p_ip inet, p_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid;
BEGIN
  IF p_intent IS NULL OR p_name IS NULL OR p_email IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF p_phone IS NOT NULL AND p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN RETURN jsonb_build_object('code', 'PHONE_REQUIRED'); END IF;
  SELECT id INTO v_form FROM private.registration_forms WHERE event_id = p_event;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'EVENT_NOT_FOUND'); END IF;
  RETURN private.form_legacy_result(private.form_register_core(v_form, NULL, p_ip, jsonb_strip_nulls(
    jsonb_build_object('name', p_name, 'email', p_email, 'phone', p_phone, 'intent', p_intent)), true));
END $$;

-- POST /v1/me/events/{id}/registrations, likewise.
CREATE OR REPLACE FUNCTION private.register_event_member(p_actor uuid, p_event uuid, p_intent text, p_ip inet)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_form uuid;
BEGIN
  IF p_intent IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT id INTO v_form FROM private.registration_forms WHERE event_id = p_event;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'EVENT_NOT_FOUND'); END IF;
  RETURN private.form_legacy_result(private.form_register_core(v_form, p_actor, NULL,
    jsonb_build_object('intent', p_intent), true));
END $$;

-- =============================================================================================
-- 6f. The public form
-- =============================================================================================

CREATE FUNCTION private.form_public_json(f private.registration_forms) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', f.id, 'title', private.form_title(f),
    'description', jsonb_build_object('en', f.description_en, 'ar', f.description_ar),
    'context', CASE WHEN f.project_id IS NOT NULL THEN (SELECT jsonb_build_object('kind', 'project',
        'projectId', CASE WHEN p.published_content IS NOT NULL THEN p.id END,
        'title', coalesce(p.published_content -> 'title', '{}'::jsonb))
      FROM private.projects p WHERE p.id = f.project_id)
      ELSE private.form_context(f) - 'eventStatus' - 'archived' END,
    'status', f.status, 'acceptance', f.acceptance,
    'participation', f.participation, 'teamMin', f.team_min, 'teamMax', f.team_max, 'teamMembers', f.team_members,
    'audience', f.audience, 'allowEdit', f.allow_edit, 'allowWithdraw', f.allow_withdraw,
    'confirmation', jsonb_build_object('en', f.confirmation_en, 'ar', f.confirmation_ar),
    'state', (SELECT jsonb_build_object('open', s -> 'open', 'reason', s -> 'reason', 'full', s -> 'full',
        'waitlistAvailable', s -> 'waitlistAvailable', 'opensAt', s -> 'opensAt', 'closesAt', s -> 'closesAt',
        'phoneMode', s -> 'phoneMode') FROM (SELECT private.form_state(f) AS s) x),
    'version', f.published_version,
    'structure', (SELECT v.structure FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version));
$$;

-- A published (or closed) form, as anyone may see it; an event's form only while its event is public.
CREATE FUNCTION private.form_public(p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form AND status IN ('published', 'closed');
  IF NOT FOUND OR (f.event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id = f.event_id
      AND e.archived_at IS NULL AND e.status IN ('published', 'full'))) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_public_json(f));
END $$;

-- A published project's public forms, for the project's page on the website (newest first).
CREATE FUNCTION private.project_public_forms(p_project uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.projects WHERE id = p_project AND published_content IS NOT NULL) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'forms', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', f.id, 'title', private.form_title(f), 'status', f.status,
      'open', (private.form_state(f) ->> 'open')::boolean, 'closesAt', private.form_state(f) -> 'closesAt')
      ORDER BY f.created_at DESC, f.id)
    FROM private.registration_forms f WHERE f.project_id = p_project AND f.status IN ('published', 'closed')), '[]'::jsonb));
END $$;

-- A public event's form, and whether it needs more than the standard registration (then the
-- website shows the form instead of name, email and phone).
CREATE FUNCTION private.event_form_summary(p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT fo.* INTO f FROM private.registration_forms fo JOIN public.events e ON e.id = fo.event_id
  WHERE fo.event_id = p_event AND e.archived_at IS NULL AND e.status IN ('published', 'full');
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'formId', f.id, 'custom', f.status <> 'published'
    OR f.acceptance <> 'automatic' OR f.participation <> 'individual' OR f.audience <> 'anyone' OR NOT f.waitlist
    OR f.opens_at IS NOT NULL OR f.closes_at IS NOT NULL
    OR jsonb_array_length((SELECT v.structure -> 'items' FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version = f.published_version)) > 0);
END $$;

-- =============================================================================================
-- 6g. Files
-- =============================================================================================

-- Reserves a file answer {questionId, mediaType, byteSize, sha256, fileName, bucket} before Core
-- stores it; Core then calls form_upload_ready. 20 files per person or address in 10 minutes.
-- Files never attached are removed after a day (an hour while uploading).
CREATE FUNCTION private.form_upload_begin(p_form uuid, p_actor uuid, p_ip inet, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_state jsonb; v_item jsonb; v_subject text; v_recent integer;
  v_id uuid := gen_random_uuid(); v_key text; v_types text[]; v_profile jsonb; v_size integer;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('questionId', 'mediaType', 'byteSize', 'sha256', 'fileName', 'bucket'))
     OR (p_actor IS NULL AND p_ip IS NULL) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  IF p_actor IS NOT NULL THEN
    v_profile := private.get_member_profile(p_actor);
    IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  END IF;
  v_subject := CASE WHEN p_actor IS NOT NULL THEN 'member:' || p_actor ELSE 'ip:' || host(p_ip) END;
  PERFORM pg_advisory_xact_lock(hashtextextended('form-upload:' || v_subject, 0));
  DELETE FROM private.form_upload_attempts WHERE created_at < clock_timestamp() - interval '1 hour';
  SELECT count(*) INTO v_recent FROM private.form_upload_attempts
    WHERE subject = v_subject AND created_at > clock_timestamp() - interval '10 minutes';
  INSERT INTO private.form_upload_attempts (subject) VALUES (v_subject);
  IF v_recent >= 20 THEN RETURN jsonb_build_object('code', 'RATE_LIMITED'); END IF;
  DELETE FROM private.registration_uploads WHERE id IN (SELECT id FROM private.registration_uploads
    WHERE registration_id IS NULL AND created_at < clock_timestamp()
      - CASE WHEN status = 'uploading' THEN interval '1 hour' ELSE interval '1 day' END LIMIT 50);
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'FORM_NOT_FOUND'); END IF;
  v_state := private.form_state(f);
  IF f.status IN ('draft', 'archived') OR v_state ->> 'reason' = 'event_unavailable' THEN
    RETURN jsonb_build_object('code', 'FORM_NOT_FOUND');
  END IF;
  IF NOT (v_state ->> 'open')::boolean THEN RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED'); END IF;
  IF f.audience = 'members' AND p_actor IS NULL THEN RETURN jsonb_build_object('code', 'MEMBERS_ONLY'); END IF;
  SELECT it.item INTO v_item FROM private.registration_form_versions v,
    jsonb_array_elements(v.structure -> 'items') AS it(item)
  WHERE v.form_id = f.id AND v.version = f.published_version AND it.item ->> 'id' = p_spec ->> 'questionId'
    AND it.item ->> 'type' = 'file';
  IF v_item IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'questionId'); END IF;
  v_types := CASE WHEN v_item -> 'validation' ? 'types'
    THEN ARRAY(SELECT jsonb_array_elements_text(v_item #> '{validation,types}')) ELSE ARRAY['pdf', 'image'] END;
  IF NOT ((p_spec ->> 'mediaType' = 'application/pdf' AND 'pdf' = ANY (v_types))
       OR (p_spec ->> 'mediaType' IN ('image/jpeg', 'image/png') AND 'image' = ANY (v_types))) THEN
    RETURN jsonb_build_object('code', 'UNSUPPORTED_TYPE');
  END IF;
  IF jsonb_typeof(p_spec -> 'byteSize') IS DISTINCT FROM 'number' THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_size := (p_spec ->> 'byteSize')::integer;
  IF v_size NOT BETWEEN 1 AND 4194304 THEN RETURN jsonb_build_object('code', 'TOO_LARGE'); END IF;
  v_key := 'form-uploads/' || v_id || CASE p_spec ->> 'mediaType' WHEN 'application/pdf' THEN '.pdf'
    WHEN 'image/jpeg' THEN '.jpg' ELSE '.png' END;
  INSERT INTO private.registration_uploads (id, form_id, question_id, storage_bucket, storage_key, media_type, byte_size,
      sha256, file_name)
  VALUES (v_id, f.id, p_spec ->> 'questionId', p_spec ->> 'bucket', v_key, p_spec ->> 'mediaType', v_size,
    p_spec ->> 'sha256', btrim(coalesce(p_spec ->> 'fileName', '')));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', v_id, 'key', v_key);
EXCEPTION
  WHEN check_violation OR invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

CREATE FUNCTION private.form_upload_ready(p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE private.registration_uploads SET status = 'ready'
  WHERE id = p_upload AND status = 'uploading' AND created_at > clock_timestamp() - interval '1 hour';
  RETURN jsonb_build_object('code', CASE WHEN FOUND THEN 'SUCCESS' ELSE 'NOT_FOUND' END);
END $$;

-- A file for the dashboard: where it is stored, for someone who sees the form's responses.
CREATE FUNCTION private.form_upload_file(p_actor uuid, p_upload uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE u private.registration_uploads%ROWTYPE; v_committee uuid;
BEGIN
  SELECT * INTO u FROM private.registration_uploads WHERE id = p_upload AND registration_id IS NOT NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT committee_id INTO v_committee FROM private.registration_forms WHERE id = u.form_id;
  IF NOT private.form_can(p_actor, 'forms.responses', v_committee) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'bucket', u.storage_bucket, 'key', u.storage_key,
    'mediaType', u.media_type, 'fileName', u.file_name, 'byteSize', u.byte_size, 'sha256', u.sha256);
END $$;

-- =============================================================================================
-- 6h. A member's own registration: read, edit, withdraw
-- =============================================================================================

CREATE FUNCTION private.form_my_registration(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; f private.registration_forms%ROWTYPE; r public.registrations%ROWTYPE; v_state jsonb;
  v_active boolean;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form AND status <> 'draft';
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO r FROM public.registrations WHERE form_id = f.id AND member_id = p_actor
  ORDER BY (status IN ('pending', 'confirmed', 'waitlisted')) DESC, registered_at DESC, id LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_state := private.form_state(f);
  v_active := r.status IN ('pending', 'confirmed', 'waitlisted');
  RETURN jsonb_build_object('code', 'SUCCESS', 'registration', private.form_registration_json(r, false),
    'structure', (SELECT structure FROM private.registration_form_versions WHERE form_id = f.id AND version = r.form_version),
    'canEdit', v_active AND f.allow_edit AND (v_state ->> 'open')::boolean,
    'canWithdraw', v_active AND f.allow_withdraw AND f.status <> 'archived'
      AND (f.event_id IS NULL OR clock_timestamp() < (SELECT event_date FROM public.events WHERE id = f.event_id)));
END $$;

-- {participation, answers, team}: replaces the answers (against the current version), the team and
-- the files, while the form allows editing and registration is open.
CREATE FUNCTION private.form_update_answers(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; f private.registration_forms%ROWTYPE; r public.registrations%ROWTYPE; v_event uuid;
  v_state jsonb; v_structure jsonb; v_checked jsonb;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('participation', 'answers', 'team')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_profile := private.get_member_profile(p_actor);
  IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  SELECT * INTO r FROM public.registrations WHERE form_id = f.id AND member_id = p_actor
    AND status IN ('pending', 'confirmed', 'waitlisted') FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT f.allow_edit THEN RETURN jsonb_build_object('code', 'EDIT_NOT_ALLOWED'); END IF;
  v_state := private.form_state(f);
  IF NOT (v_state ->> 'open')::boolean THEN RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED'); END IF;
  SELECT structure INTO v_structure FROM private.registration_form_versions
    WHERE form_id = f.id AND version = f.published_version;
  v_checked := private.form_check_submission(f, v_structure, p_spec, r.attendee_email, r.id);
  IF jsonb_array_length(v_checked -> 'problems') > 0 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'problems', v_checked -> 'problems');
  END IF;
  UPDATE public.registrations SET form_version = f.published_version WHERE id = r.id;
  PERFORM private.form_store_submission(r.id, v_checked);
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor, 'registration.answers_edited',
    jsonb_build_object('formId', f.id, 'version', f.published_version));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

CREATE FUNCTION private.form_withdraw(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_profile jsonb; f private.registration_forms%ROWTYPE; r public.registrations%ROWTYPE; v_event uuid;
BEGIN
  v_profile := private.get_member_profile(p_actor);
  IF v_profile ->> 'code' <> 'SUCCESS' THEN RETURN v_profile; END IF;
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  SELECT * INTO r FROM public.registrations WHERE form_id = f.id AND member_id = p_actor
    AND status IN ('pending', 'confirmed', 'waitlisted') FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT f.allow_withdraw OR f.status = 'archived' THEN RETURN jsonb_build_object('code', 'WITHDRAW_NOT_ALLOWED'); END IF;
  IF f.event_id IS NOT NULL AND clock_timestamp() >= (SELECT event_date FROM public.events WHERE id = f.event_id) THEN
    RETURN jsonb_build_object('code', 'REGISTRATION_CLOSED');
  END IF;
  UPDATE public.registrations SET status = 'withdrawn' WHERE id = r.id;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor, 'registration.withdrawn',
    jsonb_build_object('formId', f.id, 'from', r.status));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 6i. Responses: list, one, export, review, promote
-- =============================================================================================

-- {status (active, all, or one status), participation (individual, team), search, sort (newest,
-- oldest, name), offset, limit (1-100)}
CREATE FUNCTION private.form_responses(p_actor uuid, p_form uuid, p_filter jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_status text; v_participation text; v_search text; v_sort text;
  v_offset integer; v_limit integer; v_total integer; v_rows jsonb; v_versions jsonb; v_counts jsonb;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_can(p_actor, 'forms.responses', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_filter IS NULL OR jsonb_typeof(p_filter) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_filter) k
       WHERE k NOT IN ('status', 'participation', 'search', 'sort', 'offset', 'limit')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_status := coalesce(nullif(p_filter ->> 'status', ''), 'active');
  v_participation := nullif(p_filter ->> 'participation', '');
  v_search := nullif(btrim(coalesce(p_filter ->> 'search', '')), '');
  v_sort := coalesce(nullif(p_filter ->> 'sort', ''), 'newest');
  v_offset := coalesce((p_filter ->> 'offset')::integer, 0);
  v_limit := coalesce((p_filter ->> 'limit')::integer, 50);
  IF v_status NOT IN ('active', 'all', 'pending', 'confirmed', 'waitlisted', 'rejected', 'withdrawn', 'superseded')
     OR (v_participation IS NOT NULL AND v_participation NOT IN ('individual', 'team'))
     OR v_sort NOT IN ('newest', 'oldest', 'name') OR char_length(coalesce(v_search, '')) > 100
     OR v_offset NOT BETWEEN 0 AND 100000 OR v_limit NOT BETWEEN 1 AND 100 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  WITH matched AS (
    SELECT r.* FROM public.registrations r LEFT JOIN private.registration_teams t ON t.registration_id = r.id
    WHERE r.form_id = f.id
      AND CASE v_status WHEN 'active' THEN r.status IN ('pending', 'confirmed', 'waitlisted') WHEN 'all' THEN true
        ELSE r.status::text = v_status END
      AND (v_participation IS NULL OR (v_participation = 'team') = (t.registration_id IS NOT NULL))
      AND (v_search IS NULL OR r.attendee_name ILIKE '%' || v_search || '%' OR r.attendee_email ILIKE '%' || v_search || '%'
        OR t.name ILIKE '%' || v_search || '%')),
  page AS (
    SELECT * FROM matched ORDER BY
      CASE WHEN v_sort = 'name' THEN lower(attendee_name) END,
      CASE WHEN v_sort = 'oldest' THEN registered_at END,
      CASE WHEN v_sort = 'newest' THEN registered_at END DESC, id
    OFFSET v_offset LIMIT v_limit)
  SELECT (SELECT count(*) FROM matched),
    coalesce((SELECT jsonb_agg(private.form_registration_json(p, true) ORDER BY
        CASE WHEN v_sort = 'name' THEN lower(p.attendee_name) END,
        CASE WHEN v_sort = 'oldest' THEN p.registered_at END,
        CASE WHEN v_sort = 'newest' THEN p.registered_at END DESC, p.id) FROM page p), '[]'::jsonb),
    coalesce((SELECT jsonb_object_agg(v.version::text, v.structure) FROM private.registration_form_versions v
      WHERE v.form_id = f.id AND v.version IN (SELECT form_version FROM page)), '{}'::jsonb)
  INTO v_total, v_rows, v_versions;
  SELECT jsonb_build_object('pending', count(*) FILTER (WHERE status = 'pending'),
      'confirmed', count(*) FILTER (WHERE status = 'confirmed'), 'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
      'rejected', count(*) FILTER (WHERE status = 'rejected'), 'withdrawn', count(*) FILTER (WHERE status = 'withdrawn'),
      'superseded', count(*) FILTER (WHERE status = 'superseded'), 'all', count(*))
    INTO v_counts FROM public.registrations WHERE form_id = f.id;
  RETURN jsonb_build_object('code', 'SUCCESS', 'total', v_total, 'counts', v_counts, 'responses', v_rows,
    'versions', v_versions);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

CREATE FUNCTION private.form_response(p_actor uuid, p_registration uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.registrations%ROWTYPE; f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.registrations WHERE id = p_registration;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = r.form_id;
  IF NOT private.form_can(p_actor, 'forms.responses', f.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'formId', f.id, 'response', private.form_registration_json(r, true),
    'structure', (SELECT structure FROM private.registration_form_versions WHERE form_id = f.id AND version = r.form_version),
    'reviewer', (SELECT email FROM private.access_auth_users WHERE id = r.reviewed_by));
END $$;

-- Every matching response with its answers {status, participation, ids, format}, at most 10,000;
-- audited.
CREATE FUNCTION private.form_responses_export(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_status text; v_participation text; v_ids uuid[]; v_rows jsonb;
  v_count integer;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('status', 'participation', 'ids', 'format'))
     OR coalesce(p_spec ->> 'format', 'csv') NOT IN ('csv', 'xlsx') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.export', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_status := coalesce(nullif(p_spec ->> 'status', ''), 'all');
  v_participation := nullif(p_spec ->> 'participation', '');
  IF jsonb_typeof(p_spec -> 'ids') = 'array' THEN
    IF jsonb_array_length(p_spec -> 'ids') NOT BETWEEN 1 AND 10000 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
    v_ids := ARRAY(SELECT jsonb_array_elements_text(p_spec -> 'ids'))::uuid[];
  END IF;
  IF v_status NOT IN ('active', 'all', 'pending', 'confirmed', 'waitlisted', 'rejected', 'withdrawn', 'superseded')
     OR (v_participation IS NOT NULL AND v_participation NOT IN ('individual', 'team')) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  SELECT count(*) INTO v_count FROM public.registrations r LEFT JOIN private.registration_teams t ON t.registration_id = r.id
  WHERE r.form_id = f.id AND (v_ids IS NULL OR r.id = ANY (v_ids))
    AND CASE v_status WHEN 'active' THEN r.status IN ('pending', 'confirmed', 'waitlisted') WHEN 'all' THEN true
      ELSE r.status::text = v_status END
    AND (v_participation IS NULL OR (v_participation = 'team') = (t.registration_id IS NOT NULL));
  IF v_count > 10000 THEN RETURN jsonb_build_object('code', 'TOO_MANY', 'count', v_count); END IF;
  SELECT coalesce(jsonb_agg(private.form_registration_json(r, true) ORDER BY r.registered_at, r.id), '[]'::jsonb)
    INTO v_rows FROM public.registrations r LEFT JOIN private.registration_teams t ON t.registration_id = r.id
  WHERE r.form_id = f.id AND (v_ids IS NULL OR r.id = ANY (v_ids))
    AND CASE v_status WHEN 'active' THEN r.status IN ('pending', 'confirmed', 'waitlisted') WHEN 'all' THEN true
      ELSE r.status::text = v_status END
    AND (v_participation IS NULL OR (v_participation = 'team') = (t.registration_id IS NOT NULL));
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.responses_exported',
    jsonb_build_object('formId', f.id, 'count', v_count, 'format', coalesce(p_spec ->> 'format', 'csv'),
      'status', v_status, 'selected', v_ids IS NOT NULL));
  RETURN jsonb_build_object('code', 'SUCCESS', 'title', private.form_title(f), 'participation', f.participation,
    'rows', v_rows, 'versions', coalesce((SELECT jsonb_object_agg(v.version::text, v.structure)
      FROM private.registration_form_versions v WHERE v.form_id = f.id), '{}'::jsonb));
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- {ids (1-500), decision (approve, reject)}. Approval gives a seat while one is free, then a
-- waitlist place when the form has one; otherwise the response stays pending (counted as full).
-- Responses are taken in submission order.
CREATE FUNCTION private.form_review(p_actor uuid, p_form uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_event uuid; v_state jsonb; v_ids uuid[]; v_decision text;
  r public.registrations%ROWTYPE; v_capacity integer; v_confirmed integer; v_waitlisted integer; v_held boolean;
  v_to public.registration_status; v_approved integer := 0; v_waitlist integer := 0; v_rejected integer := 0;
  v_full integer := 0; v_skipped integer := 0;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('ids', 'decision'))
     OR jsonb_typeof(p_spec -> 'ids') IS DISTINCT FROM 'array' OR jsonb_array_length(p_spec -> 'ids') NOT BETWEEN 1 AND 500
     OR p_spec ->> 'decision' IS NULL OR p_spec ->> 'decision' NOT IN ('approve', 'reject') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_ids := ARRAY(SELECT jsonb_array_elements_text(p_spec -> 'ids'))::uuid[];
  v_decision := p_spec ->> 'decision';
  SELECT event_id INTO v_event FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', (SELECT committee_id FROM private.registration_forms WHERE id = p_form)) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.review', (SELECT committee_id FROM private.registration_forms WHERE id = p_form)) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  v_state := private.form_state(f);
  v_capacity := (v_state ->> 'capacity')::integer;
  v_confirmed := (v_state ->> 'confirmed')::integer;
  v_waitlisted := (v_state ->> 'waitlisted')::integer;
  v_held := v_event IS NOT NULL AND (SELECT status = 'full' FROM public.events WHERE id = v_event);
  FOR r IN SELECT * FROM public.registrations WHERE form_id = f.id AND id = ANY (v_ids)
      ORDER BY registered_at, id FOR UPDATE LOOP
    IF v_decision = 'approve' THEN
      IF r.status NOT IN ('pending', 'rejected')
         OR EXISTS (SELECT 1 FROM public.registrations o WHERE o.form_id = f.id AND o.id <> r.id
           AND o.status IN ('pending', 'confirmed', 'waitlisted')
           AND (o.attendee_email = r.attendee_email OR (r.member_id IS NOT NULL AND o.member_id = r.member_id))) THEN
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;
      IF NOT (v_held OR (v_capacity IS NOT NULL AND v_confirmed >= v_capacity) OR v_waitlisted > 0) THEN
        v_to := 'confirmed'; v_confirmed := v_confirmed + 1; v_approved := v_approved + 1;
      ELSIF f.waitlist THEN
        v_to := 'waitlisted'; v_waitlisted := v_waitlisted + 1; v_waitlist := v_waitlist + 1;
      ELSE
        v_full := v_full + 1;
        CONTINUE;
      END IF;
    ELSE
      IF r.status NOT IN ('pending', 'confirmed', 'waitlisted') THEN v_skipped := v_skipped + 1; CONTINUE; END IF;
      v_to := 'rejected';
      v_rejected := v_rejected + 1;
    END IF;
    UPDATE public.registrations SET status = v_to, reviewed_by = p_actor, reviewed_at = clock_timestamp() WHERE id = r.id;
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor,
      CASE WHEN v_decision = 'approve' THEN 'registration.approved' ELSE 'registration.rejected' END,
      jsonb_build_object('formId', f.id, 'from', r.status, 'status', v_to));
  END LOOP;
  RETURN jsonb_build_object('code', 'SUCCESS', 'approved', v_approved, 'waitlisted', v_waitlist, 'rejected', v_rejected,
    'full', v_full, 'skipped', v_skipped);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- Promotes the first person on a form's waitlist once the organizer has reached them, while a seat
-- is free (the event routine promote_waitlist does the same for an event).
CREATE FUNCTION private.form_promote(p_actor uuid, p_form uuid, p_registration uuid, p_contact_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_event uuid; r public.registrations%ROWTYPE; v_first uuid;
  v_state jsonb;
BEGIN
  IF p_contact_confirmed IS NOT TRUE THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_lock(p_actor, 'forms.review', f.committee_id) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_event := f.event_id;
  IF v_event IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = v_event FOR UPDATE; END IF;
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
  SELECT * INTO r FROM public.registrations WHERE id = p_registration AND form_id = f.id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF r.status = 'confirmed' THEN RETURN jsonb_build_object('code', 'SUCCESS'); END IF;
  IF r.status <> 'waitlisted' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;
  SELECT id INTO v_first FROM public.registrations WHERE form_id = f.id AND status = 'waitlisted'
    ORDER BY registered_at, id LIMIT 1;
  IF v_first <> r.id THEN RETURN jsonb_build_object('code', 'QUEUE_ORDER_CONFLICT'); END IF;
  v_state := private.form_state(f);
  IF (v_state ->> 'capacity') IS NOT NULL AND (v_state ->> 'confirmed')::integer >= (v_state ->> 'capacity')::integer THEN
    RETURN jsonb_build_object('code', 'CAPACITY_BELOW_COUNT');
  END IF;
  UPDATE public.registrations SET status = 'confirmed' WHERE id = r.id;
  INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, r.id, 'authenticated', p_actor, 'registration.promoted',
    jsonb_build_object('contactConfirmed', true, 'formId', f.id));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 7. Account erasure: answers, teams and files are personal data too
-- =============================================================================================

-- The 0042 definition, first removing the answers, team and files of the person's registrations
-- (the files' objects are queued for deletion) and anonymizing them where they are someone
-- else's team member.
CREATE OR REPLACE FUNCTION private.purge_member_data(p_user uuid, p_photo_bucket text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_emails text[] := private.person_emails(p_user); v_photo text;
  v_registrations integer; v_applications integer; v_requests integer; v_roster integer;
  v_verifications integer; v_leadership integer; v_appointments integer; v_certificates integer;
  v_answers integer; v_team_places integer;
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
  -- Registration forms (ADR 0046).
  DELETE FROM private.registration_answers WHERE registration_id IN (SELECT id FROM public.registrations
    WHERE member_id = p_user OR attendee_email = ANY (v_emails));
  GET DIAGNOSTICS v_answers = ROW_COUNT;
  DELETE FROM private.registration_teams WHERE registration_id IN (SELECT id FROM public.registrations
    WHERE member_id = p_user OR attendee_email = ANY (v_emails));
  DELETE FROM private.registration_uploads WHERE registration_id IN (SELECT id FROM public.registrations
    WHERE member_id = p_user OR attendee_email = ANY (v_emails));
  UPDATE private.registration_team_members SET member_id = NULL, name = 'Deleted member',
    email = 'deleted-' || registration_id || '-' || position || '@erased.invalid'
  WHERE member_id = p_user OR email = ANY (v_emails);
  GET DIAGNOSTICS v_team_places = ROW_COUNT;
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
    'appointmentsDeleted', v_appointments, 'certificatesRevoked', v_certificates,
    'formAnswersDeleted', v_answers, 'teamPlacesAnonymized', v_team_places);
END $$;

-- =============================================================================================
-- 8. Ownership and grants
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.form_text_ok(jsonb,integer,boolean)', 'private.form_text_present(jsonb)',
    'private.form_structure_valid(jsonb)', 'private.form_structure_problems(jsonb)',
    'private.form_condition_holds(jsonb,jsonb,text)', 'private.form_answers(jsonb,text,jsonb)',
    'private.form_template_settings_valid(jsonb)', 'private.event_create_form()', 'private.event_sync_form_committee()',
    'private.registration_form_default()', 'private.registration_upload_removed()',
    'private.form_can(uuid,text,uuid)', 'private.form_lock(uuid,text,uuid)',
    'private.form_context(private.registration_forms)', 'private.form_title(private.registration_forms)',
    'private.form_state(private.registration_forms)', 'private.form_settings_json(private.registration_forms)',
    'private.form_json(private.registration_forms,uuid)', 'private.form_summary_json(private.registration_forms)',
    'private.form_template_json(private.registration_templates,uuid)',
    'private.form_template_visible(private.registration_templates,uuid)',
    'private.form_apply_settings(uuid,jsonb)',
    'private.form_check_submission(private.registration_forms,jsonb,jsonb,text,uuid)',
    'private.form_store_submission(uuid,jsonb)', 'private.form_registration_json(public.registrations,boolean)',
    'private.form_register_core(uuid,uuid,inet,jsonb,boolean)', 'private.form_legacy_result(jsonb)',
    'private.form_public_json(private.registration_forms)',
    'private.forms_list(uuid,jsonb)', 'private.form_get(uuid,uuid)', 'private.form_for_event(uuid,uuid)',
    'private.form_create(uuid,jsonb)',
    'private.form_save(uuid,uuid,integer,jsonb)', 'private.form_publish(uuid,uuid,integer)',
    'private.form_set_status(uuid,uuid,text)', 'private.form_duplicate(uuid,uuid)', 'private.form_delete(uuid,uuid)',
    'private.form_templates_list(uuid,jsonb)', 'private.form_template_get(uuid,uuid)',
    'private.form_template_save(uuid,uuid,integer,jsonb)', 'private.form_template_set_status(uuid,uuid,text)',
    'private.form_template_duplicate(uuid,uuid,jsonb)', 'private.form_template_from_form(uuid,uuid,jsonb)',
    'private.form_register(uuid,uuid,inet,jsonb)', 'private.form_public(uuid)', 'private.event_form_summary(uuid)',
    'private.project_public_forms(uuid)',
    'private.form_upload_begin(uuid,uuid,inet,jsonb)', 'private.form_upload_ready(uuid)',
    'private.form_upload_file(uuid,uuid)', 'private.form_my_registration(uuid,uuid)',
    'private.form_update_answers(uuid,uuid,jsonb)', 'private.form_withdraw(uuid,uuid)',
    'private.form_responses(uuid,uuid,jsonb)', 'private.form_response(uuid,uuid)',
    'private.form_responses_export(uuid,uuid,jsonb)', 'private.form_review(uuid,uuid,jsonb)',
    'private.form_promote(uuid,uuid,uuid,boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.forms_list(uuid,jsonb)', 'private.form_get(uuid,uuid)', 'private.form_for_event(uuid,uuid)',
    'private.form_create(uuid,jsonb)',
    'private.form_save(uuid,uuid,integer,jsonb)', 'private.form_publish(uuid,uuid,integer)',
    'private.form_set_status(uuid,uuid,text)', 'private.form_duplicate(uuid,uuid)', 'private.form_delete(uuid,uuid)',
    'private.form_templates_list(uuid,jsonb)', 'private.form_template_get(uuid,uuid)',
    'private.form_template_save(uuid,uuid,integer,jsonb)', 'private.form_template_set_status(uuid,uuid,text)',
    'private.form_template_duplicate(uuid,uuid,jsonb)', 'private.form_template_from_form(uuid,uuid,jsonb)',
    'private.form_register(uuid,uuid,inet,jsonb)', 'private.form_public(uuid)', 'private.event_form_summary(uuid)',
    'private.project_public_forms(uuid)',
    'private.form_upload_begin(uuid,uuid,inet,jsonb)', 'private.form_upload_ready(uuid)',
    'private.form_upload_file(uuid,uuid)', 'private.form_my_registration(uuid,uuid)',
    'private.form_update_answers(uuid,uuid,jsonb)', 'private.form_withdraw(uuid,uuid)',
    'private.form_responses(uuid,uuid,jsonb)', 'private.form_response(uuid,uuid)',
    'private.form_responses_export(uuid,uuid,jsonb)', 'private.form_review(uuid,uuid,jsonb)',
    'private.form_promote(uuid,uuid,uuid,boolean)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

-- =============================================================================================
-- Self-check
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 57 THEN RAISE EXCEPTION '0057 self-check failed: version'; END IF;
  IF (SELECT count(*) FROM private.permission_catalog WHERE key LIKE 'forms.%') <> 8 THEN
    RAISE EXCEPTION '0057 self-check failed: permissions';
  END IF;
  IF EXISTS (SELECT 1 FROM public.events e WHERE NOT EXISTS (SELECT 1 FROM private.registration_forms f WHERE f.event_id = e.id))
     OR EXISTS (SELECT 1 FROM public.registrations WHERE form_id IS NULL OR form_version IS NULL)
     OR EXISTS (SELECT 1 FROM public.registrations r JOIN private.registration_forms f ON f.id = r.form_id
       WHERE f.event_id IS DISTINCT FROM r.event_id) THEN
    RAISE EXCEPTION '0057 self-check failed: event forms';
  END IF;
  IF (SELECT count(*) FROM private.registration_templates WHERE built_in AND status = 'published') <> 8
     OR EXISTS (SELECT 1 FROM private.registration_templates WHERE cardinality(private.form_structure_problems(structure)) > 0) THEN
    RAISE EXCEPTION '0057 self-check failed: templates';
  END IF;
  IF NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN ('private.registration_forms'::regclass,
       'private.registration_form_versions'::regclass, 'private.registration_templates'::regclass,
       'private.registration_answers'::regclass, 'private.registration_teams'::regclass,
       'private.registration_team_members'::regclass, 'private.registration_uploads'::regclass,
       'private.form_upload_attempts'::regclass))
     OR has_table_privilege('app_runtime', 'private.registration_forms', 'SELECT')
     OR has_table_privilege('app_runtime', 'private.registration_answers', 'SELECT') THEN
    RAISE EXCEPTION '0057 self-check failed: tables';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.form_register(uuid,uuid,inet,jsonb)', 'private.form_public(uuid)',
      'private.project_public_forms(uuid)', 'private.form_save(uuid,uuid,integer,jsonb)', 'private.form_review(uuid,uuid,jsonb)',
      'private.form_responses_export(uuid,uuid,jsonb)', 'private.register_event_guest(uuid,text,text,text,inet,text)',
      'private.register_event_member(uuid,uuid,text,inet)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0057 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('app_runtime', 'private.form_register_core(uuid,uuid,inet,jsonb,boolean)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.form_answers(jsonb,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '0057 self-check failed: internal routines';
  END IF;
  -- The answer rules on a known case: a hidden question is dropped, a visible required one demanded.
  IF private.form_answers('{"items": [{"id": "q_selfcheck1", "type": "yes_no", "required": true},
      {"id": "q_selfcheck2", "type": "short_text", "required": true,
       "condition": {"question": "q_selfcheck1", "op": "equals", "value": true}}]}'::jsonb, 'individual',
      '{"q_selfcheck1": false, "q_selfcheck2": "kept?"}'::jsonb)
     <> '{"problems": [], "answers": {"q_selfcheck1": false}}'::jsonb THEN
    RAISE EXCEPTION '0057 self-check failed: answers';
  END IF;
END $$;
