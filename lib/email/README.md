# Email Centre library

The Email Centre's server side ([ADR 0028](../../docs/adr/0028-email-centre.md), migration 0036;
the Template Studio, [ADR 0041](../../docs/adr/0041-email-template-studio.md), migration 0051). It
also sends event emails ([ADR 0042](../../docs/adr/0042-event-communications.md), migration 0052;
`lib/event-comms/`), which are campaigns with an event. Template images come from the shared media
library ([ADR 0043](../../docs/adr/0043-media-library-and-visual-studio.md), `lib/media/`).
Every routine it calls checks the actor's permission (or, for dispatch, runs only after Core
authorized the caller); nothing here decides who may send.

- `server.ts`: typed wrappers for the `private.email_*` routines and the member's own preference.
- `format.ts`: the message format. A small Markdown subset rendered to escaped HTML and plain text;
  raw HTML is never accepted; links are `https` or `mailto` only; `{{name}}` personalizes. Pure,
  unit tested.
- `transport.ts`: the provider boundary (`EmailTransport`) and `emailConfiguration()`, which checks
  the configuration and says whether sending is on and why not: `resend` or the recording
  `TestTransport` (refused in production), the sender, the limits and the staging allowlist.
- `resend.ts`: `ResendTransport` (ADR 0040), Resend's API with native `fetch`: idempotency key,
  timeout, pacing, and answers mapped to accepted, temporary (with a provider pause for quotas and
  configuration problems) or permanent.
- `limits.ts`: `SendWindow`, the shared send path. It reserves the daily budget before work is
  claimed, applies the allowlist, records each accepted message in the ledger or frees its slot,
  and pauses every sender when the provider halts. Also the ledger, event and status routines.
- `webhook.ts`: Resend's Svix signature check and event parsing for
  `app/v1/email/webhooks/resend/route.ts`.
- `unsubscribe.ts`: signed one-click unsubscribe tokens (HMAC of the delivery id).
- `design.ts`: the Template Studio's document (theme, sections, blocks), its parser (which drops
  anything it cannot trust), the fields, and the renderer to table-based, inline-styled HTML and
  plain text, English and Arabic with direction. With both languages a header or footer shows its
  images, dividers and spacers once and its text in English then Arabic, and the bodies follow in
  English, then Arabic right to left (ADR 0043). Images are built-in logos, library images
  (`media`, by their stored URL) or images uploaded before the library. Every value is escaped;
  links are `https`, `mailto` or a link field. `renderBlockRow` is shared with the studio's canvas.
  Also `CERTIFICATE_DESIGN`, seeded by 0051. Pure, unit tested.
- `templates.ts`: typed wrappers for the template, version, image-serving and event-option
  routines.
- `render.ts`: a campaign's field values, subject and rendered message from its published version
  (cached per version), and `assetOrigin()` for images. An event email's values include the
  event's time and location, the registration's status and the previous date or location.
- `certificate-email.ts`: a certificate email's values and the fields each batch kind supplies,
  rendered from the batch's template or the default one.
- `images.ts`: template images uploaded before the media library (under `email-images/` in the
  event bucket): read for `app/v1/email/images/[id]/route.ts`, and deleted by the library when
  nothing uses them. New images are uploaded into the library.
- `dispatch.ts`: `dispatchEmailBatch()`, one bounded batch (25) that claims leased deliveries,
  renders, sends individually with the delivery id (and its retry round) as idempotency key, and
  records each outcome. Event emails carry no unsubscribe link. It finishes before returning.
  `scheduleEmailDispatch()` runs one after the current response (never throws).

Callers: `app/admin/(protected)/communications/email/actions.ts` and `templates/actions.ts`,
`components/admin/event-comms/actions.ts`, the form review actions and the registration routes
(event and form emails),
`lib/certificates/process.ts`, `app/v1/email/images/[id]/route.ts`,
`app/v1/internal/email-dispatch/route.ts`, `app/v1/email/unsubscribe/route.ts` and
`app/v1/me/email-preferences/route.ts`.

Tests: `tests/email-design.test.ts` (the document, renderer, values and the seeded default),
`tests/db/email-template-studio.test.ts` (migration 0051 under the real roles),
`tests/email-resend.test.ts` (Resend configuration, transport, webhook),
`tests/email-limits.test.ts` (the send window and budgeted batches),
`tests/db/email-provider.test.ts` (migration 0050 under the real roles),
`tests/email-centre.test.ts` (format, tokens, configuration, batches, routes),
`tests/db/email-centre.test.ts` (routines under the real roles) and
`tests/profile-flow/permissions-email.spec.ts` (browser; sending with `EVENT_FLOW_EMAIL=test`).
Going live: [docs/how-to/email-centre.md](../../docs/how-to/email-centre.md).
