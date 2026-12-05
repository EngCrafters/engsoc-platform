-- 0052: event communications (owner request 2026-12-05, ADR 0042). Requires 0051.
--
-- 1. Permissions: events.comms_view, .send, .reminders, .templates, .history and .retry (a new
--    "Event communications" area), each backfilled to the holders of the closest event permission
--    with the same scope.
-- 2. Campaigns can belong to an event: a kind (date changed, reminder, confirmation, ...), how they
--    started (manual, automatic, reminder rule), a scheduled time, a duplicate key and a request
--    key. Deliveries can go to a registration without a member account (guests), and keep a retry
--    round so a retried email gets a new idempotency key.
-- 3. Per-event settings for each kind (template, recipients, custom text, automatic sending) and
--    reminder rules (minutes before or after the start).
-- 4. Twelve default event templates (published Society templates, purpose "event").
-- 5. Routines: overview, preview, send or schedule (drafts included), cancel, retry failed
--    deliveries, delivery details, settings and reminder rules; the dispatcher's claim queues due
--    scheduled sends and reminder rules and treats event emails as service messages; a trigger
--    queues automatic confirmation, waitlist and promotion emails.
-- 6. A new date no longer queues the fixed ADR 0035 notices: organizers choose to notify, and what
--    happens is recorded. The Email Centre's campaign list leaves event emails out.

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 52 $$;

-- =============================================================================================
-- 1. Permissions and audit
-- =============================================================================================

ALTER TABLE private.permission_catalog DROP CONSTRAINT permission_catalog_area_check;
ALTER TABLE private.permission_catalog ADD CONSTRAINT permission_catalog_area_check
  CHECK (area IN ('events', 'projects', 'membership', 'verification', 'leadership', 'organization',
    'settings', 'accounts', 'communications', 'certificates', 'statistics', 'event_communications'));
INSERT INTO private.permission_catalog (key, area, label_en, description_en, scopable, sort_order) VALUES
  ('events.comms_view', 'event_communications', 'View event communications',
    'See an event''s emails, their settings, reminders, recipients and delivery counts.', true, 130),
  ('events.comms_send', 'event_communications', 'Send event emails',
    'Send, schedule and cancel emails to an event''s participants, and turn automatic emails on.', true, 131),
  ('events.comms_reminders', 'event_communications', 'Configure reminders',
    'Add, change and remove an event''s reminder rules.', true, 132),
  ('events.comms_templates', 'event_communications', 'Choose event email templates',
    'Choose the template, recipients and custom text of each kind of event email.', true, 133),
  ('events.comms_history', 'event_communications', 'Event delivery history',
    'See which participants'' emails failed or were skipped, and why.', true, 134),
  ('events.comms_retry', 'event_communications', 'Retry failed event emails',
    'Send failed event emails again, without sending to anyone who already received them.', true, 135);

-- Each new permission goes to every holder of the closest existing one, with the same scope, so
-- whoever can change an event's date can also tell its participants.
INSERT INTO private.access_level_permissions (access_level, permission, scope)
  SELECT a.access_level, b.new_key, a.scope FROM private.access_level_permissions a
  JOIN (VALUES ('registrations.view', 'events.comms_view'), ('events.edit', 'events.comms_send'),
    ('events.edit', 'events.comms_reminders'), ('events.edit', 'events.comms_templates'),
    ('registrations.view', 'events.comms_history'), ('events.edit', 'events.comms_retry')) AS b(old_key, new_key)
    ON b.old_key = a.permission
  ON CONFLICT DO NOTHING;
INSERT INTO private.group_permissions (committee_id, team_id, permission, scope, granted_by)
  SELECT g.committee_id, g.team_id, b.new_key, g.scope, g.granted_by FROM private.group_permissions g
  JOIN (VALUES ('registrations.view', 'events.comms_view'), ('events.edit', 'events.comms_send'),
    ('events.edit', 'events.comms_reminders'), ('events.edit', 'events.comms_templates'),
    ('registrations.view', 'events.comms_history'), ('events.edit', 'events.comms_retry')) AS b(old_key, new_key)
    ON b.old_key = g.permission
  ON CONFLICT DO NOTHING;

DO $$ DECLARE v_check text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_check FROM pg_constraint
    WHERE conrelid = 'private.uc02_audit'::regclass AND conname = 'uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit DROP CONSTRAINT uc02_audit_action_check';
  EXECUTE 'ALTER TABLE private.uc02_audit ADD CONSTRAINT uc02_audit_action_check CHECK (' ||
    substring(v_check from 8 for char_length(v_check) - 8) ||
    ' OR action IN (''event.comm_queued'', ''event.comm_scheduled'', ''event.comm_drafted'','
    ' ''event.comm_cancelled'', ''event.comm_retried'', ''event.comm_settings_changed'', ''event.comm_failed'','
    ' ''event.reminder_saved'', ''event.reminder_deleted''))';
END $$;

-- =============================================================================================
-- 2. Tables
-- =============================================================================================

-- Reminder rules: send a kind of email a number of minutes before the event starts (negative:
-- after it), once for each date the event has. The rule's last editor is its sender.
CREATE TABLE private.event_reminder_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('reminder', 'attendance_reminder', 'post_event')),
  offset_minutes integer NOT NULL CHECK (offset_minutes BETWEEN -20160 AND 86400 AND offset_minutes <> 0),
  recipients text NOT NULL CHECK (recipients IN ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees')),
  template_id uuid NOT NULL REFERENCES private.email_templates (id),
  language text NOT NULL DEFAULT 'both' CHECK (language IN ('en', 'ar', 'both')),
  subject_en text CHECK (subject_en IS NULL OR char_length(subject_en) BETWEEN 1 AND 200),
  subject_ar text CHECK (subject_ar IS NULL OR char_length(subject_ar) BETWEEN 1 AND 200),
  custom_text_en text CHECK (custom_text_en IS NULL OR char_length(custom_text_en) <= 2000),
  custom_text_ar text CHECK (custom_text_ar IS NULL OR char_length(custom_text_ar) <= 2000),
  enabled boolean NOT NULL DEFAULT true,
  -- The event date this rule last fired for (or was passed for when saved): it fires again only
  -- for a new date.
  fired_for timestamptz,
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX event_reminder_rules_event_idx ON private.event_reminder_rules (event_id);
CREATE INDEX event_reminder_rules_enabled_idx ON private.event_reminder_rules (event_id) WHERE enabled;
COMMENT ON TABLE private.event_reminder_rules IS
  'Event reminder rules (ADR 0042): a kind of email sent a number of minutes before (or after) the event starts.';

-- One row per event and kind once an organizer saves its settings; without a row the defaults
-- apply (the seeded template, the kind's recipients, automatic sending off, change notices on).
CREATE TABLE private.event_comm_settings (
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('date_changed', 'location_changed', 'reminder', 'registration_confirmation',
    'waitlist', 'promoted', 'cancellation', 'postponed', 'reopened', 'announcement', 'attendance_reminder', 'post_event')),
  -- Automatic kinds: send when a registration is created or promoted. Change kinds: notify by
  -- default when the date or location is saved. Other kinds: unused.
  enabled boolean NOT NULL DEFAULT false,
  template_id uuid REFERENCES private.email_templates (id),
  language text NOT NULL DEFAULT 'both' CHECK (language IN ('en', 'ar', 'both')),
  recipients text NOT NULL CHECK (recipients IN ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees')),
  subject_en text CHECK (subject_en IS NULL OR char_length(subject_en) BETWEEN 1 AND 200),
  subject_ar text CHECK (subject_ar IS NULL OR char_length(subject_ar) BETWEEN 1 AND 200),
  custom_text_en text CHECK (custom_text_en IS NULL OR char_length(custom_text_en) <= 2000),
  custom_text_ar text CHECK (custom_text_ar IS NULL OR char_length(custom_text_ar) <= 2000),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id, kind)
);
COMMENT ON TABLE private.event_comm_settings IS
  'Per-event settings of each kind of event email (ADR 0042); the last editor sends automatic emails.';

DO $$ DECLARE v_table text; BEGIN
  FOREACH v_table IN ARRAY ARRAY['private.event_reminder_rules', 'private.event_comm_settings'] LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO uc02_routine_owner', v_table);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, anon, authenticated, service_role, app_runtime, app_maintenance', v_table);
    EXECUTE format('CREATE POLICY routine_owner ON %s TO uc02_routine_owner USING (true) WITH CHECK (true)', v_table);
  END LOOP;
END $$;

-- Event emails are Email Centre campaigns with an event and a kind. They go with the event when it
-- is deleted permanently (their deliveries hold participants' addresses).
ALTER TABLE private.email_campaigns DROP CONSTRAINT email_campaigns_status_check;
ALTER TABLE private.email_campaigns ADD CONSTRAINT email_campaigns_status_check
  CHECK (status IN ('draft', 'scheduled', 'queued', 'sending', 'completed', 'cancelled', 'halted'));
ALTER TABLE private.email_campaigns DROP CONSTRAINT email_campaigns_halt_reason_check;
ALTER TABLE private.email_campaigns ADD CONSTRAINT email_campaigns_halt_reason_check
  CHECK (halt_reason IS NULL OR halt_reason IN ('SENDER_NOT_AUTHORIZED', 'MISSED', 'EVENT_UNAVAILABLE',
    'TEMPLATE_UNAVAILABLE'));
ALTER TABLE private.email_campaigns
  ADD COLUMN event_id uuid REFERENCES public.events (id) ON DELETE CASCADE,
  ADD COLUMN event_kind text CHECK (event_kind IS NULL OR event_kind IN ('date_changed', 'location_changed', 'reminder',
    'registration_confirmation', 'waitlist', 'promoted', 'cancellation', 'postponed', 'reopened', 'announcement',
    'attendance_reminder', 'post_event')),
  ADD COLUMN origin text CHECK (origin IS NULL OR origin IN ('manual', 'automatic', 'reminder_rule')),
  -- Who already received "this" email: the kind and, by kind, the event date or location it was
  -- about. Null: never treated as a duplicate (announcements).
  ADD COLUMN dedupe_key text CHECK (dedupe_key IS NULL OR char_length(dedupe_key) <= 200),
  -- A scheduled send's time, or a reminder rule's due time.
  ADD COLUMN send_after timestamptz,
  -- The composer's key for one send: a repeated submission returns the first result.
  ADD COLUMN request_key uuid UNIQUE,
  ADD COLUMN reminder_rule_id uuid REFERENCES private.event_reminder_rules (id) ON DELETE SET NULL,
  ADD CONSTRAINT email_campaigns_event_check CHECK ((event_id IS NULL) = (event_kind IS NULL)
    AND (event_kind IS NULL) = (origin IS NULL)),
  ADD CONSTRAINT email_campaigns_schedule_check CHECK (status <> 'scheduled' OR send_after IS NOT NULL);
CREATE INDEX email_campaigns_event_idx ON private.email_campaigns (event_id, event_kind, created_at DESC)
  WHERE event_id IS NOT NULL;
CREATE INDEX email_campaigns_scheduled_idx ON private.email_campaigns (send_after) WHERE status = 'scheduled';

-- A delivery goes to a member or to an event registration (a guest has no member record).
ALTER TABLE private.email_deliveries
  ALTER COLUMN member_id DROP NOT NULL,
  ADD COLUMN registration_id uuid REFERENCES public.registrations (id) ON DELETE CASCADE,
  -- Raised each time an organizer retries a failed delivery: a new idempotency key for the provider.
  ADD COLUMN round smallint NOT NULL DEFAULT 0 CHECK (round BETWEEN 0 AND 50),
  ADD CONSTRAINT email_deliveries_recipient_check CHECK (member_id IS NOT NULL OR registration_id IS NOT NULL);
ALTER TABLE private.email_deliveries DROP CONSTRAINT email_deliveries_skip_reason_check;
ALTER TABLE private.email_deliveries ADD CONSTRAINT email_deliveries_skip_reason_check
  CHECK (skip_reason IS NULL OR skip_reason IN ('unsubscribed', 'suppressed', 'not_eligible', 'sender_not_authorized',
    'cancelled', 'registration_ended'));
CREATE INDEX email_deliveries_registration_idx ON private.email_deliveries (registration_id)
  WHERE registration_id IS NOT NULL;

-- =============================================================================================
-- 3. The default event templates (lib/event-comms/defaults.ts EVENT_TEMPLATES)
-- =============================================================================================

INSERT INTO private.email_templates (id, name, purpose, description, subject_en, subject_ar, design) VALUES
  ('0e000000-0000-4000-8000-000000000101', 'Event: date or time changed', 'event',
    'The default email for this kind of event communication.',
    'New date for {{eventName}}', 'موعد جديد لفعالية {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"The event has a new date","ar":"تغيّر موعد الفعالية"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\n**{{eventName}}** has moved from {{previousEventDate}} at {{previousEventTime}} to a new date. Your registration is kept, and your status is **{{registrationStatus}}**.","ar":"عزيزنا {{recipientName}}،\n\nتغيّر موعد **{{eventName}}** من {{previousEventDate}} الساعة {{previousEventTime}} إلى موعد جديد. تسجيلك محفوظ، وحالتك: **{{registrationStatus}}**."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**New date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**الموعد الجديد:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000102', 'Event: location changed', 'event',
    'The default email for this kind of event communication.',
    'New location for {{eventName}}', 'مكان جديد لفعالية {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"The event has a new location","ar":"تغيّر مكان الفعالية"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\n**{{eventName}}** will now take place at **{{eventLocation}}** instead of {{previousEventLocation}}. The date and time are unchanged, and your registration is kept.","ar":"عزيزنا {{recipientName}}،\n\nستُقام **{{eventName}}** الآن في **{{eventLocation}}** بدلًا من {{previousEventLocation}}. الموعد لم يتغيّر، وتسجيلك محفوظ."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000103', 'Event: reminder', 'event',
    'The default email for this kind of event communication.',
    'Reminder: {{eventName}} on {{eventDate}}', 'تذكير: {{eventName}} بتاريخ {{eventDate}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"See you soon","ar":"نراك قريبًا"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nThis is a reminder that **{{eventName}}** is coming up. We look forward to seeing you there.","ar":"عزيزنا {{recipientName}}،\n\nنذكّرك بأن موعد **{{eventName}}** يقترب. نتطلع إلى رؤيتك."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000104', 'Event: registration confirmed', 'event',
    'The default email for this kind of event communication.',
    'You''re registered: {{eventName}}', 'تم تسجيلك: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Your registration is confirmed","ar":"تم تأكيد تسجيلك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nThank you for registering for **{{eventName}}**. Your seat is confirmed.","ar":"عزيزنا {{recipientName}}،\n\nشكرًا لتسجيلك في **{{eventName}}**. تم تأكيد مقعدك."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000105', 'Event: added to the waitlist', 'event',
    'The default email for this kind of event communication.',
    'You''re on the waitlist: {{eventName}}', 'أنت في قائمة الانتظار: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"You''re on the waitlist","ar":"أنت في قائمة الانتظار"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\n**{{eventName}}** is full, so you have been added to the waitlist. We will email you if a seat becomes available.","ar":"عزيزنا {{recipientName}}،\n\nاكتمل العدد في **{{eventName}}**، لذا أُضفت إلى قائمة الانتظار. سنراسلك إذا توفر مقعد."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000106', 'Event: seat from the waitlist', 'event',
    'The default email for this kind of event communication.',
    'A seat is yours: {{eventName}}', 'حصلت على مقعد: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"You have a seat","ar":"حصلت على مقعد"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nGood news: a seat became available at **{{eventName}}**, and your registration is now confirmed.","ar":"عزيزنا {{recipientName}}،\n\nخبر سار: توفر مقعد في **{{eventName}}**، وتأكد تسجيلك الآن."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000107', 'Event: cancelled', 'event',
    'The default email for this kind of event communication.',
    'Cancelled: {{eventName}}', 'إلغاء: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"The event is cancelled","ar":"أُلغيت الفعالية"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nWe are sorry to tell you that **{{eventName}}**, planned for {{eventDate}}, will not take place. Thank you for your interest.","ar":"عزيزنا {{recipientName}}،\n\nنأسف لإبلاغك بأن **{{eventName}}** المقررة في {{eventDate}} لن تُقام. شكرًا لاهتمامك."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000108', 'Event: postponed', 'event',
    'The default email for this kind of event communication.',
    'Postponed: {{eventName}}', 'تأجيل: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"The event is postponed","ar":"تأجّلت الفعالية"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\n**{{eventName}}** is postponed. Your registration is kept, and we will email you when the new date is set.","ar":"عزيزنا {{recipientName}}،\n\nتأجّلت **{{eventName}}**. تسجيلك محفوظ، وسنراسلك عند تحديد الموعد الجديد."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000109', 'Event: registration reopened', 'event',
    'The default email for this kind of event communication.',
    'Registration is open again: {{eventName}}', 'التسجيل متاح من جديد: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Registration is open again","ar":"التسجيل متاح من جديد"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nRegistration for **{{eventName}}** is open again. Visit the event page for the details.","ar":"عزيزنا {{recipientName}}،\n\nعاد التسجيل في **{{eventName}}** متاحًا. زر صفحة الفعالية للاطلاع على التفاصيل."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000110', 'Event: announcement', 'event',
    'The default email for this kind of event communication.',
    '{{eventName}}: an update', '{{eventName}}: مستجدات',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"{{eventName}}","ar":"{{eventName}}"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},","ar":"عزيزنا {{recipientName}}،"}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000111', 'Event: check-in reminder', 'event',
    'The default email for this kind of event communication.',
    'Remember to check in: {{eventName}}', 'تذكّر تسجيل حضورك: {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Remember to check in","ar":"تذكّر تسجيل حضورك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nWhen you arrive at **{{eventName}}**, remember to check in so that your attendance is recorded.","ar":"عزيزنا {{recipientName}}،\n\nعند وصولك إلى **{{eventName}}**، تذكّر تسجيل حضورك ليُحتسب."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"details","type":"text","size":15,"color":"#334155","text":{"en":"**Date:** {{eventDate}}\n**Time:** {{eventTime}}\n**Location:** {{eventLocation}}","ar":"**التاريخ:** {{eventDate}}\n**الوقت:** {{eventTime}}\n**المكان:** {{eventLocation}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb),
  ('0e000000-0000-4000-8000-000000000112', 'Event: thank you', 'event',
    'The default email for this kind of event communication.',
    'Thank you for attending {{eventName}}', 'شكرًا لحضورك {{eventName}}',
    '{"version":1,"theme":{"font":"system","fontSize":16,"textColor":"#1f2937","linkColor":"#1d4ed8","background":"#f1f5f9","contentBackground":"#ffffff"},"sections":[{"id":"header","role":"header","background":"#0f2a4a","padding":24,"blocks":[{"id":"logo","type":"image","src":{"kind":"logo","logo":"squ-college-of-engineering-white"},"alt":{"en":"Sultan Qaboos University, College of Engineering","ar":"جامعة السلطان قابوس، كلية الهندسة"},"width":60,"align":"center"}]},{"id":"body","role":"body","padding":32,"blocks":[{"id":"title","type":"heading","level":1,"text":{"en":"Thank you for coming","ar":"شكرًا لحضورك"}},{"id":"message","type":"text","text":{"en":"Dear {{recipientName}},\n\nThank you for attending **{{eventName}}**. We hope you enjoyed it, and we look forward to seeing you at our next event.","ar":"عزيزنا {{recipientName}}،\n\nشكرًا لحضورك **{{eventName}}**. نأمل أنها نالت إعجابك، ونتطلع إلى رؤيتك في فعالياتنا القادمة."}},{"id":"custom","type":"text","text":{"en":"{{customText}}","ar":"{{customText}}"}},{"id":"button","type":"button","label":{"en":"View the event","ar":"عرض الفعالية"},"url":"{{eventLink}}","background":"#1d4ed8","color":"#ffffff","align":"start","radius":6},{"id":"signature","type":"text","size":14,"color":"#475569","text":{"en":"{{committeeName}}, Engineering Society","ar":"{{committeeName}}، الجماعة الهندسية"}}]}]}'::jsonb);
INSERT INTO private.email_template_versions (id, template_id, version, name, purpose, subject_en, subject_ar, design, fields)
  SELECT ('0e000000-0000-4000-8000-0000000002' || s.n)::uuid, t.id, 1, t.name, t.purpose, t.subject_en, t.subject_ar, t.design,
    s.fields
  FROM private.email_templates t JOIN (VALUES
  ('01', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'previousEventDate', 'previousEventTime', 'recipientName', 'registrationStatus']),
  ('02', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'previousEventLocation', 'recipientName']),
  ('03', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('04', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('05', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('06', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('07', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventName', 'recipientName']),
  ('08', ARRAY['committeeName', 'customText', 'eventLink', 'eventName', 'recipientName']),
  ('09', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('10', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('11', ARRAY['committeeName', 'customText', 'eventDate', 'eventLink', 'eventLocation', 'eventName', 'eventTime', 'recipientName']),
  ('12', ARRAY['committeeName', 'customText', 'eventLink', 'eventName', 'recipientName'])) AS s(n, fields)
    ON t.id = ('0e000000-0000-4000-8000-0000000001' || s.n)::uuid;
UPDATE private.email_templates t SET published_version_id = v.id, published_revision = t.revision
  FROM private.email_template_versions v
  WHERE v.template_id = t.id AND v.version = 1 AND t.id::text LIKE '0e000000-0000-4000-8000-0000000001__';

-- =============================================================================================
-- 4. Helpers (not callable by the application)
-- =============================================================================================

CREATE FUNCTION private.event_comm_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['date_changed', 'location_changed', 'reminder', 'registration_confirmation', 'waitlist', 'promoted',
    'cancellation', 'postponed', 'reopened', 'announcement', 'attendance_reminder', 'post_event'];
$$;

CREATE FUNCTION private.event_comm_default_recipients(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind IN ('reminder', 'registration_confirmation', 'promoted') THEN 'confirmed'
    WHEN p_kind IN ('waitlist', 'reopened') THEN 'waitlisted' WHEN p_kind = 'attendance_reminder' THEN 'absentees'
    WHEN p_kind = 'post_event' THEN 'attendees' ELSE 'registered' END;
$$;

-- The seeded template of a kind: …0101 for the first kind to …0112 for the last.
CREATE FUNCTION private.event_comm_default_template(p_kind text) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('0e000000-0000-4000-8000-0000000001' || lpad(array_position(private.event_comm_kinds(), p_kind)::text, 2, '0'))::uuid;
$$;

-- The fields an event email can fill. The previous date and time come with a date change, the
-- previous location with a location change, when the audit records one.
CREATE FUNCTION private.event_comm_fields(p_kind text, p_previous jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['recipientName', 'recipientEmail', 'eventName', 'eventDate', 'eventTime', 'eventLocation',
      'registrationStatus', 'committeeName', 'eventLink', 'customText']
    || CASE WHEN p_kind = 'date_changed' AND p_previous ->> 'previousEventDate' IS NOT NULL
         THEN ARRAY['previousEventDate', 'previousEventTime'] ELSE ARRAY[]::text[] END
    || CASE WHEN p_kind = 'location_changed' AND coalesce((p_previous ->> 'locationChanged')::boolean, false)
         THEN ARRAY['previousEventLocation'] ELSE ARRAY[]::text[] END;
$$;

-- The latest recorded change of the event's date and of its location (from event.updated).
CREATE FUNCTION private.event_comm_previous(p_event uuid) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'previousEventDate', (SELECT a.changes #>> '{before,eventDate}' FROM private.uc02_audit a
      WHERE a.event_id = p_event AND a.action = 'event.updated' AND a.changes -> 'before' ? 'eventDate'
        AND (a.changes #>> '{before,eventDate}')::timestamptz IS DISTINCT FROM (a.changes #>> '{after,eventDate}')::timestamptz
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1),
    'locationChanged', EXISTS (SELECT 1 FROM private.uc02_audit a
      WHERE a.event_id = p_event AND a.action = 'event.updated' AND a.changes -> 'before' ? 'location'
        AND (a.changes #>> '{before,location}') IS DISTINCT FROM (a.changes #>> '{after,location}')),
    'previousEventLocation', (SELECT a.changes #>> '{before,location}' FROM private.uc02_audit a
      WHERE a.event_id = p_event AND a.action = 'event.updated' AND a.changes -> 'before' ? 'location'
        AND (a.changes #>> '{before,location}') IS DISTINCT FROM (a.changes #>> '{after,location}')
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1));
$$;

-- The people an event email goes to, one per address, from the event's current registrations.
-- registered: confirmed or waitlisted; absentees: confirmed and not checked in; walk-ins only
-- count as attendees.
CREATE FUNCTION private.event_comm_recipients(p_event uuid, p_group text, p_selected uuid[])
RETURNS TABLE (registration_id uuid, member_id uuid, email text, name text, status text)
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT ON (k.email) k.id, k.member_id, k.email, k.name, k.status FROM (
    SELECT r.id, r.member_id, lower(btrim(coalesce(m.email, r.attendee_email))) AS email,
      btrim(coalesce(m.full_name, r.attendee_name)) AS name, r.status::text AS status, r.registered_at
    FROM public.registrations r LEFT JOIN public.members m ON m.id = r.member_id
    WHERE r.event_id = p_event AND r.status <> 'superseded'
      AND CASE p_group
        WHEN 'confirmed' THEN r.status = 'confirmed' AND NOT r.walk_in
        WHEN 'waitlisted' THEN r.status = 'waitlisted'
        WHEN 'registered' THEN r.status IN ('confirmed', 'waitlisted') AND NOT r.walk_in
        WHEN 'attendees' THEN r.attended
        WHEN 'absentees' THEN r.status = 'confirmed' AND NOT r.walk_in AND NOT r.attended
        WHEN 'selected' THEN r.id = ANY (coalesce(p_selected, '{}'))
        ELSE false END) k
  WHERE k.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' AND char_length(k.name) > 0
  ORDER BY k.email, k.registered_at;
$$;

-- A published, designed template the event's organizers may use: the Society's or the event
-- committee's (its teams' included); not archived, not a shared section or a certificate email.
CREATE FUNCTION private.event_comm_template(p_template uuid, p_committee uuid) RETURNS private.email_template_versions
LANGUAGE sql STABLE AS $$
  SELECT v.* FROM private.email_templates t JOIN private.email_template_versions v ON v.id = t.published_version_id
  WHERE t.id = p_template AND t.archived_at IS NULL AND t.purpose NOT IN ('section', 'certificate')
    AND v.design IS NOT NULL AND (t.committee_id IS NULL OR t.committee_id = p_committee);
$$;

CREATE FUNCTION private.event_comm_text_fields(p_texts text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(DISTINCT CASE WHEN m[1] = 'name' THEN 'recipientName' ELSE m[1] END), '{}')
  FROM unnest(p_texts) t, regexp_matches(coalesce(t, ''), '\{\{\s*([A-Za-z]+)\s*\}\}', 'g') m;
$$;

-- Who has already received an email: same event, same kind, same subject matter (dedupe key),
-- waiting or accepted. Failed, skipped and cancelled deliveries do not count.
CREATE FUNCTION private.event_comm_already_sent(p_event uuid, p_kind text, p_key text, p_email text, p_except uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_key IS NOT NULL AND EXISTS (SELECT 1 FROM private.email_campaigns c
    JOIN private.email_deliveries d ON d.campaign_id = c.id
    WHERE c.event_id = p_event AND c.event_kind = p_kind AND c.dedupe_key = p_key AND c.id IS DISTINCT FROM p_except
      AND d.email = p_email AND d.status IN ('pending', 'sending', 'accepted', 'delivered'));
$$;

CREATE FUNCTION private.event_comm_dedupe_key(p_kind text, p_date timestamptz, p_location text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_kind IN ('date_changed', 'reminder', 'attendance_reminder', 'postponed', 'reopened')
      THEN p_kind || ':' || to_char(p_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')
    WHEN p_kind = 'location_changed' THEN p_kind || ':' || md5(coalesce(p_location, ''))
    WHEN p_kind = 'announcement' THEN NULL
    ELSE p_kind END;
$$;

CREATE FUNCTION private.event_comm_selected(p_spec jsonb) RETURNS uuid[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(DISTINCT (x #>> '{}')::uuid), '{}') FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(p_spec -> 'registrations') = 'array' THEN p_spec -> 'registrations' ELSE '[]'::jsonb END) x;
$$;

-- The field of a send, setting or reminder specification that is malformed (null when none).
-- p_rule: a saved setting or rule, which names a group (not a selection of people).
CREATE FUNCTION private.event_comm_spec_problem(p_spec jsonb, p_rule boolean) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_spec IS NULL OR jsonb_typeof(p_spec) <> 'object' THEN 'spec'
    WHEN NOT coalesce(p_spec ->> 'kind' = ANY (private.event_comm_kinds()), false) THEN 'kind'
    WHEN jsonb_typeof(p_spec -> 'templateId') IS DISTINCT FROM 'string'
      OR NOT (p_spec ->> 'templateId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN 'template'
    WHEN coalesce(p_spec ->> 'language', 'both') NOT IN ('en', 'ar', 'both') THEN 'language'
    WHEN NOT coalesce(p_spec ->> 'recipients' IN ('confirmed', 'waitlisted', 'registered', 'attendees', 'absentees')
      OR NOT p_rule AND p_spec ->> 'recipients' = 'selected', false) THEN 'recipients'
    WHEN p_spec ->> 'recipients' = 'selected' AND CASE WHEN jsonb_typeof(p_spec -> 'registrations') = 'array'
        THEN jsonb_array_length(p_spec -> 'registrations') NOT BETWEEN 1 AND 2000
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_spec -> 'registrations') x WHERE jsonb_typeof(x) <> 'string'
            OR NOT (x #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        ELSE true END THEN 'registrations'
    WHEN coalesce(jsonb_typeof(p_spec -> 'subjectEn'), 'null') NOT IN ('null', 'string')
      OR coalesce(jsonb_typeof(p_spec -> 'subjectAr'), 'null') NOT IN ('null', 'string')
      OR char_length(btrim(p_spec ->> 'subjectEn')) > 200 OR char_length(btrim(p_spec ->> 'subjectAr')) > 200 THEN 'subject'
    WHEN coalesce(jsonb_typeof(p_spec -> 'customTextEn'), 'null') NOT IN ('null', 'string')
      OR coalesce(jsonb_typeof(p_spec -> 'customTextAr'), 'null') NOT IN ('null', 'string')
      OR char_length(btrim(p_spec ->> 'customTextEn')) > 2000 OR char_length(btrim(p_spec ->> 'customTextAr')) > 2000
      THEN 'customText'
    WHEN coalesce(jsonb_typeof(p_spec -> 'resend'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'draft'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'enabled'), 'boolean') <> 'boolean'
      OR coalesce(jsonb_typeof(p_spec -> 'pendingChange'), 'boolean') <> 'boolean' THEN 'spec'
    END;
$$;

-- The template version and subjects of a specification, or why it cannot be used: an unusable
-- template, a missing subject for a chosen language, or fields this kind cannot fill.
CREATE FUNCTION private.event_comm_content(p_spec jsonb, p_committee uuid, p_previous jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v private.email_template_versions%ROWTYPE; v_lang text := coalesce(p_spec ->> 'language', 'both');
  v_en text; v_ar text; v_missing text[];
BEGIN
  v := private.event_comm_template((p_spec ->> 'templateId')::uuid, p_committee);
  IF v.id IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'template'); END IF;
  v_en := coalesce(nullif(btrim(p_spec ->> 'subjectEn'), ''), v.subject_en);
  v_ar := coalesce(nullif(btrim(p_spec ->> 'subjectAr'), ''), v.subject_ar);
  IF v_lang <> 'ar' AND v_en IS NULL OR v_lang <> 'en' AND v_ar IS NULL THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'subject'); END IF;
  SELECT array_agg(DISTINCT f ORDER BY f) INTO v_missing
  FROM unnest(v.fields || private.event_comm_text_fields(ARRAY[CASE WHEN v_lang <> 'ar' THEN v_en END,
    CASE WHEN v_lang <> 'en' THEN v_ar END])) f
  WHERE f <> ALL (private.event_comm_fields(p_spec ->> 'kind', p_previous));
  IF v_missing IS NOT NULL THEN
    RETURN jsonb_build_object('code', 'FIELDS_UNAVAILABLE', 'field', 'template', 'fields', to_jsonb(v_missing)); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'versionId', v.id, 'templateId', v.template_id, 'version', v.version,
    'name', v.name, 'subjectEn', CASE WHEN v_lang <> 'ar' THEN v_en END, 'subjectAr', CASE WHEN v_lang <> 'en' THEN v_ar END);
END $$;

-- Queues an event email's deliveries: its recipients now, minus anyone who already received the
-- same email unless p_resend.
CREATE FUNCTION private.event_comm_fill(p_campaign uuid, p_resend boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_selected uuid[]; v_total integer; v_queued integer;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign;
  v_selected := private.event_comm_selected(c.audience);
  SELECT count(*) INTO v_total FROM private.event_comm_recipients(c.event_id, c.audience ->> 'group', v_selected);
  INSERT INTO private.email_deliveries (campaign_id, member_id, registration_id, email, name)
  SELECT c.id, r.member_id, r.registration_id, r.email, r.name
  FROM private.event_comm_recipients(c.event_id, c.audience ->> 'group', v_selected) r
  WHERE p_resend OR NOT private.event_comm_already_sent(c.event_id, c.event_kind, c.dedupe_key, r.email, c.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_queued = ROW_COUNT;
  UPDATE private.email_campaigns SET recipient_count = v_queued WHERE id = c.id;
  RETURN jsonb_build_object('queued', v_queued, 'excluded', v_total - v_queued);
END $$;

CREATE FUNCTION private.event_comm_json(c private.email_campaigns) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', c.id, 'kind', c.event_kind, 'origin', c.origin, 'status', c.status,
    'language', c.language, 'subjectEn', c.subject_en, 'subjectAr', c.subject_ar,
    'customTextEn', c.custom_text_en, 'customTextAr', c.custom_text_ar,
    'recipients', c.audience ->> 'group', 'registrations', coalesce(c.audience -> 'registrations', '[]'::jsonb),
    'resend', coalesce((c.audience ->> 'resend')::boolean, false),
    'template', (SELECT jsonb_build_object('id', v.template_id, 'name', v.name, 'version', v.version)
      FROM private.email_template_versions v WHERE v.id = c.template_version_id),
    'recipientCount', c.recipient_count,
    'counts', CASE WHEN c.status IN ('draft', 'scheduled') THEN NULL ELSE private.email_campaign_counts(c.id) END,
    'round', (SELECT max(round) FROM private.email_deliveries WHERE campaign_id = c.id),
    'createdAt', c.created_at, 'createdByEmail', private.membership_actor_email(c.created_by),
    'queuedAt', c.queued_at, 'queuedByEmail', private.membership_actor_email(c.queued_by),
    'sendAfter', c.send_after, 'completedAt', c.completed_at, 'cancelledAt', c.cancelled_at,
    'haltedAt', c.halted_at, 'haltReason', c.halt_reason, 'ruleId', c.reminder_rule_id, 'context', c.context);
$$;

-- Scheduled sends and reminder rules that came due become queued deliveries (recipients resolved
-- now). Called by the dispatcher's claim; bounded per call.
CREATE FUNCTION private.event_comm_materialize() RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; r record; v_now timestamptz := clock_timestamp(); v_content jsonb;
  v_id uuid; v_fill jsonb; v_reason text;
BEGIN
  FOR c IN SELECT * FROM private.email_campaigns WHERE status = 'scheduled' AND send_after <= v_now
      ORDER BY send_after, id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP
    IF NOT EXISTS (SELECT 1 FROM public.events ev WHERE ev.id = c.event_id AND ev.archived_at IS NULL AND ev.status <> 'draft') THEN
      UPDATE private.email_campaigns SET status = 'halted', halted_at = v_now, halt_reason = 'EVENT_UNAVAILABLE' WHERE id = c.id;
      CONTINUE;
    END IF;
    UPDATE private.email_campaigns SET status = 'queued', queued_at = v_now,
      dedupe_key = (SELECT private.event_comm_dedupe_key(c.event_kind, ev.event_date, ev.location)
        FROM public.events ev WHERE ev.id = c.event_id)
      WHERE id = c.id;
    v_fill := private.event_comm_fill(c.id, coalesce((c.audience ->> 'resend')::boolean, false));
    PERFORM private.email_finish_campaigns(c.id);
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (c.committee_id, c.event_id, 'migration', NULL, 'event.comm_queued', jsonb_build_object('campaignId', c.id,
      'kind', c.event_kind, 'scheduledBy', c.queued_by, 'sendAfter', c.send_after) || v_fill);
  END LOOP;

  FOR r IN SELECT rr.id, rr.event_id, rr.kind, rr.offset_minutes, rr.recipients, rr.template_id, rr.language,
        rr.subject_en, rr.subject_ar, rr.custom_text_en, rr.custom_text_ar, rr.updated_by, ev.event_date, ev.location,
        ev.committee_id, ev.event_date - make_interval(mins => rr.offset_minutes) AS due
      FROM private.event_reminder_rules rr JOIN public.events ev ON ev.id = rr.event_id
      WHERE rr.enabled AND rr.fired_for IS DISTINCT FROM ev.event_date AND ev.archived_at IS NULL
        AND ev.status IN ('published', 'full') AND ev.event_date - make_interval(mins => rr.offset_minutes) <= v_now
      ORDER BY ev.event_date - make_interval(mins => rr.offset_minutes), rr.id LIMIT 20
      FOR UPDATE OF rr SKIP LOCKED LOOP
    UPDATE private.event_reminder_rules SET fired_for = r.event_date WHERE id = r.id;
    v_content := private.event_comm_content(jsonb_build_object('kind', r.kind, 'templateId', r.template_id,
      'language', r.language, 'subjectEn', r.subject_en, 'subjectAr', r.subject_ar), r.committee_id, '{}'::jsonb);
    -- A reminder no dispatch reached before the event started (or two days after a post-event
    -- time) is recorded as missed rather than sent late.
    v_reason := CASE
      WHEN r.offset_minutes > 0 AND v_now >= r.event_date OR r.offset_minutes < 0 AND v_now > r.due + interval '2 days'
        THEN 'MISSED'
      WHEN v_content ->> 'code' <> 'SUCCESS' THEN 'TEMPLATE_UNAVAILABLE' END;
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, queued_by,
        queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context, event_id, event_kind,
        origin, dedupe_key, send_after, reminder_rule_id, halted_at, halt_reason, recipient_count)
    VALUES (CASE WHEN v_reason IS NULL THEN 'queued' ELSE 'halted' END, r.language, v_content ->> 'subjectEn',
      v_content ->> 'subjectAr', jsonb_build_object('group', r.recipients, 'resend', true), r.updated_by, r.updated_by,
      v_now, r.committee_id, (v_content ->> 'versionId')::uuid, r.custom_text_en, r.custom_text_ar,
      jsonb_build_object('offsetMinutes', r.offset_minutes), r.event_id, r.kind, 'reminder_rule',
      private.event_comm_dedupe_key(r.kind, r.event_date, r.location), r.due, r.id,
      CASE WHEN v_reason IS NOT NULL THEN v_now END, v_reason, CASE WHEN v_reason IS NOT NULL THEN 0 END)
    RETURNING id INTO v_id;
    v_fill := '{}'::jsonb;
    IF v_reason IS NULL THEN
      v_fill := private.event_comm_fill(v_id, true);
      PERFORM private.email_finish_campaigns(v_id);
    END IF;
    INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
    VALUES (r.committee_id, r.event_id, 'migration', NULL, 'event.comm_queued', jsonb_build_object('campaignId', v_id,
      'kind', r.kind, 'ruleId', r.id, 'offsetMinutes', r.offset_minutes, 'haltReason', v_reason) || v_fill);
  END LOOP;
END $$;

-- =============================================================================================
-- 5. Routines for the dashboard (each checks the actor's permission in the event's committee)
-- =============================================================================================

CREATE FUNCTION private.event_comm_overview(p_actor uuid, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_previous jsonb; v_send boolean;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_previous := private.event_comm_previous(e.id);
  v_send := private.can_in_committee(p_actor, 'events.comms_send', e.committee_id);
  RETURN jsonb_build_object('code', 'SUCCESS',
    'event', jsonb_build_object('id', e.id, 'title', e.title, 'eventDate', e.event_date, 'location', e.location,
      'status', e.status, 'archived', e.archived_at IS NOT NULL, 'committeeId', e.committee_id,
      'committee', (SELECT name FROM public.committees WHERE id = e.committee_id),
      'committeeAr', (SELECT name_ar FROM public.committees WHERE id = e.committee_id)),
    'abilities', jsonb_build_object('view', true, 'send', v_send,
      'reminders', private.can_in_committee(p_actor, 'events.comms_reminders', e.committee_id),
      'templates', private.can_in_committee(p_actor, 'events.comms_templates', e.committee_id),
      'history', private.can_in_committee(p_actor, 'events.comms_history', e.committee_id),
      'retry', private.can_in_committee(p_actor, 'events.comms_retry', e.committee_id)),
    'previous', v_previous,
    'groups', (SELECT jsonb_build_object(
        'confirmed', count(*) FILTER (WHERE status = 'confirmed' AND NOT walk_in),
        'waitlisted', count(*) FILTER (WHERE status = 'waitlisted'),
        'registered', count(*) FILTER (WHERE status IN ('confirmed', 'waitlisted') AND NOT walk_in),
        'attendees', count(*) FILTER (WHERE attended AND status <> 'superseded'),
        'absentees', count(*) FILTER (WHERE status = 'confirmed' AND NOT walk_in AND NOT attended))
      FROM public.registrations WHERE event_id = e.id),
    'settings', (SELECT jsonb_agg(jsonb_build_object('kind', k.kind,
        'enabled', coalesce(s.enabled, k.kind IN ('date_changed', 'location_changed')),
        'templateId', coalesce(s.template_id, private.event_comm_default_template(k.kind)),
        'language', coalesce(s.language, 'both'),
        'recipients', coalesce(s.recipients, private.event_comm_default_recipients(k.kind)),
        'subjectEn', s.subject_en, 'subjectAr', s.subject_ar, 'customTextEn', s.custom_text_en,
        'customTextAr', s.custom_text_ar, 'saved', s.event_id IS NOT NULL, 'updatedAt', s.updated_at,
        'updatedByEmail', private.membership_actor_email(s.updated_by),
        'senderAuthorized', s.updated_by IS NOT NULL
          AND private.can_in_committee(s.updated_by, 'events.comms_send', e.committee_id),
        -- Why this kind's emails could not go out with these settings now (null when they can).
        'problem', nullif(private.event_comm_content(jsonb_build_object('kind', k.kind,
            'templateId', coalesce(s.template_id, private.event_comm_default_template(k.kind)),
            'language', coalesce(s.language, 'both'), 'subjectEn', s.subject_en, 'subjectAr', s.subject_ar),
          e.committee_id, '{"previousEventDate": "", "locationChanged": true}'::jsonb) - 'versionId' - 'templateId'
            - 'version' - 'name' - 'subjectEn' - 'subjectAr', '{"code": "SUCCESS"}'::jsonb)) ORDER BY k.n)
      FROM unnest(private.event_comm_kinds()) WITH ORDINALITY AS k(kind, n)
      LEFT JOIN private.event_comm_settings s ON s.event_id = e.id AND s.kind = k.kind),
    'templates', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'purpose', t.purpose,
        'committee', (SELECT name FROM public.committees WHERE id = t.committee_id),
        'team', (SELECT name_en FROM private.committee_teams WHERE id = t.team_id),
        'version', v.version, 'versionId', v.id, 'fields', v.fields, 'subjectEn', v.subject_en, 'subjectAr', v.subject_ar)
        ORDER BY t.purpose <> 'event', t.committee_id IS NULL, t.name)
      FROM private.email_templates t JOIN private.email_template_versions v ON v.id = t.published_version_id
      WHERE t.archived_at IS NULL AND t.purpose NOT IN ('section', 'certificate') AND v.design IS NOT NULL
        AND (t.committee_id IS NULL OR t.committee_id = e.committee_id)), '[]'::jsonb),
    'reminders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind,
        'offsetMinutes', r.offset_minutes, 'recipients', r.recipients, 'templateId', r.template_id,
        'template', (SELECT name FROM private.email_templates WHERE id = r.template_id), 'language', r.language,
        'subjectEn', r.subject_en, 'subjectAr', r.subject_ar, 'customTextEn', r.custom_text_en,
        'customTextAr', r.custom_text_ar, 'enabled', r.enabled,
        'dueAt', e.event_date - make_interval(mins => r.offset_minutes),
        'handled', r.fired_for IS NOT DISTINCT FROM e.event_date,
        'updatedByEmail', private.membership_actor_email(r.updated_by),
        'senderAuthorized', r.updated_by IS NOT NULL
          AND private.can_in_committee(r.updated_by, 'events.comms_send', e.committee_id))
        ORDER BY r.offset_minutes DESC, r.created_at)
      FROM private.event_reminder_rules r WHERE r.event_id = e.id), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(private.event_comm_json(c) ORDER BY c.created_at DESC, c.id)
      FROM (SELECT * FROM private.email_campaigns WHERE event_id = e.id AND origin <> 'automatic'
        ORDER BY created_at DESC, id LIMIT 100) c), '[]'::jsonb),
    -- Automatic emails, one campaign per message, summed by kind.
    'automatic', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', a.event_kind, 'messages', a.messages,
        'lastAt', a.last_at, 'counts', a.counts) ORDER BY a.event_kind)
      FROM (SELECT c.event_kind, count(DISTINCT c.id) AS messages, max(c.created_at) AS last_at,
          jsonb_build_object('pending', count(d.id) FILTER (WHERE d.status = 'pending'),
            'sending', count(d.id) FILTER (WHERE d.status = 'sending'),
            'accepted', count(d.id) FILTER (WHERE d.status = 'accepted'),
            'delivered', count(d.id) FILTER (WHERE d.status = 'delivered'),
            'failed', count(d.id) FILTER (WHERE d.status = 'failed'),
            'skipped', count(d.id) FILTER (WHERE d.status = 'skipped'), 'total', count(d.id)) AS counts
        FROM private.email_campaigns c LEFT JOIN private.email_deliveries d ON d.campaign_id = c.id
        WHERE c.event_id = e.id AND c.origin = 'automatic' GROUP BY c.event_kind) a), '[]'::jsonb),
    -- The event's people, for choosing recipients one by one.
    'people', CASE WHEN v_send THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id,
        'name', btrim(coalesce(m.full_name, r.attendee_name)), 'email', lower(btrim(coalesce(m.email, r.attendee_email))),
        'status', r.status, 'attended', r.attended, 'walkIn', r.walk_in)
        ORDER BY lower(btrim(coalesce(m.full_name, r.attendee_name))), r.id)
      FROM (SELECT * FROM public.registrations WHERE event_id = e.id AND status <> 'superseded'
        ORDER BY registered_at LIMIT 2000) r LEFT JOIN public.members m ON m.id = r.member_id), '[]'::jsonb)
      ELSE '[]'::jsonb END);
END $$;

-- What a send would do now: the template and subjects, the recipients (and who already received
-- the same email), and the event's values for a preview with real data. pendingChange: the
-- organizer is about to save a new date or location (the notice is sent after saving), so the
-- previous date and location count as available and nobody has received this notice yet.
CREATE FUNCTION private.event_comm_preview(p_actor uuid, p_event uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_problem text; v_previous jsonb; v_selected uuid[]; v_key text;
  v_resend boolean; v_kind text; v_pending boolean;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, false);
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  v_kind := p_spec ->> 'kind';
  v_previous := private.event_comm_previous(e.id);
  v_selected := private.event_comm_selected(p_spec);
  v_resend := coalesce((p_spec ->> 'resend')::boolean, false);
  v_pending := coalesce((p_spec ->> 'pendingChange')::boolean, false);
  v_key := CASE WHEN NOT v_pending THEN private.event_comm_dedupe_key(v_kind, e.event_date, e.location) END;
  RETURN jsonb_build_object('code', 'SUCCESS',
    'content', private.event_comm_content(p_spec, e.committee_id, CASE WHEN v_pending
      THEN v_previous || '{"previousEventDate": "", "locationChanged": true}'::jsonb ELSE v_previous END),
    'previous', v_previous,
    'event', jsonb_build_object('id', e.id, 'title', e.title, 'eventDate', e.event_date, 'location', e.location,
      'committee', (SELECT name FROM public.committees WHERE id = e.committee_id),
      'committeeAr', (SELECT name_ar FROM public.committees WHERE id = e.committee_id)),
    'total', (SELECT count(*) FROM private.event_comm_recipients(e.id, p_spec ->> 'recipients', v_selected)),
    'recipients', coalesce((SELECT jsonb_agg(jsonb_build_object('registrationId', r.registration_id, 'name', r.name,
        'email', r.email, 'status', r.status,
        'alreadySent', private.event_comm_already_sent(e.id, v_kind, v_key, r.email, NULL)) ORDER BY lower(r.name), r.email)
      FROM private.event_comm_recipients(e.id, p_spec ->> 'recipients', v_selected) r), '[]'::jsonb),
    'resend', v_resend);
END $$;

-- Sends now, schedules, or saves a draft. A repeated request key returns the first result. Queuing
-- leaves out anyone who already received the same email (unless resend) and refuses when nobody
-- is left; a new date-change notice cancels older ones still waiting.
CREATE FUNCTION private.event_comm_send(p_actor uuid, p_event uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; c private.email_campaigns%ROWTYPE; v_problem text; v_content jsonb; v_previous jsonb;
  v_kind text := p_spec ->> 'kind'; v_group text := p_spec ->> 'recipients'; v_selected uuid[] := '{}';
  v_after timestamptz; v_draft boolean; v_resend boolean; v_status text; v_key text; v_id uuid; v_draft_id uuid;
  v_request uuid; v_total integer; v_new integer; v_context jsonb := '{}'::jsonb; v_fill jsonb := '{}'::jsonb;
  v_audience jsonb;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, false);
  IF v_problem IS NULL AND (jsonb_typeof(p_spec -> 'requestKey') IS DISTINCT FROM 'string'
      OR NOT (p_spec ->> 'requestKey') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    v_problem := 'requestKey'; END IF;
  IF v_problem IS NULL AND coalesce(jsonb_typeof(p_spec -> 'draftId'), 'null') <> 'null'
      AND (jsonb_typeof(p_spec -> 'draftId') <> 'string'
        OR NOT (p_spec ->> 'draftId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    v_problem := 'draftId'; END IF;
  IF v_problem IS NULL AND coalesce(jsonb_typeof(p_spec -> 'sendAfter'), 'null') NOT IN ('null', 'string') THEN
    v_problem := 'sendAfter'; END IF;
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  IF jsonb_typeof(p_spec -> 'sendAfter') = 'string' THEN
    BEGIN
      v_after := (p_spec ->> 'sendAfter')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'sendAfter');
    END;
  END IF;
  v_request := (p_spec ->> 'requestKey')::uuid;
  v_draft_id := (p_spec ->> 'draftId')::uuid;
  v_draft := coalesce((p_spec ->> 'draft')::boolean, false);
  v_resend := coalesce((p_spec ->> 'resend')::boolean, false);

  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_send', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE request_key = v_request;
  IF FOUND THEN
    IF c.event_id IS DISTINCT FROM e.id THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'requestKey'); END IF;
    RETURN jsonb_build_object('code', 'SUCCESS', 'campaignId', c.id, 'status', c.status,
      'recipients', coalesce(c.recipient_count, 0), 'excluded', 0, 'repeated', true);
  END IF;
  IF e.archived_at IS NOT NULL OR e.status = 'draft' THEN
    RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  IF v_group = 'selected' THEN
    v_selected := private.event_comm_selected(p_spec);
    IF EXISTS (SELECT 1 FROM unnest(v_selected) s WHERE NOT EXISTS (SELECT 1 FROM public.registrations r
        WHERE r.id = s AND r.event_id = e.id AND r.status <> 'superseded')) THEN
      RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'registrations'); END IF;
  END IF;
  v_previous := private.event_comm_previous(e.id);
  v_content := private.event_comm_content(p_spec, e.committee_id, v_previous);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  IF NOT v_draft AND v_after IS NOT NULL AND (v_after < clock_timestamp() + interval '1 minute'
      OR v_after > clock_timestamp() + interval '180 days') THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', 'sendAfter'); END IF;
  v_status := CASE WHEN v_draft THEN 'draft' WHEN v_after IS NOT NULL THEN 'scheduled' ELSE 'queued' END;
  v_key := private.event_comm_dedupe_key(v_kind, e.event_date, e.location);
  IF v_kind = 'date_changed' AND v_previous ->> 'previousEventDate' IS NOT NULL THEN
    v_context := jsonb_build_object('previousEventDate', v_previous ->> 'previousEventDate');
  ELSIF v_kind = 'location_changed' AND (v_previous ->> 'locationChanged')::boolean THEN
    v_context := jsonb_build_object('previousEventLocation', v_previous -> 'previousEventLocation');
  END IF;
  IF v_status = 'queued' THEN
    SELECT count(*), count(*) FILTER (WHERE v_resend
        OR NOT private.event_comm_already_sent(e.id, v_kind, v_key, r.email, v_draft_id))
      INTO v_total, v_new FROM private.event_comm_recipients(e.id, v_group, v_selected) r;
    IF v_new = 0 THEN
      RETURN jsonb_build_object('code', 'NO_RECIPIENTS', 'total', v_total, 'excluded', v_total); END IF;
  END IF;
  v_audience := jsonb_build_object('group', v_group, 'registrations', to_jsonb(v_selected), 'resend', v_resend);

  IF v_draft_id IS NOT NULL THEN
    SELECT * INTO c FROM private.email_campaigns WHERE id = v_draft_id AND event_id = e.id FOR UPDATE;
    IF NOT FOUND OR c.status <> 'draft' THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'draftId'); END IF;
    UPDATE private.email_campaigns SET status = v_status, language = coalesce(p_spec ->> 'language', 'both'),
      subject_en = v_content ->> 'subjectEn', subject_ar = v_content ->> 'subjectAr', audience = v_audience,
      updated_by = p_actor, updated_at = clock_timestamp(), revision = revision + 1,
      queued_by = CASE WHEN v_status = 'draft' THEN NULL ELSE p_actor END,
      queued_at = CASE WHEN v_status = 'draft' THEN NULL ELSE clock_timestamp() END,
      template_version_id = (v_content ->> 'versionId')::uuid,
      custom_text_en = nullif(btrim(p_spec ->> 'customTextEn'), ''),
      custom_text_ar = nullif(btrim(p_spec ->> 'customTextAr'), ''), context = v_context, event_kind = v_kind,
      dedupe_key = CASE WHEN v_status = 'queued' THEN v_key END, send_after = v_after, request_key = v_request
    WHERE id = c.id;
    v_id := c.id;
  ELSE
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, updated_by,
        updated_at, queued_by, queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context,
        event_id, event_kind, origin, dedupe_key, send_after, request_key)
    VALUES (v_status, coalesce(p_spec ->> 'language', 'both'), v_content ->> 'subjectEn', v_content ->> 'subjectAr',
      v_audience, p_actor, p_actor, clock_timestamp(), CASE WHEN v_status = 'draft' THEN NULL ELSE p_actor END,
      CASE WHEN v_status = 'draft' THEN NULL ELSE clock_timestamp() END, e.committee_id,
      (v_content ->> 'versionId')::uuid, nullif(btrim(p_spec ->> 'customTextEn'), ''),
      nullif(btrim(p_spec ->> 'customTextAr'), ''), v_context, e.id, v_kind, 'manual',
      CASE WHEN v_status = 'queued' THEN v_key END, v_after, v_request)
    RETURNING id INTO v_id;
  END IF;

  IF v_status = 'queued' THEN
    v_fill := private.event_comm_fill(v_id, v_resend);
    IF v_kind = 'date_changed' THEN
      -- An earlier date-change notice still waiting announces a date that is no longer current.
      UPDATE private.email_deliveries d SET status = 'skipped', skip_reason = 'cancelled', updated_at = clock_timestamp()
        FROM private.email_campaigns o
        WHERE d.campaign_id = o.id AND o.event_id = e.id AND o.event_kind = 'date_changed' AND o.id <> v_id
          AND d.status = 'pending';
      PERFORM private.email_finish_campaigns(o.id) FROM private.email_campaigns o
        WHERE o.event_id = e.id AND o.event_kind = 'date_changed' AND o.id <> v_id AND o.status IN ('queued', 'sending');
    END IF;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, e.id, 'authenticated', p_actor, CASE v_status WHEN 'draft' THEN 'event.comm_drafted'
      WHEN 'scheduled' THEN 'event.comm_scheduled' ELSE 'event.comm_queued' END,
    jsonb_build_object('campaignId', v_id, 'kind', v_kind, 'templateVersionId', v_content ->> 'versionId',
      'recipients', v_group, 'selected', cardinality(v_selected), 'resend', v_resend, 'sendAfter', v_after) || v_fill);
  RETURN jsonb_build_object('code', 'SUCCESS', 'campaignId', v_id, 'status', v_status,
    'recipients', coalesce((v_fill ->> 'queued')::integer, 0), 'excluded', coalesce((v_fill ->> 'excluded')::integer, 0));
END $$;

-- Discards a draft, or stops a scheduled or sending email: whatever has not gone out yet is not sent.
CREATE FUNCTION private.event_comm_cancel(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c private.email_campaigns%ROWTYPE; v_skipped integer := 0;
BEGIN
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign AND event_kind IS NOT NULL;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_send', c.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  SELECT * INTO c FROM private.email_campaigns WHERE id = p_campaign FOR UPDATE;
  IF c.status = 'draft' THEN
    DELETE FROM private.email_campaigns WHERE id = c.id;
  ELSIF c.status IN ('scheduled', 'queued', 'sending') THEN
    UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', updated_at = clock_timestamp()
      WHERE campaign_id = c.id AND status = 'pending';
    GET DIAGNOSTICS v_skipped = ROW_COUNT;
    UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = clock_timestamp(), cancelled_by = p_actor
      WHERE id = c.id;
  ELSE
    RETURN jsonb_build_object('code', 'INVALID_TRANSITION', 'status', c.status);
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (c.committee_id, c.event_id, 'authenticated', p_actor, 'event.comm_cancelled', jsonb_build_object(
    'campaignId', c.id, 'kind', c.event_kind, 'status', c.status, 'notSent', v_skipped));
  RETURN jsonb_build_object('code', 'SUCCESS', 'discarded', c.status = 'draft', 'notSent', v_skipped);
END $$;

-- The emails one send (or one automatic kind) went to, problems first.
CREATE FUNCTION private.event_comm_deliveries(p_actor uuid, p_event uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_campaigns uuid[];
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.can_in_committee(p_actor, 'events.comms_history', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_campaigns := private.event_comm_targets(e.id, p_target);
  IF v_campaigns IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', d.id, 'name', d.name, 'email', d.email, 'status', d.status, 'attempts', d.attempts, 'round', d.round,
      'error', d.last_error, 'skipReason', d.skip_reason, 'updatedAt', d.updated_at, 'acceptedAt', d.accepted_at,
      'deliveredAt', d.delivered_at, 'failedAt', d.failed_at)
      ORDER BY d.status NOT IN ('failed', 'skipped'), d.updated_at DESC, d.id)
    FROM (SELECT * FROM private.email_deliveries WHERE campaign_id = ANY (v_campaigns)
      ORDER BY status NOT IN ('failed', 'skipped'), updated_at DESC, id LIMIT 500) d), '[]'::jsonb));
END $$;

-- {"campaignId": …} (one send of this event) or {"automaticKind": …} (all its automatic emails of
-- that kind); null when the target is malformed or not this event's.
CREATE FUNCTION private.event_comm_targets(p_event uuid, p_target jsonb) RETURNS uuid[]
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_target -> 'campaignId') = 'string'
        AND (p_target ->> 'campaignId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      (SELECT nullif(array_agg(id), '{}') FROM private.email_campaigns
        WHERE id = (p_target ->> 'campaignId')::uuid AND event_id = p_event AND origin <> 'automatic')
    WHEN jsonb_typeof(p_target -> 'automaticKind') = 'string'
        AND p_target ->> 'automaticKind' IN ('registration_confirmation', 'waitlist', 'promoted') THEN
      (SELECT coalesce(array_agg(id), '{}') FROM private.email_campaigns
        WHERE event_id = p_event AND origin = 'automatic' AND event_kind = p_target ->> 'automaticKind') END;
$$;

-- Sends failed deliveries again (and those stopped because their sender lost the permission),
-- with the retrying organizer as sender. Accepted and delivered emails are never sent again;
-- suppressed addresses stay out.
CREATE FUNCTION private.event_comm_retry(p_actor uuid, p_event uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_campaigns uuid[]; v_retried integer;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_retry', e.committee_id)
     OR NOT private.can_in_committee(p_actor, 'events.comms_send', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF e.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  v_campaigns := private.event_comm_targets(e.id, p_target);
  IF v_campaigns IS NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  PERFORM 1 FROM private.email_campaigns WHERE id = ANY (v_campaigns) FOR UPDATE;
  UPDATE private.email_deliveries d SET status = 'pending', attempts = 0, round = round + 1,
    next_attempt_at = clock_timestamp(), last_error = NULL, failed_at = NULL, skip_reason = NULL,
    updated_at = clock_timestamp()
    FROM private.email_campaigns c
    WHERE c.id = d.campaign_id AND c.id = ANY (v_campaigns) AND c.status IN ('queued', 'sending', 'completed', 'halted')
      AND (d.status = 'failed' OR d.status = 'skipped' AND d.skip_reason = 'sender_not_authorized')
      AND d.round < 50 AND NOT EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email);
  GET DIAGNOSTICS v_retried = ROW_COUNT;
  IF v_retried = 0 THEN RETURN jsonb_build_object('code', 'NOTHING_TO_RETRY'); END IF;
  UPDATE private.email_campaigns c SET status = 'queued', queued_by = p_actor, completed_at = NULL, halted_at = NULL,
    halt_reason = NULL
    WHERE c.id = ANY (v_campaigns)
      AND EXISTS (SELECT 1 FROM private.email_deliveries d WHERE d.campaign_id = c.id AND d.status = 'pending');
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, e.id, 'authenticated', p_actor, 'event.comm_retried', jsonb_build_object(
    'target', p_target, 'retried', v_retried));
  RETURN jsonb_build_object('code', 'SUCCESS', 'retried', v_retried);
END $$;

-- The settings of one kind: template, language, recipients, subject and custom text, and (for
-- automatic and change kinds) whether it is on. Turning automatic emails on makes the editor
-- their sender, so it also needs events.comms_send.
CREATE FUNCTION private.event_comm_settings_save(p_actor uuid, p_event uuid, p_settings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_problem text; v_content jsonb; v_kind text := p_settings ->> 'kind';
  v_enabled boolean;
BEGIN
  v_problem := private.event_comm_spec_problem(p_settings, true);
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_templates', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  v_enabled := coalesce((p_settings ->> 'enabled')::boolean, false)
    AND v_kind IN ('registration_confirmation', 'waitlist', 'promoted', 'date_changed', 'location_changed');
  IF v_enabled AND v_kind IN ('registration_confirmation', 'waitlist', 'promoted')
     AND NOT private.can_in_committee(p_actor, 'events.comms_send', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN', 'field', 'enabled'); END IF;
  -- A change notice's previous date or location exists once a change is recorded: allowed here.
  v_content := private.event_comm_content(p_settings, e.committee_id,
    '{"previousEventDate": "", "locationChanged": true}'::jsonb);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  INSERT INTO private.event_comm_settings (event_id, kind, enabled, template_id, language, recipients, subject_en,
      subject_ar, custom_text_en, custom_text_ar, updated_by, updated_at)
  VALUES (e.id, v_kind, v_enabled, (p_settings ->> 'templateId')::uuid, coalesce(p_settings ->> 'language', 'both'),
    p_settings ->> 'recipients', nullif(btrim(p_settings ->> 'subjectEn'), ''), nullif(btrim(p_settings ->> 'subjectAr'), ''),
    nullif(btrim(p_settings ->> 'customTextEn'), ''), nullif(btrim(p_settings ->> 'customTextAr'), ''), p_actor,
    clock_timestamp())
  ON CONFLICT (event_id, kind) DO UPDATE SET enabled = excluded.enabled, template_id = excluded.template_id,
    language = excluded.language, recipients = excluded.recipients, subject_en = excluded.subject_en,
    subject_ar = excluded.subject_ar, custom_text_en = excluded.custom_text_en, custom_text_ar = excluded.custom_text_ar,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, e.id, 'authenticated', p_actor, 'event.comm_settings_changed', jsonb_build_object(
    'kind', v_kind, 'enabled', v_enabled, 'templateVersionId', v_content ->> 'versionId',
    'recipients', p_settings ->> 'recipients', 'language', coalesce(p_settings ->> 'language', 'both')));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- Adds or changes a reminder rule (at most ten per event); its editor becomes its sender. A rule
-- whose time has already passed for the current date is kept for later dates and sends nothing
-- now ("passed").
CREATE FUNCTION private.event_reminder_save(p_actor uuid, p_event uuid, p_rule uuid, p_spec jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e public.events%ROWTYPE; v_problem text; v_content jsonb; v_offset integer; v_id uuid; v_passed boolean;
BEGIN
  v_problem := private.event_comm_spec_problem(p_spec, true);
  IF v_problem IS NULL AND p_spec ->> 'kind' NOT IN ('reminder', 'attendance_reminder', 'post_event') THEN
    v_problem := 'kind'; END IF;
  IF v_problem IS NULL AND (jsonb_typeof(p_spec -> 'offsetMinutes') IS DISTINCT FROM 'number'
      OR NOT (p_spec ->> 'offsetMinutes') ~ '^-?[0-9]{1,6}$'
      OR (p_spec ->> 'offsetMinutes')::integer NOT BETWEEN -20160 AND 86400 OR (p_spec ->> 'offsetMinutes')::integer = 0) THEN
    v_problem := 'offsetMinutes'; END IF;
  IF v_problem IS NOT NULL THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR', 'field', v_problem); END IF;
  v_offset := (p_spec ->> 'offsetMinutes')::integer;
  SELECT * INTO e FROM public.events WHERE id = p_event;
  IF NOT FOUND OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_reminders', e.committee_id)
     OR NOT private.can_in_committee(p_actor, 'events.comms_send', e.committee_id) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF e.archived_at IS NOT NULL THEN RETURN jsonb_build_object('code', 'EVENT_UNAVAILABLE'); END IF;
  v_content := private.event_comm_content(p_spec, e.committee_id, '{}'::jsonb);
  IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN v_content; END IF;
  v_passed := e.event_date - make_interval(mins => v_offset) <= clock_timestamp();
  IF p_rule IS NULL THEN
    PERFORM 1 FROM public.events WHERE id = e.id FOR UPDATE;
    IF (SELECT count(*) FROM private.event_reminder_rules WHERE event_id = e.id) >= 10 THEN
      RETURN jsonb_build_object('code', 'LIMIT_REACHED'); END IF;
    INSERT INTO private.event_reminder_rules (event_id, kind, offset_minutes, recipients, template_id, language,
        subject_en, subject_ar, custom_text_en, custom_text_ar, enabled, fired_for, created_by, updated_by)
    VALUES (e.id, p_spec ->> 'kind', v_offset, p_spec ->> 'recipients', (p_spec ->> 'templateId')::uuid,
      coalesce(p_spec ->> 'language', 'both'), nullif(btrim(p_spec ->> 'subjectEn'), ''),
      nullif(btrim(p_spec ->> 'subjectAr'), ''), nullif(btrim(p_spec ->> 'customTextEn'), ''),
      nullif(btrim(p_spec ->> 'customTextAr'), ''), coalesce((p_spec ->> 'enabled')::boolean, true),
      CASE WHEN v_passed THEN e.event_date END, p_actor, p_actor)
    RETURNING id INTO v_id;
  ELSE
    UPDATE private.event_reminder_rules SET kind = p_spec ->> 'kind', offset_minutes = v_offset,
      recipients = p_spec ->> 'recipients', template_id = (p_spec ->> 'templateId')::uuid,
      language = coalesce(p_spec ->> 'language', 'both'), subject_en = nullif(btrim(p_spec ->> 'subjectEn'), ''),
      subject_ar = nullif(btrim(p_spec ->> 'subjectAr'), ''), custom_text_en = nullif(btrim(p_spec ->> 'customTextEn'), ''),
      custom_text_ar = nullif(btrim(p_spec ->> 'customTextAr'), ''), enabled = coalesce((p_spec ->> 'enabled')::boolean, true),
      fired_for = CASE WHEN v_passed THEN e.event_date END, updated_by = p_actor, updated_at = clock_timestamp()
    WHERE id = p_rule AND event_id = e.id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('code', 'NOT_FOUND', 'field', 'rule'); END IF;
  END IF;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (e.committee_id, e.id, 'authenticated', p_actor, 'event.reminder_saved', jsonb_build_object(
    'ruleId', v_id, 'kind', p_spec ->> 'kind', 'offsetMinutes', v_offset, 'recipients', p_spec ->> 'recipients',
    'templateVersionId', v_content ->> 'versionId', 'enabled', coalesce((p_spec ->> 'enabled')::boolean, true),
    'passed', v_passed));
  RETURN jsonb_build_object('code', 'SUCCESS', 'ruleId', v_id, 'passed', v_passed);
END $$;

CREATE FUNCTION private.event_reminder_delete(p_actor uuid, p_rule uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r private.event_reminder_rules%ROWTYPE; v_committee uuid;
BEGIN
  SELECT * INTO r FROM private.event_reminder_rules WHERE id = p_rule;
  IF FOUND THEN SELECT committee_id INTO v_committee FROM public.events WHERE id = r.event_id; END IF;
  IF r.id IS NULL OR p_actor IS NULL OR NOT private.can_in_committee(p_actor, 'events.comms_view', v_committee) THEN
    RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  IF NOT private.lock_committee_permission(p_actor, 'events.comms_reminders', v_committee) THEN
    RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  DELETE FROM private.event_reminder_rules WHERE id = r.id;
  INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
  VALUES (v_committee, r.event_id, 'authenticated', p_actor, 'event.reminder_deleted', jsonb_build_object(
    'ruleId', r.id, 'kind', r.kind, 'offsetMinutes', r.offset_minutes));
  RETURN jsonb_build_object('code', 'SUCCESS');
END $$;

-- =============================================================================================
-- 6. Automatic emails: confirmation, waitlist and promotion, while turned on
-- =============================================================================================

-- Queues the kind's email for a new or promoted registration (walk-ins excluded), once per
-- address and event, sent by whoever turned it on (checked again when sent). It never blocks the
-- registration: a failure is audited (event.comm_failed) and the registration stands.
CREATE FUNCTION private.event_comm_on_registration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_kind text; s private.event_comm_settings%ROWTYPE; v_committee uuid; v_content jsonb; r record; v_id uuid;
BEGIN
  IF NEW.walk_in OR NEW.status = 'superseded' THEN RETURN NULL; END IF;
  v_kind := CASE
    WHEN TG_OP = 'INSERT' OR OLD.status = 'superseded' THEN
      CASE NEW.status WHEN 'confirmed' THEN 'registration_confirmation' WHEN 'waitlisted' THEN 'waitlist' END
    WHEN OLD.status = 'waitlisted' AND NEW.status = 'confirmed' THEN 'promoted' END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM private.event_comm_settings WHERE event_id = NEW.event_id AND kind = v_kind AND enabled;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT committee_id INTO v_committee FROM public.events WHERE id = NEW.event_id;
  BEGIN
    -- The overview shows a sender without the permission and an unusable template.
    IF s.updated_by IS NULL OR NOT private.can_in_committee(s.updated_by, 'events.comms_send', v_committee) THEN
      RETURN NULL; END IF;
    v_content := private.event_comm_content(jsonb_build_object('kind', v_kind,
      'templateId', coalesce(s.template_id, private.event_comm_default_template(v_kind)), 'language', s.language,
      'subjectEn', s.subject_en, 'subjectAr', s.subject_ar), v_committee, '{}'::jsonb);
    IF v_content ->> 'code' <> 'SUCCESS' THEN RETURN NULL; END IF;
    SELECT * INTO r FROM private.event_comm_recipients(NEW.event_id, 'selected', ARRAY[NEW.id]);
    IF NOT FOUND OR private.event_comm_already_sent(NEW.event_id, v_kind, v_kind, r.email, NULL) THEN RETURN NULL; END IF;
    INSERT INTO private.email_campaigns (status, language, subject_en, subject_ar, audience, created_by, queued_by,
        queued_at, committee_id, template_version_id, custom_text_en, custom_text_ar, context, event_id, event_kind,
        origin, dedupe_key, recipient_count)
    VALUES ('queued', s.language, v_content ->> 'subjectEn', v_content ->> 'subjectAr',
      jsonb_build_object('group', 'selected', 'registrations', jsonb_build_array(NEW.id)), s.updated_by, s.updated_by,
      clock_timestamp(), v_committee, (v_content ->> 'versionId')::uuid, s.custom_text_en, s.custom_text_ar,
      '{}'::jsonb, NEW.event_id, v_kind, 'automatic', v_kind, 1)
    RETURNING id INTO v_id;
    INSERT INTO private.email_deliveries (campaign_id, member_id, registration_id, email, name)
    VALUES (v_id, r.member_id, NEW.id, r.email, r.name);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO private.uc02_audit (committee_id, event_id, registration_id, actor_kind, actor_user_id, action, changes)
    VALUES (v_committee, NEW.event_id, NEW.id, 'migration', NULL, 'event.comm_failed', jsonb_build_object(
      'kind', v_kind, 'error', left(SQLERRM, 200)));
  END;
  RETURN NULL;
END $$;

CREATE TRIGGER registrations_event_comms AFTER INSERT OR UPDATE OF status ON public.registrations
  FOR EACH ROW EXECUTE FUNCTION private.event_comm_on_registration();

-- =============================================================================================
-- 7. The dispatcher's claim: event emails come due, are checked as service messages, and carry
--    the event's current values and the registration's status
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.email_claim_deliveries(p_limit integer, p_lease_seconds integer, p_campaign uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; d record; v_out jsonb := '[]'::jsonb; v_skip text; v_context jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  -- Scheduled event emails and reminder rules that came due are queued first (ADR 0042).
  PERFORM private.event_comm_materialize();
  FOR c IN SELECT id, queued_by, committee_id, event_id, event_kind FROM private.email_campaigns
      WHERE status IN ('queued', 'sending') AND (p_campaign IS NULL OR id = p_campaign) FOR UPDATE SKIP LOCKED LOOP
    -- An event email's sender needs events.comms_send in the event's committee; a campaign's,
    -- email.send in its scope.
    IF c.queued_by IS NULL OR NOT (CASE WHEN c.event_kind IS NULL
        THEN private.email_can(c.queued_by, 'email.send', c.committee_id)
        ELSE private.can_in_committee(c.queued_by, 'events.comms_send', c.committee_id) END) THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'sender_not_authorized',
        lease_until = NULL, updated_at = clock_timestamp()
        WHERE campaign_id = c.id AND status IN ('pending', 'sending');
      UPDATE private.email_campaigns SET status = 'halted', halted_at = clock_timestamp(),
        halt_reason = 'SENDER_NOT_AUTHORIZED' WHERE id = c.id;
      INSERT INTO private.uc02_audit (committee_id, event_id, actor_kind, actor_user_id, action, changes)
      VALUES (c.committee_id, c.event_id, 'migration', NULL, 'email.campaign_halted', jsonb_build_object(
        'campaignId', c.id, 'reason', 'SENDER_NOT_AUTHORIZED', 'queuedBy', c.queued_by));
    END IF;
  END LOOP;
  FOR d IN SELECT dl.id, dl.campaign_id, dl.member_id, dl.email, dl.name, dl.attempts, dl.round, cp.audience,
        cp.language, cp.subject_en, cp.subject_ar, cp.body_en, cp.body_ar, cp.committee_id, cp.template_version_id,
        cp.custom_text_en, cp.custom_text_ar, cp.context, cp.event_id, cp.event_kind,
        rg.status::text AS registration_status, ev.title AS event_title, ev.event_date, ev.location AS event_location,
        ev.archived_at AS event_archived_at, ev.status::text AS event_status, cm.name AS committee_name,
        cm.name_ar AS committee_name_ar
      FROM private.email_deliveries dl JOIN private.email_campaigns cp ON cp.id = dl.campaign_id
        LEFT JOIN public.registrations rg ON rg.id = dl.registration_id
        LEFT JOIN public.events ev ON ev.id = cp.event_id
        LEFT JOIN public.committees cm ON cm.id = ev.committee_id
      WHERE cp.status IN ('queued', 'sending') AND (p_campaign IS NULL OR cp.id = p_campaign)
        AND ((dl.status = 'pending' AND dl.next_attempt_at <= clock_timestamp())
          OR (dl.status = 'sending' AND dl.lease_until < clock_timestamp()))
      ORDER BY dl.next_attempt_at, dl.id LIMIT p_limit
      FOR UPDATE OF dl SKIP LOCKED LOOP
    IF d.event_kind IS NOT NULL THEN
      -- Service messages about an event the person registered for: no announcement preference,
      -- but the registration must still stand and suppressions apply.
      v_skip := CASE
        WHEN d.registration_status IS NULL OR d.registration_status NOT IN ('confirmed', 'waitlisted')
          THEN 'registration_ended'
        WHEN d.event_archived_at IS NOT NULL OR d.event_status = 'draft' THEN 'not_eligible'
        WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    ELSE
      v_skip := CASE
        WHEN NOT EXISTS (SELECT 1 FROM public.members m WHERE m.id = d.member_id
            AND m.status::text = ANY (coalesce(nullif(private.email_text_list(d.audience, 'statuses'), '{}'), ARRAY['member'])))
          THEN 'not_eligible'
        WHEN d.committee_id IS NOT NULL AND NOT private.email_in_committees(d.member_id, ARRAY[d.committee_id])
          THEN 'not_eligible'
        WHEN EXISTS (SELECT 1 FROM private.email_preferences p WHERE p.member_id = d.member_id AND NOT p.announcements)
          THEN 'unsubscribed'
        WHEN EXISTS (SELECT 1 FROM private.email_suppressions s WHERE s.email = d.email) THEN 'suppressed' END;
    END IF;
    IF v_skip IS NOT NULL THEN
      UPDATE private.email_deliveries SET status = 'skipped', skip_reason = v_skip, lease_until = NULL,
        updated_at = clock_timestamp() WHERE id = d.id;
      CONTINUE;
    END IF;
    UPDATE private.email_deliveries SET status = 'sending', attempts = attempts + 1,
      lease_until = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = clock_timestamp()
      WHERE id = d.id;
    UPDATE private.email_campaigns SET status = 'sending' WHERE id = d.campaign_id AND status = 'queued';
    v_context := coalesce(d.context, '{}'::jsonb);
    IF d.event_kind IS NOT NULL THEN
      v_context := v_context || jsonb_build_object('eventId', d.event_id, 'eventName', d.event_title,
        'eventDate', d.event_date, 'eventLocation', d.event_location, 'committeeName', d.committee_name,
        'committeeNameAr', d.committee_name_ar, 'registrationStatus', d.registration_status);
    END IF;
    v_out := v_out || jsonb_build_object('id', d.id, 'campaignId', d.campaign_id, 'email', d.email, 'name', d.name,
      'attempt', d.attempts + 1, 'round', d.round, 'eventKind', d.event_kind, 'language', d.language,
      'subjectEn', d.subject_en, 'subjectAr', d.subject_ar, 'bodyEn', d.body_en, 'bodyAr', d.body_ar,
      'templateVersionId', d.template_version_id, 'customTextEn', d.custom_text_en,
      'customTextAr', d.custom_text_ar, 'context', v_context);
  END LOOP;
  PERFORM private.email_finish_campaigns(p_campaign);
  RETURN jsonb_build_object('code', 'SUCCESS', 'deliveries', v_out);
END $$;

-- =============================================================================================
-- 8. The Email Centre keeps to its own campaigns; the fixed date-change notices stop
-- =============================================================================================

CREATE OR REPLACE FUNCTION private.email_list_campaigns(p_actor uuid, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_society boolean; v_committees uuid[];
BEGIN
  IF NOT private.email_any(p_actor) THEN RETURN jsonb_build_object('code', 'FORBIDDEN'); END IF;
  IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN RETURN jsonb_build_object('code', 'VALIDATION_ERROR'); END IF;
  v_society := private.email_visible(p_actor, NULL);
  v_committees := private.email_committees(p_actor, ARRAY['email.view', 'email.compose', 'email.send']);
  RETURN jsonb_build_object('code', 'SUCCESS',
    'total', (SELECT count(*) FROM private.email_campaigns c
      WHERE c.event_kind IS NULL AND (c.committee_id IS NULL AND v_society OR c.committee_id = ANY (v_committees))),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'language', c.language,
        'subject', coalesce(c.subject_en, c.subject_ar), 'createdAt', c.created_at,
        'createdByEmail', private.membership_actor_email(c.created_by), 'queuedAt', c.queued_at,
        'queuedByEmail', private.membership_actor_email(c.queued_by), 'recipientCount', c.recipient_count,
        'completedAt', c.completed_at, 'haltReason', c.halt_reason, 'committeeId', c.committee_id,
        'committee', (SELECT name FROM public.committees WHERE id = c.committee_id),
        'counts', CASE WHEN c.status = 'draft' THEN NULL ELSE private.email_campaign_counts(c.id) END)
        ORDER BY c.created_at DESC, c.id)
      FROM (SELECT * FROM private.email_campaigns x WHERE x.event_kind IS NULL
          AND (x.committee_id IS NULL AND v_society OR x.committee_id = ANY (v_committees))
        ORDER BY created_at DESC, id OFFSET p_offset LIMIT 20) c), '[]'::jsonb));
END $$;

-- The campaign routines refuse event emails (they are managed on the event's page).
ALTER FUNCTION private.email_get_campaign(uuid, uuid) RENAME TO email_get_campaign_base;
ALTER FUNCTION private.email_save_campaign(uuid, uuid, integer, jsonb) RENAME TO email_save_campaign_base;
ALTER FUNCTION private.email_queue_campaign(uuid, uuid, integer, integer) RENAME TO email_queue_campaign_base;
ALTER FUNCTION private.email_cancel_campaign(uuid, uuid) RENAME TO email_cancel_campaign_base;
ALTER FUNCTION private.email_record_test(uuid, uuid, text) RENAME TO email_record_test_base;

CREATE FUNCTION private.email_is_event_campaign(p_campaign uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM private.email_campaigns WHERE id = p_campaign AND event_kind IS NOT NULL);
$$;
CREATE FUNCTION private.email_get_campaign(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF private.email_is_event_campaign(p_campaign) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.email_get_campaign_base(p_actor, p_campaign);
END $$;
CREATE FUNCTION private.email_save_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_content jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF private.email_is_event_campaign(p_campaign) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.email_save_campaign_base(p_actor, p_campaign, p_revision, p_content);
END $$;
CREATE FUNCTION private.email_queue_campaign(p_actor uuid, p_campaign uuid, p_revision integer, p_expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF private.email_is_event_campaign(p_campaign) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.email_queue_campaign_base(p_actor, p_campaign, p_revision, p_expected);
END $$;
CREATE FUNCTION private.email_cancel_campaign(p_actor uuid, p_campaign uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF private.email_is_event_campaign(p_campaign) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.email_cancel_campaign_base(p_actor, p_campaign);
END $$;
CREATE FUNCTION private.email_record_test(p_actor uuid, p_campaign uuid, p_outcome text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF private.email_is_event_campaign(p_campaign) THEN RETURN jsonb_build_object('code', 'NOT_FOUND'); END IF;
  RETURN private.email_record_test_base(p_actor, p_campaign, p_outcome);
END $$;

-- A new date no longer queues the fixed ADR 0035 notice: the organizer chooses to notify, and
-- the email goes through event communications. Notices still waiting from before announce a date
-- that is no longer current. edit_event keeps calling this (same signature) and audits 0 notices.
CREATE OR REPLACE FUNCTION private.event_queue_change_notices(p_event uuid, p_change uuid, p_from timestamptz,
  p_to timestamptz, p_actor uuid)
RETURNS integer LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE private.event_change_notices SET status = 'superseded', updated_at = clock_timestamp()
    WHERE event_id = p_event AND status = 'pending';
  RETURN 0;
END $$;

-- =============================================================================================
-- Ownership and privileges: every new routine runs as uc02_routine_owner; app_runtime executes only
-- the entry points. Replaced routines keep their owner and grants; renamed ones lose app_runtime.
-- =============================================================================================

DO $$ DECLARE v_fn text; BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'private.event_comm_kinds()', 'private.event_comm_default_recipients(text)',
    'private.event_comm_default_template(text)', 'private.event_comm_fields(text,jsonb)',
    'private.event_comm_previous(uuid)', 'private.event_comm_recipients(uuid,text,uuid[])',
    'private.event_comm_template(uuid,uuid)', 'private.event_comm_text_fields(text[])',
    'private.event_comm_already_sent(uuid,text,text,text,uuid)', 'private.event_comm_dedupe_key(text,timestamptz,text)',
    'private.event_comm_selected(jsonb)', 'private.event_comm_spec_problem(jsonb,boolean)',
    'private.event_comm_content(jsonb,uuid,jsonb)', 'private.event_comm_fill(uuid,boolean)',
    'private.event_comm_json(private.email_campaigns)', 'private.event_comm_materialize()',
    'private.event_comm_targets(uuid,jsonb)', 'private.event_comm_on_registration()',
    'private.email_is_event_campaign(uuid)',
    'private.event_comm_overview(uuid,uuid)', 'private.event_comm_preview(uuid,uuid,jsonb)',
    'private.event_comm_send(uuid,uuid,jsonb)', 'private.event_comm_cancel(uuid,uuid)',
    'private.event_comm_deliveries(uuid,uuid,jsonb)', 'private.event_comm_retry(uuid,uuid,jsonb)',
    'private.event_comm_settings_save(uuid,uuid,jsonb)', 'private.event_reminder_save(uuid,uuid,uuid,jsonb)',
    'private.event_reminder_delete(uuid,uuid)',
    'private.email_get_campaign(uuid,uuid)', 'private.email_save_campaign(uuid,uuid,integer,jsonb)',
    'private.email_queue_campaign(uuid,uuid,integer,integer)', 'private.email_cancel_campaign(uuid,uuid)',
    'private.email_record_test(uuid,uuid,text)',
    'private.email_get_campaign_base(uuid,uuid)', 'private.email_save_campaign_base(uuid,uuid,integer,jsonb)',
    'private.email_queue_campaign_base(uuid,uuid,integer,integer)', 'private.email_cancel_campaign_base(uuid,uuid)',
    'private.email_record_test_base(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO uc02_routine_owner', v_fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, app_runtime, app_maintenance, service_role', v_fn);
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'private.event_comm_overview(uuid,uuid)', 'private.event_comm_preview(uuid,uuid,jsonb)',
    'private.event_comm_send(uuid,uuid,jsonb)', 'private.event_comm_cancel(uuid,uuid)',
    'private.event_comm_deliveries(uuid,uuid,jsonb)', 'private.event_comm_retry(uuid,uuid,jsonb)',
    'private.event_comm_settings_save(uuid,uuid,jsonb)', 'private.event_reminder_save(uuid,uuid,uuid,jsonb)',
    'private.event_reminder_delete(uuid,uuid)',
    'private.email_get_campaign(uuid,uuid)', 'private.email_save_campaign(uuid,uuid,integer,jsonb)',
    'private.email_queue_campaign(uuid,uuid,integer,integer)', 'private.email_cancel_campaign(uuid,uuid)',
    'private.email_record_test(uuid,uuid,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_runtime', v_fn);
  END LOOP;
END $$;

DO $$ BEGIN
  IF private.core_schema_version() <> 52
     OR (SELECT count(*) FROM private.permission_catalog WHERE key LIKE 'events.comms\_%') <> 6
     OR (SELECT count(*) FROM private.email_templates t JOIN private.email_template_versions v
          ON v.id = t.published_version_id
          WHERE t.id = ANY (SELECT private.event_comm_default_template(k) FROM unnest(private.event_comm_kinds()) k)
            AND t.purpose = 'event' AND t.committee_id IS NULL AND v.design IS NOT NULL) <> 12
     OR NOT (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN
          ('private.event_reminder_rules'::regclass, 'private.event_comm_settings'::regclass))
     OR has_table_privilege('app_runtime', 'private.event_reminder_rules', 'SELECT')
     OR has_table_privilege('app_runtime', 'private.event_comm_settings', 'SELECT')
     OR has_function_privilege('app_runtime', 'private.event_comm_fill(uuid,boolean)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.email_get_campaign_base(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('app_runtime', 'private.event_comm_on_registration()', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.event_comm_send(uuid,uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_get_campaign(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('app_runtime', 'private.email_claim_deliveries(integer,integer,uuid)', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'registrations_event_comms'
          AND tgrelid = 'public.registrations'::regclass) THEN
    RAISE EXCEPTION '0052 self-check failed';
  END IF;
END $$;
