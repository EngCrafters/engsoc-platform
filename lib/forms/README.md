# Registration forms

[ADR 0046](../../docs/adr/0046-registration-forms.md). A registration form owns registrations:
every event has exactly one (its registration), and a form may also belong to a project or stand
alone. `public.registrations` stays the one registration table; a registration records its form
and the published version it answered. Attendance, communications and certificates keep working
on event registrations; generalizing them to forms is the second phase of ADR 0046.

The database is the authority. Migration `0057_registration_forms.sql` holds the tables, the
rules and every routine; this folder calls them and checks the transport.

| File           | What it does                                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `structure.ts` | The structure (questions, layout items, conditions) and the answer rules, a copy of the SQL functions `form_structure_valid`, `form_structure_problems`, `form_condition_holds` and `form_answers`. Pure; used by builder, preview and API |
| `types.ts`     | The shapes the routines return (forms, settings, templates, responses, the public form)                                                                                                                                                    |
| `server.ts`    | One wrapper per routine (`private.form_*`, `project_public_forms`, `event_form_summary`), run as `app_runtime`                                                                                                                             |
| `api.ts`       | The public API: `GET /v1/forms/{id}`, `GET /v1/projects/{id}/forms`, guest and member registration, the member's own registration (read, edit, withdraw) and file uploads                                                                  |
| `uploads.ts`   | File answers: content checks (PDF, JPEG, PNG, at most 4 MB), keys `form-uploads/<uuid>.<ext>` in the private event bucket, store and read                                                                                                  |
| `export.ts`    | Responses as CSV (formula-safe, with a BOM for Excel) and XLSX, one column per question across versions                                                                                                                                    |
| `messages.ts`  | Dashboard messages for routine codes                                                                                                                                                                                                       |
| `owners.ts`    | The committees (or the Society) a person may own forms for                                                                                                                                                                                 |
| `import/`      | Importing Google Forms (ADR 0052): readers, the shared normaliser, composition, the guarded network layer and Google OAuth ([README](import/README.md))                                                                                    |

How it connects:

- **Dashboard:** `app/admin/(protected)/forms/` (list, builder, settings, responses, review,
  export, templates, import from Google Forms) and `components/forms/` (builder, preview, tabs). Permissions `forms.*`.
- **Events:** the event's form is created by a trigger; `register_event_guest` and
  `register_event_member` are wrappers of the same engine (`form_register_core`) and answer
  `FORM_REQUIRED` when the event's form asks more than name, email and phone. `GET /v1/events/{id}`
  returns `registrationForm: { id, custom }`.
- **Website:** ESWebsite renders published forms at `/forms/{id}` and links them from event and
  project pages; it copies `structure.ts` as `lib/forms/rules.ts`. Change both together, and
  update the cases in `tests/db/registration-forms.test.ts` (SQL against this copy) and the
  website's `tests/forms/rules.test.ts`.

Tests: `tests/forms.test.ts` (rules, export, files, API transport), `tests/db/registration-forms.test.ts`
(migrations 0056 and 0057 under the real restricted roles) and the browser journeys in
`tests/profile-flow/registration-forms.spec.ts`.
