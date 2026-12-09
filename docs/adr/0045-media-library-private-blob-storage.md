# 0045 — The media library on a private Vercel Blob store

Status: accepted (owner request, 2026-12-09). Related: migration `0054_media_private_storage`.
Amends the storage part of ADR 0043 (files were public Blob objects); everything else in ADR 0043
stands.

## Context

ADR 0043 kept the media library's files as **public** objects in a Vercel Blob store, because mail
clients load the images in delivered emails. When a store was connected in production it was
created **private**, and every upload failed: Core asked Blob for a public object
(`x-vercel-blob-access: public`) in a private store, and Blob refused with `bad_request`
(logged as `media_upload_failed { name: "MediaStorageError", code: "bad_request" }`). Had the upload
gone through, the database would have refused the private file address too: it accepted only
`https://<store>.public.blob.vercel-storage.com/...`.

A private store's files have no public address. They are read with a `GET` of
`https://<store>.private.blob.vercel-storage.com/<pathname>` carrying the store's read-write token,
as `@vercel/blob` 2.9 does it (`get()`). Presigned read URLs exist but expire, so they cannot go into
emails that may be opened months later.

The owner asked to keep the store private unless there is a justified reason for separate public
storage, and to keep emails, the Email Studio and the Certificate Studio working, including images
in delivered emails.

## Decision

### The store stays private; Core serves library files

Core uploads with `access: private` and reads files back with its token, which never leaves the
server. Browsers and mail clients load library files only through Core:

| Route                                                | Who                                                                                                                          | Files                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `GET /v1/media/{asset id}/web`                       | Anyone: mail clients load it from delivered emails                                                                           | The web copy (≤ 1200 px wide) |
| `GET /admin/media/{asset id}/{original\|web\|thumb}` | A signed-in person who sees library images: a media permission, the email template studio, or certificate design and issuing | Every file                    |

The certificate renderer reads originals by asset id, server-side. No separate public store is
needed: the web copy is the only file a mail client needs, and Core can serve it with a year of
caching (a file never changes under its asset). Originals (A4 at 300 dpi) and thumbnails stay
behind the dashboard session, which is stricter than ADR 0043, where every file was public to
anyone holding its address.

### Storage addresses stay in the database

`private.media_assets` keeps each file's storage URL (now a private Blob URL) for reading and
deleting. `media_json` and `media_resolve` hand out the delivery paths above instead, so designs
store `/v1/media/<id>/web` (emails) or `/admin/media/<id>/original` (certificates).
`private.media_file(actor, asset, file)` gives Core one ready file's storage URL and type, checking
the actor when there is one. Email images from before 0053 keep their own public route
(`/v1/email/images/{id}`).

Emails build the image address from the asset id (`APP_ORIGIN` + `/v1/media/<id>/web`) and the
certificate renderer reads by asset id, so a design saved before this change (with a public Blob
or test-storage address) still renders correctly.

### Webhook key

`BLOB_WEBHOOK_PUBLIC_KEY` is not needed. In `@vercel/blob` 2.9 it verifies the signed "upload
completed" callback of browser-direct (presigned client) uploads (`handleUpload`). Core never uses
client uploads: files go through a server action and Core uploads them itself.

### Logging

A storage failure is logged with the operation (`put`, `read`, `delete`), Blob's HTTP status, its
error code and message, and Vercel's request id (`x-vercel-id`), plus the asset id. Anything that
looks like a token is redacted, and request headers and file contents are never logged.

## Consequences

- Uploads, previews, the studios, certificate PDFs and delivered emails work with a private store,
  and only Core holds the token.
- Each image request without a cached copy (browsers and mail-client image proxies keep one for a
  year) is a Core function call and a Blob read. The Resend free plan sends at most 100 emails a
  day, so this stays small.
- The test storage's own route (`/v1/media/test/…`) is removed; its files are served through the
  same routes as Blob files.
- When the custom domains are cut over with host enforcement on, the admin host refuses `/v1`
  paths: dashboard previews of email images (like the earlier email images and logos) then need
  the API host. This belongs to the cutover checklist.
- Status: implemented and tested locally; migration 0054 applied to staging on 2026-12-09 (backup,
  pre-flight and post-flight all passed). Production needs
  the owner's approval. 0054 does not depend on the image pipeline (0055).
