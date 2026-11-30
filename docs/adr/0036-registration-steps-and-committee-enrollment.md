# 0036 — Two-step registration, truthful registration messages, and committee enrollment

Status: accepted (owner request, 2026-11-29). Builds on ADRs 0017 and 0025 (membership
applications), 0029 (automatic approval), 0030 (account activation), 0024 and 0026 (committees,
teams and leadership). Related: migration `0045_committee_enrollment`, the website's
`/register`.

## Context

The owner asked for four things on the registration page and the dashboard.

- **Contradictory messages.** `/register` said "Your account is ready as soon as you register: no
  confirmation email is needed", and then the result screen asked the registrant to confirm their
  email. The page note and the result were decided in different places:
  - The note came from the membership options, which were cached three times: in Core's process
    for five minutes ("they change only by migration"), by Core's `Cache-Control: max-age=300`,
    and by the website's five-minute data cache. But the approval policy (ADR 0029) and the
    activation mode (ADR 0030) are settings an administrator changes at any time, so the note
    could describe a setting no longer in force.
  - The result follows the submission, which uses the setting in force, and Core falls back to
    email confirmation when it cannot create the account at once.
  - The note was rendered by the server above the form and stayed on screen beside the result.
- **Two steps.** Keep the form as it is, add a second step to discover the committees and teams and
  choose one, like the Society's previous Google Form (its first page described every committee
  and team).
- **Registration settings.** Every committee and team open or closed for registration,
  independently; Board Administration closed by default; English and Arabic descriptions editable
  by administrators; changes visible at once.
- **Enrollment.** The committee choice is saved with the registration, separate from Society
  membership, reviewed through the existing committee workflow, never granting a position or
  dashboard access, checked again at submission, never duplicated; registering for the Society
  only always possible.

## Decision

### The page says what applies now, and the result says what happened

- The registration page reads the options fresh: Core reads the settings and committees from the
  database for the form (`membershipOptions({ fresh: true })`) and answers `no-store`, and the
  website fetches them with `no-store` for `/register`. A submission still validates categories
  and institutions against Core's short per-process copy, which only migrations change.
- The page note says, as two separate sentences:
  - whether membership starts at once or after review;
  - whether the sign-in account is active at once or after confirming the email.

  It also says that joining a committee is a separate request. It is a client component that steps
  aside once an application is sent, or when a returning visitor's status is shown.

- The result screen says three things, each from what actually happened:
  - the membership: approved, or waiting for review;
  - the account: active and signed in, or "confirm your email". When immediate activation was
    announced but this submission needed confirmation, it says so;
  - the committee request.

  A returning visitor is reminded to confirm the email only if that applies
  (`get_membership_application_status` now reports the activation mode). Next steps no longer
  promise an invitation when the registrant has already chosen a password.

### Two steps, one submission

- Step 1 is the existing form, unchanged in fields, validation and design. Its button becomes
  Continue, which runs the same checks and sends nothing.
- Step 2 shows every live committee as a card: its name and description in the page's language
  (falling back to the other language), its active teams with their descriptions, and whether it
  and each team accept applications. Below the cards are a searchable committee choice and a
  dependent team choice.
- "Join the Society only" is always offered. A committee that is closed itself but has an open
  team can be chosen only through that team; one closed throughout cannot be chosen.
- Both steps share one state, so Back loses nothing. Each step slides in from the side it comes
  from, with a progress indicator; reduced motion skips the slide.
- The registration is sent once, from step 2.
- If the database finds the committee or team closed meanwhile, step 2 says so and reloads the
  committees. A detail from step 1 that Core refuses sends the registrant back there, with the
  summary.

### Settings on committees and teams

- `public.committees` gains `registration_open` (default true), `name_ar` and `description_ar`. The
  existing `description` is the English description, shown in the dashboard and to registrants.
- `private.committee_teams` gains `registration_open`; teams already had both names and
  descriptions.
- Board Administration (`board-administration`) is closed by the migration and by an insert trigger
  whenever it is created.
- `admin_set_registration_open` opens or closes a committee (committees.manage) or a team
  (teams.manage for its committee). It applies to new registrations only, is audited, and is
  visible on the next page load: nothing is cached.
- The six-argument `admin_update_committee` edits the Arabic name and description too, from the
  committee's Edit details dialog. Team texts stay in the team dialog.
- A closed committee does not close its teams.

### Enrollment is a request, separate from membership

- The registration may carry `committee` and `team`. `submit_membership_application_v3` checks,
  in the application's transaction and with the rows locked:
  - the committee is live (a slug, not archived);
  - with no team, the committee is open;
  - a chosen team belongs to the committee, is active, and is open.

  A refusal answers 422 with `errors[0].code` `closed` or `invalid`, and stores nothing.

- An accepted choice is one row in `private.committee_join_requests`, one per application (unique),
  audited as `committee.join_requested`. The rule of one open application per email prevents
  duplicate requests. The request goes with the application and with a purged member.
- Membership is unaffected: the automatic policy, activation and review work as before.
- Committee managers with `committees.manage` approve or decline on the committee's page:
  - Approval needs the applicant to be a member (otherwise `MEMBERSHIP_PENDING`). It puts them on
    the committee's roster (`committee_members`, which now records the team) and is audited.
  - A rejected membership shows the request as cancelled and refuses approval.
  - Declining takes an optional note.
  - Nothing grants a position, a level or a dashboard permission.
- The dashboard's application page shows the choice and its state. The applicant's status shows it
  on `/register`.

## Consequences

- New tables, columns and routines: see migration 0045. `submit_membership_application_v2` is kept
  unchanged for the previous Core release. The website's success copy keys changed (the old
  contradictory ones were removed).
- `/v1/membership-options` is no longer cached anywhere; each registration page view costs one
  small database read.
- Committee and team descriptions start empty except the English committee descriptions that
  already existed. The descriptions from the old Google Form can be entered on each committee's
  page; the migration does not invent them.
- A registrant cannot change their committee choice after submission, and an existing member
  cannot request a committee from their profile yet. A committee manager can still add anyone to
  the roster directly.
- Join requests are decided with `committees.manage` (society-wide). Delegating decisions to a
  committee's own Chiefs would need a scoped permission; not built.
- Migration 0045 was applied to staging on 2026-11-29 with the owner's authorization. ADR 0037
  (2026-11-30) later removed the form's discipline field and the Technical Team committee, and ADR
  0038 (migration 0048) replaced the join-request approval: a registration's choice joins the
  roster when the membership starts, and members change it from their profile.
