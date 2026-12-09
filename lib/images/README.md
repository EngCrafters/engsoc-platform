# Image pipeline

The one optimization service for member profile photos, event covers and project images
([ADR 0044](../../docs/adr/0044-image-pipeline.md), migration 0055). Every new image of these kinds
is validated, oriented, cropped or resized, compressed to WebP within its profile's size target and
stripped of metadata, with card and thumbnail copies for events and projects. Only the result is
stored; nothing is kept on disk.

- `profiles.ts` (safe in the browser): the profiles (`profile`, `event`, `project`), the accepted
  types, the 10 MB upload limit, the source limits (70 megapixels, 16384 px a side), and the upload
  report helpers (`describeOptimization`, `encodeReport` / `decodeReport` for a redirect).
- `optimize.ts`: `optimizeImage(kind, bytes)`: format by signature, limits from the header before
  decoding, EXIF orientation, square crop or fit inside, sRGB, transparency kept where present
  (filled with white for photos), the quality loop, lossless tries for PNG sources, copies.
  Throws `ImageError` (`UNSUPPORTED_IMAGE`, `IMAGE_TOO_LARGE`, `INVALID_IMAGE`).
- `keys.ts`: key rules: `<prefix>/<uuid>.webp` with `.card.webp` / `.thumb.webp` copies, legacy
  `.jpg` / `.png` keys, `objectsOf` (what to delete), `requestedRendition` (`?size=`).
- `storage.ts`: `storeImage` (all or nothing, under a new random key), `readImage` (falls back to
  the stored image when a copy is missing) and `removeImage`, each kind in its own private bucket.
- `prepare-upload.ts` (browser): shrinks a file over 3.5 MB before a dashboard form sends it,
  because Vercel refuses larger request bodies. Core still checks everything.

Bound by `lib/members/photos.ts`, `lib/event-management/images.ts` and `lib/projects/storage.ts`,
which keep their earlier function names for the routes and actions. The deletion worker in
`lib/membership/server.ts` deletes an image's copies with it. The media library (`lib/media/`) has
its own processing and never uses these profiles.

Tests: `tests/image-pipeline.test.ts` (profiles, limits, orientation, transparency, copies, keys),
`tests/event-images.test.ts`, `tests/projects-storage.test.ts` and
`tests/db/image-pipeline.test.ts` (migration 0055's key checks and routines).
