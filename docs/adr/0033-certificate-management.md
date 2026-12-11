# 0033 — Certificate management

Status: accepted (owner request, Development Cycle 3, 2026-11-24). Builds on ADRs 0027
(configurable permissions), 0028 (the Email Centre transport) and 0032 (smart QR attendance).
Related: migration `0042_certificates`, `lib/certificates/`, `app/admin/(protected)/certificates/`.

## Context

The platform had no certificates: the original schema's `public.certificates` table (one row per
registration with a file URL) was never written, and the website's Certificates page was a
"coming soon" mock-up. The owner asked for a society-wide module: a design studio, four ways to
issue (events, projects, individuals, lists), one engine for numbering, PDFs, delivery and audit,
automatic certificates after QR attendance, a member library, public verification, and granular
permissions through the existing system. Constraints: no paid infrastructure, the Asset Library and
Vercel Blob stay inactive, and existing membership, project, event and attendance behaviour is
preserved.

## Decision

**An independent module.** Templates and certificates belong to a committee (or team), or to the
Society; an event or a project is an optional link, never the owner. Everything lives in `private`
tables with forced row-level security and no grants; Core reaches them only through `SECURITY
DEFINER` routines (`private.cert_*`), like the rest of the dashboard. `public.certificates` is left
as it is (nothing writes it; a row in it still blocks deleting its event).

**Templates.** A design is a JSON document (`version: 1`): an A4 page (landscape 842×595 or portrait
595×842 points), a background (colour, optional two-colour gradient, optional image with cover,
contain or stretch) and up to 400 elements: rectangle, ellipse, polygon (normalized points), line,
text, logo image and the verification QR. The database (`cert_design_valid`) and Core
(`parseDesign`) both validate it. A template has a working draft with a revision number (a save
from a stale revision is refused) and immutable published versions; publishing copies the draft
into a new version, archiving hides it from issuing, and a version can be loaded back into the
draft. A certificate points at the version it was issued with and a frozen copy of every field, so
editing or republishing a template never changes an issued certificate.

**The studio** is React Konva in the browser: drag and drop or click to add, move, resize, rotate,
snapping guides, layers with lock and hide, duplicate and delete, undo and redo (100 steps), zoom,
keyboard shortcuts, sample values or field names, and a PDF preview from the server. Text supports
right-to-left direction; Arabic text falls back to Noto Naskh Arabic. The sidebar offers shapes,
frames and borders, text presets (English and Arabic, signature block, date, number), the
Society's logos (prepared from `src/logos` into `public/certificates/logos/`), decorations and the
dynamic fields. Fonts are bundled OFL files in `public/certificates/fonts/` (Inter, Playfair Display,
Great Vibes, Cairo, Noto Naskh Arabic, Amiri), so the editor measures text exactly as the PDF does.

**Dynamic fields** are written `{{key}}` in any text: recipient name, certificate title and type
(English and Arabic), event or project name and date (English and Arabic), committee, issue date
(English and Arabic), certificate number, signatory name and title, custom text and the recipient's
role. Unknown keys are flagged in the studio. Before issuing, the dashboard and the server both
list fields the template prints that would be empty; the organizer fills them in or confirms.

**Backgrounds.** An existing design (Canva, PowerPoint) can be used as a PNG or JPEG background. It
is re-encoded with sharp (at most 3508 px, the long side of A4 at 300 dpi) and stored in the
existing private event bucket under `certificate-backgrounds/<uuid>.(png|jpg)`; the browser
downscales larger files first because a server action accepts at most 4 MB. PDF backgrounds are not
accepted: the studio asks for an image export. There is no shared asset library.

**One renderer.** `lib/certificates/render.ts` draws the design with pdf-lib and fontkit. Text is
shaped with OpenType (Arabic joining, ligatures, mark positioning) and drawn as vector glyph
outlines, so Arabic is exact in every viewer; the PDF's text is not selectable. The same code
produces an SVG for previews and thumbnails (PNG through sharp). PDFs are **not stored**: each
download renders the frozen record again, so there is no storage cost and a certificate is
identical every time.

**Numbers** are `PREFIX-YY-SEQ-XXXXX` (for example `ES-26-0142-K7QDX`): the prefix and the number
of sequence digits are settings, the sequence restarts each year, and five random characters from
an alphabet without 0, 1, I and O make numbers impossible to guess in order.

**Issuing.** `cert_issue` takes one specification for all four methods:

- **Event:** attendees (attendance recorded), registered participants, organizers, volunteers or
  speakers, from the event's registrations; or selected people.
- **Project:** the team's leaders, members or contributors; no attendance needed.
- **Individual:** a member found by search, or someone outside the Society (name and email).
- **Bulk:** members, external recipients, or a CSV or Excel (.xlsx) list of at most 1,000 rows and
  2 MB, with English or Arabic headers; invalid names and emails and duplicates are reported by line
  and left out.

Each recipient gets a certificate in status `processing` with its own number. A second certificate
for the same person, activity and role is skipped while one is processing or issued (a partial
unique index on the dedupe key enforces it). Core then renders each one; a successful render makes
it `issued`, three failures make it `failed` (retryable). Rendering happens right after issuing
(the first five), while the issue page shows progress, after attendance, on the dashboard and the
member's list, and from `POST /v1/internal/certificates-dispatch` if a scheduler calls it. A
certificate can be revoked with a reason, or reissued: a new certificate with a new number replaces
it (`replaces_id` and `replaced_by_id`) and the old one is revoked.

**Delivery** is separate from issuing: _Profile only_ or _Profile and email_, chosen per batch, per
event automation, and as a default in Settings. External recipients always receive an email with a
download link: a random 256-bit token, stored as its SHA-256, valid for `external_link_days` (30 by
default) and while the certificate is not revoked. The token travels in the link's fragment and a
POST body, never in a URL a server logs. Email uses the Email Centre transport (ADR 0028) with its
own queue, attempts and idempotency keys; a failed email never changes the certificate, and email
stays off until a provider is configured.

**Automatic attendance certificates.** An organizer turns them on per event, with a published
template, title and delivery (`private.certificate_event_settings`). A trigger on
`public.registrations` issues an attendance certificate in the same transaction when attendance is
recorded (event QR, member pass, manual or walk-in). It is idempotent, and any error is caught and
audited as `certificate.failed`: attendance never depends on it. The attendance routines are
unchanged; Core finishes the PDF after answering.

**Members and the public.** `GET /v1/me/certificates` lists the member's certificates (issued, being
prepared and revoked); a certificate issued to the member's confirmed sign-in email before it was
linked to them is linked then, and audited. `GET /v1/me/certificates/{id}/pdf` downloads one. `GET
/v1/certificates/verify/{number}` is public: recipient name, title, activity, issuer, dates and
whether the certificate is valid, revoked or replaced (with the replacement's number), never an
email, and at most 60 look-ups per address per ten minutes. The website shows the library and
downloads at `/certificates` and on the profile, verification at `/certificates/verify/{number}`
(the QR on every certificate opens it) and the external link at `/certificates/download`.

**Permissions** (area _Certificates_, ADR 0027):

| Key                         | Allows                                                   | Scopable |
| --------------------------- | -------------------------------------------------------- | -------- |
| `certificates.view`         | Certificates, templates, statistics and the history      | yes      |
| `certificates.design`       | Create, edit and duplicate templates; upload backgrounds | yes      |
| `certificates.publish`      | Publish and archive templates                            | yes      |
| `certificates.global`       | Society templates (all of the above for them)            | no       |
| `certificates.issue`        | Issue to individuals and lists, including imports        | yes      |
| `certificates.issue_linked` | Issue for events and projects                            | yes      |
| `certificates.automation`   | Turn automatic attendance certificates on or off         | yes      |
| `certificates.revoke`       | Revoke, reissue and resend                               | yes      |
| `certificates.settings`     | Numbering, policies and delivery defaults                | no       |

Through the fixed level mapping, Technical and Board Administration hold all nine society-wide and
Committee Managers hold `view`, `issue_linked` and `automation` for their own committee, plus
whatever their committee's configuration adds. A committee's or team's Chief and Assistant Chief
receive exactly the certificate permissions configured for that group (identical to each other),
in the group's committee or society-wide. Nothing is inherited between a committee and its teams:
a team's leaders hold the team's configuration only. Society templates are visible to every `certificates.view` holder; certificates
issued in the Society's name are visible to society-wide viewers. The dashboard hides what an
account cannot do, and every routine checks again.

**Erasure and deletion.** `purge_member_data` revokes and anonymizes the person's certificates and
deletes their download links. An event or project with certificates cannot be deleted
(`CERTIFICATES_EXIST`); archive it instead. ([ADR 0048](0048-certificate-deletion.md): certificates
can be deleted permanently, and an event once its certificates are gone.)

## Consequences

- New audit actions: `certificate.template_created`, `template_saved`, `template_published`,
  `template_archived`, `template_restored`, `template_duplicated`, `template_version_loaded`,
  `batch_created`, `issued`, `failed`, `retried`, `revoked`, `reissued`, `resent`,
  `automation_changed`, `settings_changed`, `member_linked`. The dashboard's History tab shows them.
- New exact dependencies: `konva`, `react-konva`, `pdf-lib`, `@pdf-lib/fontkit`. Fonts and logos
  ship with the deployment (`outputFileTracingIncludes` in `next.config.ts`).
- Free tier: no new service. Certificates are database rows (a few kilobytes each); backgrounds use
  the existing bucket; PDFs are rendered per request inside the existing functions.
- Limitations: PDF backgrounds must be exported to an image; PDF text is not selectable; the College
  of Engineering emblem in `src/logos` is 200 px, so the studio warns above about 120 points;
  without a scheduler, a certificate that failed to render in its request waits for the next
  dashboard visit, member list or retry; email waits for the provider decision.
- Not built: an asset library shared between templates, certificate wallets (Apple, Google), and
  bulk downloads of many PDFs at once.
