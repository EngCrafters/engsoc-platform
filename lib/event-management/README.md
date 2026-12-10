Event enhancements follow ADR 0020 and unapplied migration 0028 (after 0027).
`server.ts` calls scoped private routines; `images.ts` uses the existing S3 signer
and a separate private `SUPABASE_S3_EVENT_BUCKET`. `PUBLIC_WEBSITE_ORIGIN` selects
the QR destination (default https://essqu.com). Phone values never enter public
DTOs, audit payloads or attendance exports. Runtime needs `app_runtime`, not postgres.

ADR 0032 (migration 0041): `attendance.ts` holds the pure attendance helpers (Oman-time
inputs, the member-pass format, history and scan wording); `xlsx.ts` writes the Excel export
without a dependency; `qr.ts` also renders member passes. Sessions, settings, passes and the
history are database routines called from `server.ts`.

`change-notices.ts` (ADR 0035) sends the date-change notices queued before migration 0052; since
then a new date or location is announced only when the organizer chooses to, through event
communications (`lib/event-comms/`, ADR 0042).

ADR 0047 (migration 0058): attendance belongs to a registration form. `AttendanceScope`
(`attendance.ts`) is an event or a form without one; `server.ts` calls the event's routine (a wrapper)
or the form's, `qr.ts` links to the matching website page, and `attendance-export.ts` writes the CSV
and Excel files for both export routes. The dashboard screen is `components/admin/attendance/`.
