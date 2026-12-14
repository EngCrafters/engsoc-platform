# 0054 — Committee names from the database everywhere

Status: accepted (owner request, 2026-12-14). Extends [ADR 0034](0034-member-recipients-and-public-leadership.md)
(the public leadership tree) and [ADR 0036](0036-registration-steps-and-committee-enrollment.md) (the committees' Arabic
names and descriptions). Related: migration `0065_committee_names_from_database`.

## Context

Committees have an English name (`public.committees.name`), an Arabic name (`name_ar`) and
descriptions in both languages, edited in the dashboard; teams have the same in
`private.committee_teams`. The registration options (`GET /v1/membership-options`) and a member's
own committees already sent both names. Four other readers sent a committee's English name only:

- the public leadership tree (`GET /v1/leadership`, `private.public_leadership`);
- the website's events (`committeeName` from `private.list_public_events` and `get_public_event`);
- a member's own leadership appointments and requests (`private.leadership_scope_json`, used by
  `get_own_leadership`);
- the committees a member may request a position in (`private.get_leadership_options`).

The website filled the gap with names of its own: a list of Arabic committee names keyed by slug
for the leadership pages, and a static list of committees that event organisers were matched
against. When the owner renamed the Support committee's Arabic name in the dashboard to "لجنة الدعم
والاسناد", `/leadership` kept showing the website's "لجنة الدعم والخدمات اللوجستية". Several other
committees' Arabic names in the database already differed from the website's list, and an event
organised by a committee missing from the static list showed its English name on Arabic pages.

## Decision

The database is the only source of committee and team names and descriptions, in both languages.
No client keeps a list of its own.

Every reader that sends a committee's name as text also sends its Arabic name, from `name_ar` on
each request, `null` when the committee has none:

| Reader                                               | Addition                                       |
| ---------------------------------------------------- | ---------------------------------------------- |
| `GET /v1/leadership` (`public_leadership`)           | `nameAr` on each committee                     |
| `GET /v1/events`, `GET /v1/events/{id}` (`EventDto`) | `committeeNameAr`, from `public_event_options` |
| `GET /v1/me/leadership` (appointments and requests)  | `nameAr` on `committee`                        |
| `GET /v1/me/leadership/options`                      | `nameAr` on each committee                     |

The English name keeps its key (`name`, `committeeName`) and meaning, so the change is an addition.
Team names were already `{en, ar}`, and stay so. Descriptions are already sent where the website
shows them (registration and the member's committees); the leadership tree shows none and does not
gain them.

A client shows the name in the page's language and, without an Arabic name, the English one. It
never substitutes a name of its own, so a rename in the dashboard is the only change needed and
shows wherever Core's answer is no longer cached (`/v1/leadership` is shared at the edge for 30
seconds).

Issued certificates are not affected: a certificate keeps the committee name it was issued with, as
part of the permanent record.

## Consequences

- The website removes its Arabic committee names and its static committee list, and reads the new
  fields. Its `/v1/leadership` parser refuses unknown keys, so the website must accept `nameAr`
  before 0065 is applied; until 0065 is applied it shows English committee names on Arabic pages
  (the database's names, never its own).
- Release order: the website first, then migration 0065, then Core. 0065 changes what the readers
  return at once; Core before 0065 keeps working (it ignores `committee_name_ar`), and Core after it
  sends `committeeNameAr` in events.
- `public_event_options` gains a column, so it is created again with the same owner, definer
  rights, search path and `app_runtime`-only grant; the migration's self-check verifies them and that
  every live committee's names reach the leadership tree as stored.
- No table, column, row, policy or permission changes.
