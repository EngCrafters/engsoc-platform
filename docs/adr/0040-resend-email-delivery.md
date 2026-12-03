# 0040 — Real email delivery through Resend, daily limits and delivery reports

Status: accepted (owner request, 2026-12-02). Related: migration `0050_email_provider_delivery`.
Builds on ADR 0028 (the Email Centre and its transport boundary), ADR 0033 (certificate emails) and
ADR 0035 (event date-change notices). Supabase Auth's email (Resend SMTP, `docs/AUTH_AND_EMAIL.md`)
is unchanged.

## Context

The Email Centre, certificate emails and event notices share one transport, but only a recording
test adapter existed, so sending was off everywhere. The owner chose:

- **Provider:** Resend, on its free plan for now (no new vendor: Supabase Auth already sends through
  Resend SMTP on the same account).
- **Domain and sender:** the verified `auth.essqu.com`; `Engineering Society <society@auth.essqu.com>`.
- **Scheduler:** Vercel Cron within the current plan (Hobby: at most once a day per job).
- **Rules:** native `fetch`, no SDK; secure configuration checks, timeouts, rate-limit handling,
  retries and duplicate prevention; configurable daily limits that keep capacity for Auth emails and
  never mark a queued or failed message as delivered; signed delivery webhooks; unsubscribe and
  preferences unchanged; a provider status on the Email Centre; and no real campaign to a staging
  member list.

## Decision

### The adapter

`EMAIL_TRANSPORT=resend` selects `ResendTransport` (`lib/email/resend.ts`): one `POST
https://api.resend.com/emails` per message with the key in the `Authorization` header only, the
delivery's idempotency key as Resend's `Idempotency-Key` (campaigns use the delivery id and notices
`event-change-<id>`, so a retried send returns the first message instead of a second one; certificate
emails keep one key per attempt because each attempt carries a new download link), the existing
`List-Unsubscribe` headers, a 10-second timeout and requests spaced 550 ms apart in each process
(Resend's default limit is two a second). Answers map to the existing outcomes:

| Resend answers                                                    | Outcome                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 2xx with a message id                                             | accepted (not delivered)                                                |
| 429 rate limit, 409, 5xx, timeout, unreachable                    | temporary: retried by the sender's existing backoff                     |
| 429 daily or monthly quota                                        | temporary, and every sender pauses (Retry-After, else an hour or a day) |
| 401, 403 (key, restricted key, unverified domain), invalid sender | temporary, and every sender pauses for 30 minutes                       |
| 422 about the recipient                                           | permanent, address suppressed (as before)                               |
| other 400 or 422                                                  | permanent, address kept                                                 |

Configuration is checked before anything is sent: a supported transport, a well-formed one-line
`EMAIL_FROM`, `EMAIL_UNSUBSCRIBE_SECRET` of 32+ characters, a Resend key of the expected form,
valid limits and a valid allowlist. Anything missing keeps sending off and the page names it. The
key is never shown or logged; a provider message that quotes it is redacted.

### Daily budget and queued delivery

`EMAIL_DAILY_LIMIT` (default 100, the free plan's daily allowance) less `EMAIL_AUTH_RESERVE`
(default 30, kept for sign-in, confirmation and recovery emails, which Supabase limits to 30 an
hour) is the budget the dashboard senders share over any 24 hours (default 70). Before claiming
work, each sender reserves slots in `private.email_provider_sends` (one reservation at a time, under
an advisory lock); it claims only as many messages as it was granted, so a message over the budget
stays queued: never claimed, never retried, never marked failed or sent. A slot becomes the
provider's accepted message (with its id and the address) or is deleted when the provider did not
accept it. When the provider reports its quota used up or refuses the configuration, a pause in
`private.email_provider_state` stops every sender until it ends; an earlier pause is never
shortened. Ledger rows are deleted after 30 days.

### Delivery reports

`POST /v1/email/webhooks/resend` verifies Resend's Svix signature (HMAC-SHA256 under
`RESEND_WEBHOOK_SECRET`, five-minute tolerance, constant-time comparison) before reading the body,
then records `email.delivered`, `email.bounced` and `email.complained` once each
(`private.email_record_provider_event`). Campaign deliveries keep their own status through
`private.email_record_event`; for every sender, a bounce or complaint suppresses the address, which
the Email Centre and event notices already skip. Events for messages Core did not send (Supabase
Auth's SMTP shares the account) are acknowledged and ignored. A database failure answers 500 so
Resend retries.

### Staging

Outside the production deployment (`VERCEL_ENV` other than `production`, including local
development), Resend sends only when `EMAIL_ALLOWED_RECIPIENTS` lists controlled test addresses or
`@domains`; any other recipient is refused before the provider is called, without suppressing the
address. Without the list, sending stays off. Production may use the list too, for a cautious
rollout. Vercel Cron runs only on production deployments.

### Scheduling

`vercel.json` calls `/v1/internal/email-dispatch` (event notices, then campaign batches while full
batches keep coming, within the budget and 35 seconds) and `/v1/internal/certificates-dispatch`
once a day each, as the Hobby plan allows. Both routes accept `EMAIL_DISPATCH_SECRET` or
`CRON_SECRET` (Vercel Cron sends the latter). The campaign page, certificate issuing and event
saves still send while someone uses them; the cron finishes what is left.

### The Email Centre's status

`private.email_provider_status` (any Email Centre permission) returns counts only: usage in the last
24 hours and when capacity frees, any pause, accepted, delivered, bounced and complained messages
in the last 24 hours and 7 days, the queue of each sender, and recent failures. The page adds the
provider, sender, recipient mode, limits, and whether delivery reports and the scheduler are
configured, never a secret or an address.

## Consequences

- With the defaults, the dashboard senders send at most 70 messages a day; a larger campaign
  continues over the following days. Moving to Resend's paid plan means raising
  `EMAIL_DAILY_LIMIT` (and `EMAIL_AUTH_RESERVE` if desired); nothing else changes.
- Campaign, notice and certificate emails and Supabase Auth's emails share `auth.essqu.com`'s
  reputation; a separate sending subdomain needs a paid plan.
- A quota incident can cost the messages in flight one retry attempt each; the pause stops further
  attempts.
- Deploy order: migration 0050, then Core. Status: implemented and tested locally; 0050 applied to
  staging on 2026-12-03 with the owner's authorization (backup
  `staging-pre-0050-20261203-224013`; pre-flight all checks; one transaction with its history row,
  10.8 s; post-flight 7 of 7). No environment has the Resend variables yet, so sending stays off.
  Production, and deploying, need the owner's approval.
