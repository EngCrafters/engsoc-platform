-- 0059: permanent certificate deletion, and event deletion once an event's certificates are gone
-- (owner request 2026-12-11, ADR 0048). Requires 0058.
--
-- 1. Permission certificates.delete, given to the administrator levels that already delete events
--    permanently (events.delete), with the same scope; groups receive it only when granted.
-- 2. cert_delete: permanently deletes selected certificates, or the ones the list's filters select,
--    each within the actor's scope, with an audit row per certificate. Revocation stays separate.
-- 3. An event whose issued certificates were all deleted can be deleted: its remaining (empty)
--    certificate batches go with it. Every other deletion rule stays.
-- 4. The issued list accepts the source "form" (batches of registration forms since 0058).

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 59 $$;

-- =============================================================================================
-- 1. Permission and audit
-- =============================================================================================

INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('certificates.delete', 'certificates', 'Delete certificates permanently',
    'Delete issued certificates for good: their records, download links and public verification. '
    || 'The audit history stays.', true, 170);

-- Who may already delete events permanently (by level) may delete certificates permanently.
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT access_level, 'certificates.delete', scope FROM private.access_level_permissions
  WHERE permission = 'events.delete'
  ON CONFLICT DO NOTHING;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) || ' OR action IN (''certificate.deleted''))';
END $$;

-- =============================================================================================
-- 2. Deleting certificates
-- =============================================================================================

-- The certificates the issued list's filters select, within what the actor may see (cert_list's
-- rule). The list and the deletion by filter use the same set.
CREATE FUNCTION private.cert_filtered_ids(p_actor uuid, p_status text, p_kind text, p_search text,
  p_batch uuid, p_event uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(c.id ORDER BY c.created_at DESC, c.id), '{}')
  FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id = c.batch_id
  WHERE ((c.committee_id IS NULL AND private.has_permission(p_actor, 'certificates.view'))
      OR c.committee_id = ANY (private.permission_committees(p_actor, 'certificates.view')))
    AND (p_status = 'all' OR c.status = p_status) AND (p_kind = 'all' OR b.kind = p_kind)
    AND (p_batch IS NULL OR c.batch_id = p_batch) AND (p_event IS NULL OR c.event_id = p_event)
    AND (p_search = '' OR position(lower(p_search) IN lower(c.number || ' ' || c.recipient_name || ' '
      || coalesce(c.recipient_email, '') || ' ' || coalesce(c.fields ->> 'activityName', ''))) > 0);
$$;

-- The issued list (0042), with the source "form" (0058) and through cert_filtered_ids.
CREATE OR REPLACE FUNCTION private.cert_list(p_actor uuid, p_status text, p_kind text, p_search text, p_batch uuid,
  p_event uuid, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids uuid[]; v_rows jsonb;
BEGIN
  IF NOT private.has_any_permission(p_actor, 'certificates.view') THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_status IS NULL OR p_status NOT IN ('all', 'processing', 'issued', 'failed', 'revoked')
     OR p_kind IS NULL OR p_kind NOT IN ('all', 'event', 'project', 'individual', 'bulk', 'automatic', 'form')
     OR p_search IS NULL OR char_length(p_search) > 120 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_ids := private.cert_filtered_ids(p_actor, p_status, p_kind, p_search, p_batch, p_event);
  SELECT coalesce(jsonb_agg(private.cert_row_json(v) ORDER BY v.created_at DESC, v.id), '[]') INTO v_rows
  FROM (SELECT c.* FROM private.issued_certificates c WHERE c.id = ANY (v_ids)
    ORDER BY c.created_at DESC, c.id OFFSET p_offset LIMIT 51) v;
  RETURN jsonb_build_object('code', 'SUCCESS', 'rows', v_rows, 'total', cardinality(v_ids));
END $$;

-- Deletes certificates for good: `{"ids": [...]}` (at most 1,000), or `{"filter": {status, kind,
-- search, batch, event}, "expected": n}`, the list's filters with the number the organizer
-- confirmed (refused as COUNT_CHANGED when the filters now select another number). Each
-- certificate needs certificates.delete in its scope (the Society's for Society certificates); one
-- the actor can't see is reported as not found, one they may see but not delete as forbidden, and
-- the others are deleted together. Removes the record, its download links and its verification;
-- a reissue chain loses only the link to it. The audit keeps the history and a deletion row.
CREATE FUNCTION private.cert_delete(p_actor uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids uuid[]; v_filter jsonb; v_expected integer; c private.issued_certificates%ROWTYPE; v_kind text;
  v_deleted integer := 0; v_numbers jsonb := '[]'; v_skipped jsonb := '[]';
BEGIN
  IF p_actor IS NULL OR NOT private.has_any_permission(p_actor, 'certificates.delete') THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_spec) k
       WHERE k NOT IN ('ids', 'filter', 'expected')) OR (p_spec ? 'ids') = (p_spec ? 'filter') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF p_spec ? 'ids' THEN
    IF jsonb_typeof(p_spec -> 'ids') <> 'array' OR jsonb_array_length(p_spec -> 'ids') NOT BETWEEN 1 AND 1000 THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'ids'); END IF;
    v_ids := ARRAY(SELECT DISTINCT x::uuid FROM jsonb_array_elements_text(p_spec -> 'ids') x);
  ELSE
    v_filter := p_spec -> 'filter';
    IF jsonb_typeof(v_filter) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_filter) k
         WHERE k NOT IN ('status', 'kind', 'search', 'batch', 'event'))
       OR jsonb_typeof(p_spec -> 'expected') <> 'number' THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'filter'); END IF;
    v_expected := (p_spec ->> 'expected')::integer;
    IF coalesce(v_filter ->> 'status', 'all') NOT IN ('all', 'processing', 'issued', 'failed', 'revoked')
       OR coalesce(v_filter ->> 'kind', 'all') NOT IN ('all', 'event', 'project', 'individual', 'bulk', 'automatic', 'form')
       OR char_length(coalesce(v_filter ->> 'search', '')) > 120 OR v_expected NOT BETWEEN 1 AND 1000 THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'filter'); END IF;
    v_ids := private.cert_filtered_ids(p_actor, coalesce(v_filter ->> 'status', 'all'),
      coalesce(v_filter ->> 'kind', 'all'), coalesce(v_filter ->> 'search', ''),
      nullif(v_filter ->> 'batch', '')::uuid, nullif(v_filter ->> 'event', '')::uuid);
    IF cardinality(v_ids) > 1000 THEN RETURN jsonb_build_object('code', 'TOO_MANY', 'count', cardinality(v_ids)); END IF;
    IF cardinality(v_ids) <> v_expected THEN
      RETURN jsonb_build_object('code', 'COUNT_CHANGED', 'count', cardinality(v_ids)); END IF;
  END IF;
  -- Holds the actor's grants for the rest of the transaction, as every permission check does.
  PERFORM private.lock_permission(p_actor, 'certificates.delete');
  v_skipped := coalesce((SELECT jsonb_agg(jsonb_build_object('id', i, 'reason', 'NOT_FOUND'))
    FROM unnest(v_ids) i WHERE NOT EXISTS (SELECT 1 FROM private.issued_certificates WHERE id = i)), '[]');
  FOR c IN SELECT * FROM private.issued_certificates WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE LOOP
    IF NOT private.cert_visible(p_actor, c.committee_id) THEN
      v_skipped := v_skipped || jsonb_build_object('id', c.id, 'reason', 'NOT_FOUND'); CONTINUE; END IF;
    IF NOT private.cert_can(p_actor, 'certificates.delete', c.committee_id) THEN
      v_skipped := v_skipped || jsonb_build_object('id', c.id, 'number', c.number, 'reason', 'FORBIDDEN'); CONTINUE; END IF;
    SELECT kind INTO v_kind FROM private.certificate_batches WHERE id = c.batch_id;
    -- A reissue keeps its own record; only its link to this one goes.
    UPDATE private.issued_certificates SET replaced_by_id = NULL WHERE replaced_by_id = c.id;
    UPDATE private.issued_certificates SET replaces_id = NULL WHERE replaces_id = c.id;
    DELETE FROM private.certificate_links WHERE certificate_id = c.id;
    PERFORM private.cert_audit(p_actor, 'certificate.deleted', c.committee_id, c.event_id, c.registration_id,
      jsonb_build_object('certificateId', c.id, 'number', c.number, 'status', c.status, 'batchId', c.batch_id,
        'source', v_kind, 'role', c.role, 'external', c.member_id IS NULL, 'formId', c.form_id,
        'projectId', c.project_id, 'issuedAt', c.issued_at, 'bulk', cardinality(v_ids) > 1));
    DELETE FROM private.issued_certificates WHERE id = c.id;
    v_deleted := v_deleted + 1;
    v_numbers := v_numbers || to_jsonb(c.number);
  END LOOP;
  RETURN jsonb_build_object('code', 'SUCCESS', 'deleted', v_deleted, 'numbers', v_numbers, 'skipped', v_skipped);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  RETURN jsonb_build_object('code', 'VALIDATION_ERROR');
END $$;

-- A certificate's detail also says whether the actor may delete it.
CREATE OR REPLACE FUNCTION private.cert_get(p_actor uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.issued_certificates%ROWTYPE;
BEGIN
  SELECT * INTO c FROM private.issued_certificates WHERE id = p_id;
  IF NOT FOUND OR NOT private.cert_visible(p_actor, c.committee_id) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'certificate', private.cert_row_json(c), 'render', private.cert_render_json(c),
    'canRevoke', private.cert_can(p_actor, 'certificates.revoke', c.committee_id),
    'canDelete', private.cert_can(p_actor, 'certificates.delete', c.committee_id),
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('occurredAt', a.occurred_at, 'action', a.action, 'details', a.changes,
        'actor', CASE WHEN a.actor_kind = 'authenticated' THEN coalesce(m.full_name, u.email) END) ORDER BY a.occurred_at DESC), '[]')
      FROM private.uc02_audit a LEFT JOIN public.members m ON m.id = a.actor_user_id
      LEFT JOIN private.access_auth_users u ON u.id = a.actor_user_id
      WHERE a.action LIKE 'certificate.%' AND a.changes ->> 'certificateId' = p_id::text));
END $$;

-- =============================================================================================
-- 3. Deleting an event whose certificates were deleted
-- =============================================================================================

-- What permanent deletion would remove (0032, 0042). Only certificates block it now: issued ones,
-- and the unused legacy table's; the batches left without certificates go with the event.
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
    + (SELECT count(*) FROM private.issued_certificates ic WHERE ic.event_id = p_event
        OR ic.batch_id IN (SELECT id FROM private.certificate_batches WHERE event_id = p_event)) AS n,
    (SELECT count(*) FROM private.certificate_batches cb WHERE cb.event_id = p_event) AS batches)
  SELECT jsonb_build_object('id', e.id, 'title', e.title, 'confirmation', e.title,
    'committeeId', e.committee_id, 'committee', (SELECT name FROM public.committees WHERE id = e.committee_id),
    'status', e.status, 'archived', e.archived_at IS NOT NULL, 'eventDate', e.event_date,
    'registrations', r.total, 'confirmed', r.confirmed, 'waitlisted', r.waitlisted,
    'attended', r.attended, 'memberRegistrations', r.members,
    'checkinSessions', (SELECT count(*) FROM private.event_checkin_sessions WHERE event_id = p_event),
    'coverImage', e.cover_image_key IS NOT NULL, 'certificates', cert.n, 'certificateBatches', cert.batches,
    'auditEntries', (SELECT count(*) FROM private.uc02_audit WHERE event_id = p_event),
    'blockers', to_jsonb(array_remove(ARRAY[
      CASE WHEN e.archived_at IS NULL AND e.status <> 'draft' THEN 'EVENT_ACTIVE' END,
      CASE WHEN e.archived_at IS NULL AND e.status = 'draft' AND r.total > 0 THEN 'EVENT_HAS_REGISTRATIONS' END,
      CASE WHEN cert.n > 0 THEN 'CERTIFICATES_EXIST' END], NULL)))
  FROM e, r, cert
$$;

-- Permanent event deletion (0035), also removing the event's certificate batches once no
-- certificate is left. The batches are locked first, so no certificate can join them meanwhile,
-- and the certificates counted again under that lock.
CREATE OR REPLACE FUNCTION private.delete_event_permanently(p_actor uuid, p_event uuid, p_confirmation text,
  p_cover_bucket text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v jsonb;
BEGIN
  IF NOT private.lock_record_permission(p_actor, 'events.delete', (SELECT committee_id FROM public.events WHERE id = p_event)) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  -- Registration, check-in and lifecycle routines all lock the event row, so they finish first.
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF btrim(coalesce(p_confirmation, '')) <> btrim(e.title) THEN
    RETURN jsonb_build_object('code', 'CONFIRMATION_MISMATCH'); END IF;
  PERFORM 1 FROM private.certificate_batches WHERE event_id = p_event FOR UPDATE;
  v := private.event_deletion_summary(p_event);
  IF jsonb_array_length(v -> 'blockers') > 0 THEN
    RETURN jsonb_build_object('code', 'BLOCKED', 'blockers', v -> 'blockers', 'certificates', v -> 'certificates'); END IF;
  IF e.cover_image_key IS NOT NULL THEN
    IF NOT coalesce(private.storage_bucket_valid(p_cover_bucket), false) THEN
      RETURN jsonb_build_object('code', 'STORAGE_UNAVAILABLE'); END IF;
    INSERT INTO private.membership_storage_deletions (storage_bucket, storage_key, reason)
    VALUES (p_cover_bucket, e.cover_image_key, 'record_deleted') ON CONFLICT (storage_bucket, storage_key) DO NOTHING;
  END IF;
  DELETE FROM private.certificate_batches WHERE event_id = p_event;
  DELETE FROM private.event_checkin_sessions WHERE event_id = p_event;
  DELETE FROM public.registrations WHERE event_id = p_event;
  DELETE FROM public.events WHERE id = p_event;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, p_event, 'authenticated', p_actor, 'event.deleted', jsonb_build_object(
    'title', e.title, 'status', e.status, 'archived', e.archived_at IS NOT NULL,
    'registrations', v -> 'registrations', 'attended', v -> 'attended',
    'coverQueued', e.cover_image_key IS NOT NULL, 'certificateBatches', v -> 'certificateBatches'));
  RETURN jsonb_build_object('code', 'SUCCESS', 'registrations', v -> 'registrations');
END $$;

-- =============================================================================================
-- 4. Ownership, grants and self-check
-- =============================================================================================

DO $$ DECLARE v_fn regprocedure; BEGIN
  FOR v_fn IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname IN ('cert_filtered_ids', 'cert_delete') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  GRANT EXECUTE ON FUNCTION private.cert_delete(uuid, jsonb) TO app_runtime;
END $$;

DO $$ DECLARE v_fn text; BEGIN
  IF private.core_schema_version() <> 59 THEN RAISE EXCEPTION '0059 self-check failed: version'; END IF;
  IF NOT EXISTS (SELECT 1 FROM private.permission_catalog WHERE key = 'certificates.delete' AND scopable)
     OR EXISTS (SELECT 1 FROM private.access_level_permissions a WHERE a.permission = 'events.delete'
       AND NOT EXISTS (SELECT 1 FROM private.access_level_permissions b WHERE b.access_level = a.access_level
         AND b.permission = 'certificates.delete' AND b.scope = a.scope))
     OR EXISTS (SELECT 1 FROM private.access_level_permissions WHERE permission = 'certificates.delete'
       AND access_level NOT IN (SELECT access_level FROM private.access_level_permissions WHERE permission = 'events.delete'))
     OR EXISTS (SELECT 1 FROM private.group_permissions WHERE permission = 'certificates.delete') THEN
    RAISE EXCEPTION '0059 self-check failed: permission';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['private.cert_delete(uuid,jsonb)', 'private.cert_list(uuid,text,text,text,uuid,uuid,integer)',
      'private.cert_get(uuid,uuid)', 'private.delete_event_permanently(uuid,uuid,text,text)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_fn::regprocedure
          AND pg_get_userbyid(p.proowner) = 'uc02_routine_owner' AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp'])
       OR NOT has_function_privilege('app_runtime', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0059 self-check failed: %', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('app_runtime', 'private.cert_filtered_ids(uuid,text,text,text,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0059 self-check failed: internal routine';
  END IF;
END $$;
