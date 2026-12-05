# Media library

The shared library of images for email and certificate templates
([ADR 0043](../../docs/adr/0043-media-library-and-visual-studio.md), migration 0053). Files live in
one Vercel Blob store; their metadata, owner, permissions, usage and the storage settings live in
Postgres (`private.media_assets`, `private.media_settings`, `private.media_deletions`).

- `storage.ts`: the storage adapters. `BlobStorage` talks to Vercel Blob's API with native `fetch`
  and `BLOB_READ_WRITE_TOKEN` (no SDK); `TestStorage` (`MEDIA_STORAGE=test`) writes to the system's
  temporary folder for development and the browser tests and is refused on Vercel.
  `mediaConfiguration()` says which one applies, or why uploads are off.
- `process.ts`: checks and re-encodes an upload with sharp: format by content (PNG, JPEG, WebP,
  SVG), one frame, SVG screened (`svgProblem`) and rasterized to PNG, an original up to 3508 px, a
  1200 px web copy when wider, a 320 px WebP thumbnail, and the SHA-256 for duplicates.
- `upload.ts`: `uploadMedia` reserves the space (`media_begin_upload`), stores the three files under
  `media/<asset id>/`, then completes or withdraws the reservation; `processMediaDeletions` deletes
  queued files (Blob, test, or legacy email images in the event bucket).
- `server.ts`: typed wrappers for the `private.media_*` routines and the user-facing messages.
- `read.ts`: `readMediaFile` fetches a library file for the certificate renderer (library URLs only,
  cached, at most 12 MB).
- `designs.ts`: before a template is saved, checks every library image its design names and
  replaces the URL with the stored one (emails use the web copy, certificates the original).
- `types.ts`: client-safe types, categories, labels, the built-in logos and the drag type.

Used by Administration → Storage & media (`app/admin/(protected)/administration/media/`), the
picker and grid in `components/admin/media/media-picker.tsx`, the Template Studio and the
Certificate Studio. Tests: `tests/media-library.test.ts` (processing, SVG screening, the Blob and
test adapters, bilingual rendering of library images) and `tests/db/media-library.test.ts` (the
routines under the real roles), and the browser test `tests/profile-flow/media-studio.spec.ts`.
