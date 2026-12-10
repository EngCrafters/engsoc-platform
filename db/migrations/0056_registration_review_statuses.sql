-- 0056: registration statuses for registration forms (owner request 2026-12-09, ADR 0046).
-- Requires 0055.
--
-- A form may accept registrations only after review, and let members withdraw:
--   pending    submitted, awaiting the organizers' decision; holds no seat
--   rejected   declined by the organizers
--   withdrawn  withdrawn by the member
-- Every existing reader filters confirmed or waitlisted, so none of these is ever counted as a
-- seat, an attendee or a recipient. A new enum value cannot be used in the transaction that adds
-- it, so 0057 uses them.

ALTER TYPE public.registration_status ADD VALUE IF NOT EXISTS 'pending';
ALTER TYPE public.registration_status ADD VALUE IF NOT EXISTS 'rejected';
ALTER TYPE public.registration_status ADD VALUE IF NOT EXISTS 'withdrawn';

CREATE OR REPLACE FUNCTION private.core_schema_version() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 56 $$;
