# 0048 — Permanent certificate deletion, and deleting events whose certificates are gone

Status: accepted (owner request, 2026-12-11). Amends [ADR 0033](0033-certificate-management.md)
("an event or project with certificates cannot be deleted") for events, and
[ADR 0024](0024-administration-and-permanent-deletion.md)'s certificate blocker for events.
Related: migration `0059_certificate_deletion`.

## Context

Certificates could be revoked, which keeps the record and shows "revoked" on public verification,
but never removed. A certificate issued by mistake, a test batch or a cancelled activity stayed
forever, and an event with any certificate or certificate batch could never be deleted
(`CERTIFICATES_EXIST`).

## Decision

**Permanent deletion is a separate action from revocation**, under a new permission
`certificates.delete` (area certificates, scopable). Migration 0059 gives it only to the
administrator levels that already hold `events.delete`, with the same scope (Board Administration
and Technical, Society-wide); committees, teams and Committee Managers receive it only when an
administrator grants it in the permissions page.

Deleting a certificate removes, in one transaction:

- the record, so it leaves the member's profile and the Certificates Center, and public
  verification and the download routes answer "not found";
- its download links;
- in a reissue chain, only the link to it (the other certificate keeps its own record and status).

It keeps the audit history: earlier `certificate.*` rows stay, and a `certificate.deleted` row
records the number, status, source, role, batch, event, form or project and whether it was part of
a bulk deletion. Templates, their versions and backgrounds, media library assets, batches and
member accounts are never touched. Certificate PDFs are rendered on demand, so no stored file
exists to remove.

**Selection.** The issued list offers a row's menu, chosen rows, and "all matching the filters".
The routine `cert_delete` takes either ids (at most 1,000) or the list's filters with the number
the organizer confirmed; when the filters now select a different number it refuses
(`COUNT_CHANGED`), so nothing is deleted that the organizer did not count. Each certificate is
checked on its own: one outside the actor's sight is reported as not found, one they see but may
not delete (another committee's or the Society's) as forbidden, and every other one is deleted.
The answer lists both, and the dashboard says how many were deleted and kept.

**Events.** An event can be deleted permanently once none of its certificates remains: its
certificate batches (issuing records without personal data) are deleted with it, under the event
and batch locks, after the certificates are counted again. Every other rule stays (archived or an
empty draft, `events.delete`, the typed title, the cover's deletion queue, the audit). While
certificates remain, the deletion dialog says how many and links to the issued list filtered to
the event (`/admin/certificates/issued?event=<id>`).

Projects keep [ADR 0033](0033-certificate-management.md)'s rule: any certificate or batch blocks a
project's deletion.

## Consequences

- An administrator can remove a certificate that should never have existed; revocation remains
  the way to withdraw one while keeping the record and its public status.
- Confirmation is typed: the certificate's number for one, the number of certificates for several.
- The issued list's source filter accepts registration forms' batches (`form`), which 0058 created
  and the list refused.
- Applied to staging on 2026-12-11; not applied to production.
