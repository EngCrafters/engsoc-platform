# 0041 — Email Template Studio, event recipients and certificate email templates

Status: accepted (owner request, 2026-12-04). Related: migration `0051_email_template_studio`.
Builds on ADR 0028 (the Email Centre), ADR 0033 (certificates), ADR 0035 (Email Centre permissions
and scopes), ADR 0040 (delivery through Resend) and ADR 0027 (configurable permissions).

## Context

The Email Centre writes plain messages in a small Markdown subset, keeps Society-wide templates
that only `email.manage` can save, and filters members by profile, committee and team. Certificate
emails use one fixed text. The owner asked for:

1. A **Template Studio**: professional templates built from blocks (headings, text, buttons, links,
   dividers, sections, images and the Society, SQU and College logos), with fonts, colours,
   alignment and spacing, English and Arabic with the right direction, desktop and mobile
   preview, reusable headers and footers, drafts, publishing, duplication and version history,
   without HTML.
2. **Dynamic fields** like the Certificate Studio's, checked against what a campaign can supply.
3. **Event recipients**: registered, attended, registered but absent, open-attendance
   participants, or everyone of a chosen event, from the real registration records; plus precise
   selection (all matching, individual members in or out) resolved on the server.
4. A **template library** (drafts, published, archived; search; Society, committee and team
   templates) used by every kind of email, not a separate certificate system.
5. **Certificate emails** from a published template, previewed with real recipient data, with a
   default template; issuance and email stay separate, failed emails can be retried without
   reissuing, and retries never send twice.
6. **Granular permissions** in the existing committee and team model, enforced in the dashboard,
   Core and the database, with nothing hard-coded to Board Administration or Technical.

## Decision

### Templates

`private.email_templates` gains an owner (`committee_id`, `team_id`: the Society when both are
null; a team always with its committee), a `purpose` (`general`, `event`, `membership`, `project`,
`certificate`, `other`, or `section` for a reusable header or footer), a `design` (the block
document) and a `status` (`draft`, `published`, `archived`). The row is the working copy;
publishing copies it into `private.email_template_versions` (immutable, numbered), and campaigns
and certificate batches always use a version, so editing a template never changes what was sent or
is being sent. Restoring a version copies it back into the working copy. Templates are never
deleted, only archived. Existing templates become published version 1 (plain Markdown templates
keep working).

The design is JSON validated in Core (`lib/email/design.ts`): a theme (font stack, colours, base
size) and sections (header, body, footer, or a reference to a published `section` template), each
with blocks: heading, text (bold, italic, links, line breaks, dynamic fields), button, image (a
bundled logo or an uploaded image), divider and spacer. Text and labels have English and Arabic
values. The renderer produces table-based, inline-styled HTML (600 px, fluid on phones) and a plain
text part; every value is escaped, links must be `https` or `mailto` (or a link field), colours
must be hex, and unknown blocks are dropped. The database stores the document (size-bounded); Core
validates it before every save and again when rendering.

Images are re-encoded (PNG or JPEG, at most 1200 px wide, 2 MB) and stored in the existing event
bucket under `email-images/`; `private.email_images` registers them and
`GET /v1/email/images/{id}` serves registered images publicly (mail clients must load them) with
long caching. Bundled logos come from `public/certificates/logos/`.

### Dynamic fields

`{{recipientName}}` (alias `{{name}}`), `{{recipientEmail}}`, `{{committeeName}}`, `{{teamName}}`,
`{{eventName}}`, `{{eventDate}}`, `{{eventLink}}`, `{{projectName}}`, `{{projectDate}}`,
`{{certificateTitle}}`, `{{certificateNumber}}`, `{{certificateType}}`, `{{certificateLink}}`,
`{{verificationLink}}`, `{{issueDate}}` and `{{customText}}`. Publishing records the fields a
version uses. A campaign supplies the recipient fields, its custom text, its committee's name, and
a team's or an event's fields when its audience names exactly one team or one event; certificate
emails supply the certificate's fields. The composer and the issue wizard warn about any other
field, and queuing refuses with `FIELDS_UNAVAILABLE`, so nothing is sent with a broken placeholder.

### Recipients

The shared audience (`private.audience_member_ids`) gains `events` (up to 20) and
`participation`: `registered` (confirmed or waitlisted, not walk-in), `attended`,
`registered_not_attended` (confirmed, not walk-in, not attended), `open_attendance` (walk-ins),
`all` (any of these). Only member registrations count. Filters never need a search term;
`include` and `exclude` keep individual choices; the server resolves the final list when
previewing and again when queuing (with the confirmed count).

### Permissions (ADR 0027 model)

| Key                            | Scopable | Meaning                                                         | Backfilled from         |
| ------------------------------ | -------- | --------------------------------------------------------------- | ----------------------- |
| `email.templates`              | yes      | Create, edit and duplicate templates; upload their images       | `email.manage`          |
| `email.templates_publish`      | yes      | Publish, archive and restore templates                          | `email.manage`          |
| `email.manage` (relabelled)    | no       | Society templates: create, edit, publish and archive them       | —                       |
| `email.audience_society`       | no       | Write to members across the Society (Society campaigns)         | society `email.compose` |
| `email.audience_events`        | yes      | Choose recipients by event registration and attendance          | `email.send`            |
| `email.history`                | yes      | See the recipients whose emails failed or were skipped, and why | `email.view`            |
| `certificates.email_templates` | yes      | Choose an email template when issuing certificates by email     | `certificates.issue`    |
| `certificates.email_retry`     | yes      | Send failed certificate emails again                            | `certificates.revoke`   |

Backfills copy each holder's existing grant (personal levels and committee or team
configurations) with its scope, so nobody loses what they could do; nothing names a committee or
role. Committee and team templates need the permission in their committee (society-wide holders
included); a committee campaign may use its own committee's events only. Saving or queuing a
Society campaign needs `email.audience_society`; previewing a Society audience stays with
`email.view` as before, while event recipients need `email.audience_events` even to preview, since
they show who registered and attended. A society-wide composer without Society-wide recipients
starts new drafts in a committee.

### Certificates

`private.certificate_batches.email_template_version_id` records the template a batch emails with.
`private.cert_issue_with_email` issues through the unchanged `cert_issue` and attaches the published
version in the same transaction, after checking `certificates.email_templates` in the batch's scope;
without a choice the seeded default template (Society, purpose `certificate`) is used. The email
claim returns the certificate's fields, so the template renders real values. `cert_email_retry`
requeues failed emails (a new round, so a new idempotency key and download link) without touching
the certificate.

## Consequences

- One template system serves campaigns, certificates and later workflows.
- A campaign's content is fixed at the version it was saved with; republishing a template needs
  the draft saved again to take effect.
- Existing campaigns, Markdown templates and certificate batches keep working unchanged.
- Status: implemented and tested locally; 0051 applied to staging on 2026-12-04 with the owner's
  authorization (backup `staging-pre-0051-20261204-152600`; pre-flight all checks; one transaction with its history row, 6.0 s; post-flight 10 of 10). Production, and deploying, need the owner's approval.
