# Google Forms import

[ADR 0052](../../../docs/adr/0052-google-forms-import.md). Copies a Google Form's structure — never
its responses — into a registration form: a new draft, or an existing form's working copy (appended
or replacing its questions). The result is an ordinary ESSQU form.

```mermaid
flowchart LR
  L[Edit link + Google account] --> API[Forms API]
  P[Responder link or forms.gle] --> PUB[Public page data]
  J[JSON export] --> JSON[Form resource]
  API --> S[SourceForm]
  PUB --> S
  JSON --> S
  S --> N[normalize: items + report]
  N --> R[Dashboard: review, edit, reorder]
  R --> C[composeImport, on the server again]
  C --> DB[private.form_import]
```

| File               | What it does                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source.ts`        | `SourceForm`, the intermediate description every reader produces, and the read errors in words                                                                                                        |
| `url.ts`           | Which links are accepted (edit, responder, `forms.gle`) and the URLs Core builds from their IDs                                                                                                       |
| `google-api.ts`    | The Forms API's `Form` resource (API responses and JSON exports) as a `SourceForm`                                                                                                                    |
| `google-public.ts` | The data Google embeds in a public form page (`FB_PUBLIC_LOAD_DATA_`), found by bracket matching and parsed as JSON; undocumented, positions observed on live pages in December 2026                  |
| `text.ts`          | Cleaning untrusted text, telling Arabic from English and splitting bilingual text, shortening to ESSQU's limits, repeatable IDs (`q_g…`, `o_…`)                                                       |
| `normalize.ts`     | The shared normaliser: types, validation, "Other", scales, grids, dates, files, sections, built-in questions, duplicates, and Google's go-to-section as exact section conditions (`branchConditions`) |
| `compose.ts`       | How the imported items join a form (new, append, replace), keeping answered questions and never reusing their IDs; the limits that stop an import                                                     |
| `fetch.ts`         | Server only. The guarded network layer: fixed hosts, checked redirects (at most three), no cookies, 10-second timeout, size limits; `loadFromLink`, `loadFromJson`                                    |
| `oauth.ts`         | Server only. The Google OAuth client (PKCE, state, the `forms.body.readonly` scope, online access), AES-256-GCM sealed cookies bound to the administrator, revocation                                 |

How it connects:

- **Dashboard:** `app/admin/(protected)/forms/import/` (the page, its actions and the OAuth route
  handlers `google/start` and `google/callback`), linked from the forms list, the new-form card and
  the builder. The review reuses `components/forms/form-builder.tsx` and `form-preview.tsx`.
- **Database:** `private.form_import_context` and `private.form_import` (migration 0063) check
  `forms.create` or `forms.edit`, the revision, the structure and the answered questions, and audit
  `form.imported`.
- **Configuration:** `GOOGLE_FORMS_CLIENT_ID`, `GOOGLE_FORMS_CLIENT_SECRET`,
  `GOOGLE_FORMS_COOKIE_SECRET` and `APP_ORIGIN` ([Configuration](../../../docs/reference/configuration.md#google-forms-import-adr-0052)).
  Without them links and JSON exports still work.

Tests: `tests/forms-import.test.ts` (links, text, readers, normaliser, composition, network layer
with a fake `fetch`, OAuth, actions), `tests/db/form-import.test.ts` (0063 under the real roles, and
an imported form taking guest and member registrations, responses and exports) and the browser
journey `tests/admin-flow/forms-import.spec.ts`.
