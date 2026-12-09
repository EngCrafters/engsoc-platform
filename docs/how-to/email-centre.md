# Email Centre: configuration and going live

The Email Centre ([ADR 0028](../adr/0028-email-centre.md)) sends through Resend
([ADR 0040](../adr/0040-resend-email-delivery.md)) once it is configured. The same transport sends
certificate emails ([ADR 0033](../adr/0033-certificate-management.md)) and event emails
([ADR 0042](../adr/0042-event-communications.md): date and location notices, reminders,
confirmations and announcements, sent from each event's Communications tab as campaigns with an
event), and drains the notices of a new date queued before migration 0052
([ADR 0035](../adr/0035-rescheduling-and-email-centre-permissions.md)). Until the
configuration is complete, holders of the Email Centre's permissions can build audiences, write and
preview messages, and keep drafts and templates; the send and test buttons stay disabled and the
page names what is missing. Supabase Auth's own email (Resend SMTP,
[AUTH_AND_EMAIL.md](../AUTH_AND_EMAIL.md)) is separate and unchanged.

## What exists

| Piece                 | Where                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database              | Migrations `0036_email_centre`, `0050_email_provider_delivery` (send ledger, pause, events, status) `0051_email_template_studio` (designed templates, versions, images, event recipients) `0052_event_communications` (event emails, reminder rules, retries) and `0053_media_library` (media library, recipient selection, certificate delivery state) |
| Audience and dispatch | `private.email_audience_members`, `email_claim_deliveries`, `email_complete_delivery`                                                                                                                                                                                                                                                                   |
| Message format        | [`lib/email/format.ts`](../../lib/email/format.ts): escaped HTML and plain text                                                                                                                                                                                                                                                                         |
| Designed templates    | [`lib/email/design.ts`](../../lib/email/design.ts) (the block document and its table-based, inline-styled renderer), [`render.ts`](../../lib/email/render.ts) (campaign values), [`certificate-email.ts`](../../lib/email/certificate-email.ts)                                                                                                         |
| Template images       | [`lib/email/images.ts`](../../lib/email/images.ts); public `GET /v1/email/images/{id}`                                                                                                                                                                                                                                                                  |
| Transport             | [`lib/email/transport.ts`](../../lib/email/transport.ts) (configuration), [`resend.ts`](../../lib/email/resend.ts)                                                                                                                                                                                                                                      |
| Daily budget          | [`lib/email/limits.ts`](../../lib/email/limits.ts): `SendWindow`, shared by every sender                                                                                                                                                                                                                                                                |
| Batches               | [`lib/email/dispatch.ts`](../../lib/email/dispatch.ts): 25 per batch, 120 s lease                                                                                                                                                                                                                                                                       |
| Scheduler entries     | `GET`/`POST /v1/internal/email-dispatch` and `/v1/internal/certificates-dispatch` (bearer secret)                                                                                                                                                                                                                                                       |
| Delivery reports      | `POST /v1/email/webhooks/resend` (signed)                                                                                                                                                                                                                                                                                                               |
| Unsubscribe           | `GET`/`POST /v1/email/unsubscribe?token=` and the website profile switch                                                                                                                                                                                                                                                                                |

## How sending behaves

- **Budget.** `EMAIL_DAILY_LIMIT` (default 100) less `EMAIL_AUTH_RESERVE` (default 30) is shared by
  campaigns, tests, certificate emails and event notices over any 24 hours (default 70). Messages
  over it stay queued (not claimed, not retried, not failed) and go out as capacity frees: when the
  campaign page is open, after a certificate is issued or a date is moved, and from the daily cron.
- **Pause.** If Resend reports its quota used up or refuses the key, domain or sender, every sender
  pauses (the Email Centre shows until when and why) instead of failing its queue.
- **Retries.** Timeouts, rate limits and server errors are retried with the existing backoff (five
  attempts for campaigns). Resend's `Idempotency-Key` keeps a retried campaign message or notice
  from being sent twice.
- **Outcomes.** Accepted means Resend took the message. Delivered, bounced and complaints arrive
  through the webhook; a bounce or complaint suppresses the address for every sender.
- **Staging.** Outside the production deployment Resend sends only to `EMAIL_ALLOWED_RECIPIENTS`;
  without it sending stays off. Member lists on staging are never emailed.

## Templates and recipients (ADR 0041)

- **Template Studio** (_Email Centre → Email templates_): build a template from blocks (heading,
  text with bold (`**…**`), italic (`*…*`) and links (`[text](https://…)`), button, image or logo, divider, spacer) in header, body and
  footer sections, or reuse a published header or footer template. Each text has English and
  Arabic; Arabic is written right to left. Preview on desktop and mobile with sample values, then
  publish: every published version is kept, and campaigns and certificates send a version, never a
  draft. Archive hides a template from new messages; restore loads an older version into the draft.
- **Fields.** `{{recipientName}}` and the other fields listed in the studio are filled per recipient.
  A campaign supplies the recipient, its custom text and its committee; a team's or event's fields
  only when the audience names exactly one team or one event. Queuing refuses a template that needs
  a field the campaign cannot supply, and so does issuing certificates, so nobody receives a
  broken placeholder.
- **Event recipients.** With `email.audience_events`, choose up to 20 events and who to reach:
  registered, attended, registered but did not attend, open-attendance participants, or all of
  them. No search term is needed; add or remove individuals; the count is resolved again by the
  server when queuing. A committee's message may use only its own events.
- **Studio (ADR 0043).** Drag elements, sections, fields and images from the left panel onto the
  email, or click them; drag blocks to reorder them or move them to another section; select a
  block, a section or the email to edit it on the right. "Both" shows the shared header once, the
  English body, the Arabic body right to left, and the shared footer once, exactly as sent.
- **Images** come from the shared media library (Administration → Storage & media, or the Images
  tab and the image picker in the studio). The Blob store is private (ADR 0045): emails link a
  library image's web copy at Core's public `/v1/media/{id}/web`; library images, built-in logos
  and images uploaded before the library all load from `APP_ORIGIN` (without it, they are left
  out). An image a template, a waiting email or an issued certificate
  uses cannot be deleted; one that only older versions used can be, and then disappears from the
  emails that showed it.
- **Recipients.** The list shows everyone the filters match with a checkbox. By default everyone
  matching is selected and unticking leaves a person out; "Clear (tick people one by one)" sends
  only to those ticked (up to 500), and "Select all matching" goes back. The filters, the event
  filters and the search work together without a search term; "Show" lists everyone, the final
  recipients or those left out. The count is the database's own, and queuing checks it again.
- **Republishing** a template does not change drafts already using it: save the draft again to pick
  up the new version. Queued campaigns keep the version they were queued with.
- **Certificates.** _Profile and email_ delivery needs `certificates.email_send`; holders of
  `certificates.email_templates` choose a published template (the default certificate email otherwise) and preview it with the
  first recipient. A failed certificate email is retried from the issued certificate, or for every
  failed email on the page, with `certificates.email_retry`: the certificate is not issued again,
  and the email gets a new link. Each certificate shows its email's state: waiting, sent (accepted
  by the provider), delivered (reported by Resend's webhook) or failed (including bounces and
  complaints).

## Going live

The owner's choices: Resend's free plan, the already verified `auth.essqu.com`, sender
`Engineering Society <society@auth.essqu.com>`, Vercel Cron once a day.

### 1. Resend

1. **Domain.** Domains → `auth.essqu.com` should already be _Verified_ (Supabase Auth uses it).
   Leave it as it is. No new domain is needed: any address on it, such as `society@`, can send.
2. **API key.** API Keys → Create: name `Core (Email Centre)`, permission **Sending access**, domain
   `auth.essqu.com`. Copy it once into Vercel (step 3). Do not reuse or change the SMTP key Supabase
   uses.
3. **Webhook.** Webhooks → Add endpoint: `https://<core production host>/v1/email/webhooks/resend`,
   events `email.delivered`, `email.bounced`, `email.complained`. Copy its signing secret
   (`whsec_…`) into Vercel as `RESEND_WEBHOOK_SECRET`. Supabase Auth's emails share the account;
   their events are acknowledged and ignored.
4. **Plan.** Stay on Free (100 a day, shared with Auth). The defaults keep 30 for Auth.

### 2. Cloudflare DNS (essqu.com)

Nothing to add for sending: `auth.essqu.com`'s DKIM and SPF records are already verified. Check, do
not change:

- The records Resend lists for `auth.essqu.com` (DKIM `resend._domainkey.auth`, and the `send.auth`
  MX and SPF TXT) exist, are **DNS only** (grey cloud) and match Resend.
- `_dmarc.essqu.com` stays `p=none` for now. Tighten it (`p=quarantine`) only after a few weeks of
  clean DMARC reports from Auth and the Email Centre.

### 3. Vercel (Core project)

Generate each secret locally, for example
`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`, and paste it
straight into Vercel; never commit it or share it.

**Production** environment:

| Variable                   | Value                                                     |
| -------------------------- | --------------------------------------------------------- |
| `EMAIL_TRANSPORT`          | `resend`                                                  |
| `RESEND_API_KEY`           | the new sending key                                       |
| `EMAIL_FROM`               | `Engineering Society <society@auth.essqu.com>`            |
| `EMAIL_UNSUBSCRIBE_SECRET` | a new random secret (32+ characters)                      |
| `CRON_SECRET`              | a new random secret (32+ characters)                      |
| `EMAIL_DISPATCH_SECRET`    | optional; the same value as `CRON_SECRET`, or omit it     |
| `RESEND_WEBHOOK_SECRET`    | the webhook's `whsec_…` secret                            |
| `EMAIL_DAILY_LIMIT`        | optional; `100` is the default                            |
| `EMAIL_AUTH_RESERVE`       | optional; `30` is the default                             |
| `EMAIL_ALLOWED_RECIPIENTS` | optional; set it to your own address for the first checks |
| `APP_ORIGIN`               | already set: Core's production origin                     |

**Preview** (staging): leave `EMAIL_TRANSPORT` unset, so sending is off. To test real delivery
there, set the same variables with a separate sending key and `EMAIL_ALLOWED_RECIPIENTS` listing
only controlled inboxes.

Then deploy (production deploys need the owner's approval). Migration 0050 must be applied first.
`vercel.json` registers the two daily cron jobs; they appear under Settings → Cron Jobs after the
production deployment.

### 4. Verify with a controlled inbox

1. With `EMAIL_ALLOWED_RECIPIENTS` set to your own address, open the Email Centre: _Sending status_
   shows Resend, the sender, the limits and "Controlled test recipients only".
2. Send a test from a draft. Check the inbox, the headers (`List-Unsubscribe`,
   `List-Unsubscribe-Post`), both languages, the plain-text part and the unsubscribe link.
3. Within a minute the status shows the message as accepted and then delivered (the webhook works).
   Send a test of a draft that uses a designed template too: the logo and any uploaded image must
   load (`APP_ORIGIN` is set), and the Arabic part must read right to left.
4. Remove `EMAIL_ALLOWED_RECIPIENTS` and redeploy only when the owner approves real campaigns. Start
   with a small audience.

Until step 4 passes, live delivery remains **unverified** ([Known gaps](../known-gaps.md)).

## Operating notes

- A campaign never sends twice: queuing turns a draft into deliveries once, unique per address.
- Stopping a campaign skips the messages not yet handed to the provider; accepted ones cannot be
  recalled.
- If the sender loses `email.send`, the next batch halts the campaign and skips the rest.
- A member who unsubscribes, is suppressed or stops being an eligible member before their turn is
  skipped, with the reason shown on the campaign page.
- Rotating `EMAIL_UNSUBSCRIBE_SECRET` invalidates unsubscribe links in messages already sent;
  members can still use the switch on their profile.
- Moving to a paid Resend plan: raise `EMAIL_DAILY_LIMIT` to the plan's allowance and redeploy.
