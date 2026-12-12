// Database schema for the Engineering Society platform.
//
// This file began with Technical_Blueprint.pdf, Part 2 (Full data model,
// v1.0). Later UC-02 migrations and ADR 0012 supersede its access model.
// If you need a field that isn't here, update the ER diagram first (open a
// short ADR note), then add it here. Don't add a column that isn't backed by
// a decision, see UC-01_Deep_Dive.pdf, Part 2 for why.
//
// Phase note: committees, events, registrations, and certificates are built
// in Phase 1 and 2. archiveItems is Phase 3. mentorshipConnections is Phase 4,
// the table is defined now so the schema doesn't need to change later, but
// no UI or logic touches it until Phase 4 actually starts.
//
// Runs on Supabase Postgres. `members.id` matches Supabase Auth's user id
// (auth.users.id), authentication itself is handled by Supabase Auth, not
// modeled as a table here.

import {
  pgTable,
  pgSchema,
  text,
  integer,
  smallint,
  boolean,
  timestamp,
  uuid,
  pgEnum,
  inet,
  index,
  uniqueIndex,
  check,
  primaryKey,
  jsonb,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const memberStatus = pgEnum("member_status", ["member", "graduate"]);
export const eventStatus = pgEnum("event_status", [
  "draft",
  "published",
  "full",
]);
export const archiveType = pgEnum("archive_type", ["project", "magazine"]);
export const archiveSource = pgEnum("archive_source", ["native", "migrated"]);
export const mentorshipStatus = pgEnum("mentorship_status", [
  "requested",
  "confirmed",
]);
export const registrationStatus = pgEnum("registration_status", [
  "confirmed",
  "waitlisted",
  "superseded",
  // ADR 0046 (0056): awaiting review (no seat), declined, and withdrawn by the member.
  "pending",
  "rejected",
  "withdrawn",
]);
export const administrativeAccessLevel = pgEnum("administrative_access_level", [
  "COMMITTEE_MANAGER",
  "BOARD_ADMIN",
  "TECHNICAL",
]);

// ---------------------------------------------------------------------------
// Minimal stub for Supabase's own auth.users table — we don't own or manage
// this schema, we only need to reference its primary key for FKs (committee
// grants, event flag/approval actors, audit actor). See UC-02_Data_and_Security.md
// section 4. Supabase's platform already creates this table: any
// `drizzle-kit generate` output that includes CREATE TABLE "auth"."users"
// must have that one statement removed before the migration is applied
// anywhere except a from-scratch disposable rehearsal database.
// ---------------------------------------------------------------------------
const authSchema = pgSchema("auth");
export const authUsers = authSchema.table("users", {
  id: uuid("id").primaryKey(),
});

// private schema — server-routine-only objects, never exposed through
// PostgREST. See UC-02_Data_and_Security.md section 5.
export const privateSchema = pgSchema("private");

// ADR 0020/0022: forced RLS, executor-only policy. No runtime/browser table grants.
// A missing row means closed. The secret never leaves the database: routines
// derive each minute's check-in code from it, so every organizer screen shows
// the same code; replacing the secret revokes all outstanding codes.
// ADR 0047 (0058): the session belongs to a registration form; an event's to
// its form. event_id is derived from the form by a trigger (null without one).
// ADR 0032: the row also holds the event's attendance settings. mode is
// registration_required (default) or open; opens_at schedules a session (at
// most 30 days ahead, 12 hours long); paused_at pauses it. A closed session
// keeps its mode and clears its times. Codes work only while live.
export const eventCheckinSessions = privateSchema.table(
  "event_checkin_sessions",
  {
    formId: uuid("form_id").primaryKey(), // private.registration_forms, cascade
    eventId: uuid("event_id")
      .unique("event_checkin_sessions_event_key")
      .references(() => events.id),
    isOpen: boolean("is_open").notNull().default(false),
    closesAt: timestamp("closes_at", { withTimezone: true }),
    codeSecret: text("code_secret"),
    mode: text("mode").notNull().default("registration_required"),
    opensAt: timestamp("opens_at", { withTimezone: true }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "event_checkin_sessions_open_check",
      sql`NOT ${table.isOpen} OR (${table.closesAt} IS NOT NULL AND ${table.codeSecret} IS NOT NULL)`
    ),
    check(
      "event_checkin_sessions_code_secret_check",
      sql`${table.codeSecret} IS NULL OR ${table.codeSecret} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "event_checkin_sessions_mode_check",
      sql`${table.mode} IN ('open', 'registration_required')`
    ),
    check(
      "event_checkin_sessions_window_check",
      sql`${table.opensAt} IS NULL OR ${table.closesAt} IS NULL OR ${table.opensAt} < ${table.closesAt}`
    ),
    check(
      "event_checkin_sessions_closed_check",
      sql`${table.isOpen} OR (${table.opensAt} IS NULL AND ${table.pausedAt} IS NULL)`
    ),
  ]
);

// ADR 0032: the private key member passes are derived from (one row). Forced
// RLS, executor-only policy, no runtime or browser grants: a pass is
// sha256(key, member, minute), issued and verified inside the database.
export const memberPassKeys = privateSchema.table("member_pass_keys", {
  id: smallint("id").primaryKey(),
  secret: text("secret").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ADR 0022: the signed-in registration limiter (per member, ten minutes).
// Executor-only, forced RLS; rows older than an hour are purged as they age.
export const memberRegistrationAttempts = privateSchema.table(
  "member_registration_attempts",
  {
    memberId: uuid("member_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    index("member_registration_attempts_member_idx").on(
      table.memberId,
      table.createdAt
    ),
    index("member_registration_attempts_created_idx").on(table.createdAt),
  ]
);

// ---------------------------------------------------------------------------
// Member — the central record. Every other table connects back to this one.
// See UC-01. Open decisions on email domain restriction, university_id
// format, and whether year/major are required at registration are tracked
// in UC-01_Deep_Dive.pdf, Part 2 — resolve those before loosening the rules
// below.
//
// id matches auth.users.id from Supabase Auth (one-to-one), so login and
// profile stay linked without a separate foreign key table.
// ---------------------------------------------------------------------------
export const members = pgTable(
  "members",
  {
    id: uuid("id").primaryKey(), // = auth.users.id
    fullName: text("full_name").notNull(),
    email: text("email").notNull().unique(), // compared case-insensitively in app code
    // ADR 0025: no longer collected at registration, so new members have none.
    // Existing student IDs stay; uniqueness still applies where present.
    universityId: text("university_id").unique(),
    year: integer("year"),
    major: text("major"),
    status: memberStatus("status").notNull().default("member"),
    // ADR 0025: references to private.membership_categories and
    // private.institutions (stable ids; labels live there). A listed
    // institution or a typed name, never both. Written only by activation and
    // the member's own profile routine; NULL means not recorded.
    category: text("category"),
    institutionId: text("institution_id"),
    institutionName: text("institution_name"),
    // ADR 0020: private E.164 phone; own-profile routines only, no browser grants.
    phone: text("phone"),
    // ADR 0023: changed only through own-profile routines, never a browser grant.
    // The photo is a key in the private member-photo bucket, served to its owner
    // alone; interests are at most four of the website's skill ids.
    photoKey: text("photo_key"),
    interests: text("interests").array(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "members_phone_check",
      sql`${table.phone} IS NULL OR ${table.phone} ~ '^\\+[1-9][0-9]{6,14}$'`
    ),
  ]
);

// ---------------------------------------------------------------------------
// Committee — who is allowed to publish events. Backs role-based access
// (NFR-03) via Supabase Row Level Security policies keyed on this table.
// ---------------------------------------------------------------------------
export const committees = pgTable("committees", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  slug: text("slug").unique(), // null only for isolated legacy rows; authorization uses id
});

// ---------------------------------------------------------------------------
// Administrative access — one row per Auth user, independent of Member.
// An active manager has exactly one committee_id; Board and Technical have
// global application scope and a null committee_id. Technical authority is
// explicit, never inferred from any committee: the former Technical Team
// committee was removed by migration 0046 (ADR 0037) and the level stayed.
// See ADR 0012 and ACCESS_CONTROL.md. Revocation retains the row and audit.
//
// Access rule (migration 0016): in-app Board/Manager changes use the audited
// change_administrative_access routine, callable only through app_runtime.
// Technical changes use the separate audited Technical-access routine. Neither
// runtime login has direct INSERT/UPDATE access. Authenticated browser users
// may SELECT only their own access row.
// ---------------------------------------------------------------------------
export const administrativeAccess = pgTable(
  "administrative_access",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id),
    committeeId: uuid("committee_id").references(() => committees.id),
    accessLevel: administrativeAccessLevel("access_level")
      .notNull()
      .default("COMMITTEE_MANAGER"),
    grantedAt: timestamp("granted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    grantedBy: uuid("granted_by")
      .notNull()
      .references(() => authUsers.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => authUsers.id),
  },
  (table) => [
    primaryKey({ columns: [table.userId] }),
    index("administrative_access_committee_user_idx").on(
      table.committeeId,
      table.userId
    ),
    check(
      "administrative_access_revocation_consistency",
      sql`${table.revokedAt} IS NOT NULL OR ${table.revokedBy} IS NULL`
    ),
    check(
      "administrative_access_scope_check",
      sql`(${table.accessLevel} = 'COMMITTEE_MANAGER') = (${table.committeeId} IS NOT NULL)`
    ),
  ]
);

// ---------------------------------------------------------------------------
// Event — one thing on the calendar. See UC-02.
//
// RLS (see docs/UC-02_Data_and_Security.md section 7, superseding
// docs/adr/0006 as of M2): `anon` may SELECT rows where status IN
// ('published','full') and archived_at IS NULL, public columns only.
// `authenticated` SELECT follows live Technical/Board/global or exact Manager
// committee scope (ADR 0012). All writes go through the
// private routines below, never a direct table UPDATE from anon/authenticated.
//
// review_required/flagged_by/approved_by/approved_at/approved_revision are
// the review state (ADR 0012): a different active Board or Technical actor
// approves the current revision. A manager cannot approve; self-approval is
// denied. Editing review-relevant fields clears approval and makes the editor
// the current review subject.
// ---------------------------------------------------------------------------
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Display text (ADR 0050): title_en, otherwise title_ar; description likewise. Constraints
    // events_title_languages / events_description_languages keep them equal to the language
    // columns; non-language-aware readers (certificates, exports, lists) use these.
    title: text("title").notNull(),
    description: text("description"),
    // ADR 0050: each language optional, at least one title. anon may SELECT them on published,
    // non-archived events (the row policy above), like title and description.
    titleEn: text("title_en"),
    titleAr: text("title_ar"),
    descriptionEn: text("description_en"),
    descriptionAr: text("description_ar"),
    eventDate: timestamp("event_date", { withTimezone: true }).notNull(),
    // ADR 0051: optional, after the start; public like the start.
    endsAt: timestamp("ends_at", { withTimezone: true }),
    location: text("location"),
    coverImageKey: text("cover_image_key"),
    phoneRequired: boolean("phone_required").notNull().default(false),
    // ADR 0053: how people register: internal (the event's ESSQU form), external (the link), email
    // (the address) or none. The link and address are kept when the method changes. Not granted to
    // anon: Core's API gives them out only while registration is open.
    registrationMethod: text("registration_method")
      .notNull()
      .default("internal"),
    registrationUrl: text("registration_url"),
    registrationEmail: text("registration_email"),
    committeeId: uuid("committee_id")
      .notNull()
      .references(() => committees.id),
    status: eventStatus("status").notNull().default("draft"),
    capacity: integer("capacity"), // NEW (M2): null = unlimited
    revision: integer("revision").notNull().default(1), // NEW (M2): optimistic concurrency
    archivedAt: timestamp("archived_at", { withTimezone: true }), // NEW (M2)
    reviewRequired: boolean("review_required").notNull().default(false), // NEW (O-01)
    flaggedBy: uuid("flagged_by").references(() => authUsers.id), // NEW (O-01)
    approvedBy: uuid("approved_by").references(() => authUsers.id), // NEW (O-01)
    approvedAt: timestamp("approved_at", { withTimezone: true }), // NEW (O-01)
    approvedRevision: integer("approved_revision"), // NEW (O-01)
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("events_committee_date_idx").on(
      table.committeeId,
      table.eventDate,
      table.id
    ),
    index("events_public_discovery_idx")
      .on(table.eventDate, table.id)
      .where(
        sql`${table.archivedAt} IS NULL AND ${table.status} IN ('published','full')`
      ),
    check(
      "events_cover_key_check",
      sql`${table.coverImageKey} IS NULL OR ${table.coverImageKey} ~ '^event-covers/[0-9a-f-]{36}\\.(jpg|png|webp)$'`
    ),
    check(
      "events_title_bounds",
      sql`${table.title} = btrim(${table.title}) AND char_length(${table.title}) BETWEEN 1 AND 200`
    ),
    check(
      "events_description_bounds",
      sql`${table.description} IS NULL OR char_length(${table.description}) <= 10000`
    ),
    check(
      "events_title_en_bounds",
      sql`${table.titleEn} IS NULL OR (${table.titleEn} = btrim(${table.titleEn}) AND char_length(${table.titleEn}) BETWEEN 1 AND 200)`
    ),
    check(
      "events_title_ar_bounds",
      sql`${table.titleAr} IS NULL OR (${table.titleAr} = btrim(${table.titleAr}) AND char_length(${table.titleAr}) BETWEEN 1 AND 200)`
    ),
    check(
      "events_description_en_bounds",
      sql`${table.descriptionEn} IS NULL OR (char_length(btrim(${table.descriptionEn})) >= 1 AND char_length(${table.descriptionEn}) <= 10000)`
    ),
    check(
      "events_description_ar_bounds",
      sql`${table.descriptionAr} IS NULL OR (char_length(btrim(${table.descriptionAr})) >= 1 AND char_length(${table.descriptionAr}) <= 10000)`
    ),
    check(
      "events_title_languages",
      sql`(${table.titleEn} IS NULL AND ${table.titleAr} IS NULL) OR ${table.title} = coalesce(${table.titleEn}, ${table.titleAr})`
    ),
    check(
      "events_description_languages",
      sql`(${table.titleEn} IS NULL AND ${table.titleAr} IS NULL) OR ${table.description} IS NOT DISTINCT FROM coalesce(${table.descriptionEn}, ${table.descriptionAr})`
    ),
    check(
      "events_location_bounds",
      sql`${table.location} IS NULL OR char_length(${table.location}) <= 500`
    ),
    check(
      "events_end_after_start",
      sql`${table.endsAt} IS NULL OR ${table.endsAt} > ${table.eventDate}`
    ),
    check(
      "events_registration_method_check",
      sql`${table.registrationMethod} IN ('internal', 'external', 'email', 'none')`
    ),
    // http or https, a real host, no credentials, spaces or characters that need escaping.
    check(
      "events_registration_url_check",
      sql`${table.registrationUrl} IS NULL OR (char_length(${table.registrationUrl}) <= 2000 AND ${table.registrationUrl} ~* '^https?://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})(:[0-9]{1,5})?([/?#][]a-z0-9._~:/?#[@!$&''()*+,;=%-]*)?$')`
    ),
    // One address, safe in a mailto link.
    check(
      "events_registration_email_check",
      sql`${table.registrationEmail} IS NULL OR (char_length(${table.registrationEmail}) <= 254 AND ${table.registrationEmail} ~* '^[a-z0-9_%+''-]+(\\.[a-z0-9_%+''-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$')`
    ),
    check(
      "events_registration_target_check",
      sql`(${table.registrationMethod} <> 'external' OR ${table.registrationUrl} IS NOT NULL) AND (${table.registrationMethod} <> 'email' OR ${table.registrationEmail} IS NOT NULL)`
    ),
    check(
      "events_published_requires_description",
      sql`${table.status} = 'draft' OR (${table.description} IS NOT NULL AND char_length(btrim(${table.description})) > 0)`
    ),
    check("events_capacity_positive", sql`${table.capacity} > 0`),
    check("events_revision_positive", sql`${table.revision} > 0`),
    check(
      "events_review_state",
      sql`(${table.reviewRequired} = true AND ${table.flaggedBy} IS NOT NULL) OR (${table.reviewRequired} = false AND ${table.flaggedBy} IS NULL AND ${table.approvedBy} IS NULL AND ${table.approvedAt} IS NULL AND ${table.approvedRevision} IS NULL)`
    ),
    check(
      "events_approval_all_or_nothing",
      sql`(${table.approvedBy} IS NULL AND ${table.approvedAt} IS NULL AND ${table.approvedRevision} IS NULL) OR (${table.approvedBy} IS NOT NULL AND ${table.approvedAt} IS NOT NULL AND ${table.approvedRevision} IS NOT NULL)`
    ),
    check(
      "events_no_self_approval",
      sql`${table.approvedBy} IS NULL OR ${table.flaggedBy} IS NULL OR ${table.approvedBy} <> ${table.flaggedBy}`
    ),
  ]
);

// ---------------------------------------------------------------------------
// Registration — joins Member + Event. The busiest table in the system:
// registration, attendance, and (indirectly) certificates all pass through
// here. See UC-02 and UC-03.
//
// memberId is nullable on purpose: UC-02 (event registration) is being built
// before UC-01 (member profiles), so a registration must be able to exist
// with no Member row yet. attendeeName/attendeeEmail capture who the person
// is in that case. When UC-01 ships, a person will be able to link past
// registrations to their new profile (likely matched by email) — that
// linking flow isn't built yet. See CLAUDE.md, "Current build decision" and
// docs/adr/0004-nullable-member-id-on-registration.md. Any code reading
// memberId must handle the null case (certificate generation, attendance
// display, etc.) — don't assume it's always present.
//
// RLS (see docs/UC-02_Data_and_Security.md sections 6/7, superseding
// docs/adr/0006 as of M2): direct anon/authenticated table access is DENY
// on every operation. The only public write path is the private
// register_for_event routine (D07: never a raw anon INSERT again — closes
// the rate-limit bypass ADR 0005 identified). `authenticated` may SELECT
// rows whose event is in their current committee grant.
//
// status/superseded_by (NEW, M2) implement the required waitlist (P06) and
// legacy-duplicate preservation without deleting rows: exactly one active
// (confirmed or waitlisted) row exists per (event_id, lower(btrim(email))),
// enforced by the partial unique index below, independent of app checks.
// ---------------------------------------------------------------------------
export const registrations = pgTable(
  "registrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: uuid("member_id").references(() => members.id),
    // ADR 0046 (0057): set exactly for a registration of an event's form; a
    // standalone or project form's registrations have none.
    eventId: uuid("event_id").references(() => events.id),
    // ADR 0046: the registration form (private.registration_forms) and the
    // published version whose questions this registration answered. Answers,
    // teams and files live in private tables, read through routines.
    formId: uuid("form_id").notNull(),
    formVersion: integer("form_version").notNull(),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // ADR 0047 (0058): the organizers' completion mark, set on a confirmed
    // response (forms.review). It never changes or blocks a status.
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by"),
    attendeeName: text("attendee_name").notNull(),
    attendeeEmail: text("attendee_email").notNull(),
    attendeePhone: text("attendee_phone"), // private guest phone; no public projection
    status: registrationStatus("status").notNull().default("confirmed"), // NEW (M2)
    supersededBy: uuid("superseded_by").references(
      (): AnyPgColumn => registrations.id
    ), // NEW (M2): self-FK, preserves legacy duplicates without deleting rows
    attended: boolean("attended").notNull().default(false),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true }),
    // ADR 0022: how attendance was recorded: the member's QR scan or an
    // organizer (audited with a fixed reason). Null when not attended.
    // ADR 0032 adds 'pass': an organizer scanned the member's own pass.
    checkinMethod: text("checkin_method"),
    // ADR 0032: admitted at the door under open attendance without a prior
    // registration (or from the waitlist). A walk-in is a confirmed row, so
    // attendance, history and certificates keep one record per person.
    walkIn: boolean("walk_in").notNull().default(false),
    registeredAt: timestamp("registered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "registrations_checkin_method_check",
      sql`${table.checkinMethod} IS NULL OR ${table.checkinMethod} IN ('qr', 'manual', 'pass')`
    ),
    check(
      "registrations_completed_by_check",
      sql`${table.completedBy} IS NULL OR ${table.completedAt} IS NOT NULL`
    ),
    check(
      "registrations_walk_in_check",
      sql`NOT ${table.walkIn} OR ${table.status} <> 'waitlisted'`
    ),
    check(
      "registrations_checkin_method_attended_check",
      sql`${table.checkinMethod} IS NULL OR ${table.attended}`
    ),
    uniqueIndex("registrations_active_event_email_idx")
      .on(table.eventId, table.attendeeEmail)
      .where(sql`${table.status} IN ('confirmed','waitlisted')`),
    uniqueIndex("registrations_active_event_member_idx")
      .on(table.eventId, table.memberId)
      .where(
        sql`${table.memberId} IS NOT NULL AND ${table.status} IN ('confirmed','waitlisted')`
      ),
    uniqueIndex("registrations_active_form_email_idx")
      .on(table.formId, table.attendeeEmail)
      .where(sql`${table.status} IN ('pending','confirmed','waitlisted')`),
    uniqueIndex("registrations_active_form_member_idx")
      .on(table.formId, table.memberId)
      .where(
        sql`${table.memberId} IS NOT NULL AND ${table.status} IN ('pending','confirmed','waitlisted')`
      ),
    index("registrations_form_order_idx").on(
      table.formId,
      table.status,
      table.registeredAt,
      table.id
    ),
    index("registrations_event_status_fifo_idx").on(
      table.eventId,
      table.status,
      table.registeredAt,
      table.id
    ),
    check(
      "registrations_attendee_phone_check",
      sql`${table.attendeePhone} IS NULL OR ${table.attendeePhone} ~ '^\\+[1-9][0-9]{6,14}$'`
    ),
    check(
      "registrations_superseded_consistency",
      sql`(${table.status} = 'superseded') = (${table.supersededBy} IS NOT NULL)`
    ),
    check(
      "registrations_no_self_supersede",
      sql`${table.supersededBy} IS NULL OR ${table.supersededBy} <> ${table.id}`
    ),
    check(
      "registrations_email_canonical",
      sql`${table.attendeeEmail} = lower(btrim(${table.attendeeEmail})) AND char_length(${table.attendeeEmail}) <= 254`
    ),
    check(
      "registrations_name_bounds",
      sql`char_length(btrim(${table.attendeeName})) BETWEEN 1 AND 200`
    ),
  ]
);

// ---------------------------------------------------------------------------
// Certificate — the original ER diagram's placeholder (UC-04): points to
// Registration only. Nothing writes it. Certificates are issued as
// private.issued_certificates (ADR 0033, migration 0042), which can also be
// for projects, individuals and people without a registration; see
// docs/reference/database-schema.md. The table is kept because an existing
// row still blocks deleting its event; removing it needs its own decision.
// ---------------------------------------------------------------------------
export const certificates = pgTable("certificates", {
  id: uuid("id").primaryKey().defaultRandom(),
  registrationId: uuid("registration_id")
    .notNull()
    .unique()
    .references(() => registrations.id),
  issuedAt: timestamp("issued_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  certificateUrl: text("certificate_url").notNull(), // Supabase Storage object URL
});

// ---------------------------------------------------------------------------
// Archive item — Phase 3. See UC-05 and UC-06. driveBackupUrl is nullable on
// purpose: only items migrated from Drive fill it in.
// ---------------------------------------------------------------------------
export const archiveItems = pgTable("archive_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  type: archiveType("type").notNull(),
  year: integer("year").notNull(),
  team: text("team"),
  fileUrl: text("file_url").notNull(), // Supabase Storage object URL
  uploadedBy: uuid("uploaded_by")
    .notNull()
    .references(() => members.id),
  source: archiveSource("source").notNull().default("native"),
  driveBackupUrl: text("drive_backup_url"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ADR 0021: private working projects and immutable public snapshots. All tables
// below have FORCE RLS with a routine-owner-only policy; no raw browser/runtime
// table grants. Members see only their own records; Society Affairs and existing
// Board/Technical review them. Public routines return only published snapshots.
// archive_items is the historical file archive stub, not a second project source.
export const projects = privateSchema.table(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id),
    committeeId: uuid("committee_id")
      .notNull()
      .references(() => committees.id),
    content: jsonb("content").notNull().default({}),
    revision: integer("revision").notNull().default(1),
    status: text("status").notNull().default("draft"),
    approvedRevision: integer("approved_revision"),
    publishedRevision: integer("published_revision"),
    publishedContent: jsonb("published_content"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("projects_member_updated_idx").on(
      t.memberId,
      t.updatedAt.desc(),
      t.id
    ),
    index("projects_status_updated_idx").on(t.status, t.updatedAt.desc(), t.id),
    check("projects_revision_check", sql`${t.revision}>0`),
    check(
      "projects_status_check",
      sql`${t.status} IN ('draft','submitted','under_review','approved','rejected','changes_requested')`
    ),
    check(
      "projects_check",
      sql`(${t.publishedRevision} IS NULL)=(${t.publishedContent} IS NULL)`
    ),
    check(
      "projects_check1",
      sql`${t.approvedRevision} IS NULL OR (${t.status}='approved' AND ${t.approvedRevision}=${t.revision})`
    ),
    check(
      "projects_content_check",
      sql`octet_length(${t.content}::text)<=65536`
    ),
    check(
      "projects_published_content_check",
      sql`${t.publishedContent} IS NULL OR octet_length(${t.publishedContent}::text)<=65536`
    ),
  ]
);
export const projectMedia = privateSchema.table(
  "project_media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    objectKey: text("object_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("project_media_project_idx").on(t.projectId),
    check(
      "project_media_object_key_check",
      sql`${t.objectKey} ~ '^project-images/[0-9a-f-]{36}\\.(jpg|png|webp)$'`
    ),
  ]
);
export const projectHistory = privateSchema.table(
  "project_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => authUsers.id),
    revision: integer("revision").notNull(),
    action: text("action").notNull(),
    feedback: text("feedback"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("project_history_project_idx").on(t.projectId, t.occurredAt, t.id),
    check(
      "project_history_feedback_check",
      sql`char_length(${t.feedback})<=2000`
    ),
    check(
      "project_history_action_check",
      sql`${t.action} IN ('created','saved','submitted','under_review','approved','rejected','changes_requested','published','unpublished','media_added','media_removed')`
    ),
  ]
);

// ---------------------------------------------------------------------------
// Registration attempt — abuse protection for the public registration form,
// nothing else. Not part of the ER diagram's domain model (it doesn't
// represent a real-world thing, just a request log), but still a real table
// so it needs the same write-it-down treatment. See UC-02 and
// docs/adr/0005-registration-rate-limiting.md.
//
// One row per registration attempt (successful or not). The Server Action
// counts rows for an IP in the last 10 minutes before deciding whether to
// allow another one. No cleanup job exists yet — this table grows
// unbounded until one is added; see the ADR's Consequences section.
// ---------------------------------------------------------------------------
export const registrationAttempts = pgTable(
  "registration_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ipAddress: inet("ip_address").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("registration_attempts_ip_created_idx").on(
      table.ipAddress,
      table.createdAt
    ),
    // ADR 0022: the limiter purges attempts older than an hour as they age.
    index("registration_attempts_created_idx").on(table.createdAt),
  ]
);

// ---------------------------------------------------------------------------
// Mentorship connection — Phase 4. Not built yet. Defined here only so the
// schema is stable ahead of time. See UC-07.
// ---------------------------------------------------------------------------
export const mentorshipConnections = pgTable("mentorship_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  graduateId: uuid("graduate_id")
    .notNull()
    .references(() => members.id),
  memberId: uuid("member_id")
    .notNull()
    .references(() => members.id),
  status: mentorshipStatus("status").notNull().default("requested"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---------------------------------------------------------------------------
// UC-02 audit — permanent, append-only history of every domain mutation and
// grant change (P09, NFR-01/02). Lives in the private schema: never exposed
// through PostgREST, readable only by the owner-scoped server routine. See
// UC-02_Data_and_Security.md section 5. Immutable-append is enforced by
// revoking runtime UPDATE/DELETE/TRUNCATE in the security-foundation
// migration, not by anything Drizzle can express here.
// ---------------------------------------------------------------------------
export const uc02Audit = privateSchema.table(
  "uc02_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // No foreign key since 0046 (ADR 0037): an audit row keeps a removed
    // committee's id as a plain reference, as rows of deleted events do (ADR 0024).
    committeeId: uuid("committee_id"),
    eventId: uuid("event_id").references(() => events.id),
    registrationId: uuid("registration_id").references(() => registrations.id),
    actorKind: text("actor_kind").notNull(),
    actorUserId: uuid("actor_user_id").references(() => authUsers.id),
    action: text("action").notNull(),
    changes: jsonb("changes").notNull(),
  },
  (table) => [
    index("uc02_audit_event_idx").on(table.eventId, table.occurredAt, table.id),
    index("uc02_audit_committee_idx").on(
      table.committeeId,
      table.occurredAt,
      table.id
    ),
    check(
      "uc02_audit_actor_kind_check",
      sql`${table.actorKind} IN ('anonymous','authenticated','maintenance','migration')`
    ),
    check(
      "uc02_audit_actor_user_required",
      sql`(${table.actorKind} IN ('authenticated','maintenance')) = (${table.actorUserId} IS NOT NULL)`
    ),
    check(
      "uc02_audit_action_check",
      sql`${table.action} IN (
        'event.created','event.updated','event.published','event.held',
        'event.reopened','event.archived','event.restored',
        'event.review_flagged','event.review_unflagged','event.approved','event.review_rejected',
        'registration.created','registration.waitlisted','registration.promoted',
        'registration.superseded','grant.activated','grant.revoked',
        'access.granted','access.reassigned','access.revoked','access.technical_changed',
        'registrations.exported','history.imported'
      )`
    ),
  ]
);
