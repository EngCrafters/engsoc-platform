# 0046 — Registration forms

Status: accepted (owner request, 2026-12-09). Phase 1 of 2. Related: migrations
`0056_registration_review_statuses` and `0057_registration_forms`. Builds on ADR 0004 (registrations
without member accounts), ADR 0027 (configurable permissions), ADR 0020 (event registration and
attendance) and ADR 0021 (member projects).

## Context

Registration was one fixed form per event: name, email and, when the event asked for it, a phone
number. Workshops, competitions, conferences, training, volunteering, project applications and
recruitment each need their own questions, team entries, approval or not, and their own capacity.
The owner asked for a reusable registration form builder in the style of Google Forms. The form
becomes its own object. It may be linked to an event or a project, or stand alone, and the
existing attendance, communications, certificate, member and permission systems work around it.

The owner decided three things (2026-12-09):

1. **The engines move to forms.** Attendance sessions, event communications (settings, reminder
   rules, automatic emails) and certificate automation, all keyed to events today, are
   generalized to registration forms. A standalone form then has them too, without an event.
2. **Registrants fill in forms on the public website**: an event page shows its event's form,
   and a standalone form has its own page. Core serves the definitions and takes the
   submissions.
3. **Two phases.** Phase 1 covers forms, versions, the migration of existing events, the builder,
   public forms, responses with review and export, team registration, templates and permissions.
   It ends with a review. Phase 2 covers the attendance, communications and certificate
   integrations.

## Decision (phase 1)

### Forms own registrations

`private.registration_forms` holds a form:

- its owner (the Society or a committee) and English and Arabic title and description;
- its status: `draft`, `published`, `closed` or `archived`;
- its opening and closing times, capacity and waitlist;
- acceptance (`automatic` or `manual`) and participation (`individual`, `team` or `either`, with
  team sizes);
- its audience (`anyone` or `members`);
- whether answers may be edited and the registration withdrawn;
- an English and Arabic confirmation message, and the phone question's mode;
- an optional link: **an event** (one form per event) or **a project**;
- a working copy of its questions (`draft`) and the number of its published version.

Publishing freezes the working copy into `private.registration_form_versions`, an immutable row
per version.

`public.registrations` stays the one registration table. Each row now names its form and the form
version it answered (`form_id`, `form_version`). `event_id` becomes optional: it is set exactly
for registrations of an event's form, so every existing reader of event registrations keeps its
meaning. Standalone and project forms' registrations have none.

**Every event has exactly one form.** The migration creates one for each existing event: published,
version 1, with no extra questions. Every existing registration joins it with version 1. A trigger
creates the form of each new event, and another fills `form_id` on any registration inserted by
the existing event paths (guest, member, walk-in).

Until phase 2 moves these to forms, an event-linked form takes three things from its event: its
capacity, its phone requirement and its closing time (the event's start). It owns everything else.

### One registration engine

`private.form_register` is the only place a registration is decided, for every form. In order:

1. Rate limits, per IP for guests and per member for members.
2. The form is published, open and, for an event, the event is live and not yet started.
3. The audience allows this person.
4. Identity: a guest's name, email and phone, or the member's profile.
5. Duplicates within the form, including team members.
6. Answers, checked against the published version.
7. The team.
8. The status: `pending` under manual acceptance; otherwise `confirmed` while seats remain, or
   `waitlisted` when the visitor asked for the waitlist and the form has one.

The event registration routines (`register_event_guest`, `register_event_member`) become wrappers
around it, so `POST /v1/events/{id}/registrations` keeps its contract. An event whose form needs
more than the standard fields answers `FORM_REQUIRED`, and the website then sends the form.

New registration statuses (0056): `pending` (awaiting review; holds no seat), `rejected` and
`withdrawn`. Every existing reader filters `confirmed` or `waitlisted`, so pending, rejected and
withdrawn rows never count as seats, attendees or recipients. Approving gives a seat, or a
waitlist place when the form is full; rejecting ends the registration. Waitlist promotion stays
the organizer's first-in-first-out step, now for every form.

### Questions, answers and logic

The structure is a list of items with stable ids (`q_` and 8 to 24 characters):

- **Questions:** `short_text`, `long_text`, `email`, `phone`, `number`, `date`, `dropdown`,
  `single_choice`, `multiple_choice` (several answers, shown as checkboxes, with a minimum and
  maximum), `yes_no`, `consent` (must be ticked) and `file`.
- **Layout:** `section` (a titled section), `description` (text only) and `page_break`.

Each item has English and Arabic labels and help text, `required`, type-specific validation (text
lengths, number range and whole numbers, date range, choice counts, file types and size), and at
most one condition: show it when another question's answer equals, does not equal or includes a
value. A condition on a section shows or hides the whole section. Conditions refer only to
earlier questions, so they never loop. The built-in `participation` answer (individual or team)
can be used in conditions, which is how team-only sections work.

Name, email and phone are not questions: they are the registration's own columns (from the
member's profile for members), as before.

Answers are stored structurally in `private.registration_answers`, one row per answered question
`(registration, question id, value)`. The value's JSON shape is fixed by the type: a string, a
number, an option id, a list of option ids, a boolean, or an upload reference. The database
checks answers against the frozen version:

- the question exists and is not hidden by its condition;
- the type, limits and options match;
- every visible required question is answered.

Core and the website check the same rules first, for the person filling in the form. Because
each registration names its version, its answers always read with the labels and options it was
given, even after the form changes.

### Teams

A team entry is one registration. The registrant is the team leader. `private.registration_teams`
holds the team's name. `private.registration_team_members` holds each other member's name and
email, linked to the Society member with that email when there is one. Team sizes count the leader.
Nobody can be in two active registrations of the same form, as a registrant or as a team member.

### Files

A file question accepts a PDF, JPEG or PNG of at most 4 MB, identified by its content (a PDF with
active content is refused, as for verification evidence). The file is uploaded before submitting
(`POST /v1/forms/{id}/uploads`) into the private event bucket under `form-uploads/`, then
attached by the registration. Files nobody attached within a day are deleted, as are the files of
a deleted registration (the existing Storage deletion queue). Reviewers open them through a
dashboard route only.

### Templates

`private.registration_templates` is the template library:

- each template stores a structure and its behaviour settings (capacity, acceptance, waitlist,
  participation and team sizes, audience, phone, editing and withdrawal, confirmation message);
- it is owned by the Society or a committee, with status `draft`, `published` or `archived`;
- eight Society starters are seeded: Simple Registration, Workshop, Competition (individual),
  Competition (team), Conference, Training Program, Volunteering and Blank Form;
- a form can start from a template, and a form can be saved as a new template;
- the form keeps no link to the template it came from.

### Permissions (ADR 0027 model, new area "Registration forms")

| Key               | Meaning                                                | Backfilled from        |
| ----------------- | ------------------------------------------------------ | ---------------------- |
| `forms.view`      | See forms and their settings                           | `events.view`          |
| `forms.create`    | Create forms, from scratch or a template               | `events.create`        |
| `forms.edit`      | Edit questions and settings                            | `events.edit`          |
| `forms.publish`   | Publish, close, reopen and archive                     | `events.publish`       |
| `forms.responses` | See responses and their files                          | `registrations.view`   |
| `forms.export`    | Export responses to CSV or Excel                       | `registrations.view`   |
| `forms.review`    | Approve, reject and promote from the waitlist          | `registrations.manage` |
| `forms.templates` | Save, edit, publish and archive registration templates | `events.edit`          |

All keys are scopable (own committee or all). The Society's forms and templates need the `all`
scope. Approved Chiefs and Assistant Chiefs receive their committee's or team's grants, as for
every permission. The dashboard, Core's API and the database routines check the same keys.
Attendance, communications and certificate keys for forms come with phase 2.

### Public API and website

| Route                                                   | Purpose                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /v1/forms/{id}`                                    | A published form: its definition, the published version and its open or full state  |
| `POST /v1/forms/{id}/registrations`                     | A guest registers                                                                   |
| `POST /v1/forms/{id}/uploads`                           | Uploads a file before submitting                                                    |
| `POST /v1/me/forms/{id}/registrations`                  | A signed-in member registers                                                        |
| `GET`, `PATCH`, `DELETE /v1/me/forms/{id}/registration` | A member reads, edits (when allowed) or withdraws (when allowed) their registration |

`GET /v1/events/{id}` names its form. The website renders forms on event pages and at
`/forms/{id}`: an event whose form asks only for name, email and phone keeps the registration
panel; when it asks more, the event page shows the form in its own section (the panel's button
leads there), and `/forms/{id}` is the shareable page of any form, with its event or project as
context. Project pages list their published forms (`GET /v1/projects/{id}/forms`); an
unpublished project's form doesn't name the project.

## Consequences

- Existing events, registrations, attendance, emails and certificates keep working unchanged:
  every event has its form, and every reader of event registrations sees the same rows.
- Personal data now also lives in answers, team rows and files. Account erasure deletes them,
  and a permanent deletion takes them with the registration.
- Guests cannot edit or withdraw (they have no account); members can, when the form allows.
- Until phase 2, attendance, event emails and certificate automation apply only to event-linked
  forms, through their event.
- Status: phase 1 implemented and verified locally on 2026-12-10 (unit, database, browser
  journeys, builds); migrations 0056 and 0057 applied to staging on 2026-12-10, not to
  production. Phase 2 not started.
