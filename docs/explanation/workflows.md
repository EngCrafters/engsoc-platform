# Business workflows

Each workflow below lists:

- its entry points;
- the states it moves through;
- who may act;
- what it writes;
- how it fails;
- what it depends on outside Core.

Everything is **Source** unless labelled otherwise. The routines named are in `db/migrations/`
and listed in [Database security](../reference/database-security.md#routine-catalog). The website's
side of the same flows is in ESWebsite's
[workflows](https://github.com/EngCrafters/essqu-web/blob/main/docs/explanation/workflows.md).

## Membership: application to active member

```mermaid
sequenceDiagram
  participant V as Applicant (website)
  participant C as Core /v1
  participant DB as PostgreSQL
  participant A as Supabase Auth
  participant R as Reviewer (dashboard)
  V->>C: GET /membership-options (categories, institutions, settings, committees; no-store)
  V->>C: POST /membership-applications (step 1 fields, optional committee and team)
  C->>DB: submit_membership_application_v3 (eligibility, rate limit, duplicates) → approved or pending_review, with the committee choice
  C-->>V: 201 status + statusToken
  V->>A: signUp(email, password) → confirmation email
  V->>A: confirm via email link
  alt automatic policy (ADR 0029, active since 0037)
    V->>C: GET /me/membership (confirmed sign-in)
    C->>DB: get_my_membership → members row + activated_at
  else single_step or two_step
    R->>DB: review_membership_application(verify)
    R->>DB: review_membership_application(approve|reject)
    R->>DB: activate_membership
    alt identity exists and is confirmed or invited
      DB->>DB: members row + activated_at
    else no identity
      R->>A: invite (Auth Admin API) → retry activation
    else identity unconfirmed
      V->>C: GET /me/membership after a confirmed sign-in → activation completes
    end
  end
```

**Two steps and the committee choice** (ADR 0036, migration 0045). The website's `/register`
asks for the details first (the form as before; Continue sends nothing), then shows every live
committee and its active teams, with descriptions and whether each accepts applications, and a
searchable choice: a committee, optionally one of its teams, or the Society only. The
registration is sent once. The database checks the choice in the same transaction and keeps it with
the application. Since ADR 0038 (migration 0048) nothing waits for approval: when the membership
starts (at once with immediate accounts, otherwise when the email is confirmed or the application
approved) the member joins that roster with the team, in the same transaction; until then the
committee page lists them as joining. From their profile, members later join a committee, change or
leave their team, move to another open committee, or leave, each re-checked and audited, and refused
while they hold a Chief or Assistant Chief appointment there. Membership never changes leadership or
dashboard access. The page note
describes the approval and activation settings in force (read fresh), and the result screen says
separately where the membership, the account and the committee request stand. Since ADR 0037
(migration 0046) the details no longer include a discipline: members add, change or clear it in
their profile (migration 0047), and a member without one is simply not matched by a discipline
filter.

**Public statistics** (ADR 0039, migration 0049). The website's home and About figures and the
About page's annual record come from `GET /v1/statistics`. In Statistics Management a holder of
`statistics.manage` changes a draft (each statistic's mode, the pages' display, the annual
record), saves it (validated and recalculated, with a preview of both pages), and publishes it;
the website follows within about a minute. The home and About pages' leadership sections show the
Board Administration's appointed leaders from `GET /v1/leadership`. Website visits are counted
once a day per browser (`POST /v1/visits`), keeping only daily counts.

**Automatic approval** (ADR 0029, migration 0037; the active policy). The submit routine stores a
valid application as `approved` with `auto_approved = true` and no reviewer, after the same
validation, address limit and duplicate checks. Nothing else changes: the member record is written
at the applicant's first confirmed sign-in (the website calls `GET /v1/me/membership` after the
confirmation link, and again whenever a member-only call answers `MEMBER_REQUIRED`), and a reviewer
can still send the invitation for an applicant who never finished sign-up. No reviewer step is
needed, and registration grants no administrative access, committee place or leadership.

**Account activation** (ADR 0030, migration 0038), a separate setting. Under
`email_confirmation` (the default) the website's Supabase sign-up sends the confirmation email, as
above. Under `immediate` the browser instead calls `POST /v1/membership-applications/account`
with its status token: Core creates the account it reserved with the Auth Admin API (confirmed,
no password, no email), links it, writes the member record if approved, and returns a one-time
sign-in token; the browser signs in and sets its password with Supabase Auth. An address that
already has an account is never signed in to. The application records that the address was not
verified. Without the service-role key the endpoint answers `not-configured` and the website
uses email confirmation.

| Step               | Entry point                                                                                                   | Who                                                                                                              | Writes                                                                                                                                                                        | Failure cases                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Submit             | `POST /v1/membership-applications`                                                                            | Anyone; any valid email                                                                                          | `membership_applications` (`pending_review`, token hash), `membership_documents` (bytes or Storage reference), `membership_submission_attempts`, audit `membership.submitted` | 422 validation; 409 `already-applied` or `already-member`; 429 after 20 per IP per hour; 503 when Storage is misconfigured or fails (nothing saved; an orphan upload is queued for deletion) |
| Account            | Website → Supabase `signUp`                                                                                   | Applicant                                                                                                        | `auth.users` (unconfirmed)                                                                                                                                                    | Sign-up failure keeps the application; the website offers a retry                                                                                                                            |
| Link               | `GET /v1/me/membership` (any confirmed sign-in)                                                               | Applicant                                                                                                        | `membership_applications.auth_user_id`, audit `membership.account_linked`                                                                                                     | Unconfirmed email links nothing (`emailConfirmed:false`)                                                                                                                                     |
| Verify             | Dashboard `reviewMembershipAction` (`verify`)                                                                 | Society Affairs manager, Board, Technical; not their own email                                                   | `status = verified`, `verified_by`, `revision + 1`, audit                                                                                                                     | `STALE_REVISION`, `INVALID_TRANSITION`, `SELF_REVIEW`, `FORBIDDEN`                                                                                                                           |
| Approve or reject  | Dashboard `reviewMembershipAction`                                                                            | Per policy: `single_step` any reviewer; `two_step` a Senior reviewer other than the verifier, after verification | Decision fields, note (≤ 500 characters), ID card row deleted (Storage object queued), audit                                                                                  | `POLICY_NOT_CONFIRMED` while the policy is unset; `VERIFICATION_REQUIRED`, `SENIOR_APPROVAL_REQUIRED`, `SECOND_REVIEWER_REQUIRED`                                                            |
| Activate           | Dashboard `activateMembershipAction`; or automatically at the applicant's next confirmed `GET /me/membership` | Reviewers; or the applicant's own confirmed sign-in                                                              | `public.members` row (id = Auth user ID), `activated_at`, `member_id`, audit `membership.activated`                                                                           | `NEEDS_INVITATION` (the action invites through the Admin API, then retries); `EMAIL_UNCONFIRMED` (waits); `CONFLICT` (two identities with the email, or a member with the same email or ID)  |
| Policy             | `setMembershipPolicyAction`                                                                                   | Technical                                                                                                        | `membership_settings.approval_policy`, audit `membership.policy_changed`                                                                                                      | `FORBIDDEN`                                                                                                                                                                                  |
| Correct name or ID | `POST /v1/me/profile/changes`, then dashboard `decideCorrectionAction`                                        | Member; then a membership reviewer                                                                               | `member_change_requests`; on approval the member row is updated; audit `member.change_requested` and `member.change_decided`                                                  | `ALREADY_PENDING`, `UNCHANGED`, `VALIDATION_ERROR`                                                                                                                                           |

**External dependencies:**

- Supabase Auth for sign-up, confirmation and invitations. Invitations need
  `SUPABASE_SERVICE_ROLE_KEY` and a redirect on the allow-list.
- No Storage: since migration 0033 (ADR 0025) the application carries no file. Applications from
  before 0033 may still hold an ID card, deleted at the decision.
- The website, for the applicant UI.

**Not implemented:**

- automatic expiry or deletion of applications;
- membership suspension.

## SQU student verification (0033)

| Step   | Entry point                                                          | Who                                                         | Writes                                                                                                | Fails with                                                                         |
| ------ | -------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Submit | `POST /v1/me/verification/squ` (website profile)                     | A member, for themself                                      | Evidence object (`squ-verification/`), request and document rows, audit `verification.submitted`      | `ALREADY_PENDING`, `ALREADY_VERIFIED`, `RATE_LIMITED`, invalid number or file, 503 |
| View   | `/admin/membership/verifications/[id]/document`                      | Board Administration, Society Affairs                       | Audit `verification.document_viewed`                                                                  | 404, size or SHA-256 mismatch                                                      |
| Decide | Dashboard `decideSquAction` → `decide_squ_verification`              | Board Administration, Society Affairs; not about themselves | Request decision; on approval a `squ_verifications` row; audit `verification.approved` or `.rejected` | `SELF_REVIEW`, `STALE_REVISION`, `STUDENT_NUMBER_IN_USE`, `INVALID_TRANSITION`     |
| Revoke | Dashboard `revokeSquAction` → `revoke_squ_verification`              | Board Administration, Society Affairs; not about themselves | `revoked_at`, reason, optional note; audit `verification.revoked`                                     | `SELF_REVIEW`, `INVALID_TRANSITION`                                                |
| Retain | `purge_expired_verification_documents` on the verification list view | Automatic, **only** once Technical sets a retention period  | Deletes evidence of decided requests older than the period, 25 at a time, queueing Storage objects    | Nothing happens while the period is `NULL` (the default)                           |

The member sees the state, the decision date and any member-facing reason on `/profile`. No email
is sent (ADR 0025, open decision 5).

## Committee and team leadership (0033, 0034)

A request or appointment belongs to a committee, and to a team only for team leadership (ADR 0026):
"Society Affairs Committee → Assistant Chief" is committee leadership, "Support & Logistics
Committee → Technical Team → Chief" team leadership. Every committee offers committee leadership,
with or without teams.

| Step               | Entry point                                                                                         | Who                                                                                  | Writes                                                                                                                                                                 | Fails with                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Manage teams       | `/admin/administration/committees/[id]` → `team-actions.ts` → `admin_*_team`                        | Board, Technical                                                                     | `committee_teams`; moving, deactivating or archiving cancels pending requests with a reason; audit `team.created`, `.updated`, `.moved`, `.status_changed`, `.deleted` | `NAME_TAKEN`, `IN_USE` (deleting a used team), `BLOCKED` (archiving with active appointments), `COMMITTEE_ARCHIVED` |
| Open or close      | Membership → Leadership switch → `set_leadership_requests_open`                                     | Board, Technical                                                                     | `verification_settings.leadership_requests_open`; audit `leadership.requests_opened` or `.requests_closed`                                                             | `FORBIDDEN`, `UNCHANGED`                                                                                            |
| Request a position | `POST /v1/me/leadership/requests` (website profile; `teamId` null for committee leadership)         | A member, while requests are open                                                    | `leadership_requests` (`pending`); audit `leadership.requested` with the level                                                                                         | `REQUESTS_CLOSED`, `HIERARCHY_MISMATCH`, `TEAM_INACTIVE`, `COMMITTEE_ARCHIVED`, `ALREADY_PENDING`, `RATE_LIMITED`   |
| Decide             | Dashboard `/admin/membership/leadership/[id]` → `decide_leadership_request`                         | Leadership reviewers, not about themselves                                           | On approval a `leadership_appointments` row (`source = request`); audit `leadership.approved` or `.rejected`                                                           | `SELF_REVIEW`, `POSITION_FULL`, `STALE_STRUCTURE` (team moved), `STALE_REVISION`                                    |
| Appoint directly   | Committee page (Committee leaders, or a team) → `assign_leadership`                                 | Leadership reviewers (on the page: Board), not themselves                            | Appointment (`source = direct`); audit `appointment.created`                                                                                                           | `POSITION_FULL`, `PENDING_REQUEST`, limits                                                                          |
| Change or revoke   | Committee page or request detail → `update_leadership_appointment`, `revoke_leadership_appointment` | Leadership reviewers (Board Administration, Society Affairs). Never about themselves | Position change or `ended_at` with a member-facing reason; audit `appointment.updated` or `.revoked`                                                                   | `SELF_REVIEW`, `POSITION_FULL`, `STALE_REVISION`                                                                    |

Approvals and structure changes take one exclusive lock, so two approvals for one position in one
scope (the committee itself or one team) cannot both succeed. Closing requests stops new ones only:
pending requests can still be decided and appointments stay visible. **No step writes `administrative_access`.** A Chief or Assistant Chief has no
dashboard access unless `/admin/access` grants it separately.

### On the public website (0043, ADR 0034)

`/leadership` on the website draws the tree from `GET /v1/leadership`: the Board Administration's
leaders in the first two rows, then every live committee with its Chief and Assistant Chief and its
active teams' leaders, with vacant seats shown. An appointment, a change or a revocation appears
within about a minute. Each leader links to `/leadership/{memberId}`, their current positions; a
leader's photo is public only while they lead.

## Committee and team permissions (0035, ADR 0027)

```mermaid
flowchart LR
  PM["Holder of permissions.manage"] -->|"Administration → Permissions<br/>set_group_permissions"| G["Committee or team<br/>configuration"]
  G -->|"active appointment in that scope"| L["Chief / Assistant Chief"]
  G -->|"committee configuration"| CM["Committee Manager<br/>of that committee"]
  LV["Personal level<br/>(fixed mapping)"] --> P["Effective permissions<br/>get_dashboard_access"]
  L --> P
  CM --> P
  P -->|"every routine re-checks<br/>has_permission"| D["Dashboard pages, actions, routines"]
```

1. A holder of `permissions.manage` opens Administration → Permissions, picks a committee or a
   team, ticks permissions (own committee or all committees where scopable), reviews the preview
   of affected leaders and saves. Full access and changes to `permissions.manage` ask for
   confirmation. The change is audited and applies on each leader's next request.
2. A member approved as Chief or Assistant Chief receives their scope's configuration from the
   moment the appointment exists; revocation, a team made inactive or an archived committee ends
   it. Pending requests never grant anything. The website profile shows which positions give
   dashboard access.
3. Nobody changes their own group's configuration, and no change may leave the society without an
   account able to manage permissions and administrator access.

## Email Centre (0036, ADR 0028)

```mermaid
sequenceDiagram
  participant S as Sender (email.send)
  participant C as Core
  participant DB as PostgreSQL
  participant T as Transport (deferred provider)
  S->>C: draft, filters, preview (25 per page)
  C->>DB: email_save_campaign / email_audience_preview
  S->>C: confirm N recipients
  C->>DB: email_queue_campaign(expected N): one delivery per recipient
  loop each bounded batch (page open, or the dispatch route)
    C->>DB: email_claim_deliveries: recheck sender and recipients, lease
    C->>T: one message per recipient, idempotency key = delivery id
    C->>DB: email_complete_delivery: accepted / retry / failed
  end
```

1. The sender builds the audience from member data (category, self-reported institution,
   academic year, discipline, interests, membership status, SQU verification, leadership
   position, committee and team, plus individual inclusions and exclusions) and sees the count
   and a searchable page of recipients. Unsubscribed and suppressed addresses are always left out.
2. They write the message in English, Arabic or both, preview it as a recipient sees it, save a
   draft or template, and send themselves a test.
3. Sending asks them to confirm the exact count; queuing recounts and refuses a changed audience.
4. Batches of 25 run while the page is open, or whenever a scheduler calls
   `/v1/internal/email-dispatch`. Before each send the sender's permission and the recipient's
   eligibility are rechecked: a sender who lost `email.send` for the message's scope halts the
   rest of the campaign, and a recipient who left the committee of a committee's message is
   skipped.
5. Temporary failures retry with back-off up to five attempts; permanent ones are listed with
   their reason, and invalid addresses are suppressed. "Accepted" is not "delivered" until the
   provider reports delivery. Members unsubscribe from the link in every message or on their
   profile.

Sending is off until a provider, sender address and secrets are configured; see
[Email Centre](../how-to/email-centre.md).

### Who may do what (0044, ADR 0035)

`email.view` reads messages and results, `email.compose` writes drafts and tests them,
`email.send` queues and stops them, and `email.manage` keeps the shared templates. A message is
sent as the Society (society-wide permissions) or as one committee (that committee's permissions):
a committee's message reaches only its roster and current Chiefs and Assistant Chiefs, and each
committee sees only its own messages. Chiefs and Assistant Chiefs of a group receive the same
permissions. A composer without `email.send` saves the draft for someone who has it.

### Designed templates and event recipients (0051, ADR 0041)

1. **Design.** In the Template Studio a holder of `email.templates` builds a template for the
   Society (`email.manage`), a committee or a team from blocks, in English and Arabic, and saves
   drafts. `email.templates_publish` publishes it: Core checks the design and its fields, and the
   database keeps an immutable version. Templates can be duplicated, archived and restored, and
   an earlier version loaded back into the draft.
2. **Compose.** A draft chooses a published template (the Society's or its own committee's) and
   adds English and Arabic custom text. The preview and the test use the same renderer as sending,
   with sample values for the fields that are resolved only when queuing.
3. **Choose recipients.** Besides the member filters, holders of `email.audience_events` pick
   events and who to reach (registered, attended, registered but did not attend, open-attendance
   participants, or all). A Society message needs `email.audience_society`; a committee's may use
   only its own events.
4. **Queue.** Queuing refuses a template whose fields the message cannot supply
   (`FIELDS_UNAVAILABLE`), then fixes the version and what the committee, team and event fields
   resolve to; each recipient's message is rendered from them.

## Moving an event's date or location (0044, ADR 0035; 0052, ADR 0042)

```mermaid
sequenceDiagram
  participant O as Organizer (events.edit, events.comms_send)
  participant C as Core
  participant DB as PostgreSQL
  participant T as Transport (Resend)
  O->>C: Save changes with a new date or location
  C-->>O: dialog: old and new values, notify?, template, recipients, message
  O->>C: Preview
  C->>DB: event_comm_preview (pendingChange)
  C-->>O: recipients and the email with the new values
  O->>C: Save (and email, if chosen)
  C->>DB: save_event_details → edit_event (registrations kept, capacity checked, audit)
  C->>DB: only if chosen: event_comm_send (date_changed or location_changed)
  C-->>O: saved; queued for N people / not emailed by choice / not emailed: reason
  C->>DB: after the response: email_claim_deliveries (lease)
  C->>T: one message per participant, key <delivery>[:r<round>]
  C->>DB: email_complete_delivery: accepted / retry / failed
```

1. On `/admin/events/[id]` any event's date can change even with registrations, to any date from
   1980 to 2100, past or future (ADR 0049); registrations, attendance and certificates are kept and
   capacity never drops below the confirmed registrations. An optional end time follows the start
   (ADR 0051). Moving a published event that has started to a future date keeps its registration
   closed until an organizer reopens it in the registration form's settings; check-in windows that
   are open or closed are never changed. Before saving such a change for an event with registrations
   or attendance records, the dashboard asks for confirmation.
2. For a published or full event with participants, saving a new date, time or location opens a
   dialog first: the old and new values, the number of participants, and whether to email them.
   With "notify" on, the organizer chooses the template, the recipients (confirmed, waitlisted,
   both, attendees or chosen people), the subject and a custom message, and previews the real
   recipients and the email with the new values; "Save and email N people" needs that preview.
   Without the send permission, or with notify off, the event is saved and nobody is emailed.
3. Every registration, its waitlist place and its attendance stay as they were; capacity is
   checked again. The website, the dashboard and attendance read the one event date.
4. Only after the save succeeds, and only when chosen, the notice is queued as an event email
   (ADR 0042). The form then says exactly what happened: queued for N people (and, when sending is
   off, that it stays queued), not emailed by choice, or saved but not emailed with the reason. A
   failed notice never undoes the save.
5. The previous date or location in the email comes from the audit of the change. A newer
   date-change notice cancels the waiting deliveries of an older one. Ended registrations,
   archived events and suppressed addresses are skipped when sending.
6. The Communications tab shows the notice's delivery, recipient by recipient, and can retry
   failed ones. Notices queued by 0044 before 0052 are still sent by
   `/v1/internal/email-dispatch`; the next move supersedes any still waiting.

## Event communications (0052, ADR 0042)

1. **Configure.** The event's Communications tab lists twelve kinds of email. For each, holders of
   `events.comms_templates` choose a published template (the Society's or the committee's), the
   language, default recipients, subject and custom text. Confirmation, waitlist and promotion
   emails are sent automatically only when turned on (`events.comms_send`), as whoever turned them
   on.
2. **Send.** Holders of `events.comms_send` write any kind: choose recipients, preview the people
   and the email, then send now, schedule or save a draft. People who already received the same
   email are left out unless "send again" is chosen; a repeated submission sends once.
3. **Remind.** Holders of `events.comms_reminders` add rules (7 days, 24 hours, 2 hours before, or
   any time before or after the start); each fires once per event date at the first dispatch after
   its time, or is recorded as missed if the event started first.
4. **Deliver.** The Email Centre's dispatcher sends event emails as service messages (no
   announcement unsubscribe link; suppressions apply), with the event's current values and each
   person's registration status, within the daily budget.
5. **Follow up.** The history shows each send's status and counts; `events.comms_history` shows
   each recipient's state and error, and `events.comms_retry` sends failed ones again without
   emailing anyone who already received theirs.

## Sign-in, sessions, sign-out and recovery

| Audience        | Sign-in                                                               | Session                                                                                                                        | Recovery                                                                                                                                                                                                                                                                                                      |
| --------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard users | `/admin/login` → `loginAction` (`signInWithPassword` on the server)   | Supabase SSR cookies on Core's origin, refreshed by `proxy.ts`. Access is re-read from the database on every request.          | `/admin/recovery` → email to `AUTH_REDIRECT_ORIGIN/auth/callback` (PKCE code needs the same browser; token-hash links work anywhere) → `/auth/reset` → new password → recovery session ended → `/admin/login?reset=success`. `AuthHashRelay` converts `#access_token` links sent from the Supabase dashboard. |
| Website members | Website `/login` in the browser (`signInWithPassword`, implicit flow) | Browser storage on the website's origin. Core receives only the Bearer access token, verified per request with `auth.getUser`. | Website `/forgot-password` → email to `<site>/reset-password` → recovery verified in that page load → new password → global sign-out                                                                                                                                                                          |

- **Sign-out.** Dashboard: `logoutAction` (`supabase.auth.signOut()`). Website: local sign-out,
  or global after a password reset.
- **Revocation.** Revoking dashboard access ends authorization on the next request. Core does not
  invalidate the user's Auth session (ADR 0014).
- **Messages.** Both apps answer "no account" and "wrong password" the same way, and give the same
  recovery answer for every address.
- **Dependencies.** Supabase Auth settings (Site URL, redirect allow-list, token-hash templates,
  custom SMTP) are configured in the Supabase dashboard and documented in
  [`AUTH_AND_EMAIL.md`](../AUTH_AND_EMAIL.md).

## Events

`review` and `approved` are draft events with `review_required = true`, shown as their own states
by [`lib/admin-events/status.ts`](../../lib/admin-events/status.ts). "Past" is derived once
`event_date` passes.

```mermaid
stateDiagram-v2
  [*] --> draft: save_event_details (create)
  draft --> review: flag_review
  review --> draft: unflag_review
  review --> review: reject_review (clears approval)
  review --> approved: approve_event
  approved --> review: an edit re-flags and clears approval
  draft --> published: publish_event (no review required)
  approved --> published: publish_event
  published --> full: hold_event_full (upcoming only)
  full --> published: reopen (publish_event)
  draft --> archived: archive_event
  published --> archived: archive_event (only after event_date)
  full --> archived: archive_event (only after event_date)
  note right of archived
    restore_event clears archived_at
    and keeps the stored status
  end note
```

- **Who.** Any active level within committee scope creates, edits and runs the lifecycle. Only
  Board or Technical approve or reject review-required events, and never as the current review
  subject.
- **Edits.** Editing review-relevant fields re-flags the event and clears an earlier approval.
  Every lifecycle routine checks `expected_revision`, locks the event row, increments `revision`
  and writes one audit row (`event.*`).
- **Archived committees** cannot receive new events (trigger `events_committee_not_archived`).
- **Covers and phone.** The cover field accepts a JPEG, PNG or WebP up to 10 MB and, for a file
  over 3.5 MB, shrinks it in the browser first. `saveEventAction` runs it through the image
  pipeline's `event` profile (ADR 0044: at most 1600 px, WebP within about 900 KB, 600 px and
  300 px copies) and stores it in the event bucket before saving. It removes the new objects if
  the save fails, and removes the old ones after a replacement; a cover that cannot be optimized
  leaves the event and its existing cover unchanged. The organizer is told what the cover became
  ("Cover image optimized: 4032 × 3024 → 1600 × 1200 · 6.8 MB → 412 KB"). `phone_required`
  forces registrants to give a phone number.

**Archive and restore.** `archive_event` accepts drafts, and published or full events only after
their date (`INVALID_TRANSITION` otherwise). `restore_event` clears `archived_at` and keeps the
stored status. Publishing a review-required event without an approval for the current revision
returns `APPROVAL_REQUIRED`.

### Registration, capacity and waitlist

| Rule                                                                                                                  | Where                                                   |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Only `published` or `full`, unarchived events accept registrations                                                    | `register_for_event_seat`                               |
| Registration closes at `event_date`                                                                                   | same                                                    |
| `register` only when not full; `join_waitlist` only when full (status `full`, capacity reached, or a waitlist exists) | same                                                    |
| One active registration per email per event; one per member per event                                                 | Partial unique indexes                                  |
| Guests: 20 attempts per IP per 10 minutes; members: 10 per member per 10 minutes                                      | `guest_registration_limit`, `member_registration_limit` |
| Phone required when `phone_required`                                                                                  | `register_event_guest`, `register_event_member`         |
| Members register with their verified profile, and guest registrations with their confirmed email are linked to them   | `register_event_member`, `link_member_registration`     |

- **Waitlist promotion** (`promoteWaitlistAction` → `private.promote_waitlist`) is first in,
  first out. The organizer must attest that they contacted the person. It writes
  `registration.promoted`.
- **CSV export** of confirmed or waitlisted registrations (`POST …/registrations/export`) is
  bounded (10,000 rows or 10 MiB) and refused if counts change mid-export. It is audited as
  `registrations.exported` with a bounded snapshot.

### How people register (0064, ADR 0053)

Each event chooses one of four methods in its editor; the event keeps its registration form
whatever it chooses.

| Method     | The event page shows                                                                                                      | Counted by ESSQU |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `internal` | The event's ESSQU form, as above and below: individuals and teams, custom and conditional questions, members and guests   | Yes              |
| `external` | Register now, opening the organizer's link (Google Forms or another platform) in a new tab, and where it leads            | No               |
| `email`    | Register by email, opening the visitor's email application with the event's title as the subject, and the address to copy | No               |
| `none`     | That no registration is needed                                                                                            | Nothing to count |

- **Dates and the manual switch.** The form's opening and closing dates and its closed status
  apply to `internal`, `external` and `email` alike; the link or address is shown only while
  registration is open, and never after the event starts. An organizer can mark the event full,
  which hides the link or address too.
- **Changing the method** never deletes or changes the form, its versions or its responses; the
  form takes no new registration while another method is chosen. When the event has pending,
  confirmed or waitlisted registrations, the editor names how many and asks before saving; the
  database refuses without that confirmation. Switching back to `internal` finds everything as it
  was. Audited `event.registration_changed`.
- **After the event** organizers add the people who came (`event_add_participant`) whatever the
  method, so attendance and certificates still work for events that registered elsewhere.
- **Teams.** A team leader can copy a message listing what to collect from each teammate: name and
  email, then the form's questions about teammates (decided from their wording, or set per
  question in the builder), grouped under their sections, with choices, optional and conditional
  questions marked. It contains labels only, in the page's language.

### Registration forms (0056, 0057, ADR 0046)

Every registration belongs to a registration form. Each event has exactly one, created and
published with the event; a form may instead belong to a project or stand alone. The event rules
above still apply to an event's form (its capacity, phone and closing time come from the event).

```mermaid
flowchart LR
  A[Organizer: new form, blank or from a template] --> B[Builder: questions, conditions, pages]
  B --> C[Settings: dates, capacity, acceptance, audience, teams]
  C --> D[Publish: version n]
  D --> E[Website /forms/id: guest or member registers]
  E -->|automatic, seats left| F[confirmed]
  E -->|automatic, full, waitlist on| G[waitlisted]
  E -->|manual| H[pending]
  H -->|accept| F
  H -->|accept, full| G
  H -->|reject| I[rejected]
  G -->|promote| F
  F -->|member withdraws| J[withdrawn]
```

- **Versions.** Publishing freezes the structure as a new version; registrations answer the
  version they were made with, and their answers stay readable after later changes. The export
  has one column per question across versions, under its latest label.
- **Answers.** Only visible questions are kept (a condition on an earlier choice, yes/no or
  `$participation`; a section's condition hides everything up to the next section); empty
  answers count as unanswered; every visible required question needs one.
- **Teams.** The registrant leads; teammates are named with their email, linked to members by
  email, and must be members when the form says so. Nobody is in two active registrations of one
  form, as registrant or teammate.
- **Review.** `manual` forms hold registrations as `pending`, which takes no seat. Accepting
  seats them, or waitlists them when the form is full; rejecting records the reviewer. Promotion
  from the waitlist is first in, first out (or a chosen response).
- **Members** register from their profile, see their registration on the form's page, edit their
  answers while the form allows it and is open, and withdraw while it allows it and the event
  hasn't started.
- **Files** are uploaded before sending (PDF, JPEG, PNG, at most 4 MB), attached by the
  registration, and removed with it ([Storage](../reference/storage.md)).
- **Importing from Google Forms** ([ADR 0052](../adr/0052-google-forms-import.md)): an organizer
  points at a Google Form (an edit link with a connected Google account, a responder or `forms.gle`
  link, or a JSON export), reviews the report of what each Google item becomes, leaves items out,
  edits and reorders them in the builder, and saves them as a new draft form or into a form's
  working copy (appended, or replacing its questions; answered questions stay unless removed
  explicitly). Only the structure is copied. Google's go-to-section becomes section conditions
  where that is exact. Nothing is published until the organizer publishes.
- **Attendance, emails and certificates** ([ADR 0047](../adr/0047-registration-form-engines.md),
  migration 0058) work on every form; an event's form uses its event's pages. A form without an
  event sets its **activity** (start, end, location) and whether it takes attendance in Settings.
  The sections below describe the engines; for a form, read "event" as the form, with these
  differences:
  - check-in runs while the form is published or closed and attendance is on, at the website's
    `/forms/{id}/attendance`; a response awaiting review is refused (`PENDING_REVIEW`);
  - emails: `submission_received`, `accepted` and `rejected` follow the review, sent once per
    outcome and only after an organizer turns them on; date changes, cancellation, postponement and
    reopening stay with events; reminder rules need the activity's start;
  - certificates follow the form's rule: disabled, manual (selected confirmed responses), on
    acceptance, on attendance or on completion.
- **Completion.** An organizer marks confirmed responses completed (`forms.review`; audited
  `registration.completed`), or clears the mark. It changes no status; clearing it revokes nothing.

### Attendance

ADRs 0020, 0022 and [0032](../adr/0032-smart-qr-attendance.md); routines in migration 0041. Since
0058 (ADR 0047) the session belongs to the registration form, the routines named here are wrappers
over `form_attendance_*` for the event's form, and access follows the `attendance.*` permissions.

1. **Settings.** Each event has an attendance mode (`manage_attendance_session` `set_mode`,
   audited `attendance.settings_changed`): `registration_required` (the default) admits only
   confirmed registrations; `open` admits any signed-in Society member (confirmed email and a
   member record).
2. **Session.** An organizer opens check-in now or schedules it up to 30 days ahead, for at most
   12 hours (`open` with an opening and closing time; an empty closing time is one hour after
   opening). A session is closed, scheduled, live or paused; it can be paused, resumed (which
   issues a new secret) and closed. Each minute's code is `sha256(secret:minute)`, shown only
   while live; every organizer screen shows the same code, and "Issue new code" replaces the
   secret, revoking outstanding codes. Changes are audited `attendance.session_changed`.
3. **Event QR.** A member scans the QR, which opens
   `PUBLIC_WEBSITE_ORIGIN/events/{id}/attendance#checkin=…`. Signed out, the website keeps the
   code in `sessionStorage` for at most 3 minutes, sends them to sign in and brings them back.
   They press confirm (`POST /v1/me/events/{id}/attendance`); the code is accepted for the current
   minute and the two before it.
4. **Recording.** `confirm_member_attendance` sets `attended`, `checked_in_at` and
   `checkin_method = 'qr'` (audit `attendance.confirmed`). In open mode a member without a seat
   becomes a **walk-in**: a confirmed registration with `walk_in = true`, or their waitlisted row
   converted (audit `attendance.walk_in`). Registration-required events refuse `NOT_REGISTERED`
   and `WAITLISTED`. Repeats return the original time and write nothing.
5. **Member pass.** A member's pass (`GET /v1/me/attendance-pass`, shown on the profile and the
   attendance page) is `ESSQU-P1.<member id>.<code>`, the code derived per minute from a private
   key and accepted for three minutes. An organizer scans it in the dashboard (camera or handheld
   scanner; `scan_member_pass`), recorded with method `pass` and the organizer as the actor
   (audit `attendance.pass_scanned`, or `attendance.walk_in`). Nobody scans themselves in.
6. **Corrections.** Organizers record or undo attendance manually for confirmed registrations
   (walk-ins included), never their own, with fixed reasons (`record_manual_attendance`; audit
   `attendance.manual_*`).
7. **Following it.** The dashboard shows registered, attended, absent, walk-ins and waitlisted,
   the split by method, and refreshes every 5 seconds while live. Exports (CSV or Excel, at most
   10,000 rows, no phone numbers) are audited with their format; the history lists the event's
   `attendance.*` audit rows (`list_attendance_history`).
8. **Certificates.** When the event's automatic attendance certificates are on, recording
   attendance (any method) also issues an attendance certificate; see below.

## Certificates

[ADR 0033](../adr/0033-certificate-management.md); routines in migration 0042. Independent of
events: a template or certificate belongs to a committee (or team) or to the Society.

```mermaid
flowchart LR
  studio["Template Studio: draft"] -->|publish| version["Template version (immutable)"]
  version --> issue["Issue: event, project, individual, list"]
  attendance["Attendance recorded (automation on)"] --> issue
  issue --> processing["Certificate: processing (number, frozen fields)"]
  processing -->|render succeeds| issued["Issued: profile, verification"]
  processing -->|three failures| failed["Failed (retry)"]
  issued -->|delivery includes email| email["Email queued, sent or failed"]
  issued -->|revoke| revoked["Revoked"]
  issued -->|reissue| replaced["Revoked, replaced by a new number"]
```

1. **Design.** Holders of `certificates.design` (or `certificates.global` for Society templates)
   create a template from a starter, edit it in the studio and save the draft
   (`cert_template_save`, revision-guarded). `certificates.publish` publishes it as a new
   immutable version; later edits change only the draft. Templates can be duplicated, archived and
   restored, and a version loaded back into the draft.
2. **Issue.** `cert_issue` creates one batch and one certificate per recipient, each with its
   number and a frozen copy of every field. Events and projects need `certificates.issue_linked`;
   individuals and lists (members, external recipients, CSV or Excel) need `certificates.issue`.
   The Members method finds members with the Email Centre's filters and a search
   (`cert_member_audience`, ADR 0034) and adds them one by one or all at once.
   Duplicates of a processing or issued certificate for the same person, activity and role are
   skipped and reported. The dashboard warns first about fields the template prints that would be
   empty.
3. **Produce.** Core renders each certificate once (`cert_process_claim` and
   `cert_process_complete`): success marks it `issued`; three failures mark it `failed`, which
   can be retried. PDFs are never stored; every download renders the frozen record again.
4. **Deliver.** Issued certificates appear on the member's profile and in `/certificates`. With
   _Profile and email_ (and always for external recipients, who get a link valid for 30 days by
   default) the email is queued and sent through the Email Centre transport; a failed email never
   changes the certificate. Since 0051 (ADR 0041) the email is rendered from the batch's published
   email template, chosen when issuing by holders of `certificates.email_templates` and previewed
   with the first recipient's details, or the default certificate template. A template needing a
   field the certificates cannot supply is refused, and nothing is issued. Holders of
   `certificates.email_retry` send a failed email again without reissuing the certificate. Certificates sent to an email address that later signs in as a member
   are linked to that member (`cert_member_list`, audited `certificate.member_linked`).
5. **Automatic.** With `certificates.automation`, an organizer turns on automatic attendance
   certificates for an event (template, title, delivery). The registrations trigger issues one in
   the attendance transaction; Core renders it right after answering.
6. **Verify.** Anyone opens `/certificates/verify/{number}` (the QR printed on every certificate)
   and sees whether it is valid, revoked or replaced, with what the certificate shows and never an
   email.
7. **Correct.** `certificates.revoke` revokes with a reason, reissues (a new number replaces the
   old one, optionally on the template's current version) or queues the email again. Every step is
   audited `certificate.*` and listed in the History tab.

## Projects

```mermaid
stateDiagram-v2
  [*] --> draft: create (member)
  draft --> draft: save
  draft --> submitted: submit
  rejected --> draft: save
  changes_requested --> draft: save
  submitted --> under_review: start_review (reviewer)
  under_review --> approved: approve (attestation, not author or team)
  under_review --> rejected: reject (feedback required)
  under_review --> changes_requested: request_changes (feedback required)
  approved --> approved: publish (published_revision = revision)
  approved --> draft: save after publication (public snapshot kept until re-approval)
```

- **Authors** are email-confirmed members with status `member`, with at most 20 open projects
  each.
- **Reviewers** are the Society Affairs manager, Board and Technical (`project_reviewer`).
- **Publication.** `publish` copies the approved revision into `published_content`. `unpublish`
  removes it from public reads immediately: the website reads with `no-store`.
- **Media.** Up to 12 stored images per project and 6 selected per revision. An image used by the
  working or published snapshot cannot be deleted. Each upload (JPEG, PNG or WebP up to 10 MB) is
  optimized by the image pipeline's `project` profile (ADR 0044: at most 1920 px, WebP within
  1 MB, transparency kept, 600 px and 300 px copies for cards and the catalogue), and the author is
  told the result.
- **History.** Every step adds a `project_history` row, and authors follow decisions there. No
  email is sent.
- **Deletion.** Permanent deletion requires the project to be unpublished first (see below).

## Committees, rosters and access

| Operation                             | Who                                                                     | Rules                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create committee                      | Board, Technical                                                        | Unique name ignoring case; a slug in the required format, fixed at creation; optional description                                                                                                                                                                                                 |
| Edit committee                        | Board, Technical                                                        | Name and description only                                                                                                                                                                                                                                                                         |
| Archive committee                     | Board, Technical                                                        | Refused for `society-affairs` (`PROTECTED_COMMITTEE`; the removed `technical-team` was also protected until 0046), and while active managers or upcoming live events exist (`BLOCKED`). Archived committees keep their records but accept no new events, grants, reactivations or roster changes. |
| Restore committee                     | Board, Technical                                                        | Clears `archived_at`                                                                                                                                                                                                                                                                              |
| Roster add, update, remove            | Board, Technical                                                        | Members only; a responsibility of 1–120 characters; grants nothing                                                                                                                                                                                                                                |
| Grant or reassign a Committee Manager | Technical; Board (not on Board or Technical accounts)                   | One grant row per user; a manager has exactly one committee; reassignment moves it atomically; the committee must not be archived                                                                                                                                                                 |
| Replace a manager                     | Board, Technical                                                        | Revokes the old grant and grants the new one, with two correlated audit rows; the replacement must have no active access                                                                                                                                                                          |
| Suspend or reactivate                 | Technical; Board for managers only                                      | A suspension is a revocation with `revocation_kind = 'suspended'`. Reactivation restores the same level and committee, unless the committee is archived.                                                                                                                                          |
| Grant or revoke Board                 | Technical                                                               | Audited                                                                                                                                                                                                                                                                                           |
| Grant, revoke or suspend Technical    | Technical                                                               | The last active Technical account cannot be removed (`LAST_TECHNICAL_ADMIN`)                                                                                                                                                                                                                      |
| Create or invite an account           | Technical: any role. Board: no role or Committee Manager, by invitation | Auth Admin API, then the access routine. An account alone grants nothing.                                                                                                                                                                                                                         |
| Temporary password, reset email       | Technical                                                               | Auth Admin API; the password is never stored or logged; audited                                                                                                                                                                                                                                   |

All access changes serialize on a shared lock, write audit rows in the same transaction, and take
effect on the next request.

## Archive versus permanent deletion

| Record                   | Reversible option               | Permanent deletion                                                                                                                                                                                                                                                                                                                                                                                   | Who              |
| ------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Event                    | Archive and restore             | Allowed for archived events, and for unarchived drafts without registrations. Blocked by `EVENT_ACTIVE`, `EVENT_HAS_REGISTRATIONS` or `CERTIFICATES_EXIST` (issued certificates remain: the dialog counts them and links to them; ADR 0048). Deletes the event, its registrations (personal data), its check-in session and, once no certificate is left, its certificate batches; queues the cover. | Board, Technical |
| Certificate              | Revoke (kept, shown as revoked) | `certificates.delete` (ADR 0048): one, a selection or what the issued list's filters select, typed confirmation. Deletes the record and its download links; verification and profiles no longer find it; the audit keeps a `certificate.deleted` row. Templates, media and members untouched.                                                                                                        |
| Project                  | Unpublish                       | Requires unpublished (`PROJECT_PUBLISHED` blocks). Deletes the project, its history and media rows; queues the images.                                                                                                                                                                                                                                                                               | Board, Technical |
| Committee                | Archive and restore             | **Not available**                                                                                                                                                                                                                                                                                                                                                                                    | —                |
| Membership record        | none                            | Deletes the member row, applications and ID cards, correction requests, roster places, photo and rate-limit rows. Registrations are **anonymized**, not deleted. The Auth account remains. Blocked by `MEMBER_HAS_PROJECTS` or `LEGACY_RECORDS`. Requires the actor's password.                                                                                                                      | Board, Technical |
| Account (erasure)        | Revoke access                   | Everything in the membership record deletion, plus the revoked grant row, pseudonymized audit rows (`actor_kind = 'erased'`, IDs nulled in JSON, notes removed), then deletion of the Auth identity. Blocked by `ACTIVE_ACCESS` (revoke first) and `ACCOUNTABILITY_RECORDS` (the identity anchors grants, reviews, approvals, project decisions or policy changes). Requires the actor's password.   | Technical        |
| Application under review | none                            | **Not available**                                                                                                                                                                                                                                                                                                                                                                                    | —                |
| Audit rows               | none                            | **Never deleted.** Only erasure pseudonymization may update them.                                                                                                                                                                                                                                                                                                                                    | —                |

**Common to every permanent deletion:**

1. A preview lists everything affected and every blocker (`preview_*_deletion`).
2. The actor types the record's name, title or email.
3. The deletion runs in one database transaction (`delete_*`, `erase_account`). Storage objects
   are queued in `membership_storage_deletions` and deleted afterwards by the queue processor.
4. **Account erasure only.** The database part commits first and records
   `private.account_erasures`. The server then deletes the Auth identity with the service-role
   key, and `complete_account_erasure` confirms it. If the Auth call fails or the key is missing,
   the erasure stays **pending** and is retried from the Administration overview
   (`retryErasureAction`).

No one can delete their own records.
