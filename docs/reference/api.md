# API reference

Every HTTP endpoint implemented in this repository at the commit in
[docs/README.md](../README.md#version-documented): the public `/v1` API, the Auth callback and the
dashboard's route handlers. Dashboard pages and server actions are listed in
[Dashboard](dashboard.md). There are **no webhooks and no scheduled jobs**.

The machine-readable contract is [`docs/api/openapi.v1.yaml`](../api/openapi.v1.yaml). It does
not cover the project endpoints and has other gaps, listed at the [end](#openapi-inconsistencies).
Examples below use fictional values.

## Conventions shared by `/v1`

### Base URLs

| Environment              | Base                                                 | Evidence                                               |
| ------------------------ | ---------------------------------------------------- | ------------------------------------------------------ |
| Production               | `https://api.essqu.com/v1`                           | **Deployed** (2026-10-24: `GET /v1/health` → 200 `ok`) |
| Production, Vercel alias | `https://engsoc-platform.vercel.app/v1`              | Listed in OpenAPI as "pre-domain production"           |
| Local                    | `http://127.0.0.1:3000/v1` (default `next dev` port) | **Source**                                             |

The host policy that would restrict `api.essqu.com` to `/v1` and `admin.essqu.com` to the
dashboard ([`lib/api/host-policy.ts`](../../lib/api/host-policy.ts)) is **dormant** unless
`CORE_API_HOST_ENFORCEMENT=true`. **Deployed** (2026-10-24): `https://api.essqu.com/admin/login`
serves the dashboard login, so enforcement is off in production.

### Request identity

Every response carries `x-request-id`. A caller-supplied `X-Request-Id` of 8–128 characters from
`A–Z a–z 0–9 . _ -` is echoed. Anything else is replaced with a UUID
([`lib/api/http.ts`](../../lib/api/http.ts), `requestIdFrom`).

### Errors

Failures are RFC 9457 documents with `content-type: application/problem+json`, `cache-control:
no-store` and the public vocabulary in [`lib/api/problems.ts`](../../lib/api/problems.ts):

```json
{
  "type": "https://api.essqu.com/problems/conflict",
  "title": "Conflict",
  "status": 409,
  "code": "conflict",
  "requestId": "3f1c2b8e-0d5a-4c1e-9a77-1b2c3d4e5f60",
  "reason": "event-full"
}
```

| `code`                   | Status | Typical cause                                                             |
| ------------------------ | ------ | ------------------------------------------------------------------------- |
| `bad-request`            | 400    | Body not an object, malformed JSON or multipart                           |
| `unsupported-media-type` | 415    | Wrong `Content-Type`                                                      |
| `payload-too-large`      | 413    | Body over the route's limit                                               |
| `invalid-fields`         | 422    | Validation failure; `errors: [{field, code}]`                             |
| `unauthorized`           | 401    | Missing or invalid credential; adds `WWW-Authenticate: Bearer`            |
| `forbidden`              | 403    | Disallowed `Origin`, missing scope, not a member, feature switched off    |
| `not-found`              | 404    | Unknown, private, or malformed ID                                         |
| `conflict`               | 409    | Domain state conflict; registration and membership conflicts add `reason` |
| `rate-limited`           | 429    | Database rate limit; adds `Retry-After`                                   |
| `service-unavailable`    | 503    | Database, Auth, storage or client-IP unavailable                          |

Public `reason` values:

- registration: `already-registered`, `already-waitlisted`, `event-full`, `registration-closed`,
  `registration-available`, and `form-required` when the event's form asks more than name, email
  and phone (ADR 0046);
- registration forms: also `already-pending`, `already-in-team`, `waitlist-unavailable`,
  `not-open`, `members-only`, `edit-not-allowed`, `withdraw-not-allowed`;
- membership: `already-applied`, `already-member`.

**Member and project routes** report the precise domain result in `errors[0].code`
([`lib/event-management/api.ts`](../../lib/event-management/api.ts) `memberResult`;
[`lib/projects/api.ts`](../../lib/projects/api.ts) `projectResult`):

| Domain code                                                                                                                                                                                                                                                                                                                                                                                 | Status                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `SUCCESS`                                                                                                                                                                                                                                                                                                                                                                                   | 200 (or the route's success status) |
| `NOT_FOUND`, `EVENT_NOT_FOUND`                                                                                                                                                                                                                                                                                                                                                              | 404                                 |
| `MEMBER_REQUIRED`, `EMAIL_UNCONFIRMED`; projects also `FORBIDDEN`, `SELF_REVIEW`                                                                                                                                                                                                                                                                                                            | 403                                 |
| `PHONE_REQUIRED` (field `phone`), `VALIDATION_ERROR`                                                                                                                                                                                                                                                                                                                                        | 422                                 |
| `RATE_LIMITED`                                                                                                                                                                                                                                                                                                                                                                              | 429, `Retry-After: 600`             |
| `NOT_REGISTERED`, `WAITLISTED`, `CHECKIN_CLOSED`, `CHECKIN_PAUSED`, `CHECKIN_NOT_STARTED`, `CHALLENGE_EXPIRED`, `INVALID_CHALLENGE`, `ALREADY_REGISTERED`, `ALREADY_WAITLISTED`, `EVENT_FULL`, `REGISTRATION_CLOSED`, `REGISTRATION_AVAILABLE`, `ALREADY_PENDING`, `UNCHANGED`, `CONFLICT`; projects `STALE_REVISION`, `INVALID_TRANSITION`, `MEDIA_LIMIT`, `MEDIA_IN_USE`, `PROJECT_LIMIT` | 409                                 |
| anything else                                                                                                                                                                                                                                                                                                                                                                               | 503                                 |

### Authentication types

| Type                    | Used by                                                          | Verification                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API client key**      | `GET /events`, `GET /events/{id}`                                | `Authorization: Bearer essq_live_<prefix>_<secret>` (production) or `essq_test_…` (staging). [`lib/api/auth.ts`](../../lib/api/auth.ts) hashes the token (SHA-256) and calls `private.verify_api_client(prefix, hash, scope, environment)`, which checks active, not revoked, not expired, environment and scope. 401 for any invalid key; 403 for a valid key without `events:read`; 503 if the registry is unreachable. |
| **Member access token** | `/me/*`, own project images                                      | `Authorization: Bearer <Supabase access token>`. [`lib/auth/member.ts`](../../lib/auth/member.ts) checks the JWT shape and asks Supabase Auth (`auth.getUser`) with the public anon key. 401 when Supabase rejects the token; 503 when Supabase is unreachable or `NEXT_PUBLIC_SUPABASE_*` is unset. The actor is always the verified user ID, never a request field (ADR 0015).                                          |
| **Anonymous**           | Registration, membership, health, public images, public projects | none                                                                                                                                                                                                                                                                                                                                                                                                                      |

Being authenticated never implies membership or administrative access. Each routine checks the
database state for the actor.

### CORS

CORS uses exact-origin matching ([`lib/api/cors.ts`](../../lib/api/cors.ts)):

- Allowed origins come from `CORE_API_ALLOWED_ORIGINS` (comma-separated). When it is unset, the
  defaults are `https://essqu.com` and `https://www.essqu.com`.
- A request whose `Origin` header is present but not allowed gets **403 `forbidden`** before any
  work, on routes that check origin.
- A preflight from a disallowed origin gets 204 without allow headers.
- Responses always send `Vary: Origin`, never allow credentials, expose `X-Request-Id` and
  `Retry-After`, and cache preflights for 600 seconds.
- Requests without `Origin` (server-to-server) are not affected.

Allowed methods and headers by route group:

| Route group                 | Methods                             | Headers                                     |
| --------------------------- | ----------------------------------- | ------------------------------------------- |
| Registration and membership | `POST, OPTIONS`                     | `Content-Type, X-Request-Id`                |
| `/me/membership`            | `GET, OPTIONS`                      | `Authorization, X-Request-Id`               |
| Other `/me/*` member routes | `GET, POST, PATCH, OPTIONS`         | `Authorization, Content-Type, X-Request-Id` |
| `/me/profile/photo`         | `GET, PUT, DELETE, OPTIONS`         | same                                        |
| Project routes              | `GET, POST, PATCH, DELETE, OPTIONS` | same                                        |

### Body limits and caching

- **Body limits.** JSON 16 KiB (`readJsonBody`); project writes 64 KiB; multipart 4,500,000 bytes;
  raw image uploads 10 MB (ADR 0044; Vercel itself refuses bodies over 4.5 MB, so the website
  shrinks larger files before sending). `Content-Length` is checked first and the stream is also
  counted.
- **Caching.** Event reads send `public, s-maxage=30, stale-while-revalidate=120`. Everything
  personal or written sends `no-store` (or `private, no-store`).

## Endpoint summary

| Method and path                                         | Auth                 | Purpose                                                                   |
| ------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------- |
| `GET /v1/health`                                        | none                 | Database reachable and schema compatible                                  |
| `GET /v1/statistics`                                    | none                 | Published public statistics and the annual record (ADR 0039)              |
| `POST /v1/visits`                                       | website origin       | One website visit, counted once a day per browser (ADR 0039)              |
| `GET /v1/events`                                        | API key              | Published events, paginated                                               |
| `GET /v1/events/{eventId}`                              | API key              | One published event                                                       |
| `GET /v1/events/{eventId}/image`                        | none                 | Cover image of a public event                                             |
| `POST /v1/events/{eventId}/registrations`               | none                 | Guest registration                                                        |
| `GET /v1/forms/{id}`                                    | API key              | A published registration form (ADR 0046)                                  |
| `POST /v1/forms/{id}/registrations`                     | none                 | Guest registration through a form                                         |
| `POST /v1/forms/{id}/uploads`                           | none or member token | A file answer, stored before the registration is sent                     |
| `POST /v1/me/forms/{id}/registrations`                  | member token         | Member registration through a form                                        |
| `GET /v1/me/forms`                                      | member token         | Own registrations in forms without an event                               |
| `GET`, `POST /v1/me/forms/{id}/attendance`              | member token         | Check-in state of a form, and confirming with the live code               |
| `GET`, `PATCH`, `DELETE /v1/me/forms/{id}/registration` | member token         | Own registration: read, edit answers, withdraw                            |
| `GET /v1/projects/{id}/forms`                           | API key              | A published project's public forms                                        |
| `GET /v1/membership-options`                            | none                 | Categories, institutions, settings and committees for the form (no-store) |
| `POST /v1/membership-applications`                      | none                 | Membership application (no ID, no card)                                   |
| `POST /v1/membership-applications/status`               | status token (body)  | Applicant's own status                                                    |
| `GET /v1/me/membership`                                 | member token         | Own membership and application                                            |
| `GET /v1/me/profile`                                    | member token         | Own profile and feature switches                                          |
| `PATCH /v1/me/profile`                                  | member token         | Save the phone, or the editable fields                                    |
| `GET`, `PUT`, `DELETE /v1/me/profile/photo`             | member token         | Own photo                                                                 |
| `POST /v1/me/profile/changes`                           | member token         | Request a name or student ID correction                                   |
| `GET /v1/me/verification`                               | member token         | Own SQU student verification                                              |
| `GET /v1/me/leadership`                                 | member token         | Own appointments, requests and limits                                     |
| `POST /v1/me/verification/squ`                          | member token         | Submit SQU student verification evidence                                  |
| `GET /v1/me/leadership/options`                         | member token         | Committees, teams and requestable positions                               |
| `POST /v1/me/leadership/requests`                       | member token         | Request a Chief or Assistant Chief position                               |
| `GET`, `PATCH /v1/me/email-preferences`                 | member token         | Own choice about email announcements                                      |
| `GET`, `POST /v1/email/unsubscribe?token=`              | signed token (query) | One-click unsubscribe from announcements                                  |
| `GET`, `POST /v1/internal/email-dispatch`               | dispatch secret      | Event date notices, then Email Centre batches within the daily budget     |
| `POST /v1/email/webhooks/resend`                        | Resend signature     | Delivered, bounced and complained reports from Resend                     |
| `GET /v1/email/images/{id}`                             | none (public)        | An email template image uploaded before the media library                 |
| `GET /v1/media/{id}/web`                                | none (public)        | The web copy of a media library image, for delivered emails (ADR 0045)    |
| `GET /v1/me/events`                                     | member token         | Own registrations                                                         |
| `POST /v1/me/events/{eventId}/registrations`            | member token         | Member registration                                                       |
| `GET /v1/me/events/{eventId}/attendance`                | member token         | Check-in state for one event                                              |
| `POST /v1/me/events/{eventId}/attendance`               | member token         | Confirm attendance with the live code                                     |
| `GET /v1/me/attendance-pass`                            | member token         | Own check-in pass (token and QR)                                          |
| `GET /v1/me/certificates`                               | member token         | Own certificates                                                          |
| `GET /v1/me/certificates/{certificateId}/pdf`           | member token         | Own issued certificate as a PDF                                           |
| `GET /v1/certificates/verify/{number}`                  | none                 | Public verification of a certificate                                      |
| `POST /v1/certificates/download`                        | link token (body)    | External recipient's certificate download                                 |
| `GET`, `POST /v1/internal/certificates-dispatch`        | dispatch secret      | Finish pending certificates and emails                                    |
| `GET /v1/leadership`                                    | none                 | Public leadership tree                                                    |
| `GET /v1/leadership/{memberId}/photo`                   | none                 | A current leader's photo                                                  |
| `GET /v1/projects`                                      | none                 | Published projects, 30 per page                                           |
| `GET /v1/projects/{id}`                                 | none                 | One published project                                                     |
| `GET /v1/projects/{id}/media/{media}`                   | none or member token | Project image                                                             |
| `GET`, `POST /v1/me/projects`                           | member token         | Own projects; create                                                      |
| `GET`, `PATCH /v1/me/projects/{id}`                     | member token         | Own project; save or submit                                               |
| `POST /v1/me/projects/{id}/media`                       | member token         | Upload a project image                                                    |
| `DELETE /v1/me/projects/{id}/media/{media}`             | member token         | Remove an unused image                                                    |
| `GET /auth/callback`                                    | Auth email link      | Verifies Auth links for the dashboard                                     |
| `GET /admin/events/{id}/image`                          | dashboard session    | Cover preview for authorized administrators                               |
| `POST /admin/events/{id}/registrations/export`          | dashboard session    | Registration CSV                                                          |
| `POST /admin/events/{id}/attendance/export`             | dashboard session    | Attendance CSV or Excel                                                   |
| `GET /admin/membership/{id}/document`                   | dashboard session    | Legacy application ID card for a reviewer                                 |
| `GET /admin/membership/verifications/{id}/document`     | dashboard session    | SQU verification evidence for a reviewer                                  |
| `GET /admin/projects/{id}/media/{media}`                | dashboard session    | Project image for reviewers                                               |
| `POST /admin/certificates/templates/preview`            | dashboard session    | PDF of a design with sample values                                        |
| `GET /admin/certificates/templates/{id}/thumbnail`      | dashboard session    | PNG thumbnail of a template draft                                         |
| `GET /admin/certificates/backgrounds?key=`              | dashboard session    | A template background image                                               |
| `GET /admin/media/{id}/{original\|web\|thumb}`          | dashboard session    | A media library file (ADR 0045)                                           |
| `GET /admin/certificates/issued/{id}/pdf`               | dashboard session    | An issued certificate (PDF or PNG)                                        |

Every `/v1` route that a browser calls also answers `OPTIONS` (preflight). The public read routes
(`/health`, `/events/{id}/image`, `/projects`, `/projects/{id}`, `/leadership` and leader photos) do
not check `Origin`. The
certificate verification and download routes accept a request without `Origin` or with an
allowed one, and refuse any other.

---

## Health

### `GET /v1/health`

- **Location:** [`app/v1/health/route.ts`](../../app/v1/health/route.ts).
- **Auth:** none. No CORS headers.
- **Behaviour:** compares `private.core_schema_version()` with the highest migration index in
  `db/migrations/meta/_journal.json` (`REQUIRED_SCHEMA_VERSION`, currently 33 with migration
  0033). A database at that version **or later** is compatible. The version is 0 before migration 0030.
- **Responses:**
  - `200 {"data":{"status":"ok"}}`;
  - `503 {"data":{"status":"schema-behind"}}` (logs `schema_behind` with both numbers);
  - `503` problem when the database is unreachable.

  Version numbers are never disclosed. `no-store`.

- **Side effects:** none.

## Events

### `GET /v1/events`

- **Location:** [`app/v1/events/route.ts`](../../app/v1/events/route.ts) → `lib/events`
  `getPublicEventPage` → `private.list_public_events` and `private.public_event_options`.
- **Auth:** API key with `events:read`. A disallowed `Origin` gets 403.
- **Query:**
  - `period`: `upcoming` (default; any other value is treated as `upcoming`) or `past`;
  - `cursor`: opaque. An invalid or foreign cursor is ignored, which returns the first page.
- **Pagination:** 20 events per page.
  - Upcoming: event date ascending, then ID.
  - Past: date descending.
  - `meta.nextCursor` is a base64url JSON `{v:1, period, date, id}`, or `null`.
- **Visibility:** status `published` or `full`, not archived. Upcoming means `event_date` after
  now. An event may be dated in the past when it is created (ADR 0049); once published it is
  listed under `past` with `availability: closed`.
- **Response 200:**

```json
{
  "data": [
    {
      "id": "8d0f6f1e-3c6b-4a59-9d2a-5f6e7a8b9c0d",
      "title": "Introduction to CAD",
      "description": "A hands-on workshop.",
      "titleEn": "Introduction to CAD",
      "titleAr": "مقدمة في التصميم بالحاسوب",
      "descriptionEn": "A hands-on workshop.",
      "descriptionAr": null,
      "eventDate": "2026-11-05T14:00:00.000Z",
      "endsAt": "2026-11-05T16:00:00.000Z",
      "location": "Engineering Building, Room 101",
      "committeeName": "Media Committee",
      "committeeNameAr": "اللجنة الإعلامية",
      "availability": "open",
      "registration": {
        "method": "external",
        "state": "open",
        "opensAt": null,
        "closesAt": "2026-11-01T20:00:00.000Z",
        "url": "https://forms.gle/ExampleForm1",
        "email": null
      },
      "coverImageUrl": "/v1/events/8d0f6f1e-3c6b-4a59-9d2a-5f6e7a8b9c0d/image?v=2b7c…e1.webp",
      "phoneRequired": false
    }
  ],
  "meta": { "nextCursor": null }
}
```

`availability` comes from `private.public_event_availability`:

- `closed` once the event has started;
- `waitlist` when status is `full`, anyone is waitlisted, or confirmed registrations have reached
  capacity;
- `open` otherwise.

Since migration 0064 it follows `registration` (below): `closed` for an event that registers by link
or email while that registration is not open, or that takes no registration; `closed` for a full
event whose form has no waitlist; `open` for a full event whose form reviews each registration.

`registration` (ADR 0053, migration 0064) says how people register:

| Field      | Meaning                                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`   | `internal` (the event's ESSQU form), `external` (another platform), `email`, `none` (no registration needed). Events created before 0064 are `internal`                                            |
| `state`    | `open`, `waitlist`, `full`, `not_open`, `closed`, or `none` (exactly when the method is `none`, also after the event). For `external` and `email`: from the form's dates and status, and the event |
| `opensAt`  | When registration opens, or `null`                                                                                                                                                                 |
| `closesAt` | When it closes (never after the start), or `null`                                                                                                                                                  |
| `url`      | The link, only for `external` while `state` is `open`; otherwise `null`. Always `http` or `https` with a real host name and no credentials                                                         |
| `email`    | The address, only for `email` while `state` is `open`; otherwise `null`                                                                                                                            |

Registrations made through a link or by email are never counted by Core. A website that predates
this field keeps using `availability`.

`committeeName` is the organising committee's English name and `committeeNameAr` (ADR 0054,
migration 0065) its Arabic name, `null` when the committee has none. Both are read from
`public.committees` on every request, so a name changed in the dashboard reads at once.

`coverImageUrl` is relative to Core's origin. The DTO field list is explicit in
[`lib/api/dto.ts`](../../lib/api/dto.ts).

`titleEn`, `titleAr`, `descriptionEn` and `descriptionAr` (ADR 0050, migration 0061) are each
language's text, `null` where the event has none; at least one title exists. `title` and
`description` keep their meaning, the display text: the English version when there is one,
otherwise the Arabic. A client shows its visitor's language and falls back to the other.

`endsAt` (ADR 0051, migration 0062) is the optional end, after `eventDate` (the start), or `null`.
`availability` is also `closed` while the event's registration form is not open (closed early, its
closing date passed or not open yet), for example after a started event moved to a future date.

- **Errors:** 401, 403, 503.
- **Cache:** `public, s-maxage=30, stale-while-revalidate=120`.

### `GET /v1/events/{eventId}`

Same auth and fields as the list (`{ data: Event }`). A malformed UUID, a draft, an archived event
and an unknown ID all return the same 404. Source:
[`app/v1/events/[eventId]/route.ts`](../../app/v1/events/[eventId]/route.ts).

The detail adds `registrationForm: { id, custom }` (ADR 0046): the event's registration form, and
whether it asks more than name, email and phone. When `custom` is true the website registers on
the form's page (`/forms/{id}`); the plain registration below answers 409 `form-required`. The
field is left out when the form can't be read, and the event still loads. Since 0064 `custom` is
also true when the form has its own title, introduction, confirmation, dates or member options, and
the field is left out while the event registers elsewhere or not at all (the plain registration
then answers 409 `registration-closed`).

### `GET /v1/events/{eventId}/image`

- **Location:** [`app/v1/events/[eventId]/image/route.ts`](../../app/v1/events/[eventId]/image/route.ts).
- **Auth:** none. The event must be public (`private.get_public_event`).
- **Behaviour:** reads `cover_image_key` and fetches the object from the event bucket. The `v`
  query parameter is ignored by the handler; it only makes the URL unique per cover.
  `?size=card` (600 px) or `?size=thumb` (300 px) returns a smaller copy of an optimized cover
  (ADR 0044); an older cover, or any other value, returns the cover itself.
- **Responses:** 200 with `image/webp` (`image/jpeg` or `image/png` for covers stored before
  0055), `public, max-age=60, must-revalidate`,
  `content-security-policy: default-src 'none'`. 404 for an unknown or private event or no cover.
  503 on a storage or database failure.

### `POST /v1/events/{eventId}/registrations`

- **Location:** [`app/v1/events/[eventId]/registrations/route.ts`](../../app/v1/events/[eventId]/registrations/route.ts)
  → `lib/registrations` `registerForEvent` → `private.register_event_guest`.
- **Auth:** none. A disallowed `Origin` gets 403.
- **Body** (`application/json`, ≤ 16 KiB). Only these keys are accepted; any other key is 422
  `unexpected-field`:

```json
{
  "attendeeName": "Sample Student",
  "attendeeEmail": "student@example.test",
  "intent": "register",
  "attendeePhone": "+96890000000"
}
```

- **Validation:**
  - `attendeeName`: 1–200 characters after trimming, no control characters;
  - `attendeeEmail`: ≤ 254 characters, `x@y.z` shape, stored lower-cased;
  - `intent`: `register` (default) or `join_waitlist`;
  - `attendeePhone`: optional unless the event has `phone_required`; must match
    `^\+[1-9][0-9]{6,14}$`.
- **Rules** (database, in one transaction with row locks):
  - the event must be published or full and not archived, otherwise 404;
  - registration closes at the event's start time;
  - `register` succeeds only when the event is not full;
  - `join_waitlist` succeeds only when the event is full (status `full`, capacity reached, or a
    waitlist already exists);
  - a duplicate email for the same event returns 409;
  - since 0057 the registration goes through the event's form (`private.form_register_core`) and
    records its form and version; when the form asks more (questions, review, teams, a members-only
    audience) the answer is 409 `form-required`.
- **Rate limit:** 20 attempts per client IP per 10 minutes (`private.guest_registration_limit`).
  The client IP comes only from Vercel's `x-vercel-forwarded-for`
  ([`lib/client-ip/server.ts`](../../lib/client-ip/server.ts)). Without a trustworthy IP the
  request gets 503.
- **Responses:**
  - `201 {"data":{"status":"confirmed"}}` or `{"data":{"status":"waitlisted"}}`;
  - 409 with a registration `reason`;
  - 422 (including `errors:[{field:"attendeePhone",code:"required"}]`);
  - 404;
  - 429 with `Retry-After: 600`;
  - 503.
- **Side effects:**
  - inserts `public.registrations` with the phone when given;
  - inserts an attempt row in `public.registration_attempts`;
  - writes an audit row (`registration.created` or `registration.waitlisted`);
  - when the event's confirmation or waitlist email is turned on, the trigger
    `registrations_event_comms` queues it, and the route asks for an email dispatch after the
    response (ADR 0042); the response never waits for the email.

  Not idempotent: a repeat returns 409.

## Membership applications

### `POST /v1/membership-applications`

- **Location:** [`app/v1/membership-applications/route.ts`](../../app/v1/membership-applications/route.ts)
  → [`lib/membership/index.ts`](../../lib/membership/index.ts) (`validateApplication`,
  `submitMembershipApplication`).
- **Auth:** none. A disallowed `Origin` gets 403.
- **Body:** `multipart/form-data` with only text parts (ADR 0025):
  - `fullName`, `email`, `category`, `institution`, `institutionName`, `academicYear`,
    `discipline`, `consent`, `consentVersion`, `committee`, `team`: at most one value each;
  - `interests`: zero to four repeated values.

  Unknown parts get 422 `unexpected-field`. A repeated scalar or a file in a text field gets 422
  `invalid`.

- **Validation.** Choices come from `GET /v1/membership-options`. Core validates and drops any
  field the category does not collect; the database validates again.

| Field             | Rule                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fullName`        | 1–200 characters, no control characters                                                                                                                                                            |
| `email`           | Any valid address, ≤ 254 characters, stored lower-cased                                                                                                                                            |
| `category`        | `university_student`, `graduate`, `academic`, `industry_professional` or `other` (rows of `private.membership_categories`)                                                                         |
| `institution`     | Required for `university_student`, optional for `graduate`, ignored otherwise: an active institution slug, or `other` with `institutionName`                                                       |
| `institutionName` | With `institution=other`: 2–120 characters, no control characters                                                                                                                                  |
| `academicYear`    | Required for `university_student` only: `1`–`5`                                                                                                                                                    |
| `discipline`      | Optional (ADR 0037; the website no longer sends it): `mechanical`, `electrical`, `civil`, `petroleum`, `chemical`, `mechatronics`, `industrial`                                                    |
| `interests`       | At most 4 distinct values from `cad`, `simulation`, `embedded`, `robotics`, `structures`, `process`, `data`, `programming`, `power`, `reservoir`, `quality`, `management`, `sustainability`, `hse` |
| `consent`         | `true`; `consentVersion` is `2026-11-v2` (current) or `2026-10-v1` (the previous website)                                                                                                          |
| `committee`       | Optional (ADR 0036): a committee id from the options; absent for the Society only                                                                                                                  |
| `team`            | Optional, only with `committee`: one of its team ids                                                                                                                                               |

- **Previous website, for one release.** A form with no `category` that has `universityId` or
  `idDocument` is treated as a University Student at SQU. Its student ID and file are read only to
  be discarded; nothing from them is stored.
- **Rules** (`private.submit_membership_application_v3`; v2 stays for the previous release):
  - five submissions per client IP per hour (unchanged since 0025; the sixth gets 429);
  - 409 `already-member` when a member has the email;
  - 409 `already-applied` when an application in `pending_review`, `verified` or `approved` has
    it;
  - under the `automatic` approval policy (ADR 0029, migration 0037) a valid application is stored
    as `approved` at once, with no reviewer. The member record still waits for the applicant's
    confirmed sign-in (`GET /v1/me/membership`).
  - a `committee` (ADR 0036, migration 0045) must be live; with no `team` it must be open for
    registration; a `team` must be the committee's, active and open. A closed one answers 422
    with `errors[0]` `{"field":"committee"|"team","code":"closed"}`, anything else `invalid`;
    nothing is stored.
- **Storage:** none. No ID card is collected at registration. SQU student verification is a
  separate signed-in flow (`POST /v1/me/verification/squ`).
- **Response 201:**
  `{"data":{"status":"pending_review|approved","statusToken":"<43-character base64url token>","accountActivation":"email_confirmation|immediate","enrollment":{"committeeId","teamId","status":"accepted"}|null}}`. Since ADR 0038 (0048) the choice creates no request: the member joins that roster when the membership starts.
  `approved` only under the `automatic` policy. The token is shown once; Core stores only its
  SHA-256.
- **Errors:** 409 with `reason`, 413, 415, 422, `429 Retry-After: 3600`, 503.
- **Side effects:**
  - inserts `private.membership_applications`, with the category and institution;
  - inserts `private.membership_submission_attempts`;
  - writes an audit row identified by application ID only (two under `automatic`:
    `membership.submitted` and `membership.approved`);
  - with a committee: one `private.committee_join_requests` row (`pending`) and the audit
    `committee.join_requested`, separate from the membership.

### `GET /v1/membership-options`

- **Location:** [`app/v1/membership-options/route.ts`](../../app/v1/membership-options/route.ts)
  → `lib/membership` `membershipOptions` → `private.get_membership_options`.
- **Auth:** none. A disallowed `Origin` gets 403.
- **Response 200:**
  `{"data":{"categories":[{"id","label":{"en","ar"},"institution":"required|optional|none","academicYear":true|false}],"institutions":[{"id","name":{"en","ar"},"country"}],"consentVersion":"2026-11-v2","approval":"automatic|review","accountActivation":"email_confirmation|immediate","committees":[{"id","slug","name":{"en","ar"},"description":{"en","ar"},"open","teams":[{"id","name":{"en","ar"},"description":{"en","ar"},"open"}]}]}}`.
  Only active rows, in display order. `approval` (since 0037) is `automatic` when valid
  registrations are approved at once, otherwise `review`; `accountActivation` (since 0038) is
  `immediate` or `email_confirmation`. `committees` (since 0045, ADR 0036) lists every live
  committee (Board Administration first) and its active teams, each open or closed for
  registration; Arabic names and descriptions may be null. All of it is for the form; the
  submission decides. **`no-store`**, and read fresh from the database: administrators change the
  settings and committees at any time.
- **Errors:** 403, 503.
- **Side effects:** none.

### `POST /v1/membership-applications/account`

- **Location:** [`app/v1/membership-applications/account/route.ts`](../../app/v1/membership-applications/account/route.ts)
  → `lib/membership` `setUpImmediateAccount` → `private.begin_immediate_account`, the Auth
  Admin module, `private.complete_immediate_account` (ADR 0030).
- **Auth:** the application's status token only. Exact-origin CORS, POST, no credentials.
- **Body:** `{"statusToken":"<43-character token>"}` and nothing else.
- **What it does:** for an application submitted under immediate account activation, less than an
  hour ago, whose email has no Auth account: creates the account Core reserved (Admin API,
  confirmed, no password, no email), links it, writes the member record if the application is
  approved, and returns a one-time magic-link token hash. The browser signs in with it and sets the
  password with Supabase Auth. A retry signs in to the same account while it has never signed in.
- **Response 201:** `{"data":{"tokenHash":"<hashed token>","member":true|false}}`, `no-store`.
- **Errors:** 404 unknown token; 409 with `reason` `confirmation-required` (use Supabase sign-up),
  `account-exists` (that address already has an account, never signed in to here),
  `already-set-up` or `expired`; 422; 503, with `reason: "not-configured"` when the server has
  no service-role key (the website then uses email confirmation).
- **Side effects:** an Auth user; `membership_applications.immediate_account_id` and
  `auth_user_id`; possibly a `members` row; audit `membership.account_linked`
  (`emailVerified: false`) and `membership.activated`.

### `POST /v1/membership-applications/status`

- **Body:** `{"statusToken":"<43-character token>"}` and nothing else.
- **Response 200:**
  `{"data":{"status":"pending_review|approved|rejected","submittedAt","decidedAt","activated","accountActivation":"email_confirmation|immediate","enrollment":{"committeeId","committee":{"en","ar"},"teamId","team":{"en","ar"}|null,"status":"accepted|joined|not_on_roster|cancelled"}|null}}`. An application from before 0048 with only a decided join request shows it as before (`approved` or `declined`, with `requestId`, `createdAt`, `decidedAt`).
  The internal `verified` stage is reported as `pending_review`. A committee request whose
  application was rejected is `cancelled`.
- **Errors:** 404 unknown token, 422, 503.
- **Side effects:** none.
- **Location:** [`app/v1/membership-applications/status/route.ts`](../../app/v1/membership-applications/status/route.ts)
  → `private.get_membership_application_status`.

## Signed-in member routes

All require a member access token. They return 401 without a valid token and 403 for a
disallowed `Origin`.

### `GET /v1/me/membership`

- **Location:** [`app/v1/me/membership/route.ts`](../../app/v1/me/membership/route.ts) →
  `private.get_my_membership`.
- **Response 200:**
  - unconfirmed email: `{"data":{"emailConfirmed":false,"member":null,"application":null}}`;
  - otherwise:
    `{"data":{"emailConfirmed":true,"member":{"status":"member|graduate","since"}|null,"application":{"status","submittedAt","decidedAt","activated"}|null}}`.

  `private, no-store`.

- **Side effects despite GET** (**Source**):
  - links the latest unlinked application with the same confirmed email to this account
    (`membership.account_linked` audit);
  - if reviewers already approved that application, completes activation by inserting
    `public.members` (`membership.activated` audit).

### `GET /v1/me/profile` and `PATCH /v1/me/profile`

- **Location:** [`app/v1/me/profile/route.ts`](../../app/v1/me/profile/route.ts) →
  [`lib/members/profile.ts`](../../lib/members/profile.ts) → `private.get_own_profile`,
  `private.update_member_phone`, `private.update_own_profile`.
- **GET 200** (`data.code: "SUCCESS"`):
  - `name`, `email`, `signInEmail`, `universityId` (`null` for members admitted after 0033),
    `academicYear`, `discipline`, `interests`;
  - `category`, `categoryLabel: {en, ar}`, `institution: {id, name: {en, ar}} | null`,
    `institutionName` (a typed university), `squVerified` (ADR 0025). `category` is `null` for a
    legacy member whose category was not recorded;
  - `phone`, `hasPhoto`, `photoVersion`, `status`, `memberSince`, `updatedAt`;
  - `application` (status and dates);
  - `changeRequests` (pending, or decided in the last 30 days, at most 10);
  - `features: {photoUploads, profileEditing}`.

  Errors: 403 `MEMBER_REQUIRED` or `EMAIL_UNCONFIRMED`, 404 `NOT_FOUND`. **Side effect:** if the
  Auth email changed to any valid address no other member uses, `members.email` is updated
  (`member.email_synced` audit). Before 0033 only SQU addresses were synced.

- **PATCH** body is one of:
  - `{"phone":"+96890000000"}`: always allowed. An invalid phone gets 422 `PHONE_REQUIRED`.
  - `{"phone","category","institution","institutionName","academicYear","discipline","interests"}`
    (ADR 0025, `private.update_own_profile_v2`): all seven keys required. The category's rules
    are those of registration; values it does not collect are dropped and stored as `null`.
    `discipline` may be `null` or `""` to clear it (ADR 0037, migration 0047); any other value
    must be one of the seven ids.
  - `{"phone":null|"+…","academicYear":1-5,"discipline":"<id>","interests":["<id>",…]}`: the
    previous website's edit, kept for one release.

  Both edits are allowed only when `MEMBER_PROFILE_EDITING` is not `disabled`, otherwise 403
  `EDITING_DISABLED`.

  Name, email and student ID are never accepted. Returns the whole profile and writes
  `member.profile_updated`.

### `GET`, `PUT`, `DELETE /v1/me/profile/photo`

- **Location:** [`app/v1/me/profile/photo/route.ts`](../../app/v1/me/profile/photo/route.ts),
  [`lib/members/photos.ts`](../../lib/members/photos.ts).
- **GET:** the member's photo, `image/webp` (`image/jpeg` for photos stored before 0055),
  `private, no-store`, or 404.
- **PUT:**
  - the raw body is `image/jpeg`, `image/png` or `image/webp`, ≤ 10 MB; refused with 403
    `UPLOADS_DISABLED` when `MEMBER_PHOTO_UPLOADS=disabled`, 415 for another type;
  - the image pipeline's `profile` profile (ADR 0044) checks the real format and the size limits,
    applies the orientation and makes a 512 px square WebP (smaller sources stay their size,
    transparency becomes white) without metadata. The website sends the square the member
    positioned; any other image is cropped around its most interesting part;
  - it is uploaded to the member-photo bucket as `member-photos/<uuid>.webp`, then saved by
    `private.set_own_photo`; the previous object is deleted;
  - returns
    `201 {"data":{"code":"SUCCESS","photoVersion":"<uuid>","image":{"source":{"width","height","bytes"},"stored":{…}}}}`;
  - an unsupported, oversized or unreadable image gets 422 `VALIDATION_ERROR` (field `photo`) and
    a storage failure 503.
- **DELETE:** always allowed. Clears the photo and deletes the object.
- **Audit:** `member.photo_changed`.

### `POST /v1/me/profile/changes`

- **Body:** `{"field":"full_name|university_id","value":"…"}`, value ≤ 200 characters.
- **Validation:** `private.request_profile_change` validates the value, returns 409 `UNCHANGED`
  if it equals the current value, and 409 `ALREADY_PENDING` if a request for that field is open.
- **Response:** `201` with the whole profile. Audit `member.change_requested`.
- A membership reviewer decides the request in the dashboard (`private.decide_profile_change`).

### `GET /v1/me/verification`

SQU student verification and committee leadership are two endpoints on purpose: the profile shows
them as two cards, and either can fail without hiding the other.

- **Location:** [`app/v1/me/verification/route.ts`](../../app/v1/me/verification/route.ts) →
  [`lib/verification/member.ts`](../../lib/verification/member.ts) `ownSquVerification` →
  `private.get_own_squ_verification`.
- **Auth:** a member token. Members only: anyone else gets 403 `MEMBER_REQUIRED`.
- **Response 200** (`data.code: "SUCCESS"`), the member's SQU state only:
  - `status`: `not_verified`, `pending`, `verified`, `rejected` or `revoked`;
  - `studentNumber`, masked to the last three digits;
  - `submittedAt`, `decidedAt`, `verifiedAt`, `rejectionReason`, `revokedAt`,
    `revocationReason`;
  - `submissionsPer30Days`, `recentSubmissions`, `canSubmit`, `nextSubmissionAt`.

  Never a reviewer note, a reviewer's identity, the full student number or a document key.
  `private, no-store`.

- **Failure:** 503 `service-unavailable` with the request id; the server log line
  `member_verification_failed` carries the same id and the PostgreSQL code (`42883` with
  `schemaMismatch: true` on a database older than 0033).
- **Side effects:** none.

### `GET /v1/me/leadership`

- **Location:** [`app/v1/me/leadership/route.ts`](../../app/v1/me/leadership/route.ts) →
  `ownLeadership` → `private.get_own_leadership`.
- **Auth:** a member token. Members only: anyone else gets 403 `MEMBER_REQUIRED`.
- **Response 200** (`data.code: "SUCCESS"`):
  - `requestsOpen`: whether new requests are accepted (ADR 0026). Appointments and requests are
    listed either way;
  - `appointments`: each with `id`, `active`, `appointedAt`, `endedAt`, `endReason`,
    `committee: {id, name, nameAr, archived}` (`nameAr`, the Arabic name or `null`, since 0065,
    ADR 0054), `level` (`committee` or `team`), `team` (`null` for
    committee leadership, otherwise `{id, name: {en, ar}, description, status}`),
    `position: {id, label: {en, ar}}` and, since 0035, `grantsAccess` (the appointment is active
    and its committee's or team's configuration grants dashboard permissions, ADR 0027). Active
    ones, and those ended in the last 180 days;
  - `requests`: each with `id`, `status` (`pending`, `approved`, `rejected`, `cancelled`),
    `submittedAt`, `decidedAt`, `rejectionReason`, `cancellationReason` and the same
    `committee`, `level`, `team` and `position`;
  - `limits: {requestsPer30Days, recentRequests, maxActiveAppointments, activeAppointments}`.
    `recentRequests` leaves out requests the structure cancelled (team moved, deactivated or
    archived), which are not the member's attempts;
  - `dashboardAccess`: whether the member holds any dashboard permission (a personal level, or a
    position whose group has permissions; `private.actor_permission_grants`). It is reported,
    never granted, here.

  Never a reviewer note or a reviewer's identity. `private, no-store`.

- **Failure:** 503 `service-unavailable` with the request id; log line `member_leadership_failed`.
- **Side effects:** none.

### `GET` and `PATCH /v1/me/committees`

- **Location:** [`app/v1/me/committees/route.ts`](../../app/v1/me/committees/route.ts) →
  [`lib/members/committees.ts`](../../lib/members/committees.ts) → `private.get_own_committees`,
  `private.set_own_committee` (ADR 0038, migration 0048).
- **Auth:** the member's Supabase bearer token; a confirmed member (403 `MEMBER_REQUIRED` otherwise).
- **GET 200:** `memberships` (each roster place: `committeeId`, `committee: {en, ar}`, `teamId`,
  `team`, `archived`, `joinedAt`, `leadsCommittee`, `leadsTeam`) and `committees` (every live
  committee with `open` and its active teams with `open`, as on the registration page).
- **PATCH** `{from, committee, team}`, each an id or `null`, all three keys required: join
  (`from` null; only with no roster place yet), change the team (`committee` = `from`; `team`
  null leaves it), move (another `committee`), leave (`committee` null). No approval. Answers 200
  with the new state. 422 `VALIDATION_ERROR` (`field`: `committee` or `team`) for a malformed
  body or an inactive, foreign or unknown choice; 404 `NOT_FOUND` when `from` is not one of the
  member's places; 409 `CLOSED` (not open for registration), `ALREADY_ON_COMMITTEE`,
  `COMMITTEE_ARCHIVED` or `LEADERSHIP_HELD` (an active Chief or Assistant Chief appointment
  there: leaving or moving away from the committee, or leaving the team, waits for it to end).
- **Effects:** audited on the committee (`committee.member_added`, `_updated`, `_removed`,
  `source: self`; a move writes two rows sharing `changeId`). Leadership and dashboard access never
  change.

### `GET` and `PATCH /v1/me/email-preferences`

- **Location:** [`app/v1/me/email-preferences/route.ts`](../../app/v1/me/email-preferences/route.ts) →
  `private.get_own_email_preferences`, `private.set_own_email_preferences` (migration 0036,
  [ADR 0028](../adr/0028-email-centre.md)).
- **Auth:** a member token. Members only: anyone else gets 403 `MEMBER_REQUIRED`.
- **`GET` 200:** `{code: "SUCCESS", announcements}`; `true` when the member never chose (no
  row means subscribed).
- **`PATCH`** body `{announcements: boolean}`, no other key (otherwise 422 `VALIDATION_ERROR`,
  `field: "announcements"`). 200 with the stored value. A change is audited
  (`email.preferences_changed`).
- **Failure:** 503 `service-unavailable`; log line `member_email_preferences_failed`.
- **Side effects:** `PATCH` writes `private.email_preferences`. Every Email Centre message is an
  optional announcement, so the choice applies to all of them.

### `GET` and `POST /v1/email/unsubscribe?token=…`

- **Location:** [`app/v1/email/unsubscribe/route.ts`](../../app/v1/email/unsubscribe/route.ts) →
  `private.email_unsubscribe`.
- **Auth:** the signed token in the link (`<deliveryId>.<HMAC-SHA256>` under
  `EMAIL_UNSUBSCRIBE_SECRET`, [`lib/email/unsubscribe.ts`](../../lib/email/unsubscribe.ts)). No
  cookie, no CORS.
- **`GET`:** an HTML confirmation page (English and Arabic) with a button; it changes nothing, so
  link scanners cannot unsubscribe anyone.
- **`POST`:** unsubscribes (the page's button, and mail clients' one-click unsubscribe, RFC 8058,
  `List-Unsubscribe=One-Click`). 200 HTML. A malformed or forged token: 400 HTML. Idempotent;
  audited (`email.unsubscribed`) only when the choice changes.

### `GET` and `POST /v1/internal/email-dispatch`

- **Location:** [`app/v1/internal/email-dispatch/route.ts`](../../app/v1/internal/email-dispatch/route.ts) →
  [`dispatchEmailBatch`](../../lib/email/dispatch.ts), then
  [`dispatchChangeNotices`](../../lib/event-management/change-notices.ts).
- **Auth:** `Authorization: Bearer <secret>`, where the secret is `EMAIL_DISPATCH_SECRET` (or
  `CRON_SECRET`, which Vercel Cron sends), at least 32 characters. Without a configured secret
  every call is refused (401).
- **200:** `{enabled, claimed, accepted, retrying, failed, limited, batches, eventNotices}`: one
  batch of at most 25 notices of a new event date (ADR 0035; `eventNotices`:
  `{enabled, claimed, sent, retrying, failed}`), then Email Centre batches of at most 25 while full
  batches keep coming, the daily budget allows (ADR 0040; `limited` says why it stopped early:
  `daily_limit` or `paused`, with `until`) and 35 seconds have not passed, all completed before
  the response. `enabled: false` while sending is not configured. Either `EMAIL_DISPATCH_SECRET`
  or `CRON_SECRET` is accepted.
- **Failure:** 503; log line `email_dispatch_failed`. Scheduled once a day by Vercel Cron
  (`vercel.json`); see [Email Centre](../how-to/email-centre.md).

### `POST /v1/email/webhooks/resend`

- **Location:** [`app/v1/email/webhooks/resend/route.ts`](../../app/v1/email/webhooks/resend/route.ts)
  → [`lib/email/webhook.ts`](../../lib/email/webhook.ts) → `private.email_record_provider_event`
  (ADR 0040).
- **Auth:** Resend's Svix signature: `svix-id`, `svix-timestamp` (within five minutes) and
  `svix-signature` (`v1,<base64 HMAC-SHA256 of id.timestamp.body>` under `RESEND_WEBHOOK_SECRET`),
  checked in constant time before the body is parsed. Without the secret: 503 for every call.
- **Body:** Resend's event JSON, at most 256 KiB. `email.delivered`, `email.bounced` and
  `email.complained` are recorded once each for the message `data.email_id`; other types answer
  `{ignored: "<type>"}`.
- **200:** `{recorded, code}`. `NOT_FOUND` for messages Core did not send (Supabase Auth's SMTP
  shares the Resend account). A bounce or complaint suppresses the address for every sender.
- **Failure:** 401 bad or stale signature, 400 malformed body, 413 too large, 500 database
  failure (Resend retries); log line `email_webhook_failed`.

### `GET /v1/email/images/{id}`

- **Location:** [`app/v1/email/images/[id]/route.ts`](../../app/v1/email/images/[id]/route.ts) →
  `private.email_image_get` → [`readEmailImage`](../../lib/email/images.ts) (ADR 0041).
- **Auth:** none. Recipients' mail clients load the images of designed emails, so the route is
  public; it serves only images the Template Studio registered in `private.email_images` before
  migration 0053, by their random id. Images added since then are media library files, served by
  `GET /v1/media/{id}/web` (ADR 0043, 0045). No CORS.
- **200:** the PNG or JPEG bytes, `Cache-Control: public, max-age=31536000, immutable` (a stored
  image never changes), `X-Content-Type-Options: nosniff`, `Content-Security-Policy:
default-src 'none'`.
- **Failure:** 404 for a malformed or unknown id, or a missing object; 503 when the database or
  Storage fails; log line `email_image_failed`.

### `GET /v1/media/{id}/web`

- **Location:** [`app/v1/media/[id]/web/route.ts`](../../app/v1/media/[id]/web/route.ts) →
  `readLibraryFile` ([`lib/media/read.ts`](../../lib/media/read.ts)) → `private.media_file`, then the
  private Vercel Blob store read with Core's token (ADR 0045), or the test storage
  (`MEDIA_STORAGE=test`).
- **Auth:** none. Delivered emails link a library image's web copy here (`APP_ORIGIN` +
  `/v1/media/<asset id>/web`), so mail clients load it with no session. Only the web copy (at most
  1200 px wide) of a ready asset is public; originals and thumbnails are dashboard-only
  (`/admin/media/{id}/{file}`). No CORS.
- **200:** the PNG or JPEG bytes, `Cache-Control: public, max-age=31536000, immutable` (a file never
  changes under its asset), `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'`. The bytes must match the recorded type.
- **Failure:** 404 for a malformed or unknown id, an asset being uploaded or deleted, an email
  image from before 0053, or a missing file; 503 when storage is not configured or the database or
  Blob fails (log line `media_file_failed` with the operation, Blob's status, code and message;
  no token).

### `POST /v1/me/verification/squ`

- **Location:** [`app/v1/me/verification/squ/route.ts`](../../app/v1/me/verification/squ/route.ts)
  → `submitSquVerification` → `private.begin_squ_verification` and
  `private.submit_squ_verification`.
- **Body:** `multipart/form-data` with exactly `studentNumber` (6–10 digits) and `document`
  (one file). The file follows the application rules: 1 byte to 4 MiB; JPEG, PNG, WebP or PDF,
  identified by signature; PDFs with active content are refused.
- **Rules:**
  - members only;
  - one pending request per member;
  - no new request while verified;
  - at most `squ_submissions_per_30_days` (default 3) submissions in 30 days.

  A student number already verified for another member is accepted here and refused at approval
  (`STUDENT_NUMBER_IN_USE`), so a submission reveals nothing about other members.

- **Storage:** begin → upload to `squ-verification/<uuid>.<ext>` in the membership bucket →
  submit. A failed submit queues the object for deletion. Without Storage, the bytes are kept in
  `private.squ_verification_documents`. See [Storage](storage.md).
- **Responses:**
  - `201` with the same body as `GET /v1/me/verification`, plus `requestId`;
  - 409 `ALREADY_PENDING` or `ALREADY_VERIFIED`;
  - 422 `invalid-fields`;
  - 429 `RATE_LIMITED` with `Retry-After: 600`;
  - 403;
  - 413, 415, 503.
- **Audit:** `verification.submitted`, with `memberId` and `requestId`.

### `GET /v1/me/leadership/options`

- **Location:** [`app/v1/me/leadership/options/route.ts`](../../app/v1/me/leadership/options/route.ts)
  → `private.get_leadership_options`.
- **Response 200:**
  `{"data":{"code":"SUCCESS","requestsOpen":true,"committees":[{"id","name","nameAr","teams":[{"id","name":{"en","ar"},"description":{"en","ar"}}]}],"positions":[{"id","label":{"en","ar"}}]}}`.
  Every active, unarchived committee, with its active teams (often none: committee leadership
  needs no team), and the requestable positions (ADR 0026). `nameAr` (since 0065, ADR 0054) is the
  committee's Arabic name, `null` when it has none.

### `POST /v1/me/leadership/requests`

- **Location:** [`app/v1/me/leadership/requests/route.ts`](../../app/v1/me/leadership/requests/route.ts)
  → `private.request_leadership`.
- **Body:** `{"committeeId":"<uuid>","teamId":"<uuid>"|null,"position":"chief|assistant_chief"}`
  and nothing else. Without a team (`teamId` null or absent) it is **committee leadership**; with
  one, team leadership (ADR 0026).
- **Rules:** the database re-checks every part:
  - new requests are open (`REQUESTS_CLOSED`, 409, when Board Administration or Technical
    closed them);
  - the committee exists and, for team leadership, the team too (`NOT_FOUND`, 404);
  - the team belongs to the committee (`HIERARCHY_MISMATCH`, 422);
  - the team is active (`TEAM_INACTIVE`, 409) and the committee is not archived
    (`COMMITTEE_ARCHIVED`, 409);
  - the position is requestable;
  - one pending request per member and scope, the committee itself or one team
    (`ALREADY_PENDING`, 409);
  - no request in a scope where the member already holds a position (`ALREADY_APPOINTED`, 409);
  - at most `leadership_requests_per_30_days` (default 5) in 30 days, not counting requests the
    structure cancelled (429, `Retry-After: 600`).
- **Responses:** `201` with the same body as `GET /v1/me/leadership`, plus `requestId`. A request
  grants nothing until a leadership reviewer (Board Administration or Society Affairs) approves it,
  and an appointment never grants dashboard access. A member may hold one position at committee
  level and one in each team; two in the same scope are refused.
- **Audit:** `leadership.requested`.

### `GET /v1/me/events`

Own registrations for published, non-archived events, newest event first, at most 100:
`{"data":{"code":"SUCCESS","registrations":[{eventId,title,titleEn,titleAr,eventDate,location,status,attended,checkedInAt,method,registeredAt}]}}`.
`titleEn` and `titleAr` (ADR 0050) are `null` where the event has no title in that language.

**Side effect:** guest registrations made with the member's confirmed email are linked to the
member first (`registration.member_linked`). Source:
[`app/v1/me/events/route.ts`](../../app/v1/me/events/route.ts) → `private.list_own_registrations`.

### `POST /v1/me/events/{eventId}/registrations`

- **Body:** `{"intent":"register|join_waitlist"}` and nothing else. There is no identity field.
- **Rules:**
  - the caller must be a confirmed, active member (`MEMBER_REQUIRED`, `EMAIL_UNCONFIRMED`);
  - the same seat rules as guest registration apply, using the member's name, email and phone;
  - `PHONE_REQUIRED` when the event needs a phone and the profile has none;
  - `FORM_REQUIRED` (409, reason `form-required`) when the event's form asks more (ADR 0046).
- **Rate limit:** 10 attempts per member per 10 minutes. No client IP is used.
- **Responses:** `201 {"data":{"status":"confirmed|waitlisted"}}`, or domain codes as listed
  above.
- **Side effects:** a registration with `member_id`, an attempt row, and audit rows
  (`registration.created` or `registration.waitlisted`, then `registration.member_linked`); an
  automatic confirmation or waitlist email when the event has it turned on, sent after the
  response (ADR 0042).

### `GET` and `POST /v1/me/events/{eventId}/attendance`

- **GET 200:**
  `{"data":{"code":"SUCCESS","profile":{name,email,phone},"registration":{status,attended,checkedInAt,walkIn}|null,"checkinOpen":bool,"checkinState":"closed|scheduled|live|paused","mode":"registration_required|open","opensAt":timestamp|null,"closesAt":timestamp|null}}`.
  `checkinOpen` is true only while live. It links a guest registration with the same confirmed
  email, as above. `checkinState`, `mode`, `opensAt` and `walkIn` were added by migration 0041
  (ADR 0032).
- **POST:**
  - body `{"challenge":"<64 lowercase hex>"}`;
  - succeeds while check-in is live, for a confirmed registration or, in open mode, for any
    member (recorded as a walk-in when they had no seat);
  - accepts the code of the current minute or the two before it, so each code lives about three
    minutes;
  - returns `{"data":{"code":"SUCCESS","checkedInAt","alreadyAttended","walkIn"}}`;
  - repeating it returns the original time without a second audit row;
  - errors `NOT_REGISTERED`, `WAITLISTED` (registration-required events), `PENDING_REVIEW` (the
    response awaits review, ADR 0047), `CHECKIN_CLOSED`,
    `CHECKIN_PAUSED`, `CHECKIN_NOT_STARTED`, `CHALLENGE_EXPIRED`, `INVALID_CHALLENGE` (409).
- **Location:** [`app/v1/me/events/[eventId]/attendance/route.ts`](../../app/v1/me/events/[eventId]/attendance/route.ts)
  → `private.get_member_event`, `private.confirm_member_attendance`.

### `GET /v1/me/attendance-pass`

- **Auth:** member token (confirmed email and a member record).
- **200:** `{"data":{"code":"SUCCESS","name","token":"ESSQU-P1.<member id>.<32 hex>","qr":"data:image/png;base64,…","refreshAt":timestamp,"validMinutes":3}}`.
  The token changes every minute and is accepted for three; fetch a new one at `refreshAt`. The
  QR encodes exactly the token. Nothing is stored or audited; `Cache-Control: no-store`.
- **Errors:** `EMAIL_UNCONFIRMED` and `MEMBER_REQUIRED` (403), 401 without a valid token.
- **Location:** [`app/v1/me/attendance-pass/route.ts`](../../app/v1/me/attendance-pass/route.ts)
  → `private.issue_member_pass`. Organizers scan it with `private.scan_member_pass` from the
  dashboard (ADR 0032).

## Certificates

Certificates are issued from the dashboard (ADR 0033). PDFs are rendered from the certificate's
frozen record on every request; nothing is stored. JSON responses here are `Cache-Control:
no-store`; PDFs are `private, no-store` with `content-disposition: attachment;
filename="certificate-<number>.pdf"`.

### `GET /v1/me/certificates`

- **Auth:** member token (confirmed email and a member record).
- **200:** `{"data":{"code":"SUCCESS","certificates":[{id,number,status,title,certificateType,category,role,activityName,activityDate,committee,eventId,kind,issuedAt,createdAt,revokedAt,replacedBy}]}}`,
  newest first. `status` is `processing`, `issued` or `revoked`; `replacedBy` is the
  replacement's number; `kind` is `event`, `project`, `individual`, `bulk` or `automatic`.
- **Side effects (a GET that writes):** certificates issued to the member's confirmed sign-in email
  without a member link are linked to the member (audited `certificate.member_linked`), and up to
  10 certificates still `processing` are rendered first (8-second budget), so a certificate issued
  at check-in appears at once.
- **Errors:** `EMAIL_UNCONFIRMED`, `MEMBER_REQUIRED` (403); 401 without a valid token; 503.
- **Location:** [`app/v1/me/certificates/route.ts`](../../app/v1/me/certificates/route.ts) →
  `private.cert_member_list`.

### `GET /v1/me/certificates/{certificateId}/pdf`

- **Auth:** member token. Only the member's own certificate in status `issued`; anything else,
  revoked certificates included, is 404.
- **200:** `application/pdf`. **503** when rendering fails (log `member_certificate_pdf_failed`).
- **Location:** [`app/v1/me/certificates/[certificateId]/pdf/route.ts`](../../app/v1/me/certificates/[certificateId]/pdf/route.ts)
  → `private.cert_member_render`.

### `GET /v1/certificates/verify/{number}`

- **Auth:** none. The number is matched case-insensitively against the full format
  `PREFIX-YY-SEQ-XXXXX`; anything longer than 40 characters is 404.
- **200:** `{"data":{"code":"SUCCESS","number","status":"valid|revoked|replaced","recipientName","title","certificateType","activityName","activityDate","issuer","issuedAt","revokedAt","replacedBy"}}`.
  Only what the certificate itself shows; never an email or a member id. A certificate that never
  finished (processing, failed) is 404.
- **Limits:** 60 look-ups per client address (`x-vercel-forwarded-for`, ADR 0021) per ten minutes,
  then **429** with `Retry-After: 600`. Without a resolvable address outside development, 503.
- **Location:** [`app/v1/certificates/verify/[number]/route.ts`](../../app/v1/certificates/verify/[number]/route.ts)
  → `private.cert_verify`.

### `POST /v1/certificates/download`

- **Auth:** the 64-hex token from the emailed link, in the JSON body `{"token":"…"}`. The website
  reads it from the link's fragment, so it never reaches a server log; Core looks up its SHA-256.
- **Body:** with `"check":true` the response is
  `{"data":{"code":"SUCCESS","number","title","recipientName","expiresAt"}}` and nothing is
  rendered; without it the response is the PDF.
- **Errors:** a malformed or unknown token is 404; an expired link or a revoked certificate is 409
  with `errors[0].code` `EXPIRED` or `REVOKED`; 503.
- **Location:** [`app/v1/certificates/download/route.ts`](../../app/v1/certificates/download/route.ts)
  → `private.cert_link_resolve`.

### `GET` and `POST /v1/internal/certificates-dispatch`

- **Auth:** `Authorization: Bearer <secret>` with the Email Centre's secret
  (`EMAIL_DISPATCH_SECRET`, or `CRON_SECRET`), at least 32 characters; otherwise 401.
- **200:** `{processed,emailed}`: up to 25 pending certificates rendered (30-second budget) and up
  to 25 queued certificate emails handed to the transport.
- **Optional.** Certificates are also finished right after issuing and after attendance, on the
  dashboard's certificate pages and in the member's list; this endpoint is a safety net for a
  scheduler. Not scheduled anywhere yet.
- **Location:** [`app/v1/internal/certificates-dispatch/route.ts`](../../app/v1/internal/certificates-dispatch/route.ts)
  → [`lib/certificates/process.ts`](../../lib/certificates/process.ts).

## Leadership

The Society's current leaders, from the appointments the dashboard manages (ADR 0034).

### `GET /v1/leadership`

- **Auth:** none.
- **200:** `{"data":{"code":"SUCCESS","positions":[{id,label:{en,ar}}],"committees":[{id,slug,name,nameAr,board,leaders:[{memberId,name,position,photo}],teams:[{id,name:{en,ar},leaders:[…]}]}]}}`.
  `name` is the committee's English name and `nameAr` (since 0065, ADR 0054) its Arabic name or
  `null`; team names are `{en, ar}`. All are read from the database on every request: a client
  keeps no list of its own. Live committees only (a slug, not archived), the Board Administration committee
  (`board: true`, slug `board-administration`) first, then by name; active teams only; current
  appointments only, by position rank. `photo` is the version of the leader's photo (a UUID) or
  null. Never an email, a note or who appointed them.
- **Caching:** `public, max-age=0, s-maxage=30, stale-while-revalidate=30`: changes show within
  about a minute.
- **Failure:** 503, log `public_leadership_failed`.
- **Location:** [`app/v1/leadership/route.ts`](../../app/v1/leadership/route.ts) →
  `private.public_leadership`.

### `GET /v1/leadership/{memberId}/photo`

- **Auth:** none. Only while the member holds an appointment shown on the tree; anyone else, a
  leader without a photo, a stale `?v=` or a malformed id is 404.
- **200:** `image/webp` (`image/jpeg` for older photos), `content-security-policy: default-src 'none'`. With `?v=<version>`
  (from the tree) `public, max-age=300, s-maxage=300`; without it `public, max-age=0,
must-revalidate`. Storage failure 503 (log `leader_photo_failed`).
- **Location:** [`app/v1/leadership/[memberId]/photo/route.ts`](../../app/v1/leadership/[memberId]/photo/route.ts)
  → `private.public_leader_photo_key`, then the member-photo bucket.

## Public statistics

The figures the website shows on its home and About pages, managed in Statistics Management
([ADR 0039](../adr/0039-public-statistics.md), migration 0049).

### `GET /v1/statistics`

- **Auth:** none.
- **200:** `{"data":{"publishedAt","pages":{"home":{enabled,items:[{key,label:{en,ar},value}]},"about":{…}},"chart":{foundationYear,years:[{year,events,projects}]}|null}}`.
  Computed from the **published** configuration and live records. `key` is `members`,
  `visitors`, `projects`, `events` or `leaders`; items are in the configured order, and hidden
  statistics, hidden items and disabled sections are left out (`enabled` is false when nothing
  shows). A `label` part is null when the website's own wording applies. In the chart, a year
  hidden in the dashboard is left out; `events`/`projects` is a number, `"unknown"` (never
  zero) or null when that figure is hidden for the year. `chart` is null when the chart is off.
- **Caching:** `public, max-age=0, s-maxage=30, stale-while-revalidate=30`.
- **Failure:** 503, log `public_statistics_failed`.
- **Location:** [`app/v1/statistics/route.ts`](../../app/v1/statistics/route.ts) →
  [`lib/statistics/server.ts`](../../lib/statistics/server.ts) → `private.public_statistics`.

### `POST /v1/visits`

- **Auth:** none; the `Origin` must be an allowed website origin (403 otherwise). No body.
- **204** always (counted or not). Crawlers, link previews and monitors (by user agent) and a
  request without a trustworthy client address are not counted. `private.record_site_visit`
  counts the visitor once a day by a hash of the address and user agent with that day's salt;
  hashes and salts are deleted after two days, and only the day's count is kept.
- **Location:** [`app/v1/visits/route.ts`](../../app/v1/visits/route.ts).

## Registration forms

[ADR 0046](../adr/0046-registration-forms.md). Handlers in [`lib/forms/api.ts`](../../lib/forms/api.ts);
every rule (state, capacity, duplicates, answers, teams, files) is decided by the database
routines in `0057_registration_forms.sql`. Refusals use the shared vocabulary:
`FORM_NOT_FOUND`/`NOT_FOUND` 404; `MEMBER_REQUIRED`/`EMAIL_UNCONFIRMED` 403 with
`errors:[{field:"member",code}]`; `VALIDATION_ERROR` 422 with `errors:[{field,code}]` (a question
id, `name`, `email`, `phone`, `participation`, `team.name`, `team.members` or
`team.members.<n>`; codes `required`, `invalid`, `too_long`, `out_of_range`, `not_whole`,
`unknown_option`, `too_few`, `too_many`, `unknown`, `file`, `team_size`, `duplicate`,
`not_member`, `already_registered`, `not_allowed`); `PHONE_REQUIRED` 422 (field `phone`); `FULL`
409 `event-full` (a waitlist is offered) or `waitlist-unavailable`; the other conflicts 409 with
their reason; `RATE_LIMITED` 429 with `Retry-After: 600`; anything else 503.

### `GET /v1/forms/{id}`

- **Auth:** API key (`events:read`), like the event reads. A disallowed `Origin` gets 403.
- **Response:** `{ data: PublicForm }`: `id`, `title` and `description` (`{en, ar}`), `context`
  (`{kind:"event", eventId, title, date, location}`, `{kind:"project", projectId, title}` with
  `projectId: null` and an empty title while the project is unpublished, or `{kind:"standalone"}`),
  `status` (`published` or `closed`), `acceptance`, `participation`, `teamMin`, `teamMax`,
  `teamMembers`, `audience`, `allowEdit`, `allowWithdraw`, `confirmation`, `state` (`open`,
  `reason`, `full`, `waitlistAvailable`, `opensAt`, `closesAt`, `phoneMode`), `version`, the
  published `structure` and, since 0064, `teammateQuestions`: the ids of the questions a team
  leader collects from teammates (ADR 0053; empty when only individuals register). The structure
  leaves out the dashboard's own `teammate` setting. `state.reason` is `method` while the form's
  event registers elsewhere or not at all. Drafts, archived forms and forms of events that aren't
  public are 404.
- **Cache:** `public, s-maxage=15, stale-while-revalidate=60`.

### `GET /v1/projects/{id}/forms`

- **Auth:** API key. **Response:** `{ data: [{ id, title, status, open, closesAt }] }`, the
  published and closed forms of a published project, newest first
  (`private.project_public_forms`); 404 for an unknown or unpublished project.

### `POST /v1/forms/{id}/registrations`

- **Auth:** none; a disallowed `Origin` gets 403. Rate limit and client IP as for event guests.
- **Body** (`application/json`, ≤ 64 KiB):
  `{ name, email, phone?, intent?, participation?, answers?, team? }` where `answers` maps
  question ids to values (text, number, `YYYY-MM-DD`, option id, option ids, boolean, or an
  upload id) and `team` is `{ name, members: [{ name, email }] }` (the registrant is the first
  member). Any other key is 422.
- **Rules:** answers to hidden questions are dropped and empty answers are unanswered; every
  visible required question needs one. `manual` forms create `pending` registrations (no seat);
  `automatic` ones `confirmed` while seats remain, then the waitlist when it is on. A form closes
  at its closing time (an event's at the event's start at the latest).
- **Responses:** `201 {"data":{"status":"confirmed|waitlisted|pending","registrationId"}}`, or the
  refusals above.

### `POST /v1/forms/{id}/uploads`

- **Auth:** none, or a member token (then the member's limit applies and members-only forms
  accept it). **Body:** `multipart/form-data` with `questionId` and one `file`.
- **Rules:** PDF, JPEG or PNG checked by content (a PDF with scripts, launch actions or embedded
  files is refused), at most 4 MB, of a type the question accepts; 20 uploads per address or member
  per 10 minutes. The file is stored under `form-uploads/<uuid>.<ext>` in the private event bucket
  before the routine marks it ready ([Storage](storage.md)).
- **Responses:** `201 {"data":{"uploadId","fileName","mediaType","byteSize"}}`; 422 with
  `errors:[{field:"file",code:"too_large|unsupported_type|required"}]`; 413; 409 when the form is
  closed; 503 `not-configured` without the event bucket.

### `POST /v1/me/forms/{id}/registrations`

As the guest route, with the member's token and without `name`, `email` or `phone`: the identity
comes from the profile (a form that requires a phone uses the profile's; save it with
`PATCH /v1/me/profile` first). Members-only forms accept only this route.

### `GET`, `PATCH` and `DELETE /v1/me/forms/{id}/registration`

- **GET:** `{ data: { registration, structure, canEdit, canWithdraw } }`: the member's newest
  registration for the form (an active one first) with its answers, team and files, and the
  version it answered. 404 when there is none.
- **PATCH:** `{ participation?, answers?, team? }`, checked against the current published version;
  only while the form allows editing and is open (`edit-not-allowed`, `registration-closed`).
  `{ data: { status: "updated" } }`.
- **DELETE:** withdraws an active registration while the form allows it and the event hasn't
  started (`withdraw-not-allowed`). `{ data: { status: "withdrawn" } }`.

### `GET /v1/me/forms`

The member's registrations in forms without an event (ADR 0047), the 100 most recent by activity:
`{"data":{"code":"SUCCESS","registrations":[{formId,title,context,activity:{startsAt,endsAt,location},status,registeredAt,attended,checkedInAt,completedAt,attendance}]}}`.
`status` is `pending`, `confirmed`, `waitlisted` or `rejected`; `attendance` is true while the form
takes it. Links guest registrations made with the member's confirmed email first. Archived forms are
left out. Event registrations stay in `GET /v1/me/events`.
[`app/v1/me/forms/route.ts`](../../app/v1/me/forms/route.ts) → `private.form_own_registrations`.

### `GET` and `POST /v1/me/forms/{id}/attendance`

The event attendance contract above for a registration form (ADR 0047), with `formId`, `eventId`,
`title` and `activity` added to the GET and `pending` a possible registration status. 404 while the
form takes no attendance.
[`app/v1/me/forms/[id]/attendance/route.ts`](../../app/v1/me/forms/[id]/attendance/route.ts) →
`private.form_member_attendance`, `private.form_confirm_attendance`.

## Projects

Contract details: [`docs/api/PROJECTS.md`](../api/PROJECTS.md) and the strict content schema in
[`lib/projects/content.ts`](../../lib/projects/content.ts).

### `GET /v1/projects` and `GET /v1/projects/{id}`

- **Auth:** none. No `Origin` check.
- **Query:** `offset`, an integer 0–1,000,000 (list only). The detail route accepts only
  `offset=0`.
- **Response:**
  `{"data":{"code":"SUCCESS","projects":[{"id","revision","content"}],"total":n,"hasMore":bool}}`.
  The list returns 30 card projections. The detail returns the full published snapshot, or 404.
- **Cache:** `no-store`.
- **Location:** [`lib/projects/api.ts`](../../lib/projects/api.ts) `publicRead` →
  `private.public_projects`.

### `GET /v1/projects/{id}/media/{media}`

- Without a token, it serves only images in the published snapshot.
- With a member token, it also serves the author's and authorized reviewers' unpublished images
  (`private.project_media_key`).
- Returns `image/webp` (`image/jpeg` or `image/png` for images stored before 0055),
  `private, no-store`, `content-disposition: inline`. `?size=card` or `?size=thumb` returns a
  600 px or 300 px copy of an optimized image. 401 for a bad token, 404 otherwise.

### `/v1/me/projects` routes

| Method and path                             | Body                                                                                       | Success                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `GET /v1/me/projects?offset=0…10000`        | none                                                                                       | `{code, projects, total}`, 30 per page, latest history entry each         |
| `POST /v1/me/projects`                      | `{"operation":"create","content":{…}}`                                                     | `201 {code, id, revision}`                                                |
| `GET /v1/me/projects/{id}`                  | none                                                                                       | Own record with media and the latest 100 history entries (`historyTotal`) |
| `PATCH /v1/me/projects/{id}`                | `{"operation":"save","revision":n,"content":{…}}` or `{"operation":"submit","revision":n}` | `{code, id, revision}`                                                    |
| `POST /v1/me/projects/{id}/media`           | raw `image/jpeg`, `image/png` or `image/webp`, ≤ 10 MB                                     | `201 {code, id, image}` (media ID; `image` as for the profile photo)      |
| `DELETE /v1/me/projects/{id}/media/{media}` | none                                                                                       | `{code}`                                                                  |

- **Bodies:** JSON ≤ 64 KiB, with only `operation`, `content` and `revision`.
- **Rules** (`private.project_write`, `private.project_media_change`):
  - only an email-confirmed member with status `member` may write;
  - at most 20 open projects per member (`PROJECT_LIMIT`);
  - a stale revision gets `STALE_REVISION`;
  - submitted, under-review, and approved-but-unpublished revisions cannot be edited
    (`INVALID_TRANSITION`);
  - at most 12 stored images per project and 6 selected (`MEDIA_LIMIT`);
  - an image used by the working or published snapshot cannot be deleted (`MEDIA_IN_USE`).
- **Storage:** images go through the pipeline's `project` profile (ADR 0044): at most 1920 px on
  the longest side, WebP within 1 MB, transparency kept, no metadata, with 600 px and 300 px
  copies. They are stored in the project bucket as `project-images/<uuid>.webp` (with
  `.card.webp` and `.thumb.webp`). An unsupported, oversized or unreadable image gets
  `VALIDATION_ERROR`; a storage failure `UNAVAILABLE`. The objects are removed again if the
  database write fails.
- **Audit:** project history rows in `private.project_history`.

## Auth callback

### `GET /auth/callback`

- **Location:** [`app/auth/callback/route.ts`](../../app/auth/callback/route.ts),
  [`lib/auth/callback.ts`](../../lib/auth/callback.ts).
- **Purpose:** the landing point of Supabase Auth email links for the **dashboard**: recovery,
  invitation and email change.
- **Query:**
  - `code` (PKCE; needs the recovery-intent cookie set by `/admin/recovery` in the same browser);
  - or `token_hash` and `type` (`recovery`, `invite`, `signup`, `email_change`, `magiclink`,
    `email`);
  - an optional `next`, restricted to safe dashboard paths.
- **Behaviour:** verifies with `verifyOtp` or `exchangeCodeForSession`, writes the session cookies
  on the redirect, deletes the recovery-intent cookie and redirects. Recovery goes to
  `/auth/reset`. Failures go to `…?link=expired` or `…?link=invalid`. Without parameters it
  redirects to the destination, and a URL fragment is handled by `AuthHashRelay` in the root
  layout.

## Dashboard route handlers

All require a dashboard session cookie. They resolve the caller with `getManagerContext()` and
let the database routine decide scope.

| Method and path                                                              | Purpose and rules                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/events/{id}/image`                                               | Cover of an event in the caller's scope (`private.get_admin_event`), any status, with `?size=card` or `?size=thumb` as on the public route. 404 when out of scope. `private, no-store`.                                                                                                                                                                                                                  |
| `POST /admin/events/{id}/registrations/export?status=confirmed\|waitlisted`  | Requires `isSameOriginPost` (an `Origin` equal to `APP_ORIGIN`, or a loopback origin in development), or 403. Exactly one status. Refuses more than 10,000 rows or 10 MiB, and refuses an export whose row count disagrees with `private.count_admin_registrations`. Audits the export snapshot (`private.export_admin_registrations`). CSV attachment `registrations-<id>-<date>.csv`, formula-escaped. |
| `POST /admin/events/{id}/attendance/export`                                  | Same-origin guard. Form body (≤ 4 KiB) with exactly one `filter`, one `search` and at most one `format` (`csv`, the default, or `xlsx`). At most 10,000 rows (`private.list_event_attendance`, audited with the format). CSV `attendance-<id>.csv` with Method and Admission columns, or Excel `attendance-<id>.xlsx` of text cells in Oman time; no phone numbers.                                      |
| `GET /admin/membership/{id}/document`                                        | Membership reviewers only (`private.can_review_membership`), otherwise 403. Never the reviewer's own application. The view is audited (`private.get_membership_document`). Returns the original bytes with `private, no-store`, a restrictive CSP and `content-disposition: inline`. 404 after the decision deleted the card.                                                                            |
| `GET /admin/projects/{id}/media/{media}`                                     | A project image the caller may see (`private.project_media_key`), `private, no-store`; `?size=card` or `?size=thumb` for a copy.                                                                                                                                                                                                                                                                         |
| `POST /admin/certificates/templates/preview`                                 | Same-origin guard; any of `certificates.design`, `certificates.global` or `certificates.view`. JSON body `{design}` of at most 450,000 characters, validated by `parseDesign` (400 otherwise). The PDF with sample values; nothing is saved. `private, no-store`.                                                                                                                                        |
| `GET /admin/certificates/templates/{id}/thumbnail`                           | A template's draft as a 480-pixel-wide PNG with sample values, when `private.cert_template_get` allows the caller. `private, max-age=300`.                                                                                                                                                                                                                                                               |
| `GET /admin/media/{id}/{original\|web\|thumb}`                               | A media library file (ADR 0045) for a signed-in person who sees library images: a `media.*` permission, `email.templates` or `email.manage`, or `certificates.view`, `.design`, `.global`, `.issue` or `.issue_linked` (`private.media_file` checks); anyone else 404. Read from the private Blob store with Core's token. `private, max-age=86400, immutable`.                                          |
| `GET /admin/certificates/backgrounds?key=certificate-backgrounds/<uuid>.png` | A template background from the event bucket, for holders of a certificate view, design or issue permission; any other key is 404. `private, max-age=3600, immutable`.                                                                                                                                                                                                                                    |
| `GET /admin/certificates/issued/{id}/pdf`                                    | An issued certificate the caller may see (`private.cert_get`): the PDF or, with `?format=png`, the image the dashboard shows (Core's CSP forbids framing). A revoked certificate that was issued stays viewable.                                                                                                                                                                                         |

## OpenAPI inconsistencies

Found by comparing [`docs/api/openapi.v1.yaml`](../api/openapi.v1.yaml) with the handlers:

1. **Missing paths:** all seven project paths (`/projects`, `/projects/{id}`,
   `/projects/{id}/media/{media}`, `/me/projects`, `/me/projects/{id}`, `/me/projects/{id}/media`,
   `/me/projects/{id}/media/{media}`). They are documented only in `docs/api/PROJECTS.md`.
2. **Servers:** OpenAPI lists `https://api.essqu.com/v1` as "Planned custom domain, deferred", but
   it serves production (**Deployed**, 2026-10-24).
3. **Profile fields:** [`docs/api/EVENT_ATTENDANCE.md`](../api/EVENT_ATTENDANCE.md) still
   describes `GET /v1/me/profile` as `{code,name,email,phone}`. The handler returns the full ADR
   0023 profile and `features`.
4. **Email and media paths:** `/email/unsubscribe`, `/email/webhooks/resend`, `/email/images/{id}`,
   `/media/{id}/web` and `/internal/*` are not in the OpenAPI file: they serve mail clients,
   Resend and the scheduler, not the website.
5. **GET side effects:** `GET /me/membership`, `GET /me/profile`, `GET /me/events` and
   `GET /me/events/{id}/attendance` can write (linking, activation, email sync). Read the
   OpenAPI's GET semantics with this in mind.
