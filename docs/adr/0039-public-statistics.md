# 0039 — Public statistics, the annual record and the public leadership sections

Status: accepted (owner request, 2026-12-01). Related: migration `0049_public_statistics`; the
website's home page (`/`) and About page (`/about`). Builds on ADR 0027 (permissions), ADR 0034
(the public leadership tree) and ADR 0038 (rosters).

## Context

The website's figures were demonstration values (`content/stats.ts`, labelled "Demo figure"), its
annual chart on `/about` used sample numbers (`content/platform/record.ts`), and the home and About
leadership sections named people from a static file. The owner asked for:

1. Home: members, website visitors, projects and events, live.
2. Home and About: the Board Administration committee's current leaders (names, photographs,
   titles) from the appointment system, following appointments, replacements and revocations.
3. About: events, projects, members and leadership members, and the annual chart from real events
   and projects, with history managed in the dashboard.
4. A dashboard section, **Statistics Management — إدارة الإحصائيات**, with, for each statistic,
   the calculated value, the historical contribution, the public value, its source, last update and
   visibility; modes Automatic, Manual, Combined and Hidden; an annual table from the foundation
   year to now (correct, mark unknown, hide, note, restore); per-page display controls (sections,
   order, visibility, English and Arabic labels, the chart); preview before publishing; no
   redeployment; delegated permissions; audit.

Unknown history must never be shown as zero or invented, and historical and platform figures must
not be counted twice.

## Decision

### What each statistic counts (Automatic)

| Key        | Platform records                                                                                        | Date used for a cutoff |
| ---------- | ------------------------------------------------------------------------------------------------------- | ---------------------- |
| `members`  | Rows of `public.members` (members and graduates)                                                        | `created_at`           |
| `events`   | Events published or full (`status` `published`/`full`), archived ones included: they took place         | `event_date`           |
| `projects` | Published projects (`published_revision` set)                                                           | `created_at`           |
| `leaders`  | Distinct members with an active Chief or Assistant Chief appointment in a live committee or active team | `appointed_at`         |
| `visitors` | Counted visits (below)                                                                                  | the visit's day        |

### Modes and double counting

Each statistic has one mode: **Automatic** (the platform count), **Manual** (an entered value
replaces it), **Combined** (a verified historical value plus the platform count) or **Hidden** (not
published anywhere). Combined needs the date the historical value covers up to (`historicalUntil`);
the platform part then counts only records **after** that date, so nothing is counted twice. The
owner's example: 100 events up to 2026-09-01 plus 40 platform events after it is 140; a legacy
event dated before the cutoff is part of the 100, not the 40.

### The annual record

The chart shows events (as "activities") and projects per year, from the foundation year (2000,
editable) to the current year. Each year and statistic is **automatic** (the platform's count for
that year: events by `event_date`, projects by their content's `year`, else the year created),
**manual** (an entered figure replaces the platform's for that year) or **unknown** (shown as
unknown, never as zero, and contributing nothing). A statistic or a whole year can be hidden from
the chart; each year can carry a note. Restoring automatic removes the year's entry. The chart is a
record of years; the totals above follow their own mode.

### One configuration, drafted, previewed and published

The configuration is one validated JSON document in `private.public_statistics_config`, with a
draft and a published copy:

- `statistics.<key>`: `mode`, `manual`, `historical`, `historicalUntil`, `note`;
- `pages.home` and `pages.about`: `enabled`, ordered `items` (`key`, `visible`, `label.en`,
  `label.ar`, empty for the website's own wording), and for About `chart`;
- `history`: `foundationYear` and `years` (only the years that differ from automatic).

Editing changes the draft (with a revision, so two editors cannot overwrite each other); the
dashboard shows the draft's figures and a preview of both pages; **Publish** makes the draft public,
**Discard** returns it to what is published. The website reads the published view through
`GET /v1/statistics` (shared at the edge for 30 seconds), so changes need no redeployment. Hidden
statistics, hidden items and disabled sections are left out of the answer, so the website never
leaves an empty card or gap; a hidden year is left out of the chart.

### Website visitors

The website reports a visit once per browser per day (`POST /v1/visits`, from the page, not from
bots or link previews). Core keeps only a count per day: the visitor is recognised for that day by
a hash of the address and browser with a salt that changes every day, and the hashes and salts are
deleted after two days. No address, cookie or personal data is stored. The figure counts daily
visits from 2026-12-01; earlier figures from other analytics can be added with Combined.

### Leadership sections

The home page's leadership tree and the About page's structure drawing show the Board
Administration committee's current leaders from `GET /v1/leadership` (ADR 0034): the Chief at the
top, then every other leader of the committee and its teams, each with their position (and team)
as the title and their photo while appointed. The layout follows the number of leaders; with none
appointed, the section says so and names nobody. The About page's figures include `leaders`.

### Permissions and audit

Two permissions in a new **Public statistics** area: `statistics.view` (see the section) and
`statistics.manage` (edit, publish, discard). Board Administration and Technical hold both; any
committee or team can be given them on the Permissions page (society-wide). Saving a draft,
publishing and discarding are audited (`statistics.draft_saved` with the sections changed,
`statistics.published`, `statistics.draft_discarded`) and appear in the administration activity.

## Consequences

- The demonstration figures and the sample record leave the website; without Core the sections
  are not shown rather than shown with invented numbers.
- Visitors start at zero on 2026-12-01 unless a historical value is combined.
- Deploy order: 0049, then Core, then the website.
- Status: implemented and tested locally; 0049 applied to staging on 2026-12-01 with the owner's authorization (backup `staging-pre-0049-20261201-224511`; pre-flight all checks; one transaction with its history row, 7.0 s; post-flight 7 of 7). Production, and deploying, need the owner's approval.
