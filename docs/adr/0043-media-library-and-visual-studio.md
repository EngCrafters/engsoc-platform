# 0043 — Shared media library, visual email studio and certificate email delivery

Status: accepted (owner request, 2026-12-05, Development Cycle 5); storage amended by ADR 0045 (a
private Blob store, files served by Core). Related: migration `0053_media_library`. Builds on ADR 0041 (the Template Studio), ADR 0033 (certificates), ADR 0040
(delivery through Resend), ADR 0042 (event communications) and ADR 0027 (configurable permissions).

## Context

The Template Studio of ADR 0041 edited emails through forms: blocks were added from a menu and
changed in a list, with a preview beside them. Images came from a dropdown of built-in logos and of
images uploaded into a private Supabase Storage prefix for email only, and the Certificate Studio
had its own background upload into another prefix. The two studios could not share an image, nobody
could see how much space images took, and nothing stopped an image in use from being removed.

The owner asked for a drag-and-drop email studio with a live canvas and a properties panel, a
bilingual layout (one shared header, the English body, the Arabic body, one shared footer), one
media library for emails and certificates in Vercel Blob with its metadata in Supabase, a storage
dashboard with the application's own limits, library images in the Certificate Studio, recipient
selection with checkboxes in the Email Centre, and certificate emails whose delivery is tracked on
their own. Event communications (ADR 0042) must not be rebuilt, and there must be one email system
and one image store.

## Decision

### One media library: files in Vercel Blob, everything else in Postgres

`private.media_assets` holds each image's name, category (logo, photo, background, frame,
signature, graphic, header, other), English and Arabic descriptions, owner (the Society or a
committee), uploader, dimensions, size, the SHA-256 of the uploaded file and the URLs of three
files: the original (bounded to A4 at 300 dpi, 3508 px), a web copy up to 1200 px wide when the
original is wider, and a 320 px WebP thumbnail. The files are public objects in a Vercel Blob store
under `media/<asset id>/`, with random suffixes, uploaded by Core with `BLOB_READ_WRITE_TOKEN`
through native `fetch` (`lib/media/storage.ts`, the same approach as the Resend adapter, no new
dependency). The token never reaches the browser; uploads go through a server action. Public
objects are required because email clients fetch the images.

Every upload is checked and re-encoded with sharp (`lib/media/process.ts`): the bytes must be PNG,
JPEG, WebP or SVG whatever the name or type claims; animated or multi-page images are refused; EXIF
orientation is applied and metadata is dropped. PNG, SVG and transparent images stay PNG; opaque
JPEG and WebP become JPEG. SVG is accepted only without scripts, event handlers, external
references, `foreignObject`, entities or `data:` URLs, and is then rasterized to PNG: no SVG is
ever served. Upload sizes are capped at 3.5 MB by Core (a server action's body limit) and by the
settings.

An upload first reserves its space (`media_begin_upload`, status `uploading`, counted in usage),
then stores the files, then completes (`media_finish_upload`) or is withdrawn
(`media_abort_upload`). Reservations older than an hour are swept. Files to remove (deleted assets,
abandoned uploads) go into `private.media_deletions` and are deleted after the response, with
retries. The same uploaded file twice is refused as a duplicate and the existing image is offered.

Email images uploaded before the library (ADR 0041) became library entries with the same id and
storage `supabase`: they keep working in emails, can be renamed, categorized and deleted, and are
not offered to certificates. Certificate backgrounds uploaded before the library keep working
through their template key.

For development and the browser tests, `MEDIA_STORAGE=test` stores files in the operating system's
temporary folder and serves them from `/v1/media/test/…`; it is refused on Vercel.

### Storage limits are the application's own

`private.media_settings`: the storage limit (default 500 MB, between 10 MB and 100 GB), the largest
upload (default and maximum 3.5 MB), the warning level (default 80 %), the allowed formats and an
uploads switch. They are independent of Vercel's plan limits and keep Blob usage inside the free
allowance. An upload over the limit is refused with a message (`STORAGE_FULL`); nothing is stored
first. Administration → Storage & media shows the used space and percentage, the number of images,
the largest and most recent files, usage by category, the warning, the settings and the library.

### Usage and deletion

An image is in use while an email template's working copy or published version, a certificate
template's draft or published version, a certificate version with issued certificates, or a
waiting email (scheduled, queued or sending) contains its id. Such an image cannot be deleted
(`IN_USE`, with the list of where it is used). Superseded email versions and archived templates do
not block deletion, so an image deleted after it stopped being used no longer shows in emails sent
earlier. Uploads, changes, deletions and settings changes are audited.

### The visual email studio

The studio has three columns. The left panel offers content (heading, text, button, image, divider,
spacer), sections (header, body, footer, reusable published headers and footers), dynamic fields
and the media library. The centre is the email itself, rendered block by block by the same renderer
that produces sent emails, so what is shown is what is sent. Elements are dragged in, reordered,
moved between sections and selected; a line shows where a drop lands; sections are dragged by their
handle. There is no free positioning: an email is a column of table rows so that it works in mail
clients. The right panel edits the selected element (text in both languages, size, weight, colour,
alignment, padding, background, button link and radius, image width, alignment, link and
descriptions, fields inserted at the cursor), the section, or the email (subject, theme). Every
action also works without dragging (click to add, move up and down), for touch screens and
keyboards.

### Bilingual layout

With both languages the email is the header once, the English body left to right, the Arabic body
right to left and right-aligned, and the footer once. Images, dividers and spacers in a header or
footer appear once; their text blocks appear in English, then in Arabic. English only and Arabic
only show one body. Dynamic fields are filled in each language from the same values. The studio
previews each mode on desktop and phone widths, with sample values or with the field names.

### Library images in the Certificate Studio

The Certificate Studio has an Images tab with the same library. An image dragged onto the page, or
clicked, becomes a media element that is moved, resized (keeping its proportions), rotated,
layered, duplicated and removed like any element; the page background is chosen from the library
too. The PDF renderer reads library images by their stored URL (library URLs only, cached, at most
12 MB) and embeds them. A design naming a missing image is refused when it is saved. The certificate
studio's previous background upload and its storage prefix are no longer used for new images.

### Recipient selection in the Email Centre

An audience has a selection mode: everyone the filters match (unticked members are left out), or
only the members ticked one by one (at most 500). The preview lists every match with whether it is
selected, and can show everyone, the final recipients or those left out. "Select all matching"
works without a search, together with every filter, including the event filters; searching narrows
the list, not the selection. The count shown is computed by the database from the same rules used
when sending.

### Certificate email delivery

Choosing "Profile and email" when issuing needs the new `certificates.email_send` permission;
otherwise the certificate is issued to the profile only. The certificate email's state is shown on
its own: waiting, sent (accepted by the provider), delivered (from the provider's webhook,
`email_delivered_at`) or failed (send failures, and bounces and complaints reported by the
webhook). A failed email is retried without reissuing the certificate, one by one or for a whole
batch, and is never sent twice once accepted. Issuing always goes through `cert_issue_with_email`;
`cert_issue` is no longer callable by the application.

### Permissions (ADR 0027 model, new area "Storage and media")

| Key                       | Meaning                                                | Backfilled from                                                                 |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `media.view`              | See the library; choose its images in the studios      | `email.templates`, `certificates.design`, `email.manage`, `certificates.global` |
| `media.upload`            | Add images for the Society or the committee            | the same                                                                        |
| `media.edit`              | Rename, categorize and describe images                 | the same                                                                        |
| `media.delete`            | Delete images nothing uses                             | `email.templates_publish`, `certificates.publish`, and the two managers above   |
| `media.settings`          | Storage limit, upload size, warning, formats, switch   | Society-wide holders of `email.manage` or `certificates.global`                 |
| `certificates.email_send` | Issue certificates by email (profile and email option) | `certificates.issue`, `certificates.issue_linked`                               |

All but `media.settings` are scopable (own committee or every committee). Each level and group
receives a new key once, with the broadest scope of its sources. Approved Chiefs and Assistant
Chiefs receive their committee's or team's grants as before. The dashboard, Core's actions and the
database routines check the same keys.

## Consequences

- Images live in one place for emails and certificates, with their usage known and protected.
- A Vercel Blob store must be connected (`BLOB_READ_WRITE_TOKEN`) before anyone can upload in an
  environment; without it the library lists existing images and uploads are explained as not set
  up. Blob storage and transfer count against the Vercel plan; the application's limit keeps
  storage small.
- Images in sent emails are fetched from Blob when the email is opened.
- SVG files are stored as PNG; vector logos print as 300 dpi bitmaps.
- Drag and drop needs a mouse or trackpad; buttons cover the same actions on touch screens.
- Status: implemented and tested locally (rehearsed on a seeded 0052 database, one transaction,
  post-flight 10 of 10), then applied to staging on 2026-12-05 after 0052 (post-flight 10 of 10).
  Production needs the owner's approval, and 0052 first.
