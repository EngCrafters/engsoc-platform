# 0038 — Committee and team membership without approval, changed from the profile

Status: accepted (owner request, 2026-11-30). Amends ADR 0036 (a registration's committee choice
was a join request that committee managers approved or declined). Related: migration
`0048_automatic_committee_membership`.

## Context

ADR 0036 stored a registration's committee and team choice as a join request
(`private.committee_join_requests`) that a holder of `committees.manage` approved onto the roster
(`private.committee_members`) or declined. The owner asked for:

1. **No approval.** A completed registration adds the person to the chosen committee or team at
   once, with no pending request; the committee page shows them on its roster. The open or closed
   setting of each committee and team still decides what can be chosen (Board Administration is
   closed by default).
2. **No approval screen.** The dashboard's Approve / Decline card goes; the committee page shows who
   belongs to the committee and each team. Earlier join requests stay as history.
3. **Changes from the profile.** A member views their committee and team, moves to another open
   committee or team, or leaves a team or the committee, without an administrator. The move is
   atomic, audited, and visible at once on the profile, the committee page, the member's
   administration page and the member filters.
4. **Rules.** Availability is checked again on the server; archived, inactive or closed committees
   and teams cannot be chosen; a team must belong to its committee; ordinary membership never
   changes leadership (Chief, Assistant Chief) or dashboard access (Committee Manager or any
   permission), and a leader's change must not leave leadership in an invalid state. English and
   Arabic.

A roster place needs a member record (`committee_members.member_id` references `public.members`),
and a registrant becomes a member only when the membership is activated: at once with immediate
accounts (ADR 0030), when the email is confirmed, or after approval under a review policy.

## Decision

### The registration's choice is kept with the application and applied at activation

- `private.membership_applications` gains `committee_id` and `team_id` (the team set null if the
  team is deleted): the committee or team the registrant chose. `submit_membership_application_v3`
  (same signature) checks the choice as before (`enrollment_problem`: live, open, active, the
  team the committee's) and stores it there. It creates no join request.
- `membership_complete_activation`, which every activation path uses (reviewer, confirmed sign-in,
  immediate account), adds the new member to that roster, with the team, in the same transaction
  that creates the member. The committee must still be live; it need not still be open (the choice
  was valid when made). A team that is no longer active is left out and the member joins the
  committee itself. An archived or removed committee is skipped and audited
  (`committee.join_skipped`). The roster place is audited as `committee.member_added` with
  `source: registration`.
- Until activation, the committee page lists the registrant under "Joins when membership starts",
  so nobody is invisible. Nothing waits for a decision.
- The applicant's status and the dashboard's application page report the choice as `accepted`
  (waiting for the membership to start), `joined` (on the roster), `not_on_roster` (the member left
  or changed it since) or `cancelled` (the application was rejected).

### Existing join requests

0048 converts every pending request: for a live application the choice is copied to the
application, the request is closed as approved with the note "Accepted automatically", and a
registrant who is already a member is added to the roster now; a rejected application's pending
request is closed as declined. Earlier approved requests copy their choice to the application.
The table, its rows and their audit history stay; `decide_committee_join_request` remains for the
previous Core release but has nothing pending to decide.

### Members change their committee and team themselves

- `private.get_own_committees` returns the member's roster places (committee, team, whether they
  hold a leadership appointment there) and the live committees with their open settings and active
  teams. `private.set_own_committee(actor, from, committee, team)` changes one roster place:
  - **join** (`from` empty): only when the member is on no roster; the committee (or the team) must
    be open;
  - **change team** (`committee` = `from`): a team must be active, the committee's and open; no
    team leaves the team and keeps the committee;
  - **move** (`committee` another committee): the old place is removed and the new one added in
    one transaction; the new committee or team must be open, and the member must not already be on
    its roster;
  - **leave** (`committee` empty): the roster place is removed.
- Every change locks the member's row first (so two changes cannot interleave), re-checks the
  choice, and is audited on the committee concerned as `committee.member_added`, `_updated` or
  `_removed` with `source: self` (a move writes two rows sharing a `changeId`).
- **Leadership is never changed by membership.** Leaving or moving away from a committee is refused
  (`LEADERSHIP_HELD`) while the member holds an active Chief or Assistant Chief appointment in it
  or one of its teams; leaving a team is refused while they hold one in that team. They ask an
  administrator to end the appointment first. Committee Manager access and every permission are
  untouched: they were never tied to the roster.
- Archived committees accept no roster changes, as for administrators (ADR 0024).
- Core exposes this as `GET` and `PATCH /v1/me/committees`; the website's profile has a "Committee
  & team" section in English and Arabic.

### The rest follows the roster

- The member's administration page lists each roster place with its team.
- The Email Centre and certificate member filters: a **Teams** filter now matches the team's roster
  members as well as its leaders (it matched leaders only, because rosters had no team before
  0045). The **Committees** filter already used the roster.
- The dashboard's committee page drops the join-request card; its roster shows each member's team,
  and the activity list shows every join, change and departure.

## Consequences

- Deploy order: 0048 before this Core release (the routines and columns it uses), and the Core
  release before the website's profile section. The previous Core keeps working: the replaced
  routines keep their signatures and the outputs it reads.
- A registrant under email confirmation appears on the roster only after confirming; until then
  the committee page shows them as joining.
- A member can be on several rosters only when an administrator adds them; from the profile they
  join one, and may move or leave each place.
- Pending leadership requests are not touched by a membership change; reviewers still decide them.
- Status: implemented and tested locally; 0048 applied to staging on 2026-11-30 with the owner's
  authorization (backup first; pre-flight all checks; 6.2 s; post-flight 10 of 10). Production, and
  deploying, need the owner's approval.
