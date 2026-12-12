# Admin events

This server-side data-access layer powers UC-02 M6 event management. It
returns minimal event DTOs, invokes only fixed `private.*` routines through
the restricted `app_runtime` database role, and never returns registration
identity from the list path.

`listAdminEvents` calls `private.list_admin_events`, which rechecks the active
administrative access level, applies the requested lifecycle and committee filter
in PostgreSQL, uses a `(event_date, id)` cursor, and computes only confirmed
and waitlisted totals. `getAdminEvent` calls `private.get_admin_event`, which
applies the same grant predicate, so an event visible in the list always opens
in the detail view; a malformed, missing or out-of-scope id returns `null` (404)
and a malformed id never reaches the database.

`writeAdminEvent` saves through `private.save_event` (migration 0061): the English and Arabic
title and description as one content object (ADR 0050), with the date, location, capacity, cover
and phone requirement. `validation.ts` holds the form's field rules and messages, shared by the
event form and `saveEventAction`: any date from 1980 to 2100, past dates included (ADR 0049), at least one title, an optional end after the start (ADR 0051), and one message per field; it also turns the routines' `field`/`reason`
refusals into the same messages. `status.ts` derives the lifecycle status: a draft stays a draft
whatever its date, and a published or full event is "past" once it has started.

Since migration 0064 (ADR 0053) `save_event` also takes the registration settings (method, link,
address, the form's dates and the confirmation of a change of method). `draft.ts` is the editor's
draft: the fields as typed, what a save sends for the chosen method, what counts as a change, and
Oman-time date values (an unchanged time saved with seconds is sent as saved). `registration.ts`
words the methods and where registration stands. `lib/edits.ts` compares and merges drafts for
the event editor and a form's settings.
