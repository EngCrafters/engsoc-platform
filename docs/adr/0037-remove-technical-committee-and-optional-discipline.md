# 0037 — Remove the Technical Team committee; discipline optional at registration and in the profile

Status: accepted (owner request, 2026-11-30). Amends ADR 0012 (the committee catalog), ADR 0024
(committees are archived, never deleted; Society Affairs and the Technical Team cannot be
archived) and ADR 0036 (the registration form). Related: migrations
`0046_remove_technical_committee_and_optional_discipline` and `0047_optional_profile_discipline`.

## Context

The owner asked for three changes on 2026-11-30:

1. **Technical Team committee.** The committee named Technical Team should no longer exist. It
   must disappear from committee lists, registration options, leadership views and permission
   configuration, without breaking permissions, workflows, events, projects, leadership records
   or foreign keys. A separate system-level Technical role, if one exists, stays.
2. **Certificate member filters.** On `/admin/certificates/issue`, the Members method showed
   "Members could not be loaded" and the event form's message ("Use a future date, a valid
   capacity…") until something was typed into the search. The filters must work with an empty
   search.
3. **Discipline at registration.** `/register` should no longer ask for a discipline. Existing
   members keep theirs, and the profile, the Email Centre and certificate filters keep using it.

What the code and the staging database showed (read-only, 2026-11-30):

- **The Technical level is not the committee.** `TECHNICAL` grants have a null `committee_id`
  (0016's scope check), and ADR 0012 already says Technical authority is never inferred from the
  committee. No routine or Core code names `technical-team` except the lists that protect it from
  archiving (`admin_list_committees`, `admin_get_committee`, `admin_set_committee_archived`),
  which ADR 0024 justified by "other workflows name it by slug". Only Society Affairs is named by
  a workflow (membership review, projects).
- **What points at it on staging.** No events, projects, certificates, email campaigns, teams,
  roster places, leadership, permission rows or manager grants. Three pending join requests from
  29 November registrations (ADR 0036) and seven audit rows (three join requests, a manager
  assigned and later revoked, a team created and later deleted on 30 November).
- **The certificate failure.** `memberAudienceAction` validated the search with
  `!text(search, 100)`. `text` returns the string itself, and an empty string is falsy, so every
  request without search text was refused with `VALIDATION_ERROR` before reaching the database.
  The finder showed that code with the dashboard's shared message, which is the event form's. The
  database routine (`cert_member_audience`, 0043) has always accepted an empty search.
- **Discipline.** Required by the website form, by Core's `validateApplication`, and by
  `submit_membership_application_v3`, and `membership_applications.discipline` is `NOT NULL`.
  `members.major` is already nullable, and every reader handles a member without one.

## Decision

### The Technical Team committee is removed

Migration 0046 deletes the committee row (slug `technical-team`), rather than archiving it, so it
disappears everywhere at once and its name and slug are free. It supersedes ADR 0024's "no
deletion" rule for this committee only; committees otherwise stay archive-only.

- **Safety.** The migration takes the committee-catalog lock and refuses, naming what is left,
  while the committee has events, projects, certificates (templates, batches or issued), email
  campaigns, manager grants (active or historical), teams, roster places, or leadership
  appointments or requests. Nothing is moved to another committee: that would invent structure.
  Any reference it does not know about fails the final delete, and the whole migration rolls back.
- **What is removed with it.** Only what exists because the committee exists: registrants'
  requests to join it (their applications and memberships are untouched; the request ids and
  application ids are kept in the removal's audit row so committee managers can follow up) and
  its rows in `private.group_permissions`.
- **Audit.** Audit rows are never deleted (ADR 0024). The audit's foreign key to committees is
  dropped, as 0032 did for events and registrations, so rows keep the committee's id as a plain
  reference; the activity feeds already show an unknown committee as unnamed. One
  `committee.deleted` row (actor `migration`) records the name, slug, removed join requests and
  permission rows.
- **Protection.** The three committee routines stop listing `technical-team` as protected.
  Society Affairs stays protected; the archive refusal now names only it.
- **Technical access is unchanged.** The `TECHNICAL` level, its grants and the last-administrator
  safeguard do not involve any committee.
- **Website.** The Arabic leadership name for the slug is removed. The About page's static
  structure lists a Technical _team_ under the Support Committee; that is the Society's published
  organisation chart, not this committee, and is left as it is.

### The certificate Members method works without a search

- `memberAudienceAction` accepts an empty search (it refuses only a non-string or one over 100
  characters), so the list loads at once with every member, filters work alone, and "Add all"
  uses the same request. A missing session answers `AUTH_REQUIRED`, not `VALIDATION_ERROR`.
- Certificate screens use certificate wording (`certificateErrorMessage`, and
  `memberListErrorMessage` for the member list) and never the event form's message. A real
  failure says why: session expired, the Issue certificates permission missing, a filter no
  longer available, the database behind (`SCHEMA_OUTDATED`) or a server error, with Try again.
- The filters are shown open from the start rather than behind a closed disclosure.

### Registration no longer asks for a discipline

- The website removes the field, its validation, its state and the form part.
- Core's validation makes it optional: absent or empty is accepted as no discipline; a value sent
  (by an older website build) must still be one of the seven.
- 0046 drops `NOT NULL` from `membership_applications.discipline` and replaces
  `submit_membership_application_v3` (same signature) to accept no discipline. The v1 and v2
  routines are unchanged for older Core releases.
- Existing applications and members keep their discipline; no stored value is changed.

### The discipline is optional in the profile (owner follow-up, 2026-11-30)

The owner then asked that members can add, change or clear their discipline later from their
profile, and that it stays in the Email Centre filters, the certificate member filters and every
other place that already uses it.

- 0047 replaces `update_own_profile_v2` (same signature, owner and grants): no discipline (`NULL`
  or blank) clears it; a value must still be one of the seven. A clear is audited as a
  `discipline` change in `member.profile_updated`. The previous Core's `update_own_profile` (0031)
  is unchanged.
- Core's `PATCH /v1/me/profile` accepts `discipline: null` or `""` in the current edit; the
  previous website's edit still requires one, as its routine does.
- The website's profile editor says the field is optional and offers "No discipline" (Arabic
  "بلا تخصص") to clear it; the profile shows "Not added" when there is none.
- Unchanged: `members.major` (already nullable, every value kept); the Email Centre and
  certificate member filters still filter by discipline, and a member without one appears without
  a discipline filter and is not matched by one; member administration shows "—"; the public
  pages show a member's discipline only when there is one.

## Consequences

- Deploy order: 0046 before this Core release (the new website sends no discipline, which the 0045
  routine refuses), and this Core release before or with the new website. The release gate
  (ADR 0022) blocks a production build whose database is behind.
- Staging's three Technical Team join requests are removed when 0046 is applied there; their
  application ids remain in the audit row.
- Deploy order for the profile: 0047 before this Core release, which sends `null` to clear a
  discipline (the 0033 routine refuses it).
- Status: implemented and tested locally; 0046 applied to staging on 2026-11-30 with the owner's authorization (backup first; pre-flight all checks; one transaction with its history row, 6.7 s; post-flight 10 of 10), and 0047 on 2026-11-30 the same way (6.3 s; post-flight 5 of 5, every member's discipline unchanged). Production, and deploying, need the owner's approval.
