import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0062 (ADR 0051): an optional end time, and schedule changes whatever the event's state,
// under the real restricted roles. Registration never reopens by itself, check-in is never revived,
// every change is audited with its administrator, and the readers follow the new times.
describe("event end time and schedule changes (0062, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const DAY = 86_400_000;
  const HOUR = 3_600_000;
  const tag = () => randomBytes(4).toString("hex");
  const at = (offset: number) => new Date(Date.now() + offset);
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `es-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`ES ${slug}`},${slug})`;
    return id;
  }
  async function manager(committeeId: string) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`es.${tag()}@example.org`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${id},'COMMITTEE_MANAGER',${committeeId},${id})`;
    return id;
  }
  const content = () => ({
    titleEn: `Schedule ${tag()}`,
    titleAr: null,
    descriptionEn: "A complete description.",
    descriptionAr: null,
  });
  const row = async (id: string) =>
    (
      await admin`SELECT event_date, ends_at, revision, capacity FROM public.events WHERE id = ${id}`
    )[0];
  const form = async (id: string) =>
    (
      await admin`SELECT id, closes_at, revision FROM private.registration_forms WHERE event_id = ${id}`
    )[0];
  async function event(
    actor: string,
    committeeId: string,
    start: Date,
    end: Date | null,
    publish = false
  ) {
    const created = await call("event_create", [
      actor,
      committeeId,
      content(),
      start,
      "Hall 4",
      null,
      end,
    ]);
    expect(created.code).toBe("SUCCESS");
    if (publish)
      expect(
        (await call("publish_event", [actor, created.eventId, 1])).code
      ).toBe("SUCCESS");
    return created.eventId as string;
  }
  /** The dashboard's edit with a new start and end; everything else as it is. */
  async function move(
    actor: string,
    id: string,
    start: Date,
    end: Date | null
  ) {
    const e = await row(id);
    const [text] =
      await admin`SELECT title_en, title_ar, description_en, description_ar FROM public.events WHERE id = ${id}`;
    return call("event_edit", [
      actor,
      id,
      e.revision,
      {
        titleEn: text.title_en,
        titleAr: text.title_ar,
        descriptionEn: text.description_en,
        descriptionAr: text.description_ar,
      },
      start,
      "Hall 4",
      e.capacity,
      end,
    ]);
  }
  async function guest(eventId: string) {
    const r = await call("register_for_event", [
      eventId,
      "Guest Attendee",
      `guest.${tag()}@example.org`,
      "register",
      `198.51.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200) + 1}`,
    ]);
    return r.code as string;
  }
  const availability = async (id: string) =>
    (await runtime`SELECT availability FROM private.get_public_event(${id})`)[0]
      ?.availability as string | undefined;

  let board = "";
  beforeAll(async () => {
    board = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${board},${`esb.${tag()}@example.org`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
  });

  it("keeps an optional end after the start, naming the field otherwise", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(62);
    const c = await committee();
    const own = await manager(c);
    const start = at(10 * DAY);
    const id = await event(own, c, start, new Date(start.getTime() + 2 * HOUR));
    expect((await row(id)).ends_at).toEqual(
      new Date(start.getTime() + 2 * HOUR)
    );
    const create = (end: Date) =>
      call("event_create", [own, c, content(), start, "Hall", null, end]);
    expect(await create(start)).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "endsAt",
      reason: "before_start",
    });
    expect(await create(new Date("2101-01-02T00:00:00+04:00"))).toMatchObject({
      field: "endsAt",
      reason: "out_of_range",
    });
    await expect(
      admin`UPDATE public.events SET ends_at = event_date - interval '1 hour' WHERE id = ${id}`
    ).rejects.toThrow(/events_end_after_start/);
    // Clearing the end is allowed.
    expect((await move(own, id, start, null)).code).toBe("SUCCESS");
    expect((await row(id)).ends_at).toBeNull();
  });

  it("keeps the duration when an older caller moves only the start", async () => {
    const c = await committee();
    const own = await manager(c);
    const start = at(10 * DAY);
    const id = await event(own, c, start, new Date(start.getTime() + 3 * HOUR));
    const e = await row(id);
    const later = new Date(start.getTime() + DAY);
    const [text] =
      await admin`SELECT title, description FROM public.events WHERE id = ${id}`;
    expect(
      (
        await call("edit_event", [
          own,
          id,
          e.revision,
          text.title,
          text.description,
          later,
          "Hall 4",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect((await row(id)).ends_at).toEqual(
      new Date(later.getTime() + 3 * HOUR)
    );
    const saved = await call("save_event", [
      own,
      id,
      null,
      (await row(id)).revision,
      content(),
      start,
      "Hall 4",
      null,
      null,
      false,
    ]);
    expect(saved.code).toBe("SUCCESS");
    expect((await row(id)).ends_at).toEqual(
      new Date(start.getTime() + 3 * HOUR)
    );
  });

  it("moves an event that has ended to a future date: records kept, registration stays closed until reopened", async () => {
    const c = await committee();
    const own = await manager(c);
    const id = await event(own, c, at(5 * DAY), null, true);
    expect(await guest(id)).toBe("SUCCESS");
    expect(await guest(id)).toBe("SUCCESS");
    const [first] =
      await admin`SELECT id FROM public.registrations WHERE event_id = ${id} ORDER BY registered_at LIMIT 1`;
    expect(
      (
        await call("record_manual_attendance", [
          own,
          id,
          first.id,
          true,
          "organizer_verified",
        ])
      ).code
    ).toBe("SUCCESS");
    // The event took place: started three days ago, ended after two hours.
    expect(
      (await move(own, id, at(-3 * DAY), at(-3 * DAY + 2 * HOUR))).code
    ).toBe("SUCCESS");
    expect(await availability(id)).toBe("closed");
    expect(await call("admin_event_options", [own, id])).toMatchObject({
      attendedCount: 1,
      certificateCount: 0,
      registration: { open: false, reason: "ended" },
    });

    // Moved to next week: everything kept, registration not reopened.
    const before =
      await admin`SELECT id, status, attended, checked_in_at FROM public.registrations WHERE event_id = ${id} ORDER BY id`;
    const moved = await move(own, id, at(7 * DAY), at(7 * DAY + 2 * HOUR));
    expect(moved).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: true,
    });
    expect(
      await admin`SELECT id, status, attended, checked_in_at FROM public.registrations WHERE event_id = ${id} ORDER BY id`
    ).toEqual(before);
    expect((await form(id)).closes_at).not.toBeNull();
    expect(await availability(id)).toBe("closed");
    expect(await guest(id)).not.toBe("SUCCESS");
    expect(await call("admin_event_options", [own, id])).toMatchObject({
      registration: { open: false, reason: "ended" },
    });
    const [audit] =
      await admin`SELECT actor_user_id, changes FROM private.uc02_audit
        WHERE event_id = ${id} AND action = 'event.rescheduled' ORDER BY occurred_at DESC LIMIT 1`;
    expect(audit.actor_user_id).toBe(own);
    expect(audit.changes).toMatchObject({
      registrations: 2,
      wasPast: true,
      nowPast: false,
      registrationKeptClosed: true,
    });
    expect(audit.changes.fromEnd).not.toBeNull();
    expect(audit.changes.toEnd).not.toBeNull();
    const [updated] = await admin`SELECT changes FROM private.uc02_audit
        WHERE event_id = ${id} AND action = 'event.updated' ORDER BY occurred_at DESC LIMIT 1`;
    expect(updated.changes.before.endsAt).not.toEqual(
      updated.changes.after.endsAt
    );

    // The organizer reopens it deliberately, in the form's settings.
    const f = await form(id);
    expect(
      (await call("form_save", [board, f.id, f.revision, { closesAt: null }]))
        .code
    ).toBe("SUCCESS");
    expect(await availability(id)).toBe("open");
    expect(await guest(id)).toBe("SUCCESS");
  });

  it("does not close a draft's registration, nor change a future event moved within the future", async () => {
    const c = await committee();
    const own = await manager(c);
    const draft = await event(own, c, at(-10 * DAY), null);
    expect(await move(own, draft, at(10 * DAY), null)).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: false,
    });
    expect((await form(draft)).closes_at).toBeNull();
    const upcoming = await event(own, c, at(4 * DAY), null, true);
    expect(await move(own, upcoming, at(9 * DAY), null)).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: false,
    });
    expect(await availability(upcoming)).toBe("open");
  });

  it("never revives check-in: closed and expired windows stay as they are, a scheduled one moves", async () => {
    const c = await committee();
    const own = await manager(c);
    const secret = () => randomBytes(32).toString("hex");
    const session = async (id: string) =>
      (
        await admin`SELECT is_open, opens_at, closes_at FROM private.event_checkin_sessions WHERE event_id = ${id}`
      )[0];

    // Closed by the organizer.
    const closed = await event(own, c, at(2 * DAY), null, true);
    expect(
      (
        await call("manage_attendance_session", [
          own,
          closed,
          "open",
          secret(),
          null,
          at(HOUR),
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("manage_attendance_session", [
          own,
          closed,
          "close",
          null,
          null,
          null,
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    const closedBefore = await session(closed);
    expect((await move(own, closed, at(20 * DAY), null)).code).toBe("SUCCESS");
    expect(await session(closed)).toEqual(closedBefore);

    // Expired: its closing time passed.
    const expired = await event(own, c, at(2 * DAY), null, true);
    expect(
      (
        await call("manage_attendance_session", [
          own,
          expired,
          "open",
          secret(),
          null,
          at(HOUR),
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    await admin`UPDATE private.event_checkin_sessions SET opens_at = now() - interval '2 hours',
      closes_at = now() - interval '1 hour' WHERE event_id = ${expired}`;
    const expiredBefore = await session(expired);
    expect((await move(own, expired, at(30 * DAY), null)).code).toBe("SUCCESS");
    expect(await session(expired)).toEqual(expiredBefore);

    // Scheduled ahead: moves with the event.
    const scheduled = await event(own, c, at(10 * DAY), null, true);
    const opens = at(10 * DAY - HOUR);
    expect(
      (
        await call("manage_attendance_session", [
          own,
          scheduled,
          "open",
          secret(),
          opens,
          new Date(opens.getTime() + 3 * HOUR),
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect((await move(own, scheduled, at(12 * DAY), null)).code).toBe(
      "SUCCESS"
    );
    expect((await session(scheduled)).opens_at.getTime()).toBeCloseTo(
      opens.getTime() + 2 * DAY,
      -3
    );
  });

  it("gives the end to the website, anon, event forms and emails", async () => {
    const c = await committee();
    const own = await manager(c);
    const start = at(6 * DAY);
    const end = new Date(start.getTime() + 90 * 60_000);
    const id = await event(own, c, start, end, true);
    const [options] =
      await runtime`SELECT ends_at FROM private.public_event_options(${[id]}::uuid[])`;
    expect(options.ends_at).toEqual(end);
    const anon = await admin.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE anon");
      return tx`SELECT ends_at FROM public.events WHERE id = ${id}`;
    });
    expect(anon).toEqual([{ ends_at: end }]);
    const [activity] =
      await admin`SELECT private.form_activity(f) AS a FROM private.registration_forms f WHERE f.event_id = ${id}`;
    expect(new Date(activity.a.endsAt)).toEqual(end);
    expect(await call("admin_event_options", [own, id])).toMatchObject({
      endsAt: expect.any(String),
      attendedCount: 0,
      registration: { open: true },
    });
  });
});
