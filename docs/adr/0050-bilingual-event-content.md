# 0050 — Bilingual event titles and descriptions

Status: accepted (owner request, 2026-12-11). Extends the events data contract
(`docs/UC-02_Data_and_Security.md`) and the public API v1 `Event` schema with optional fields.
Related: migration `0061_bilingual_event_content`, [ADR 0046](0046-registration-forms.md) (forms
already have `title_en` and `title_ar`).

## Context

An event had one title and one description, "as the committee wrote it". The website shows every
page in English or Arabic, so an event read the same in both, whichever language it was written in.
The owner asked for an English and an Arabic title and description, each optional, at least one
title required, with a fallback when a translation is missing, without losing existing text.

## Decision

**Four new nullable columns on `public.events`**: `title_en`, `title_ar`, `description_en`,
`description_ar` (the names registration forms already use). Each title is trimmed and 1–200
characters; each description has text and at most 10,000 characters.

**`title` and `description` stay, as the display text**: the English version when there is one,
otherwise the Arabic one. Every routine that is not language-aware (certificates, exports, the
dashboard's lists, audit, the Email Centre's event list) keeps reading them unchanged. They are not a
second copy that can drift: constraints `events_title_languages` and `events_description_languages`
require `title = coalesce(title_en, title_ar)` and `description = coalesce(description_en,
description_ar)` whenever a language column is set, and only the routines write them. A row with no
language column (none exist after the migration; test fixtures insert such rows) reads as English.

- **At least one title is required.** A published or full event needs at least one description
  (as before, through `description`). The other language is optional.
- **Existing events keep their text.** Migration 0061 puts each existing title and description in
  the language it is written in: Arabic when it has more Arabic letters than Latin ones, otherwise
  English. `title` and `description` are not rewritten; no revision changes.
- **Routines.** `save_event` (dashboard) and `event_create` / `event_edit` take the four texts as
  one `content` object; edits compare and audit each language. `create_event`, `edit_event` and
  `save_event_details` remain as single-language wrappers (they change the English text and keep
  the Arabic). Validation refusals name the field (`title` with `one_required`, `titleEn`,
  `titleAr`, `descriptionEn`, `descriptionAr`, or `description` with `required_published`).
- **Public API v1** adds optional `titleEn`, `titleAr`, `descriptionEn`, `descriptionAr` (string or
  null) to `Event`. `title` and `description` keep their meaning (the display text), so older
  clients are unaffected. Registration-form contexts and form titles of event forms give
  `{ en, ar }` from the event, with an empty string where a language has none (as a form's own
  titles); `GET /v1/me/events` adds `titleEn` and `titleAr`.
- **Fallback.** A page in English shows the English text, otherwise the Arabic; a page in Arabic
  shows the Arabic, otherwise the English. The website applies this to cards, the events timeline,
  event pages (including the description's paragraphs), registration pages, the member's events
  and page titles and descriptions for search engines.
- **Emails.** Event emails already render an English part and an Arabic part (ADR 0041). The
  dispatcher's context gains `eventNameEn` and `eventNameAr`; `{{eventName}}` uses the event's
  English title in the English part and its Arabic title in the Arabic part, each falling back to
  the other. A registration form without an event uses its own `title_en` and `title_ar`.
- **Not changed**: certificates keep the display title for `activityName` (a certificate's language
  is its template's); the dashboard's lists show the display title.

## Consequences

- An Arabic-only event is possible and shows in Arabic on the English site rather than not at all.
- Any new language-aware reader should use the four columns (with the legacy fallback in
  `private.event_text`), never parse `title`.
