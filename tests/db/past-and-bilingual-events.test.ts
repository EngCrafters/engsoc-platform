import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";
import { EVENT_COMM_KINDS, KIND_INFO } from "../../lib/event-comms/kinds";

// Migrations 0060 (ADR 0049: events with past, present or future dates) and 0061 (ADR 0050:
// bilingual titles and descriptions) under the real restricted roles: app_runtime calls the
// routines as Core does; the owner connection arranges fixtures and reads results.
describe("past dates and bilingual event content (0060, 0061, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    // Leave no due work for other suites.
    await admin`UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = now()
      WHERE status IN ('queued', 'sending')`;
    await admin`UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', lease_until = NULL
      WHERE status IN ('pending', 'sending')`;
    await close(admin, runtime);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const DAY = 86_400_000;
  const tag = () => randomBytes(4).toString("hex");
  const past = (days = 30) => new Date(Date.now() - days * DAY);
  const future = (days = 30) => new Date(Date.now() + days * DAY);
  async function call(fn: string, values: unknown[], db: Sql = runtime) {
    const rows = await db.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user() {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`pe.${tag()}@example.org`},now())`;
    return id;
  }
  async function member(email = `member.${tag()}@example.org`) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${id},${`Member ${tag()}`},${email})`;
    return { id, email };
  }
  async function committee() {
    const id = randomUUID();
    const slug = `pe-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`PE ${slug}`},${slug})`;
    return id;
  }
  async function manager(committeeId: string) {
    const id = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${id},'COMMITTEE_MANAGER',${committeeId},${board})`;
    return id;
  }
  async function grant(committeeId: string, keys: string[]) {
    const previous =
      (await call("get_permission_group", [board, committeeId, null]))
        .permissions ?? [];
    const r = await call("set_group_permissions", [
      board,
      committeeId,
      null,
      keys.map((key) => ({ key, scope: "own" })),
      previous,
      true,
      null,
    ]);
    expect(r.code).toBe("SUCCESS");
  }
  async function chief(committeeId: string) {
    const m = await member();
    const r = await call("assign_leadership", [
      board,
      m.id,
      committeeId,
      null,
      "chief",
      null,
    ]);
    expect(r.code).toBe("SUCCESS");
    return m.id;
  }
  const content = (extra: Record<string, unknown> = {}) => ({
    titleEn: `Workshop ${tag()}`,
    titleAr: null,
    descriptionEn: "A complete description.",
    descriptionAr: null,
    ...extra,
  });
  const revisionOf = async (id: string) =>
    (await admin`SELECT revision FROM public.events WHERE id = ${id}`)[0]
      .revision as number;
  const row = async (id: string) =>
    (
      await admin`SELECT title, title_en, title_ar, description, description_en, description_ar, status,
        capacity, event_date, revision FROM public.events WHERE id = ${id}`
    )[0];
  /** An event through the dashboard's routine, published when asked. */
  async function event(
    actor: string,
    committeeId: string,
    when: Date,
    options: {
      publish?: boolean;
      capacity?: number | null;
      text?: Record<string, unknown>;
    } = {}
  ) {
    const created = await call("event_create", [
      actor,
      committeeId,
      content(options.text),
      when,
      "Hall 3",
      options.capacity ?? null,
    ]);
    expect(created.code).toBe("SUCCESS");
    if (options.publish)
      expect(
        (await call("publish_event", [actor, created.eventId, 1])).code
      ).toBe("SUCCESS");
    return created.eventId as string;
  }
  async function edit(
    actor: string,
    id: string,
    changes: {
      text?: Record<string, unknown>;
      when?: Date;
      capacity?: number | null;
    }
  ) {
    const current = await row(id);
    return call("event_edit", [
      actor,
      id,
      current.revision,
      changes.text ?? {
        titleEn: current.title_en,
        titleAr: current.title_ar,
        descriptionEn: current.description_en,
        descriptionAr: current.description_ar,
      },
      changes.when ?? current.event_date,
      "Hall 3",
      changes.capacity === undefined ? current.capacity : changes.capacity,
    ]);
  }
  async function guest(eventId: string) {
    const email = `guest.${tag()}@example.org`;
    const result = await call("register_for_event", [
      eventId,
      "Guest Attendee",
      email,
      "register",
      `198.51.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200) + 1}`,
    ]);
    return { email, code: result.code as string };
  }
  const availability = async (id: string) =>
    (await runtime`SELECT availability FROM private.get_public_event(${id})`)[0]
      ?.availability as string | undefined;
  const add = (
    actor: string,
    id: string,
    name: string,
    email: string,
    attended: boolean
  ) => call("event_add_participant", [actor, id, name, email, attended]);

  let board = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
  });

  // -------------------------------------------------------------------------------------------
  // ADR 0049: past dates
  // -------------------------------------------------------------------------------------------

  it("creates and publishes an event dated in the past, listed under Past Events with registration closed", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(61);
    const c = await committee();
    const own = await manager(c);
    const id = await event(own, c, past(74), { publish: true });
    const [created] =
      await admin`SELECT changes FROM private.uc02_audit WHERE event_id = ${id} AND action = 'event.created'`;
    expect(created.changes.past).toBe(true);
    const [published] =
      await admin`SELECT changes FROM private.uc02_audit WHERE event_id = ${id} AND action = 'event.published'`;
    expect(published.changes).toMatchObject({
      fromStatus: "draft",
      past: true,
    });

    expect(await availability(id)).toBe("closed");
    const listed = async (period: string) =>
      (
        await runtime`SELECT id FROM private.list_public_events(${period}, NULL, NULL, 50)`
      ).map((r) => r.id);
    expect(await listed("past")).toContain(id);
    expect(await listed("upcoming")).not.toContain(id);
    // Nothing reopens it: no registration, no hold, no reopening.
    expect((await guest(id)).code).not.toBe("SUCCESS");
    expect(
      await admin`SELECT id FROM public.registrations WHERE event_id = ${id}`
    ).toHaveLength(0);
    expect(
      (await call("hold_event_full", [own, id, await revisionOf(id)])).code
    ).toBe("INVALID_TRANSITION");
    await admin`UPDATE public.events SET status = 'full' WHERE id = ${id}`;
    expect(
      await call("publish_event", [own, id, await revisionOf(id)])
    ).toMatchObject({ code: "INVALID_TRANSITION", reason: "event_started" });
  });

  it("names the field and reason of each refusal; only a mistyped year limits the date", async () => {
    const c = await committee();
    const own = await manager(c);
    const create = (
      text: Record<string, unknown>,
      when: Date,
      capacity: number | null = null
    ) => call("event_create", [own, c, text, when, "Hall", capacity]);
    expect(await create(content({ titleEn: " " }), past())).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "title",
      reason: "one_required",
    });
    expect(
      await create(content(), new Date("0026-09-28T10:00:00+04:00"))
    ).toMatchObject({ field: "eventDate", reason: "out_of_range" });
    expect(
      await create(content(), new Date("1980-01-01T00:00:00+04:00"))
    ).toMatchObject({ code: "SUCCESS" });
    expect(await create(content(), past(), 0)).toMatchObject({
      field: "capacity",
      reason: "min",
    });
    expect(
      await create(content({ titleAr: "ع".repeat(201) }), past())
    ).toMatchObject({ field: "titleAr", reason: "too_long" });
    expect(await create({ ...content(), extra: "x" }, past())).toMatchObject({
      field: "content",
      reason: "malformed",
    });
    // Publishing needs a description in at least one language.
    const bare = await create(content({ descriptionEn: null }), past());
    expect(await call("publish_event", [own, bare.eventId, 1])).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "description",
    });
  });

  it("moves an event with registrations into the past and back, keeping every record and the capacity rule", async () => {
    const c = await committee();
    const own = await manager(c);
    const id = await event(own, c, future(10), { publish: true });
    expect((await guest(id)).code).toBe("SUCCESS");
    expect((await guest(id)).code).toBe("SUCCESS");
    const confirmed = async () =>
      (
        await admin`SELECT count(*)::int AS n FROM public.registrations WHERE event_id = ${id} AND status = 'confirmed'`
      )[0].n;

    expect((await edit(own, id, { when: past(5) })).code).toBe("SUCCESS");
    expect(await confirmed()).toBe(2);
    expect(await availability(id)).toBe("closed");
    const [moved] =
      await admin`SELECT changes FROM private.uc02_audit WHERE event_id = ${id} AND action = 'event.rescheduled'`;
    expect(moved.changes).toMatchObject({
      registrations: 2,
      wasPast: false,
      nowPast: true,
    });

    // A past event's capacity may change, never below its confirmed registrations.
    expect(await edit(own, id, { capacity: 1 })).toMatchObject({
      code: "CAPACITY_BELOW_COUNT",
      field: "capacity",
      confirmed: 2,
    });
    expect((await edit(own, id, { capacity: 5 })).code).toBe("SUCCESS");
    // Back to the future: the records are untouched, and registration stays closed until an
    // organizer reopens it (ADR 0051; reopening is tested in event-schedule.test.ts).
    expect(await edit(own, id, { when: future(3) })).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: true,
    });
    expect(await availability(id)).toBe("closed");
    expect(await confirmed()).toBe(2);
  });

  it("keeps a past draft a draft in the dashboard and counts every event in exactly one bucket", async () => {
    const c = await committee();
    const own = await manager(c);
    const pastDraft = await event(own, c, past());
    const pastPublished = await event(own, c, past(), { publish: true });
    const futureDraft = await event(own, c, future());
    const futurePublished = await event(own, c, future(), { publish: true });
    const archived = await event(own, c, past(40), { publish: true });
    expect(
      (await call("archive_event", [own, archived, await revisionOf(archived)]))
        .code
    ).toBe("SUCCESS");
    const [counts] =
      await runtime`SELECT * FROM private.count_admin_events(${own}, ${c})`;
    expect(counts).toEqual({
      total_count: 5,
      draft_count: 2,
      review_count: 0,
      approved_count: 0,
      published_count: 1,
      full_count: 0,
      past_count: 1,
      archived_count: 1,
    });
    const list = async (filter: string) =>
      (
        await runtime`SELECT id FROM private.list_admin_events(${own}, ${c}, ${filter}, NULL, NULL, 21)`
      )
        .map((r) => r.id)
        .sort();
    expect(await list("draft")).toEqual([pastDraft, futureDraft].sort());
    expect(await list("past")).toEqual([pastPublished]);
    expect(await list("published")).toEqual([futurePublished]);
    expect(await list("all")).toHaveLength(4);
  });

  it("adds participants to a published event that has taken place: linked, attended, audited, never emailed", async () => {
    const c = await committee();
    const own = await manager(c);
    const id = await event(own, c, past(20), { publish: true, capacity: 3 });
    // Automatic confirmations are on for this event, yet an organizer-added participant gets none.
    const kind = "registration_confirmation";
    expect(
      (
        await call("event_comm_settings_save", [
          own,
          id,
          {
            kind,
            templateId: `0e000000-0000-4000-8000-0000000001${String(EVENT_COMM_KINDS.indexOf(kind) + 1).padStart(2, "0")}`,
            language: "both",
            recipients: KIND_INFO[kind].recipients,
            requestKey: randomUUID(),
            enabled: true,
          },
        ])
      ).code
    ).toBe("SUCCESS");
    const m = await member();

    const added = await add(
      own,
      id,
      "Salim Al Harthy",
      m.email.toUpperCase(),
      true
    );
    expect(added).toMatchObject({
      code: "SUCCESS",
      memberLinked: true,
      attended: true,
    });
    const [reg] =
      await admin`SELECT status, attended, checkin_method, checked_in_at, member_id, attendee_email, walk_in
        FROM public.registrations WHERE id = ${added.registrationId}`;
    expect(reg).toMatchObject({
      status: "confirmed",
      attended: true,
      checkin_method: "manual",
      member_id: m.id,
      attendee_email: m.email,
      walk_in: false,
    });
    expect(reg.checked_in_at).not.toBeNull();
    expect(
      (
        await admin`SELECT action FROM private.uc02_audit WHERE registration_id = ${added.registrationId}`
      )
        .map((a) => a.action)
        .sort()
    ).toEqual(["attendance.manual_confirmed", "registration.added"]);
    expect(
      await admin`SELECT id FROM private.email_campaigns WHERE event_id = ${id}`
    ).toHaveLength(0);

    // Not attended; a duplicate; a malformed email; another committee's manager.
    const absent = await add(
      own,
      id,
      "Guest Absent",
      `absent.${tag()}@example.org`,
      false
    );
    expect(absent).toMatchObject({
      code: "SUCCESS",
      attended: false,
      memberLinked: false,
    });
    expect(await add(own, id, "Again", m.email, false)).toMatchObject({
      code: "ALREADY_REGISTERED",
      field: "email",
    });
    expect(await add(own, id, "Bad", "not-an-email", false)).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "email",
      reason: "invalid",
    });
    const stranger = await manager(await committee());
    expect(
      (await add(stranger, id, "X", `x.${tag()}@example.org`, false)).code
    ).toBe("NOT_FOUND");
    // Capacity applies: 3 seats, 2 taken, then full.
    expect(
      (await add(own, id, "Third", `third.${tag()}@example.org`, false)).code
    ).toBe("SUCCESS");
    expect(
      await add(own, id, "Fourth", `fourth.${tag()}@example.org`, false)
    ).toMatchObject({
      code: "EVENT_FULL",
      capacity: 3,
    });

    // Only published events that have started: a past draft, an upcoming event, an archived one.
    expect(
      await add(
        own,
        await event(own, c, past()),
        "D",
        `d.${tag()}@example.org`,
        false
      )
    ).toMatchObject({
      code: "INVALID_TRANSITION",
      reason: "not_published",
    });
    expect(
      await add(
        own,
        await event(own, c, future(), { publish: true }),
        "U",
        `u.${tag()}@example.org`,
        false
      )
    ).toMatchObject({ code: "INVALID_TRANSITION", reason: "not_started" });

    // Attendance of the added people, and certificates for the past event, work as for any event.
    expect(
      (
        await call("record_manual_attendance", [
          own,
          id,
          absent.registrationId,
          true,
          "organizer_verified",
        ])
      ).code
    ).toBe("SUCCESS");
  });

  it("needs attendance.record to add someone as attended", async () => {
    const c = await committee();
    const id = await event(board, c, past(), { publish: true });
    await grant(c, ["registrations.manage", "events.view"]);
    const lead = await chief(c);
    expect(
      await add(lead, id, "Present", `p.${tag()}@example.org`, true)
    ).toMatchObject({
      code: "FORBIDDEN",
      field: "attended",
    });
    expect(
      (await add(lead, id, "Registered", `r.${tag()}@example.org`, false)).code
    ).toBe("SUCCESS");
  });

  it("counts a published past event once in its year of the annual record, and not while a draft", async () => {
    const c = await committee();
    const year = async () =>
      Number(
        (
          await admin`SELECT events FROM private.statistics_year_counts(1985, 1985)`
        )[0].events
      );
    const before = await year();
    const id = await event(board, c, new Date("1985-06-01T10:00:00+04:00"));
    expect(await year()).toBe(before);
    expect((await call("publish_event", [board, id, 1])).code).toBe("SUCCESS");
    expect(await year()).toBe(before + 1);
    // Archived events took place: still counted, once.
    expect(
      (await call("archive_event", [board, id, await revisionOf(id)])).code
    ).toBe("SUCCESS");
    expect(await year()).toBe(before + 1);
  });

  // -------------------------------------------------------------------------------------------
  // ADR 0050: English and Arabic content
  // -------------------------------------------------------------------------------------------

  it("saves English, Arabic or both, keeps title and description as the display text, and audits each language", async () => {
    const c = await committee();
    const own = await manager(c);
    const both = await event(own, c, future(), {
      text: {
        titleEn: "Robotics Night",
        titleAr: "ليلة الروبوتات",
        descriptionEn: "Build a robot.",
        descriptionAr: "ابنِ روبوتًا.",
      },
    });
    expect(await row(both)).toMatchObject({
      title: "Robotics Night",
      title_en: "Robotics Night",
      title_ar: "ليلة الروبوتات",
      description: "Build a robot.",
      description_ar: "ابنِ روبوتًا.",
    });
    const arabic = await event(own, c, future(), {
      text: {
        titleEn: "",
        titleAr: " ورشة هندسية ",
        descriptionEn: null,
        descriptionAr: "وصف",
      },
    });
    expect(await row(arabic)).toMatchObject({
      title: "ورشة هندسية",
      title_en: null,
      title_ar: "ورشة هندسية",
      description: "وصف",
      description_en: null,
    });

    // One language changes: a new revision, audited per language.
    const r1 = await revisionOf(both);
    expect(
      (
        await edit(own, both, {
          text: {
            titleEn: "Robotics Night",
            titleAr: "أمسية الروبوتات",
            descriptionEn: "Build a robot.",
            descriptionAr: "ابنِ روبوتًا.",
          },
        })
      ).code
    ).toBe("SUCCESS");
    expect(await revisionOf(both)).toBe(r1 + 1);
    const [updated] =
      await admin`SELECT changes FROM private.uc02_audit WHERE event_id = ${both} AND action = 'event.updated' ORDER BY id DESC LIMIT 1`;
    expect(updated.changes.before.titleAr).toBe("ليلة الروبوتات");
    expect(updated.changes.after.titleAr).toBe("أمسية الروبوتات");
    // The same text again changes nothing.
    expect((await edit(own, both, {})).code).toBe("SUCCESS");
    expect(await revisionOf(both)).toBe(r1 + 1);
    // Clearing the English: the Arabic becomes the display text. Clearing both titles: refused.
    expect(
      (
        await edit(own, both, {
          text: {
            titleEn: null,
            titleAr: "أمسية الروبوتات",
            descriptionEn: null,
            descriptionAr: "ابنِ روبوتًا.",
          },
        })
      ).code
    ).toBe("SUCCESS");
    expect(await row(both)).toMatchObject({
      title: "أمسية الروبوتات",
      description: "ابنِ روبوتًا.",
    });
    expect(
      await edit(own, both, {
        text: {
          titleEn: "",
          titleAr: "",
          descriptionEn: null,
          descriptionAr: null,
        },
      })
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "title" });

    // The display text can never drift from the languages.
    await expect(
      admin`UPDATE public.events SET title = 'Drifted' WHERE id = ${both}`
    ).rejects.toThrow(/events_title_languages/);

    // The single-language routines keep the Arabic of an Arabic-only event they read back.
    const current = await row(arabic);
    expect(
      (
        await call("edit_event", [
          own,
          arabic,
          current.revision,
          current.title,
          current.description,
          current.event_date,
          "Hall 9",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await row(arabic)).toMatchObject({
      title_en: null,
      title_ar: "ورشة هندسية",
    });
    const legacy = await call("create_event", [
      own,
      c,
      "Legacy title",
      "Legacy text.",
      future(),
      null,
      null,
    ]);
    expect(await row(legacy.eventId)).toMatchObject({
      title_en: "Legacy title",
      title_ar: null,
    });

    // The dashboard's save, with cover and phone requirement, in both languages.
    const saved = await call("save_event", [
      own,
      null,
      c,
      null,
      content({ titleAr: "ندوة" }),
      past(),
      "Hall 1",
      null,
      null,
      true,
    ]);
    expect(saved.code).toBe("SUCCESS");
    expect(await row(saved.eventId)).toMatchObject({ title_ar: "ندوة" });
  });

  it("reads both languages: the website's options, anon, event forms, the member's events and email names", async () => {
    const c = await committee();
    const own = await manager(c);
    const text = {
      titleEn: "Robotics Night",
      titleAr: "ليلة الروبوتات",
      descriptionEn: "Build a robot.",
      descriptionAr: "ابنِ روبوتًا.",
    };
    const published = await event(own, c, past(), { publish: true, text });
    const draft = await event(own, c, future(), { text });

    expect(
      await runtime`SELECT id, title_en, title_ar, description_en, description_ar
        FROM private.public_event_options(${[published, draft]}::uuid[])`
    ).toEqual([
      {
        id: published,
        title_en: "Robotics Night",
        title_ar: "ليلة الروبوتات",
        description_en: "Build a robot.",
        description_ar: "ابنِ روبوتًا.",
      },
    ]);

    // ADR 0054: the organising committee's Arabic name comes from the database, null without one,
    // and a rename in the dashboard reads at once.
    const committeeAr = async () =>
      (
        await runtime`SELECT committee_name_ar FROM private.public_event_options(${[published]}::uuid[])`
      )[0].committee_name_ar;
    expect(await committeeAr()).toBeNull();
    await admin`UPDATE public.committees SET name_ar = 'لجنة الدعم والخدمات اللوجستية' WHERE id = ${c}`;
    expect(await committeeAr()).toBe("لجنة الدعم والخدمات اللوجستية");
    await admin`UPDATE public.committees SET name_ar = 'لجنة الدعم والاسناد' WHERE id = ${c}`;
    expect(await committeeAr()).toBe("لجنة الدعم والاسناد");

    // anon reads the language columns of published events only, like title and description.
    const anonRows = await admin.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE anon");
      return tx`SELECT id, title_ar FROM public.events WHERE id IN (${published}, ${draft})`;
    });
    expect(anonRows).toEqual([{ id: published, title_ar: "ليلة الروبوتات" }]);
    await expect(
      admin.begin(async (tx) => {
        await tx.unsafe("SET LOCAL ROLE anon");
        await tx`SELECT capacity FROM public.events WHERE id = ${published}`;
      })
    ).rejects.toThrow();

    // The event's registration form carries both titles; email names follow them.
    const [form] =
      await admin`SELECT private.form_context(f) AS context, private.form_title(f) AS title,
        private.form_activity_names(f) AS names
        FROM private.registration_forms f WHERE f.event_id = ${published}`;
    expect(form.context.title).toEqual({
      en: "Robotics Night",
      ar: "ليلة الروبوتات",
    });
    expect(form.title).toEqual({ en: "Robotics Night", ar: "ليلة الروبوتات" });
    expect(form.names).toEqual({ en: "Robotics Night", ar: "ليلة الروبوتات" });

    // The member's own events give both titles.
    const m = await member();
    expect((await add(own, published, "Member", m.email, true)).code).toBe(
      "SUCCESS"
    );
    const mine = await call("list_own_registrations", [m.id]);
    expect(mine.registrations).toEqual([
      expect.objectContaining({
        eventId: published,
        title: "Robotics Night",
        titleEn: "Robotics Night",
        titleAr: "ليلة الروبوتات",
      }),
    ]);

    // The dashboard's event options carry the four texts.
    expect(await call("admin_event_options", [own, published])).toMatchObject(
      text
    );

    // An Arabic-only event: its form title has an empty English text, as a form's own does,
    // so copying the form works; the email names have no English.
    const arabic = await event(own, c, past(), {
      publish: true,
      text: {
        titleEn: null,
        titleAr: "ورشة",
        descriptionEn: null,
        descriptionAr: "وصف",
      },
    });
    const [arabicForm] =
      await admin`SELECT f.id, private.form_title(f) AS title, private.form_activity_names(f) AS names
        FROM private.registration_forms f WHERE f.event_id = ${arabic}`;
    expect(arabicForm.title).toEqual({ en: "", ar: "ورشة" });
    expect(arabicForm.names).toEqual({ en: null, ar: "ورشة" });
    const copy = await call("form_duplicate", [board, arabicForm.id]);
    expect(copy.code).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT title_en, title_ar FROM private.registration_forms WHERE id = ${copy.id}`
      )[0]
    ).toEqual({ title_en: "", title_ar: "نسخة من ورشة" });
  });
});
