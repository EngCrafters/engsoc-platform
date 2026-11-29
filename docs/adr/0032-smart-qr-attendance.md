# 0032 — Smart QR attendance

Status: accepted (owner request, Development Cycle 3.1, 2026-11-24). Extends ADRs 0020 and 0022;
everything in them stands unless named here.
Related: ADR 0020 (event media and attendance), ADR 0022 (reliable attendance), ADR 0027
(configurable permissions), migration `0041_smart_qr_attendance`

## Context

Attendance worked for one case: a member with a confirmed registration scans the live event QR
(a code derived each minute from a session secret, accepted for three minutes) and confirms on
the website. Organizers could open a session for a number of minutes, rotate its code, close it,
and record or undo attendance by hand with a fixed reason. The owner asked for configurable
attendance per event: open attendance without registration, scheduled and pausable sessions,
organizers scanning a member's own QR, live statistics with walk-ins, Excel export and a history,
under the committee and team permission system.

## Decision

**Settings live with the event's session row** (`private.event_checkin_sessions`):

- `mode`: `registration_required` (the default, and the behaviour before this decision) or `open`.
  Open: any signed-in Society member (confirmed email and a member record) may check in.
- `opens_at`: a session can be scheduled up to 30 days ahead; it lasts at most 12 hours from its
  start. `paused_at`: a running session can be paused and resumed.
- A session is `closed`, `scheduled`, `live` or `paused`. Event codes and passes work only while
  live. Resuming issues a new secret, so no code shown before the pause works after it. Closing
  clears the times and keeps the mode.

**Walk-ins are registrations.** In open mode a member without a seat who checks in is recorded as
a confirmed registration with `walk_in = true`; a waitlisted member's own row becomes that walk-in.
There is one record per person and event, so the history, the exports and future certificates
(which point at a registration) need nothing else. The walk-in counts as a confirmed seat, which
is true in the room. Registration-required events refuse unregistered and waitlisted members as
before. The phone requirement is a registration rule and does not apply at the door.

**Member passes.** A member's pass is `ESSQU-P1.<member id>.<code>`, where the code is 128 bits of
sha256 over a private key (`private.member_pass_keys`, one random row created by the migration,
readable only by the routine owner), the member and the minute. Like event codes it is accepted
in its minute and the two after, so a screenshot soon stops working. `GET /v1/me/attendance-pass`
returns it with a QR that Core renders; the website shows it on the profile and on the event's
attendance page. Organizers with `registrations.manage` scan it from the dashboard (device camera,
or a handheld scanner typing into a field); it is recorded with method `pass` and the organizer as
the actor. An organizer cannot scan themselves in.

**Statistics and history.** The attendance list reports registered (confirmed, not walk-ins),
attended (everyone present), absent (registered, not checked in), walk-ins, waitlisted, the split
by method (event QR, member pass, manual) and the last check-in; it filters by registered and
walk-ins too. Exports are CSV (unchanged columns, plus `Admission` at the end) or Excel (`.xlsx`
of text cells, so no value is evaluated as a formula), and the audit records the format. The
history is the event's `attendance.*` audit rows, newest first, with the actor's member name (or
sign-in email for a dashboard account without a member record).

**Permissions are unchanged.** `registrations.view` reads (session state, statistics, list,
export, history); `registrations.manage` acts (settings, sessions, the live code, scanning, manual
attendance), each over the event's committee or society-wide. Chiefs and Assistant Chiefs receive
exactly their group's permissions (ADR 0027). The dashboard hides what the account cannot do; the
database checks every call again.

**Compatibility.** Old routine signatures keep working for the previous Core release:
`manage_event_checkin` delegates to the new `manage_attendance_session`, and
`list_event_attendance` gains an optional format.

## Consequences

- New audit actions: `attendance.settings_changed`, `attendance.walk_in`,
  `attendance.pass_scanned`. Session changes now include `pause` and `resume`.
- The dashboard's attendance page may use the camera (`Permissions-Policy: camera=(self)` on that
  path only); every other page still refuses it.
- `jsqr` is now a runtime dependency (the scanner's fallback where the browser has no
  `BarcodeDetector`); the version is unchanged.
- An organizer can no longer set a check-in window by minutes; they set the opening and closing
  times (an empty closing time is one hour after opening).
- Not built: certificates (they will point at the registration, walk-ins included), manual walk-in
  check-in of a member by email (organizers scan the pass instead), and rotating the pass key.
