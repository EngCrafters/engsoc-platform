# 0044 — One image pipeline for profile photos, event covers and project images

Status: accepted (owner request, 2026-12-09). Related: migration `0055_image_pipeline`. Amends the
image upload rules of ADR 0020 (event covers), ADR 0021 (project images) and ADR 0023 (member
photos); keeps ADR 0018's private storage. Leaves ADR 0043 (the media library) unchanged.

## Context

Profile photos, event covers and project images were each processed by their own code: covers and
project images were re-encoded as JPEG or PNG up to 2400 px wide and 3 MiB, and photos became a
512 px JPEG square cropped by sharp's "attention" position. Uploads larger than 3 MiB were refused,
so a photo straight from a phone usually had to be shrunk by hand, and the stored files were often
much larger than the pages that show them need. Lists and cards downloaded the full image.

The owner asked for one reusable optimization service with a profile for each kind of image,
accepting uploads up to 10 MB, validating the real format, correcting orientation, cropping profile
photos to a square the member positions, resizing without enlarging, compressing to WebP within a
size target, stripping metadata, keeping transparency, making card and thumbnail copies, storing
only the optimized result, and telling the uploader what happened. The media library (ADR 0043) must
keep its originals for print and must not use these profiles. Images already stored stay as they
are unless someone replaces them.

## Decision

### One pipeline, three profiles

`lib/images/` is the only code that processes these images. `profiles.ts` holds the profiles:

| Profile   | Shape                               | WebP quality (start → floor) | Target | Copies                        | Transparency      |
| --------- | ----------------------------------- | ---------------------------- | ------ | ----------------------------- | ----------------- |
| `profile` | 512 × 512 square (smaller if small) | 82 → 60                      | 300 KB | none                          | filled with white |
| `event`   | at most 1600 px on the longest side | 80 → 60                      | 900 KB | `card` 600 px, `thumb` 300 px | kept              |
| `project` | at most 1920 px on the longest side | 84 → 66                      | 1 MB   | `card` 600 px, `thumb` 300 px | kept              |

Every profile accepts JPEG, PNG or WebP up to 10 MB. `optimize.ts` runs, in memory:

1. **Validate.** The size first; then the format from the file's own signature (the declared type
   is never trusted), which sharp's reading of the header must confirm. Images over 70 megapixels or
   16384 px on a side are refused from the header alone, before anything is decoded
   (decompression bombs); images under 16 px are refused. Decoding stops at real damage
   (`failOn: "error"`), reads only the first frame of an animation and gives up after 20 seconds.
2. **Orient** from EXIF, before anything else.
3. **Crop** profile photos to a square ("attention" position when the browser sent a whole photo).
4. **Resize** within the profile's shape, never enlarging.
5. **Normalize** to 8-bit sRGB (CMYK, greyscale, 16-bit PNG and wide-gamut photos included); an
   alpha channel is dropped when every pixel is opaque.
6. **Compress** to WebP from the starting quality down in steps of 6 to the floor until the image
   fits its target, then, rarely, at 85% of the size, up to four times. A PNG (usually a drawing or
   diagram) is also tried losslessly and kept when it is no more than 15% larger than the lossy
   result and within the target.
7. **Strip metadata.** No EXIF, location, camera details or colour profile is written.
8. **Copies** for cards and lists, from the same pixels; for PNG sources a lossless copy is used
   when smaller.

Nothing is written to disk and no original is kept. `storage.ts` stores the image and its copies
under one new random key, all or nothing: if any object fails, those already stored are removed and
the upload fails. The existing image is replaced only after the new one is stored and the database
accepts its key, so a failure leaves the old image in place (the replacement order of ADR 0018 is
unchanged).

### Keys and copies

The database still keeps one key per image, now `<prefix>/<uuid>.webp`. The copies sit beside it
as `<uuid>.card.webp` and `<uuid>.thumb.webp` and are found from the key; they are never recorded,
so no column or table is added. Images stored before this change keep their `.jpg` or `.png` keys,
have no copies, and are served for every size. Deleting an image deletes its copies too, both when
it is replaced and through the Storage deletion queue.

Image routes take `?size=card` or `?size=thumb`. A missing copy falls back to the stored image, so a
list never shows a hole.

### Uploads larger than a request may carry

Vercel refuses request bodies over 4.5 MB, and dashboard server actions accept 4 MB. The browser
therefore shrinks a photo over 3.5 MB before sending it, to a JPEG (or a PNG when it has
transparency) no larger than the profile needs, and the dashboard and the website say so. Core
still validates and optimizes whatever arrives: the browser step is a convenience, never the
check. The website's profile photo is positioned by the member (drag, arrow keys, zoom) and sent as
a 1024 px square crop, which Core reduces to 512 px.

### Feedback

Upload responses carry `image: { source, stored }` (pixels and bytes). The dashboard and the
website show it, for example "Image optimized: 4032 × 3024 → 1920 × 1440 · 6.8 MB → 742 KB".

### What is not touched

The media library (email and certificate images, logos, signatures, frames, backgrounds), legacy
certificate backgrounds, email template images, SQU verification evidence, PDFs and certificates
keep their own rules and their original quality. Existing images are not reprocessed.

### Database (migration 0055)

The key checks on `events.cover_image_key`, `private.project_media.object_key`,
`members.photo_key` and the Storage deletion queue accept `.webp` as well as the earlier
extensions. `save_event_details`, `project_media_change`, `set_own_photo` and `public_leadership`
are redefined with only their key patterns widened; owners, `SECURITY DEFINER`, `search_path` and
grants are unchanged, and the migration checks them. The schema version becomes 55.

## Consequences

- Stored images are typically 80–95% smaller (a 3.4 MB, 4240 × 2832 photo became 188 KB as a
  project image, 114 KB as an event cover and 27 KB as a profile photo), and lists download a
  300 px or 600 px copy instead of the full image.
- Uploads up to 10 MB are accepted; files over 3.5 MB are shrunk by the browser first, so a browser
  without `createImageBitmap` cannot send them.
- The website must accept WebP before Core is deployed with 0055: deploy the website first, then
  apply 0055, then deploy Core (the release gate refuses Core without 0055).
- Old images stay as they were until replaced; there is no backfill.
- Status: implemented and tested locally; migration 0055 applied to staging on 2026-12-09 after
  0054 (backup, pre-flight and post-flight all passed). Deploying the website and Core,
  and anything in production, need the owner's approval.
