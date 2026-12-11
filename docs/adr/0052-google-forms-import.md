# 0052 — Importing Google Forms into registration forms

Status: accepted (owner request, 2026-12-11). Extends [ADR 0046](0046-registration-forms.md)
(registration forms and their structure) and [ADR 0047](0047-registration-form-engines.md).
Related: migration `0063_form_import`.

## Context

Committees keep many of their sign-up forms in Google Forms. Rebuilding each one by hand in the
dashboard is slow and error-prone. The owner asked for a native importer: an administrator points
at a Google Form (a link, a connected Google account, or a JSON export), checks and edits what will
be imported, and gets an ordinary ESSQU registration form, independent of Google, that works with
registrations, the public form pages, member sign-in, responses, conditions and exports. Only the
form's structure is copied, never Google's responses or respondents.

## Decision

### Three sources, one pipeline

Every source becomes the same intermediate description of a Google Form (`SourceForm`), and one
shared, pure normaliser turns it into ESSQU items and an import report
(`lib/forms/import/`). The dashboard shows the report, lets the administrator choose, edit and
reorder the items, and the server validates the whole result again before one database routine
saves it.

1. **The Google Forms API** (official). The administrator connects a Google account with the single
   scope `https://www.googleapis.com/auth/forms.body.readonly` (read a form's structure; it cannot
   read responses or other Drive files) and pastes the form's **edit link**
   (`docs.google.com/forms/d/<id>/edit`); Core calls `GET https://forms.googleapis.com/v1/forms/<id>`.
   The account must be able to open the form in Google. This is the reliable route and the only one
   for forms that require sign-in or no longer accept responses.
2. **The public form page** (best effort). For a **responder link**
   (`docs.google.com/forms/d/e/<id>/viewform`), a `forms.gle` short link, or an edit link when no
   account is connected, Core reads the public form page once, on the administrator's request, and
   parses the form description Google embeds in it (`FB_PUBLIC_LOAD_DATA_`). Google's robots rules
   allow `/forms`. The format is not documented and may change; when it cannot be read the
   administrator is told to use the API or a JSON export. Forms restricted to signed-in users,
   closed forms and deleted forms are reported as such.
3. **A JSON file**: the Forms API's `Form` resource as `forms.get` returns it (for example from
   Google's API Explorer), up to 1 MB.

The public page carries a few things the API does not: response validation and where a section
goes when it ends. The API carries nothing the page lacks except file-upload settings.

### Mapping

| Google Forms                                | ESSQU                                                                          | Support |
| ------------------------------------------- | ------------------------------------------------------------------------------ | ------- |
| Short answer, paragraph                     | Short text, long text                                                          | Full    |
| Short answer validated as email             | Email                                                                          | Full    |
| Short answer validated as a number          | Number (minimum, maximum, whole number where given)                            | Full    |
| Length limit                                | Longest answer, within ESSQU's limits                                          | Partial |
| Multiple choice, dropdown, checkboxes       | Single choice, dropdown, multiple choice                                       | Full    |
| Checkbox "at least / at most / exactly"     | Fewest and most choices                                                        | Full    |
| "Other" option                              | An "Other" option plus a follow-up text question shown when it is chosen       | Partial |
| Linear scale, rating                        | Single choice with the scale's values (end labels kept)                        | Partial |
| Multiple-choice grid, checkbox grid         | One single- or multiple-choice question per row                                | Partial |
| Date                                        | Date (a time of day or a date without year is not kept)                        | Partial |
| Time                                        | Short text, with a note of the format                                          | Partial |
| File upload                                 | File (PDF and images only; Google's other types, counts and sizes are dropped) | Partial |
| Section (page)                              | Page break and a section title with its description                            | Full    |
| Title and description block                 | Description                                                                    | Full    |
| Go to section based on answer               | Conditions on sections, where they can be expressed (below)                    | Partial |
| Images, videos, quiz grading, shuffling     | Not imported; listed in the report                                             | None    |
| Regular expressions, "contains", URL checks | Not imported; listed in the report                                             | None    |
| A question type the importer does not know  | Short text, flagged for review                                                 | Partial |

**No question is dropped silently.** Every Google question becomes at least one ESSQU question
(the unknown ones as short text, flagged), and everything that is not imported or changes meaning
is listed in the report next to the item it concerns. The administrator may leave items out, but
that is their explicit choice in the preview.

**Branching becomes conditions where it is exact.** Google moves respondents between sections; an
ESSQU form shows or hides sections by an earlier answer. The importer follows every path through
the form (each combination of answers to the questions that branch, at most 4,096) and gives a
section the condition "question equals option" (or "does not equal" the single remaining option)
only when that reproduces exactly when Google shows it. A section that cannot be expressed so is
imported without a condition and flagged; a branching graph with loops is flagged as a whole. The
API does not say where a section goes when it ends, so with the API the importer assumes the next
section and says so whenever the form branches.

**Languages.** Google Forms has one text per field. The importer puts Arabic text in the Arabic
field and other text in the English field, and splits text that holds both (for example
`Full name / الاسم الكامل`, or English and Arabic lines) into the two fields. The administrator can
instead keep everything in English or in Arabic. Arabic fields are shown right to left as
everywhere else.

**Untrusted content.** Imported text is plain text: control characters are removed, HTML that
Google uses for formatting is reduced to text, and anything longer than ESSQU's limits (300
characters for a question, 2,000 for a description, 200 for an option, 50 options, 100 questions,
150 items) is shortened and flagged, or the preview refuses to continue until items are left out.

### Duplicates and existing forms

- An imported question's ID is derived from the Google form and the item (`q_g…`), so importing the
  same form again into the same ESSQU form recognises the questions already there; they are left out
  and cannot be added twice. Questions whose label and type match an existing one are also flagged.
- Questions that duplicate the name, email and phone every registration already asks are left out
  by default (they can be added back).
- The administrator imports into a **new form** (a draft, owned by a committee or the Society) or
  into an **existing form's working copy**, either **appending** the questions or **replacing**
  the existing ones. Importing never publishes: a published form keeps its published version until
  someone publishes the changes, as with the builder.
- **Questions that already have answers are protected.** Replacing keeps them unless the
  administrator explicitly chooses to remove them as well (their answers stay with the responses
  and in exports, which read every version). The database enforces this: an import may not remove
  an answered question without that choice, and may never change or reuse the ID of a question that
  has answers. Registrations and their answers are never touched.

### Access, audit and Google credentials

- Importing into a new form needs `forms.create` for its owner (as creating from a template);
  importing into an existing form needs `forms.edit` for it. No new permission.
- Each import is audited as `form.imported` with the source (kind, Google form ID, title), the
  mode, and the numbers imported, left out, partly supported and removed.
- The OAuth flow uses PKCE and a one-time state bound to the signed-in administrator. Access is
  online only (no refresh token); the access token lives at most an hour in an encrypted,
  `httpOnly`, `SameSite=Lax` cookie scoped to `/admin/forms` and bound to the administrator's
  account. It is never stored in the database, logged, or sent to the browser's JavaScript.
  Disconnecting deletes it and asks Google to revoke it.
- Network access is limited to fixed hosts: `forms.gle` and `docs.google.com` for links (each
  redirect checked against the same rules, at most three), `oauth2.googleapis.com` and
  `forms.googleapis.com` for the API. HTTPS only, no cookies or credentials on public requests, a
  10-second timeout and a size limit (3 MB for a page, 1 MB for the API and JSON). The embedded data
  is parsed as JSON, never evaluated.

### Data

No new table or column. Migration `0063_form_import` adds the routines `form_import_context` (the
form, and which of its questions have answers) and `form_import` (creates or updates the working
copy in one transaction, with the checks above), and the audit action `form.imported`.

## Consequences

- Committees move a Google Form into ESSQU in a few minutes; the result is an ordinary form,
  edited in the builder and published as usual.
- The public-page route depends on an undocumented Google format and may stop working without
  notice; the API and JSON routes do not. Tests use fixtures of the format as observed in December 2026.
- The API route needs a Google Cloud OAuth client (Google Forms API enabled, the redirect URI
  `<APP_ORIGIN>/admin/forms/import/google/callback`, the `forms.body.readonly` scope; see the
  configuration reference). Without it the dashboard offers links and JSON only.
- Some Google features have no ESSQU equivalent (free-text "Other" inside a choice, grids, quizzes,
  regular expressions, media); the report says so rather than approximating silently.

## Alternatives considered

- **Embedding the Google Form.** Rejected by the owner: responses would stay in Google, outside
  ESSQU's registrations, permissions and exports.
- **Drive-wide or offline Google access** (a refresh token stored in the database). Rejected: more
  access than an import needs, and a long-lived secret to protect.
- **Public pages only, or the API only.** Rejected: short links point at the public page, while
  restricted and closed forms are readable only through the API.
- **Saving imports in their own table.** Not needed: deterministic question IDs detect repeated
  imports, and the audit keeps the history.
