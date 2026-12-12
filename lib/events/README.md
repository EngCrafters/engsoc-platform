# events

Domain module for the `events` table (`db/schema.ts`). Owns everything about
reading published events for the public site; creating/publishing them is
the admin dashboard scope described in CLAUDE.md, not built yet.

Reads go through the narrow `private.list_public_events` /
`private.get_public_event` routines (`db/migrations/0007_uc02_public_event_reads.sql`),
called over the restricted `app_runtime` connection (`db/index.ts`) — the
same trusted-server-boundary pattern as `lib/registrations`. These routines
derive `availability` ("open" | "waitlist" | "closed") from status, capacity,
confirmed count and pending waitlist rows server-side, so the public surface
never receives raw status, capacity, counts, or committee IDs.

Exports `getPublicEventPage({ period, cursor })` (cursor-paginated
upcoming/past discovery, 20 per page) and `getPublicEvent(eventId)` (single
event, or `null` for anything not visible — draft, archived, or a malformed
ID all resolve the same way, so `app/(marketing)/events/[id]/page.tsx` can
call `notFound()` uniformly). Cursors are opaque base64url-encoded
`{v, period, date, id}` objects, validated on decode; an invalid or
mismatched-period cursor is treated as no cursor, not an error.

Cursor boundaries retain PostgreSQL's timestamp text, including microseconds,
through encode/decode and the next routine call. Only the public event display
uses JavaScript `Date` (millisecond precision). Converting the cursor boundary
through `Date` would repeat upcoming rows or skip past rows within the same
millisecond. The precise boundary stays in hidden query rows and never adds a
public event or HTTP DTO field; each page still uses one canonical routine call.

Each event carries `titleEn`, `titleAr`, `descriptionEn` and `descriptionAr` (ADR 0050, from
`private.public_event_options`), null where a language has none; `title` and `description` stay
the display text (English, otherwise Arabic).

How people register (ADR 0053, migration 0064) is `registration` on each event: the method
(`internal`, `external`, `email`, `none`), the derived state, the dates, and the link or address
only while registration is open. `registration.ts` holds the rules for links and addresses (the
same as the migration's constraints), where a link leads, `mailto:` links and the subject;
`registration-note.ts` words a card's line and the event page's registration section for Core's
own public pages.

Descriptions are read by `description.ts` (paragraphs, headings, numbered and bulleted lists,
bold, links, each block's language and direction, phrases in the other language isolated) and
rendered by `components/event-description.tsx`; `description-format.ts` is the editor's toolbar,
writing the plain text the reader reads back. ESWebsite has a copy of the reader
(`lib/event-description.ts`); both test `tests/fixtures/event-descriptions.json`.

Import from `./index.ts` only. `./db.ts` (queries), `./types.ts` (shapes) and
`./format.ts` (Asia/Muscat date formatting, D01) are implementation details
and shouldn't be imported directly from outside `lib/events/`.
