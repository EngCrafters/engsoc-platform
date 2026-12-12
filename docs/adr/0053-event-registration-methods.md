# 0053 — Event registration methods, teammate details and event text

Status: accepted (owner request, 2026-12-12). Extends [ADR 0046](0046-registration-forms.md)
(registration forms), [ADR 0050](0050-bilingual-event-content.md) (bilingual event content) and
[ADR 0051](0051-event-end-time-and-schedule-changes.md) (availability follows the form). Related:
migration `0064_event_registration_methods`.

## Context

Every event registered people through its own ESSQU form. Some events collect sign-ups in a Google
Form or on a partner's site, some by email, and some need no sign-up at all; organizers had no way
to say so, and the event page offered a form nobody read. The owner asked for four registration
methods, chosen per event, without losing any form or response and without counting sign-ups made
elsewhere as registrations.

The same request covers three related rules: team leaders should be able to copy what they must
collect from their teammates, an event's Arabic description must read correctly from right to left,
and a registration form's own title, description and confirmation must do what their settings say.

## Decision

### Four methods, stored on the event

`public.events` gains three columns:

| Column                | Type                                                                                |
| --------------------- | ----------------------------------------------------------------------------------- |
| `registration_method` | `text NOT NULL DEFAULT 'internal'`: `internal`, `external`, `email` or `none`       |
| `registration_url`    | `text`: an `http` or `https` address with a real host name; required for `external` |
| `registration_email`  | `text`: one email address that is safe in a `mailto:` link; required for `email`    |

Every existing event is `internal`, so nothing changes for it. The link and the address are kept
when the method changes, so switching back does not lose them. `anon` gets no grant on the new
columns; the public reads them only through Core, and only while registration is open.

- **`internal`** is the event's ESSQU form, exactly as before: individuals, teams, custom and
  conditional questions, members and guests.
- **`external`** sends visitors to another platform in a new tab.
- **`email`** opens the visitor's email application with the event's title in the subject, and lets
  them copy the address instead.
- **`none`** states that no registration is needed.

The event keeps its one registration form whatever the method (ADR 0046). The form and its
responses are never deleted or changed by a change of method; the form simply takes no new
registrations while another method is chosen (`form_state` reports the reason `method`, and the
registration, upload and answer-editing routines refuse). Members can still see, and where allowed
withdraw, a registration they already made.

### One set of dates, one manual switch

The form already holds when registration opens and closes and whether an organizer closed it. Those
settings now apply to the `internal`, `external` and `email` methods alike; there is no second copy
on the event. The event editor shows the two dates and the switch beside the method. Changing the
dates there needs `forms.edit`, and closing or reopening needs `forms.publish`, as in the form's
settings; choosing the method and its link or address is part of editing the event (`events.edit`).

The public state of an event's registration is derived, never stored:

| State      | When                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------ |
| `none`     | The method is `none`                                                                       |
| `closed`   | The event has started, an organizer closed registration, or the closing date has passed    |
| `not_open` | The opening date is ahead                                                                  |
| `full`     | Marked full by an organizer; or, for `internal`, no seat left and no waitlist              |
| `waitlist` | `internal` only: no seat left (or people already waiting) and the waitlist is on           |
| `open`     | Otherwise; a form whose registrations organizers accept by hand stays open when it is full |

### Registrations elsewhere are not ours

ESSQU never learns who registered through a link or by email, so nothing is recorded and nothing is
counted. Confirmed, waitlisted and pending counts, capacity, the waitlist, statistics, exports,
automatic emails and certificates keep meaning ESSQU registrations only, and the dashboard says so
next to the method. After the event, organizers can still add people to a published event by hand
(ADR 0049) for attendance and certificates.

### Changing the method of an event people registered for

`save_event` refuses a change of method while the event has active registrations (pending, confirmed
or waitlisted) unless the request acknowledges it, and answers with the counts
(`METHOD_CHANGE_UNCONFIRMED`). The dashboard shows them and asks. Every change of method is audited
as `event.registration_changed` with the previous and new method, link and address, and how many
registrations were kept. Like any other edit, it raises the event's revision and clears an earlier
approval when the event needs review.

### The public API

`GET /v1/events` and `GET /v1/events/{id}` add `registration`:

```json
{
  "method": "external",
  "state": "open",
  "opensAt": null,
  "closesAt": "2027-01-25T03:11:00.000Z",
  "url": "https://forms.gle/…",
  "email": null
}
```

`url` and `email` are present only while the state is `open`. `availability` keeps its meaning
(registration through ESSQU) and is `closed` for the other methods, so a website that does not know
`registration` yet says "closed" rather than offering a form that would refuse. `registrationForm`
is left out unless the method is `internal`. `availability` is also corrected for a full event
without a waitlist (`closed`, not `waitlist`) and for manual acceptance (`open`).

### A form's own text is shown

The form's title, description, confirmation message and the two "members may" switches had no
effect when an event's form asked for a name and email only, because the website then used its small
dialog. `registrationForm.custom` is now true when any of them is set, so the website shows the
form. The event page uses the form's own title as the heading of the registration section, and only
when it differs from the event's title.

### What team leaders collect

A question may carry `teammate: true | false` ("ask teammates for this"). Without it, Core decides
from the published form: a question counts as a teammate's when its own label, or the heading it
stands under, names a numbered or other member, teammate, student or participant, and not when it is
about the leader or the number of members. `GET /v1/forms/{id}` lists the result as
`teammateQuestions` (question ids, only for forms that accept teams); `teammate` itself is not sent.
The website builds the text to copy from the built-in teammate fields (name and email) and those
questions, with the form's own labels in the visitor's language. No answer or personal detail is
ever part of it.

### Event descriptions stay plain text

A description is still plain text; HTML is shown as text. When it is displayed, the website and the
dashboard's preview recognise what organizers already type: a blank line starts a paragraph, a line
break is kept, `1.` / `1)` / `1-` (also with Arabic digits) starts a numbered item, `-`, `*` or `•` a
bullet, `#` or a short line ending in a colon a heading, `**text**` bold, and links as before. The
whole text takes the direction of the language it is shown in (right to left for Arabic), and lines
or runs in the other script are isolated so that numbers, dates, links and punctuation keep their
place. Where only the other language was written, that text is shown with its own language and
direction, with a short note.

The event page no longer names the organizing committee. This is a change of the public page only:
`committeeName` stays in the API, and ownership, permissions, audit and the dashboard are unchanged.

## Consequences

- Migration 0064 can be applied before Core and the website are deployed: the previous signatures
  stay as wrappers, and older readers see `closed` for events that register elsewhere.
- ESSQU cannot tell how many people registered through a link or by email. Organizers who need the
  number keep it in that tool.
- A website older than this decision must never receive `teammate` inside a form's structure: it
  rejects unknown keys. Core removes it from every public answer.
- The rules that guess teammate questions are a convenience; the question's own setting always wins.

## Alternatives considered

- **Storing the method on the registration form.** The form is the internal method; a link or
  address there would describe an event through the thing it replaces.
- **Separate opening and closing dates per method.** Two copies of the same fact, and a date set for
  one method would silently not apply to another.
- **Recording clicks on the external link as registrations.** A click is not a registration, and the
  owner asked that these never count.
- **Markdown or rich text for descriptions.** It would need a sanitizer, change what is stored, and
  break the text already written; the plain-text rules cover what organizers use.
