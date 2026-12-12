# Admin UI

These components compose the protected UC-02 committee workspace: shell,
event list, filters, pagination, counts, lifecycle controls, scoped
registration operations, and resilient loading/error/empty states. Attendee
data appears only on the event registration screens.

The shell follows shadcn's dashboard-01 layout (inset sidebar, header with
breadcrumb, `AdminPageHeader` on every page); the Settings dialog follows
sidebar-13. Lists are tables, filters are tabs, and statuses stay monochrome.

Motion is limited to short feedback and spatial transitions.
`AdminPreferencesProvider` (`preferences.tsx`) honors the user's reduced-motion
preference and stores Settings > Appearance density/motion choices in this
browser's localStorage only.

`account-sections.tsx` (the `/admin/account` tabs and the Settings dialog) shows
identity, active committee scope, permissions, password recovery, and sign-out. `NoAccessState`
explains missing committee access and offers sign-out. Neither exposes
grant/revoke or other maintenance controls; the shell always labels the user
"Committee manager", never "Owner".

Long editors (an event, a form's settings) are built from `EditorSection` (a titled group of fields
across the full width, `editor-section.tsx`) and `SaveBar` (the sticky bar with the saved or
unsaved state and the save button, `save-bar.tsx`), on a page marked `data-page-width="wide"`.
`ConflictAlert` offers to reload when someone else saved first; what was typed stays until then.
