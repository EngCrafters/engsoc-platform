# Media library

The shared library of images for email and certificate templates
([ADR 0043](../../docs/adr/0043-media-library-and-visual-studio.md), migration 0053). Files live in
one **private** Vercel Blob store ([ADR 0045](../../docs/adr/0045-media-library-private-blob-storage.md),
migration 0054); their metadata, owner, permissions, usage and the storage settings live in
Postgres (`private.media_assets`, `private.media_settings`, `private.media_deletions`). Only Core
holds the store's token: browsers and mail clients load library files through Core's routes.

- `storage.ts`: the storage adapters. `BlobStorage` talks to Vercel Blob's API with native `fetch`
  and `BLOB_READ_WRITE_TOKEN` (no SDK): uploads with `access: private`, reads with the token
  (bounded to 12 MB), deletes; failures are `MediaStorageError`s with the operation, Blob's status,
  code, message and request id, and `storageErrorDetails` makes them safe to log (tokens
  redacted). `TestStorage` (`MEDIA_STORAGE=test`) writes to the system's temporary folder for
  development and the browser tests and is refused on Vercel. `mediaConfiguration()` says which
  one applies, or why uploads are off.
- `process.ts`: checks and re-encodes an upload with sharp: format by content (PNG, JPEG, WebP,
  SVG), one frame, SVG screened (`svgProblem`) and rasterized to PNG, an original up to 3508 px, a
  1200 px web copy when wider, a 320 px WebP thumbnail, and the SHA-256 for duplicates.
- `upload.ts`: `uploadMedia` reserves the space (`media_begin_upload`), stores the three files under
  `media/<asset id>/`, then completes or withdraws the reservation; `processMediaDeletions` deletes
  queued files (Blob, test, or legacy email images in the event bucket).
- `server.ts`: typed wrappers for the `private.media_*` routines (including `mediaFile`, one stored
  file by asset id) and the user-facing messages.
- `read.ts`: `readLibraryFile` reads one file of an asset by id (the database says which stored
  file and whether the actor may see it; the bytes must match the recorded type);
  `readMediaFile` gives the certificate renderer an original by asset id, cached.
- `designs.ts`: before a template is saved, checks every library image its design names and
  replaces the URL with the library's delivery path (emails the web copy, certificates the
  original).
- `types.ts`: client-safe types, categories, labels, the built-in logos, the drag type, and
  `MEDIA_FILE_URL` / `mediaWebPath` (the addresses designs carry).

Served by `app/v1/media/[id]/web/route.ts` (the public web copy, for emails) and
`app/admin/(protected)/media/[id]/[variant]/route.ts` (every file, for the dashboard). Used by
Administration → Storage & media (`app/admin/(protected)/administration/media/`), the picker and
grid in `components/admin/media/media-picker.tsx`, the Template Studio and the Certificate Studio.
Tests: `tests/media-library.test.ts` (processing, SVG screening, the Blob and test adapters, safe
error details, library images in designs), `tests/db/media-library.test.ts` and
`tests/db/media-private-storage.test.ts` (the routines under the real roles), and the browser test
`tests/profile-flow/media-studio.spec.ts` (with `EVENT_FLOW_EMAIL=test`, a delivered email too).
