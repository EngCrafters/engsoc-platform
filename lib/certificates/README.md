# Certificates

Certificate management ([ADR 0033](../../docs/adr/0033-certificate-management.md), migration
`0042_certificates`): templates designed in the dashboard's studio, one issuing engine for
events, projects, individuals and lists, PDFs rendered on demand, delivery to profiles and by
email, and public verification. The database owns every rule; this folder renders, validates
input and calls the `private.cert_*` routines.

| File         | What it does                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `design.ts`  | Shared by the browser and the server: the design format (`parseDesign`, including library images as `media` elements and backgrounds), page sizes, fonts, logos, dynamic fields (`usedFields`, `missingFields`, `fillTokens`, `fieldValues`), geometry helpers and the starter designs. No server code. |
| `render.ts`  | Server only. Draws a design as a PDF (pdf-lib with fontkit shaping; text as vector glyph outlines) or as SVG/PNG for previews and thumbnails (sharp). Fonts and logos come from `public/certificates/`; library images (`media` elements and backgrounds) are read by `lib/media/read.ts` and embedded. |
| `process.ts` | The engine's second half: renders `processing` certificates (`processCertificates`), sends queued certificate emails with download links (`dispatchCertificateEmails`), and `scheduleCertificateWork` for work after a response. `certificatePdf` renders one record.                                   |
| `server.ts`  | Typed wrappers for each `private.cert_*` routine.                                                                                                                                                                                                                                                       |
| `storage.ts` | Template backgrounds uploaded before the media library: read from `certificate-backgrounds/` in the event bucket (`readBackground`). New backgrounds and images come from the shared media library (`lib/media/`, ADR 0043).                                                                            |
| `import.ts`  | Recipient lists: CSV and .xlsx parsing without a dependency, validation and duplicate detection.                                                                                                                                                                                                        |
| `palette.ts` | The studio's sidebar items (shapes, frames, text presets, logos, decorations, fields).                                                                                                                                                                                                                  |
| `labels.ts`  | Dashboard wording for statuses, kinds, delivery and the history.                                                                                                                                                                                                                                        |

## How it connects

- **Dashboard:** `app/admin/(protected)/certificates/` (overview, Template Studio, issue, issued,
  settings, history) and its server actions in `actions.ts`.
- **Attendance:** a trigger on `public.registrations` issues automatic attendance certificates in
  the database; the attendance route and dashboard actions call `scheduleCertificateWork` so the
  PDF is finished after the response. Attendance never waits for or depends on it.
- **Members and the public:** `app/v1/me/certificates/**`, `app/v1/certificates/verify/[number]`,
  `app/v1/certificates/download` and the optional `app/v1/internal/certificates-dispatch`. The
  website (ESWebsite) shows them at `/certificates` and on the profile.
- **Email:** the Email Centre transport (`lib/email/transport.ts`); off until a provider is set up.

## Tests

`tests/certificates/` (rendering, design validation, imports, the email), `tests/api-certificates.test.ts`
(route boundaries), `tests/db/certificates.test.ts` (every routine against a real database) and
`tests/profile-flow/certificates.spec.ts` (both apps in a browser).

Permanent deletion (ADR 0048, migration 0059): `server.ts` `remove()` calls `private.cert_delete`
with ids or the issued list's filters; the dashboard's `deleteCertificatesAction` checks
`certificates.delete` first. No file is stored per certificate, so there is nothing to remove from
storage.
