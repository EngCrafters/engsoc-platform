-- 0063: importing Google Forms into registration forms (owner request 2026-12-11, ADR 0052).
-- Requires 0062.
--
-- An administrator imports a Google Form's structure into a new form (a draft) or into an existing
-- form's working copy, appending or replacing its questions. The structure is checked as every
-- working copy is; questions that already have answers are kept unless the administrator removes
-- them explicitly, and an import never changes or reuses a question that has answers. Importing
-- never publishes. No new table or column.
--
-- 1. The audit action form.imported.
-- 2. form_answered_questions (internal), form_import_context and form_import.
-- 3. Ownership, grants and self-check.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 63 $$;

-- =============================================================================================
-- 1. Audit action
-- =============================================================================================

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action = ''form.imported'')';
END $$;

-- =============================================================================================
-- 2. Routines
-- =============================================================================================

-- The questions of a form that have answers, with how many (every version, every registration).
CREATE FUNCTION private.form_answered_questions(p_form uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(q.question_id, q.n), '{}'::jsonb)
  FROM (SELECT a.question_id, count(*)::integer AS n FROM private.registration_answers a
    JOIN public.registrations r ON r.id = a.registration_id
    WHERE r.form_id = p_form GROUP BY a.question_id) q;
$$;

-- What the import page needs about an existing form: the form and which questions have answers.
-- forms.edit for the form's owner, as for saving it.
CREATE FUNCTION private.form_import_context(p_actor uuid, p_form uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE;
BEGIN
  SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
  IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND');
  END IF;
  IF NOT private.form_can(p_actor, 'forms.edit', f.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN');
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'form', private.form_json(f, p_actor),
    'answered', private.form_answered_questions(f.id));
END $$;

-- Saves an import. p_form NULL creates a new form (spec.create: committeeId, projectId, titleEn,
-- titleAr; forms.create, as form_create) with the imported working copy; otherwise the form's
-- working copy becomes spec.draft (forms.edit, the revision the page read). spec.details may set
-- the title and description. spec.source and spec.summary describe the import for the audit.
-- An answered question may leave the working copy only with spec.removeAnswered, and is never
-- changed or given back under its ID. Everything happens in one transaction or not at all.
CREATE FUNCTION private.form_import(p_actor uuid, p_form uuid, p_revision integer, p_spec jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f private.registration_forms%ROWTYPE; v_result jsonb; v_id uuid; v_mode text;
  v_answered jsonb := '{}'::jsonb; v_removed text[] := '{}'; v_changed text[] := '{}';
  v_details jsonb; v_draft jsonb; v_remove boolean;
BEGIN
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('mode', 'create', 'draft', 'details', 'removeAnswered', 'source', 'summary'))
     OR p_spec ->> 'mode' IS NULL OR p_spec ->> 'mode' NOT IN ('new', 'append', 'replace')
     OR (p_spec ? 'removeAnswered' AND jsonb_typeof(p_spec -> 'removeAnswered') <> 'boolean')
     OR (p_spec ? 'details' AND (jsonb_typeof(p_spec -> 'details') <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(p_spec -> 'details') d
         WHERE d.key NOT IN ('titleEn', 'titleAr', 'descriptionEn', 'descriptionAr')
           OR jsonb_typeof(d.value) <> 'string')))
     OR jsonb_typeof(p_spec -> 'source') IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec -> 'source') k WHERE k NOT IN ('kind', 'formId', 'title'))
     OR p_spec -> 'source' ->> 'kind' IS NULL
     OR p_spec -> 'source' ->> 'kind' NOT IN ('google_api', 'google_public', 'json')
     OR char_length(coalesce(p_spec -> 'source' ->> 'formId', '')) > 200
     OR char_length(coalesce(p_spec -> 'source' ->> 'title', '')) > 300
     OR (p_spec ? 'summary' AND (jsonb_typeof(p_spec -> 'summary') <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(p_spec -> 'summary') s
         WHERE s.key NOT IN ('imported', 'leftOut', 'partial', 'unsupported', 'duplicates')
           OR jsonb_typeof(s.value) <> 'number' OR (s.value #>> '{}')::numeric NOT BETWEEN 0 AND 10000
           OR (s.value #>> '{}')::numeric <> trunc((s.value #>> '{}')::numeric)))) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
  END IF;
  v_mode := p_spec ->> 'mode';
  v_draft := p_spec -> 'draft';
  v_details := coalesce(p_spec -> 'details', '{}'::jsonb);
  v_remove := coalesce((p_spec ->> 'removeAnswered')::boolean, false);
  IF v_draft IS NULL OR NOT private.form_structure_valid(v_draft) THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'draft');
  END IF;

  IF p_form IS NULL THEN
    -- A new form: created exactly as form_create does (its checks and audit), then filled.
    IF v_mode <> 'new' OR jsonb_typeof(p_spec -> 'create') IS DISTINCT FROM 'object' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
    END IF;
    v_result := private.form_create(p_actor, p_spec -> 'create');
    IF v_result ->> 'code' <> 'SUCCESS' THEN RETURN v_result; END IF;
    v_id := (v_result ->> 'id')::uuid;
    SELECT * INTO f FROM private.registration_forms WHERE id = v_id FOR UPDATE;
  ELSE
    IF v_mode NOT IN ('append', 'replace') OR p_spec ? 'create' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
    END IF;
    SELECT * INTO f FROM private.registration_forms WHERE id = p_form;
    IF NOT FOUND OR NOT private.form_can(p_actor, 'forms.view', f.committee_id) THEN
      RETURN jsonb_build_object('code', 'NOT_FOUND');
    END IF;
    IF NOT private.form_lock(p_actor, 'forms.edit', f.committee_id) THEN
      RETURN jsonb_build_object('code', 'FORBIDDEN');
    END IF;
    IF f.event_id IS NOT NULL THEN PERFORM 1 FROM public.events WHERE id = f.event_id FOR UPDATE; END IF;
    SELECT * INTO f FROM private.registration_forms WHERE id = p_form FOR UPDATE;
    IF f.revision IS DISTINCT FROM p_revision THEN
      RETURN jsonb_build_object('code', 'STALE_REVISION', 'revision', f.revision);
    END IF;
    IF f.status = 'archived' THEN RETURN jsonb_build_object('code', 'INVALID_TRANSITION'); END IF;

    -- Registrations are serialized on the form row, so no answer can arrive while this runs.
    v_answered := private.form_answered_questions(f.id);
    SELECT coalesce(array_agg(o.item ->> 'id' ORDER BY o.ord), '{}') INTO v_removed
    FROM jsonb_array_elements(f.draft -> 'items') WITH ORDINALITY o(item, ord)
    WHERE v_answered ? (o.item ->> 'id')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_draft -> 'items') n WHERE n ->> 'id' = o.item ->> 'id');
    IF cardinality(v_removed) > 0 AND NOT v_remove THEN
      RETURN jsonb_build_object('code', 'ANSWERED_QUESTIONS', 'questions', to_jsonb(v_removed));
    END IF;
    -- An answered question stays exactly as it is, and an ID that has answers is never reused.
    SELECT coalesce(array_agg(n ->> 'id'), '{}') INTO v_changed
    FROM jsonb_array_elements(v_draft -> 'items') n
    WHERE v_answered ? (n ->> 'id')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(f.draft -> 'items') o
        WHERE o ->> 'id' = n ->> 'id' AND o = n);
    IF cardinality(v_changed) > 0 THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'draft', 'reason', 'answered_question_changed',
        'questions', to_jsonb(v_changed));
    END IF;
  END IF;

  UPDATE private.registration_forms SET
    draft = v_draft,
    title_en = CASE WHEN v_details ? 'titleEn' THEN btrim(v_details ->> 'titleEn') ELSE title_en END,
    title_ar = CASE WHEN v_details ? 'titleAr' THEN btrim(v_details ->> 'titleAr') ELSE title_ar END,
    description_en = CASE WHEN v_details ? 'descriptionEn' THEN btrim(v_details ->> 'descriptionEn') ELSE description_en END,
    description_ar = CASE WHEN v_details ? 'descriptionAr' THEN btrim(v_details ->> 'descriptionAr') ELSE description_ar END,
    revision = revision + 1, updated_by = p_actor, updated_at = clock_timestamp()
  WHERE id = f.id RETURNING * INTO f;
  -- A form without an event keeps a title in at least one language.
  IF f.event_id IS NULL AND btrim(f.title_en) = '' AND btrim(f.title_ar) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (f.committee_id, f.event_id, 'authenticated', p_actor, 'form.imported', jsonb_build_object(
    'formId', f.id, 'revision', f.revision, 'mode', v_mode, 'created', p_form IS NULL,
    'source', p_spec -> 'source', 'summary', coalesce(p_spec -> 'summary', '{}'::jsonb),
    'questions', (SELECT count(*) FROM jsonb_array_elements(v_draft -> 'items') n
      WHERE n ->> 'type' NOT IN ('section', 'description', 'page_break')),
    'removedAnswered', to_jsonb(v_removed),
    'detailsChanged', v_details <> '{}'::jsonb));
  RETURN jsonb_build_object('code', 'SUCCESS', 'id', f.id, 'form', private.form_json(f, p_actor));
EXCEPTION
  WHEN invalid_text_representation OR check_violation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- =============================================================================================
-- 3. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname IN ('form_answered_questions', 'form_import_context', 'form_import') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.form_import_context(uuid, uuid) TO app_runtime;
  GRANT EXECUTE ON FUNCTION private.form_import(uuid, uuid, integer, jsonb) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 63 THEN RAISE EXCEPTION '0063 self-check failed: version'; END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.form_import_context(uuid,uuid)',
      'private.form_import(uuid,uuid,integer,jsonb)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0063 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('app_runtime', 'private.form_answered_questions(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0063 self-check failed: internal routine';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'private.uc02_audit'::regclass
       AND conname = 'uc02_audit_action_check' AND pg_get_constraintdef(oid) LIKE '%form.imported%') THEN
    RAISE EXCEPTION '0063 self-check failed: audit action';
  END IF;
END $$;
