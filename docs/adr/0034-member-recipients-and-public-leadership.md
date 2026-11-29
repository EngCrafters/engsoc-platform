# 0034 — Members as certificate recipients, and the public leadership tree

Status: accepted (owner request, 2026-11-28). Amends ADR 0023 for current leaders only; builds on
ADRs 0026 (leadership appointments), 0028 (Email Centre filters) and 0033 (certificates).
Related: migration `0043_member_audience_and_leadership`, the website's
`config/site-features.json`.

## Context

The owner asked for three improvements:

- **Certificates.** The issue page's "One person" method should become "Members": search, filter and
  select one or many members, with the Email Centre's filters.
- **Website pages.** `config/site-features.json` should control every website page and its
  navigation, as enabled, Coming Soon or disabled. Disciplines becomes Coming Soon.
- **Leadership.** `/leadership` should show the real leadership tree from the appointments the
  dashboard manages, replacing the hardcoded roster. That includes each leader's photo and a link
  to their public profile.

ADR 0023 says no member photo appears in any public response, and no public member directory
exists (Members stays Coming Soon).

## Decision

**One definition of the member filters.** `private.audience_member_ids` holds the Email Centre's
rules: different filters narrow together, values within one filter match any, included members
join and excluded ones leave, and only the selected statuses count (default Member). The Email
Centre's `email_audience_members` is that selection plus its email eligibility (a deliverable
address, subscribed, not suppressed); its output is unchanged. `email_filter_options` and the new
`cert_member_filter_options` share `private.audience_filter_options`.

**Members for a certificate.** `cert_member_audience` (holders of `certificates.issue` in any scope)
returns the members the filters and an optional name or email search select: the count and a page
of 25, or every match up to 1,000 (the most one issue accepts). Email preferences do not apply,
because a certificate is not an announcement. The issue page's Members method uses the Email
Centre's filter controls (`components/admin/audience-filters.tsx`, now shared by both), adds members
one by one or every match at once, and shows them in the recipient list for review before issuing.
An outside recipient can still be added there. The batch kind stays `individual` (shown as
"Members"). Issuing is unchanged: `cert_issue` checks the committee and every recipient again.

**The public leadership tree.** `public_leadership` (runtime, no actor) returns every live committee
(a slug, not archived) and its active teams, each with its current appointments: the member's
name, the position and the version of their photo. Ended appointments and requests never appear,
nor do emails, notes or who appointed whom. The committee with slug `board-administration` is
marked as the Board and comes first. `GET /v1/leadership` serves it publicly, shared at the edge
for 30 seconds.

**Leaders' photos are public while they lead.** This amends ADR 0023 for current leaders only.
`public_leader_photo_key` returns a member's photo key only while they hold an appointment shown on
the tree, and `GET /v1/leadership/{memberId}/photo` serves it (versioned answers may be cached for
five minutes). When the appointment ends, the photo is no longer served; every other member's
photo stays private.

**A leader's public profile is their leadership.** No public member profile exists yet. Each name
and photo on the tree links to `/leadership/{memberId}`: the leader's name, photo and current
positions, built from the same tree. It shows the Not Found page once they hold no position. It is not indexed
by search engines.

**Website page states.** Every website page (`events`, `activities`, `projects`, `disciplines`,
`about`, `leadership`, `members`, `network`, `certificates`, `register`, `profile`) is one of:

- `enabled`: open and listed;
- `coming-soon`: listed with a "Soon" tag, and its address shows the Coming Soon page;
- `disabled`: left out of the navigation and the footer, and its address shows the Not Found page.

The former `active` value is refused, so an old file fails the build loudly. Disciplines is set to
Coming Soon.

## Consequences

- The website shows the Board's leaders in the first two rows, then each committee with its own
  Chief and Assistant Chief and its teams' leaders. Every position appears, so empty seats show as
  Vacant. Committee names come from Core in English; Arabic uses a translation by committee slug
  (the names migration 0016 seeded), falling back to the English name for other committees.
- The homepage and About page still show the earlier hand-written senior leadership. Moving them to
  the tree is a follow-up.
- New routines: `audience_member_ids`, `audience_filter_options` (internal),
  `cert_member_filter_options`, `cert_member_audience`, `public_leadership`,
  `public_leader_photo_key` (runtime). Replaced with the same output: `email_audience_members`,
  `email_filter_options`.
