-- 0050: real email delivery through Resend (owner request 2026-12-02, ADR 0040). Requires 0049.
--
-- 1. The provider send ledger (private.email_provider_sends): one row per message the senders are
--    about to hand to the provider, kept 30 days. A row is reserved before a message is claimed
--    and becomes 'accepted' with the provider's message id, or is deleted if the provider did not
--    accept it. Counting the rows of the last 24 hours keeps the Email Centre, certificate emails
--    and event notices together within the daily budget (the provider's daily limit less the
--    share kept for Supabase Auth's own emails), so a message over the budget stays queued instead
--    of spending its attempts.
-- 2. A pause (private.email_provider_state): when the provider reports its quota used up or
--    refuses the configuration, every sender waits until the pause ends.
-- 3. Provider events (the signed webhook): delivered, bounced and complained, for every sender.
--    Campaign deliveries keep using private.email_record_event; bounces and complaints suppress the
--    address for every sender.
-- 4. The Email Centre's provider status: usage, the queue and recent outcomes, for any holder of an
--    Email Centre permission. Counts only, never addresses.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 50 $$;

-- =============================================================================================
-- 1. Tables
-- =============================================================================================

CREATE TABLE private.email_provider_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'accepted')),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text CHECK (source IS NULL OR source IN ('campaign', 'certificate', 'notice', 'test')),
  source_id uuid,
  -- The address the provider accepted the message for (a member's address can change later).
  email text CHECK (email IS NULL OR (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254)),
  provider_message_id text UNIQUE
    CHECK (provider_message_id IS NULL OR char_length(provider_message_id) BETWEEN 1 AND 200),
  accepted_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  event_detail text CHECK (event_detail IS NULL OR char_length(event_detail) <= 300),
  CHECK ((status = 'accepted') = (provider_message_id IS NOT NULL AND accepted_at IS NOT NULL
    AND source IS NOT NULL AND email IS NOT NULL))
);
CREATE INDEX email_provider_sends_window_idx ON private.email_provider_sends (reserved_at);
COMMENT ON TABLE private.email_provider_sends IS
  'Messages handed (or about to be handed) to the email provider: the daily budget, and delivery events for every sender. Rows older than 30 days are deleted.';

CREATE TABLE private.email_provider_state (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  paused_until timestamptz,
  pause_reason text CHECK (pause_reason IS NULL OR char_length(pause_reason) <= 300),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO private.email_provider_state (id) VALUES (true);
COMMENT ON TABLE private.email_provider_state IS
  'One row: until when every sender waits after the provider reported its quota used up or refused the configuration.';

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.email_provider_sends', 'private.email_provider_state'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- =============================================================================================
-- 2. The daily budget (the senders run without an actor, after Core authorized the worker)
-- =============================================================================================

-- Reserves up to p_count sends within p_budget for any 24 hours. One reservation at a time, so
-- concurrent senders never exceed the budget together. Returns the slots granted, and when the
-- budget is full, when the next one frees.
CREATE FUNCTION private.email_reserve_sends(p_count integer, p_budget integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_used integer; v_grant integer; v_slots jsonb := '[]'::jsonb; v_id uuid; v_next timestamptz;
  v_state private.email_provider_state%ROWTYPE;
BEGIN
  IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 100 OR p_budget IS NULL OR p_budget NOT BETWEEN 1 AND 100000 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('private.email_provider_sends'));
  DELETE FROM private.email_provider_sends WHERE reserved_at < clock_timestamp() - interval '30 days';
  SELECT * INTO v_state FROM private.email_provider_state WHERE id;
  IF v_state.paused_until IS NOT NULL AND v_state.paused_until > clock_timestamp() THEN
    RETURN jsonb_build_object('code', 'PAUSED', 'slots', '[]'::jsonb, 'pausedUntil', v_state.paused_until,
      'pauseReason', v_state.pause_reason);
  END IF;
  SELECT count(*) INTO v_used FROM private.email_provider_sends
    WHERE reserved_at > clock_timestamp() - interval '24 hours';
  v_grant := greatest(0, least(p_count, p_budget - v_used));
  FOR i IN 1..v_grant LOOP
    INSERT INTO private.email_provider_sends DEFAULT VALUES RETURNING id INTO v_id;
    v_slots := v_slots || to_jsonb(v_id);
  END LOOP;
  IF v_grant < p_count THEN
    -- Capacity frees when the oldest counted send leaves the 24-hour window.
    SELECT reserved_at + interval '24 hours' INTO v_next FROM private.email_provider_sends
      WHERE reserved_at > clock_timestamp() - interval '24 hours'
      ORDER BY reserved_at OFFSET greatest(0, v_used + v_grant - p_budget) LIMIT 1;
  END IF;
  RETURN jsonb_build_object('code', CASE WHEN v_grant = 0 THEN 'LIMIT_REACHED' ELSE 'SUCCESS' END,
    'slots', v_slots, 'used', v_used + v_grant, 'nextSlotAt', v_next);
END $$;

-- A reserved slot becomes the provider's accepted message, or is freed (no provider id: the
-- provider did not accept, so it does not count). A repeat the provider recognised by its
-- idempotency key returns the first message's id: that sent nothing new, so its slot is freed.
CREATE FUNCTION private.email_settle_send(p_slot uuid, p_source text, p_source_id uuid, p_email text,
  p_provider_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, '')));
BEGIN
  IF p_slot IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF nullif(btrim(coalesce(p_provider_id, '')), '') IS NULL THEN
    DELETE FROM private.email_provider_sends WHERE id = p_slot AND status = 'reserved';
    RETURN jsonb_build_object('code', 'SUCCESS', 'released', true);
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('campaign', 'certificate', 'notice', 'test')
     OR char_length(v_email) NOT BETWEEN 3 AND 254 OR char_length(p_provider_id) > 200 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  IF EXISTS (SELECT 1 FROM private.email_provider_sends WHERE provider_message_id = p_provider_id) THEN
    DELETE FROM private.email_provider_sends WHERE id = p_slot AND status = 'reserved';
    RETURN jsonb_build_object('code', 'SUCCESS', 'duplicate', true);
  END IF;
  UPDATE private.email_provider_sends SET status = 'accepted', source = p_source, source_id = p_source_id,
    email = v_email, provider_message_id = p_provider_id, accepted_at = clock_timestamp()
    WHERE id = p_slot AND status = 'reserved';
  IF NOT FOUND THEN
    -- The slot was purged (older than 30 days) or already used: record the send on its own.
    INSERT INTO private.email_provider_sends (status, source, source_id, email, provider_message_id, accepted_at)
    VALUES ('accepted', p_source, p_source_id, v_email, p_provider_id, clock_timestamp());
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Frees slots that were reserved but never used (fewer messages were due than reserved).
CREATE FUNCTION private.email_release_sends(p_slots jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_slots IS NULL OR jsonb_typeof(p_slots) <> 'array' OR jsonb_array_length(p_slots) > 100
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_slots) e WHERE jsonb_typeof(e) <> 'string'
       OR NOT (e #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  DELETE FROM private.email_provider_sends WHERE status = 'reserved'
    AND id IN (SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(p_slots) e);
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Every sender waits until p_until (at most a week ahead); an earlier pause is never shortened.
CREATE FUNCTION private.email_pause_sending(p_until timestamptz, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_until IS NULL OR p_until <= clock_timestamp() OR p_until > clock_timestamp() + interval '7 days' THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  UPDATE private.email_provider_state SET
    pause_reason = CASE WHEN paused_until IS NULL OR paused_until <= clock_timestamp() OR p_until >= paused_until
      THEN left(nullif(btrim(coalesce(p_reason, '')), ''), 300) ELSE pause_reason END,
    paused_until = CASE WHEN paused_until IS NULL OR paused_until <= clock_timestamp() THEN p_until
      ELSE greatest(paused_until, p_until) END,
    updated_at = clock_timestamp()
    WHERE id;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 3. Provider events (Core verified the webhook's signature first)
-- =============================================================================================

CREATE FUNCTION private.email_record_provider_event(p_provider_id text, p_event text, p_detail text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s private.email_provider_sends%ROWTYPE; v_detail text := left(nullif(btrim(coalesce(p_detail, '')), ''), 300);
BEGIN
  IF p_event IS NULL OR p_event NOT IN ('delivered', 'bounced', 'complained')
     OR nullif(btrim(coalesce(p_provider_id, '')), '') IS NULL OR char_length(p_provider_id) > 200 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  SELECT * INTO s FROM private.email_provider_sends WHERE provider_message_id = p_provider_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Sent before this ledger existed: a campaign delivery records it on its own (or NOT_FOUND).
    RETURN private.email_record_event(p_provider_id, p_event, v_detail);
  END IF;
  -- The provider repeats webhooks: each event counts once.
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
    -- The campaign delivery's own status, its suppression and audit row (ADR 0028).
    PERFORM private.email_record_event(p_provider_id, p_event, v_detail);
  ELSIF p_event IN ('bounced', 'complained') THEN
    INSERT INTO private.email_suppressions (email, reason, detail) VALUES (s.email, p_event, v_detail)
    ON CONFLICT (email) DO NOTHING;
    INSERT INTO private.uc02_audit (committee_id, actor_kind, actor_user_id, action, changes)
    VALUES (NULL, 'migration', NULL, 'email.suppressed', jsonb_build_object('source', s.source,
      'sourceId', s.source_id, 'reason', p_event));
  END IF;
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 4. The Email Centre's provider status (any Email Centre permission; counts only)
-- =============================================================================================

CREATE FUNCTION private.email_provider_status(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_now timestamptz := clock_timestamp(); v_state private.email_provider_state%ROWTYPE;
BEGIN
  IF p_actor IS NULL OR NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO v_state FROM private.email_provider_state WHERE id;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'used24h', (SELECT count(*) FROM private.email_provider_sends WHERE reserved_at > v_now - interval '24 hours'),
    'oldestExpiresAt', (SELECT min(reserved_at) + interval '24 hours' FROM private.email_provider_sends
      WHERE reserved_at > v_now - interval '24 hours'),
    'pausedUntil', CASE WHEN v_state.paused_until > v_now THEN v_state.paused_until END,
    'pauseReason', CASE WHEN v_state.paused_until > v_now THEN v_state.pause_reason END,
    'last24h', (SELECT jsonb_build_object('accepted', count(*), 'delivered', count(delivered_at),
        'bounced', count(bounced_at), 'complained', count(complained_at))
      FROM private.email_provider_sends WHERE status = 'accepted' AND accepted_at > v_now - interval '24 hours'),
    'last7d', (SELECT jsonb_build_object('accepted', count(*), 'delivered', count(delivered_at),
        'bounced', count(bounced_at), 'complained', count(complained_at))
      FROM private.email_provider_sends WHERE status = 'accepted' AND accepted_at > v_now - interval '7 days'),
    'queued', jsonb_build_object(
      'campaigns', (SELECT count(*) FROM private.email_deliveries d JOIN private.email_campaigns c ON c.id = d.campaign_id
        WHERE d.status IN ('pending', 'sending') AND c.status IN ('queued', 'sending')),
      'certificates', (SELECT count(*) FROM private.issued_certificates
        WHERE status = 'issued' AND email_status = 'queued'),
      'notices', (SELECT count(*) FROM private.event_change_notices WHERE status IN ('pending', 'sending'))),
    'failed', jsonb_build_object(
      'campaigns', (SELECT count(*) FROM private.email_deliveries WHERE status = 'failed'
        AND failed_at > v_now - interval '7 days'),
      'certificates', (SELECT count(*) FROM private.issued_certificates WHERE email_status = 'failed'),
      'notices', (SELECT count(*) FROM private.event_change_notices WHERE status = 'failed'
        AND updated_at > v_now - interval '7 days')));
END $$;

-- =============================================================================================
-- Ownership and privileges: every routine runs as uc02_routine_owner; app_runtime executes them.
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.email_reserve_sends(integer,integer)', 'private.email_settle_send(uuid,text,uuid,text,text)',
    'private.email_release_sends(jsonb)', 'private.email_pause_sending(timestamptz,text)',
    'private.email_record_provider_event(text,text,text)', 'private.email_provider_status(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 50
     OR (SELECT count(*) FROM private.email_provider_state) <> 1
     OR NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN
          ('private.email_provider_sends'::regclass, 'private.email_provider_state'::regclass))
     OR has_table_privilege('app_runtime', 'private.email_provider_sends', 'SELECT')
     OR has_table_privilege('app_runtime', 'private.email_provider_state', 'SELECT')
     OR has_function_privilege('anon', 'private.email_reserve_sends(integer,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.email_record_provider_event(text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_reserve_sends(integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_record_provider_event(text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_provider_status(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0050 self-check failed';
  END IF;
END $$;
