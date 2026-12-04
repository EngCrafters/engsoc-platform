import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0044 (ADR 0035) under the real restricted roles: moving an event with registrations,
// its notices and audit, and the Email Centre's four permissions with their scopes. app_runtime
// calls the routines exactly as Core does; the owner connection only arranges fixtures.
describe("rescheduling and Email Centre permissions (0044, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    // Leave no due work for other suites.
    await admin`UPDATE private.event_change_notices SET status = 'superseded', lease_until = NULL
      WHERE status IN ('pending', 'sending')`;
    await admin`UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = now()
      WHERE status IN ('queued', 'sending')`;
    await admin`UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', lease_until = NULL
      WHERE status IN ('pending', 'sending')`;
    await close(admin, runtime);
  });

  const tag = () => randomBytes(4).toString("hex");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  async function call(fn: string, values: unknown[], db: Sql = runtime) {
    const rows = await db.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function user() {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`r.${tag()}@example.org`},now())`;
    return id;
  }
  async function member(fields: Record<string, unknown> = {}) {
    const id = await user();
    await admin`INSERT INTO public.members ${admin({
      id,
      full_name: `Resched ${tag()}`,
      email: `member.${tag()}@example.org`,
      major: "civil",
      category: "industry_professional",
      ...fields,
    })}`;
    return id;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `rs-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`RS ${slug}`},${slug})`;
    return id;
  }
  const grant = async (
    committeeId: string,
    permissions: { key: string; scope: "all" | "own" }[]
  ) => {
    const previous =
      (await call("get_permission_group", [board, committeeId, null]))
        .permissions ?? [];
    const result = await call("set_group_permissions", [
      board,
      committeeId,
      null,
      permissions,
      previous,
      true,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
  };
  async function leader(committeeId: string, position = "chief") {
    const id = await member();
    const result = await call("assign_leadership", [
      board,
      id,
      committeeId,
      null,
      position,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
    return id;
  }

  let board = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
  });

  // -------------------------------------------------------------------------------------------
  // 1. Rescheduling
  // -------------------------------------------------------------------------------------------
  const DAY = 86_400_000;
  async function publishedEvent(committeeId: string, days = 10) {
    const id = randomUUID();
    await admin`INSERT INTO public.events(id,title,description,event_date,committee_id,status)
      VALUES(${id},${`Workshop ${tag()}`},'A complete description.',${new Date(Date.now() + days * DAY)},${committeeId},'published')`;
    return id;
  }
  const eventRow = async (id: string) =>
    (
      await admin`SELECT event_date, revision FROM public.events WHERE id = ${id}`
    )[0] as { event_date: Date; revision: number };
  /** Saves the event's details through the dashboard's routine, with a new date. */
  async function move(actor: string, eventId: string, to: Date) {
    const e = await eventRow(eventId);
    return call("save_event_details", [
      actor,
      eventId,
      null,
      e.revision,
      "Moved workshop",
      "A complete description.",
      to,
      null,
      null,
      null,
      false,
    ]);
  }
  const notices = async (eventId: string) =>
    admin`SELECT registration_id, email, status, previous_date, new_date, change_id, skip_reason
      FROM private.event_change_notices WHERE event_id = ${eventId} ORDER BY created_at, email`;
  async function guest(eventId: string, intent = "register") {
    const email = `guest.${tag()}@example.org`;
    const result = await call("register_for_event", [
      eventId,
      "Guest Attendee",
      email,
      intent,
      `198.51.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200) + 1}`,
    ]);
    expect(result.code).toBe("SUCCESS");
    return { email, id: result.registrationId as string };
  }

  it("moves an event with registrations, keeps every record, notifies each participant once and audits the move", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const original = (await eventRow(eventId)).event_date;
    const confirmed = await guest(eventId);
    const second = await guest(eventId);
    const cancelled = await guest(eventId);
    await admin`UPDATE public.registrations SET status = 'superseded', superseded_by = ${confirmed.id} WHERE id = ${cancelled.id}`;
    const before = await admin`SELECT * FROM public.registrations
        WHERE event_id = ${eventId} ORDER BY id`;

    const to = new Date(Date.now() + 20 * DAY);
    const result = await move(board, eventId, to);
    expect(result).toMatchObject({ code: "SUCCESS", eventId, notices: 2 });
    expect((await eventRow(eventId)).event_date.getTime()).toBe(to.getTime());
    // Every registration exactly as it was: same rows, statuses, attendance and identities.
    expect(
      await admin`SELECT * FROM public.registrations
        WHERE event_id = ${eventId} ORDER BY id`
    ).toEqual(before);
    const queued = await notices(eventId);
    expect(queued.map((n) => n.email).sort()).toEqual(
      [confirmed.email, second.email].sort()
    );
    for (const n of queued) {
      expect(n.status).toBe("pending");
      expect(n.previous_date.getTime()).toBe(original.getTime());
      expect(n.new_date.getTime()).toBe(to.getTime());
    }
    const [audit] =
      await admin`SELECT actor_user_id, changes FROM private.uc02_audit
        WHERE event_id = ${eventId} AND action = 'event.rescheduled'`;
    expect(audit.actor_user_id).toBe(board);
    expect(audit.changes).toMatchObject({
      registrations: 2,
      notices: 2,
      changeId: queued[0].change_id,
    });
    expect(new Date(audit.changes.from).getTime()).toBe(original.getTime());
    // The ordinary edit audit still records before and after.
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit
          WHERE event_id = ${eventId} AND action = 'event.updated'`
      )[0].n
    ).toBeGreaterThanOrEqual(1);
  });

  it("replaces unsent notices on a second move and sends nothing when the date returns to what participants know", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const original = (await eventRow(eventId)).event_date;
    await guest(eventId);
    const first = new Date(Date.now() + 15 * DAY);
    const second = new Date(Date.now() + 16 * DAY);
    expect((await move(board, eventId, first)).notices).toBe(1);
    expect((await move(board, eventId, second)).notices).toBe(1);
    let rows = await notices(eventId);
    expect(rows.map((r) => r.status)).toEqual(["superseded", "pending"]);
    // Never told of the first move, so the notice is from the original date.
    expect(rows[1].previous_date.getTime()).toBe(original.getTime());
    expect(rows[1].new_date.getTime()).toBe(second.getTime());
    // Back to the original before anything was sent: nobody needs a notice.
    const back = await move(board, eventId, original);
    expect(back).toMatchObject({ code: "SUCCESS", notices: 0 });
    rows = await notices(eventId);
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(0);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit
          WHERE event_id = ${eventId} AND action = 'event.rescheduled'`
      )[0].n
    ).toBe(3);
  });

  it("sends through leases: one claim, idempotent completion, skips for suppressed and cancelled, retries then fails", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const ok = await guest(eventId);
    const suppressed = await guest(eventId);
    const leaving = await guest(eventId);
    await admin`INSERT INTO private.email_suppressions(email, reason) VALUES(${suppressed.email}, 'bounced')`;
    const to = new Date(Date.now() + 25 * DAY);
    expect((await move(board, eventId, to)).notices).toBe(3);
    await admin`UPDATE public.registrations SET status = 'superseded', superseded_by = ${ok.id} WHERE id = ${leaving.id}`;
    // Only this event's notices are due (others belong to other suites' events, left as they are).
    await admin`UPDATE private.event_change_notices SET next_attempt_at = now() + interval '1 day'
      WHERE event_id <> ${eventId} AND status = 'pending'`;
    const claim = await call("event_change_notice_claim", [10, 60]);
    expect(claim.code).toBe("SUCCESS");
    const mine = claim.notices.filter((n: Result) => n.eventId === eventId);
    expect(mine.map((n: Result) => n.email)).toEqual([ok.email]);
    expect(mine[0]).toMatchObject({ attempt: 1, title: "Moved workshop" });
    // A second worker gets nothing: the notice is leased.
    expect(
      (await call("event_change_notice_claim", [10, 60])).notices.filter(
        (n: Result) => n.eventId === eventId
      )
    ).toHaveLength(0);
    expect(
      (await call("event_change_notice_complete", [mine[0].id, "sent", null]))
        .code
    ).toBe("SUCCESS");
    // A late duplicate answer changes nothing.
    expect(
      (await call("event_change_notice_complete", [mine[0].id, "sent", null]))
        .code
    ).toBe("NOT_LEASED");
    const rows = await notices(eventId);
    const by = new Map(rows.map((r) => [r.email, r]));
    expect(by.get(ok.email)).toMatchObject({ status: "sent" });
    expect(by.get(suppressed.email)).toMatchObject({
      status: "skipped",
      skip_reason: "suppressed",
    });
    expect(by.get(leaving.email)).toMatchObject({
      status: "skipped",
      skip_reason: "not_registered",
    });

    // A participant told of this date is told of the next one from it, not from the original.
    const later = new Date(Date.now() + 26 * DAY);
    expect((await move(board, eventId, later)).notices).toBe(2);
    const fresh = (await notices(eventId)).filter(
      (r) => r.status === "pending"
    );
    const told = fresh.find((r) => r.email === ok.email)!;
    expect(told.previous_date.getTime()).toBe(to.getTime());

    // Temporary failures back off, then give up after five attempts.
    const id = (
      await admin`SELECT id FROM private.event_change_notices WHERE event_id = ${eventId}
        AND email = ${ok.email} AND status = 'pending'`
    )[0].id;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await admin`UPDATE private.event_change_notices SET next_attempt_at = now() WHERE id = ${id}`;
      const got = (await call("event_change_notice_claim", [10, 60])).notices;
      expect(got.map((n: Result) => n.id)).toContain(id);
      await call("event_change_notice_complete", [id, "retry", "busy"]);
    }
    const [final] =
      await admin`SELECT status, attempts, last_error FROM private.event_change_notices WHERE id = ${id}`;
    expect(final).toMatchObject({ status: "failed", attempts: 5 });
  });

  it("supersedes a claimed notice whose event moved again, and keeps a started event's date locked", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    await guest(eventId);
    await move(board, eventId, new Date(Date.now() + 30 * DAY));
    // The date drifts without a notice (as a concurrent change would): the stale notice is not sent.
    await admin`UPDATE public.events SET event_date = event_date + interval '1 hour' WHERE id = ${eventId}`;
    await admin`UPDATE private.event_change_notices SET next_attempt_at = now() + interval '1 day'
      WHERE event_id <> ${eventId} AND status = 'pending'`;
    const got = (await call("event_change_notice_claim", [10, 60])).notices;
    expect(got.filter((n: Result) => n.eventId === eventId)).toHaveLength(0);
    expect((await notices(eventId)).map((r) => r.status)).toEqual([
      "superseded",
    ]);

    const started = await publishedEvent(c, 1);
    await admin`UPDATE public.events SET event_date = now() - interval '1 hour' WHERE id = ${started}`;
    expect(
      (await move(board, started, new Date(Date.now() + 5 * DAY))).code
    ).toBe("INVALID_TRANSITION");
    expect((await move(board, eventId, new Date(Date.now() - DAY))).code).toBe(
      "VALIDATION_ERROR"
    );
  });

  it("moves a scheduled check-in session with the event, but never a live one", async () => {
    const c = await committee();
    const scheduled = await publishedEvent(c);
    const live = await publishedEvent(c);
    const secret = () => randomBytes(32).toString("hex");
    const opens = new Date(Date.now() + 9 * DAY);
    const closes = new Date(opens.getTime() + 3_600_000);
    expect(
      (
        await call("manage_attendance_session", [
          board,
          scheduled,
          "open",
          secret(),
          opens,
          closes,
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("manage_attendance_session", [
          board,
          live,
          "open",
          secret(),
          null,
          new Date(Date.now() + 3_600_000),
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    const liveBefore = (
      await admin`SELECT opens_at, closes_at FROM private.event_checkin_sessions WHERE event_id = ${live}`
    )[0];
    const shift = 2 * DAY;
    const scheduledDate = (await eventRow(scheduled)).event_date;
    await move(board, scheduled, new Date(scheduledDate.getTime() + shift));
    await move(board, live, new Date(Date.now() + 12 * DAY));
    const [s] =
      await admin`SELECT opens_at, closes_at FROM private.event_checkin_sessions WHERE event_id = ${scheduled}`;
    expect(s.opens_at.getTime()).toBe(opens.getTime() + shift);
    expect(s.closes_at.getTime()).toBe(closes.getTime() + shift);
    expect(
      (
        await admin`SELECT opens_at, closes_at FROM private.event_checkin_sessions WHERE event_id = ${live}`
      )[0]
    ).toEqual(liveBefore);
    const [audit] =
      await admin`SELECT changes FROM private.uc02_audit WHERE event_id = ${scheduled} AND action = 'event.rescheduled'`;
    expect(audit.changes.checkinSessionMoved).toBe(true);
  });

  it("lets only the event's editors move it, shows the summary to its viewers, and keeps notices private", async () => {
    const c = await committee();
    const other = await committee();
    const eventId = await publishedEvent(c);
    await guest(eventId);
    const outsider = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${outsider},'COMMITTEE_MANAGER',${other},${board})`;
    const own = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${own},'COMMITTEE_MANAGER',${c},${board})`;
    expect(
      (await move(outsider, eventId, new Date(Date.now() + 40 * DAY))).code
    ).toBe("NOT_FOUND");
    expect(await notices(eventId)).toHaveLength(0);
    expect(
      (await move(own, eventId, new Date(Date.now() + 40 * DAY))).notices
    ).toBe(1);
    const summary = await call("event_change_notice_summary", [own, eventId]);
    expect(summary).toMatchObject({
      code: "SUCCESS",
      reschedules: 1,
      counts: { waiting: 1, sent: 0, failed: 0, skipped: 0 },
    });
    expect(
      (await call("event_change_notice_summary", [outsider, eventId])).code
    ).toBe("NOT_FOUND");
    await expect(
      runtime`SELECT * FROM private.event_change_notices`
    ).rejects.toThrow();
    await expect(
      runtime.unsafe(
        "SELECT private.event_queue_change_notices($1, $2, now(), now() + interval '1 day', $3)",
        [eventId, randomUUID(), own]
      )
    ).rejects.toThrow();
  });

  // -------------------------------------------------------------------------------------------
  // 2. Email Centre permissions
  // -------------------------------------------------------------------------------------------
  const draft = (actor: string, committeeId: string | null, audience = {}) =>
    call("email_save_campaign", [
      actor,
      null,
      null,
      {
        language: "en",
        subjectEn: "News",
        bodyEn: "Hello {{name}}",
        audience,
        committeeId,
      },
    ]);
  const template = (actor: string) =>
    call("email_save_template", [
      actor,
      null,
      null,
      { name: `T ${tag()}`, subjectEn: "S", bodyEn: "B" },
    ]);

  it("has the Email Centre permissions; Board Administration holds all of them society-wide", async () => {
    const rows =
      await admin`SELECT key, scopable FROM private.permission_catalog WHERE key LIKE 'email.%' ORDER BY sort_order`;
    expect(rows).toEqual([
      { key: "email.view", scopable: true },
      { key: "email.compose", scopable: true },
      { key: "email.send", scopable: true },
      { key: "email.manage", scopable: false },
      // 0051 (ADR 0041).
      { key: "email.templates", scopable: true },
      { key: "email.templates_publish", scopable: true },
      { key: "email.audience_society", scopable: false },
      { key: "email.audience_events", scopable: true },
      { key: "email.history", scopable: true },
    ]);
    for (const key of rows.map((r) => r.key as string))
      expect(
        (
          await admin`SELECT private.has_permission(${board}::uuid, ${key}) AS ok`
        )[0].ok
      ).toBe(true);
  });

  it("enforces each permission separately: view reads, compose writes drafts, send queues, manage keeps templates", async () => {
    const viewC = await committee();
    const composeC = await committee();
    const sendC = await committee();
    const manageC = await committee();
    await grant(viewC, [{ key: "email.view", scope: "all" }]);
    // Society campaigns also need Society-wide recipients (0051, ADR 0041).
    await grant(composeC, [
      { key: "email.compose", scope: "all" },
      { key: "email.audience_society", scope: "all" },
    ]);
    await grant(sendC, [
      { key: "email.send", scope: "all" },
      { key: "email.audience_society", scope: "all" },
    ]);
    await grant(manageC, [{ key: "email.manage", scope: "all" }]);
    const viewer = await leader(viewC);
    const composer = await leader(composeC);
    const sender = await leader(sendC);
    const manager = await leader(manageC);
    const recipient = await member();
    const roster = await committee();
    await admin`INSERT INTO private.committee_members(committee_id, member_id) VALUES(${roster}, ${recipient})`;

    // Viewing: lists, details and previews, but never a change.
    const mine = await draft(composer, null, { committees: [roster] });
    expect(mine.code).toBe("SUCCESS");
    expect(
      (await call("email_list_campaigns", [viewer, 0])).campaigns.map(
        (x: Result) => x.id
      )
    ).toContain(mine.id);
    const seen = await call("email_get_campaign", [viewer, mine.id]);
    expect(seen.abilities).toEqual({
      edit: false,
      send: false,
      cancel: false,
      templates: false,
      // 0051 (ADR 0041): each needs its own permission, which a view-only group lacks.
      history: false,
      events: false,
      society: false,
    });
    expect(
      (
        await call("email_audience_preview", [
          viewer,
          { committees: [roster] },
          null,
          0,
          null,
        ])
      ).count
    ).toBe(1);
    expect((await draft(viewer, null)).code).toBe("FORBIDDEN");
    expect((await call("email_search_members", [viewer, "Resched"])).code).toBe(
      "FORBIDDEN"
    );
    expect(
      (await call("email_queue_campaign", [viewer, mine.id, 1, 1])).code
    ).toBe("FORBIDDEN");

    // Composing: drafts and tests, never the queue.
    expect(
      (await call("email_get_campaign", [composer, mine.id])).abilities
    ).toMatchObject({ edit: true, send: false });
    expect(
      (await call("email_record_test", [composer, mine.id, "accepted"])).code
    ).toBe("SUCCESS");
    expect(
      (await call("email_queue_campaign", [composer, mine.id, 1, 1])).code
    ).toBe("FORBIDDEN");
    expect((await template(composer)).code).toBe("FORBIDDEN");

    // Sending: queues and stops another person's draft, but cannot edit it.
    expect(
      (
        await call("email_save_campaign", [
          sender,
          mine.id,
          1,
          { language: "en", subjectEn: "X", bodyEn: "Y", audience: {} },
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (await call("email_queue_campaign", [sender, mine.id, 1, 1])).code
    ).toBe("SUCCESS");
    expect((await call("email_cancel_campaign", [sender, mine.id])).code).toBe(
      "SUCCESS"
    );

    // Templates: only email.manage changes the shared library; every Email Centre holder reads it.
    const saved = await template(manager);
    expect(saved.code).toBe("SUCCESS");
    expect(
      (await call("email_list_templates", [viewer])).templates.map(
        (t: Result) => t.id
      )
    ).toContain(saved.id);
    expect((await call("email_list_templates", [manager])).canManage).toBe(
      true
    );
    expect(
      (await call("email_archive_template", [sender, saved.id])).code
    ).toBe("FORBIDDEN");
    expect(
      (await call("email_archive_template", [manager, saved.id])).code
    ).toBe("SUCCESS");
  });

  it("keeps a committee's own-scope Email Centre to its members, with identical rights for its Chief and Assistant Chief", async () => {
    const c = await committee();
    const otherC = await committee();
    await grant(c, [
      { key: "email.view", scope: "own" },
      { key: "email.compose", scope: "own" },
      { key: "email.send", scope: "own" },
    ]);
    const chief = await leader(c, "chief");
    const assistant = await leader(c, "assistant_chief");
    for (const key of [
      "email.view",
      "email.compose",
      "email.send",
      "email.manage",
    ]) {
      const [row] = await admin`SELECT
        private.has_permission(${chief}::uuid, ${key}, ${c}::uuid) AS chief_own,
        private.has_permission(${assistant}::uuid, ${key}, ${c}::uuid) AS assistant_own,
        private.has_permission(${chief}::uuid, ${key}) AS chief_society,
        private.has_permission(${assistant}::uuid, ${key}) AS assistant_society`;
      expect(row.chief_own).toBe(row.assistant_own);
      expect(row.chief_society).toBe(false);
      expect(row.assistant_society).toBe(false);
    }
    const inside = await member({ full_name: `Inside ${tag()}` });
    const outside = await member({ full_name: `Outside ${tag()}` });
    await admin`INSERT INTO private.committee_members(committee_id, member_id) VALUES(${c}, ${inside})`;
    await admin`INSERT INTO private.committee_members(committee_id, member_id) VALUES(${otherC}, ${outside})`;

    // Only their committee's scope: no Society message, no other committee's.
    expect((await draft(chief, null)).code).toBe("FORBIDDEN");
    expect((await draft(assistant, otherC)).code).toBe("FORBIDDEN");
    const own = await draft(assistant, c, { include: [inside, outside] });
    expect(own.code).toBe("SUCCESS");
    // Even an explicit include of an outsider reaches only the committee's members and leaders.
    const preview = await call("email_audience_preview", [
      chief,
      { include: [inside, outside] },
      null,
      0,
      c,
    ]);
    expect(preview.code).toBe("SUCCESS");
    const reached = preview.recipients.map((r: Result) => r.id);
    expect(reached).toContain(inside);
    expect(reached).not.toContain(outside);
    expect(
      (await call("email_audience_preview", [chief, {}, null, 0, null])).code
    ).toBe("FORBIDDEN");
    // Searching and naming members stays within the committee.
    const found = await call("email_search_members", [chief, "Outside"]);
    expect(found.members.map((m: Result) => m.id)).not.toContain(outside);
    expect(
      (await call("email_search_members", [chief, "Inside"])).members.map(
        (m: Result) => m.id
      )
    ).toContain(inside);
    expect(
      (
        await call("email_member_names", [chief, [inside, outside]])
      ).members.map((m: Result) => m.id)
    ).toEqual([inside]);

    // A Society message by the Board is invisible to them; their committee's is visible to the Board.
    const society = await draft(board, null);
    expect((await call("email_get_campaign", [chief, society.id])).code).toBe(
      "NOT_FOUND"
    );
    const listed = (
      await call("email_list_campaigns", [chief, 0])
    ).campaigns.map((x: Result) => x.id);
    expect(listed).toContain(own.id);
    expect(listed).not.toContain(society.id);
    expect(
      (await call("email_get_campaign", [board, own.id])).campaign
    ).toMatchObject({ committeeId: c });

    // The Chief queues the Assistant Chief's draft; deliveries go to committee members only.
    const count = (
      await call("email_audience_preview", [
        chief,
        { include: [inside, outside] },
        null,
        0,
        c,
      ])
    ).count;
    expect(
      (await call("email_queue_campaign", [chief, own.id, 1, count])).code
    ).toBe("SUCCESS");
    const delivered =
      await admin`SELECT member_id FROM private.email_deliveries WHERE campaign_id = ${own.id}`;
    expect(delivered.map((d) => d.member_id)).toContain(inside);
    expect(delivered.map((d) => d.member_id)).not.toContain(outside);
    // A member who leaves the committee before sending is skipped.
    await admin`DELETE FROM private.committee_members WHERE committee_id = ${c} AND member_id = ${inside}`;
    await call("email_claim_deliveries", [50, 60, own.id]);
    const [skipped] =
      await admin`SELECT status, skip_reason FROM private.email_deliveries
        WHERE campaign_id = ${own.id} AND member_id = ${inside}`;
    expect(skipped).toMatchObject({
      status: "skipped",
      skip_reason: "not_eligible",
    });
    // The filter options say where each may compose and send.
    const options = await call("email_filter_options", [assistant]);
    expect(options).toMatchObject({
      code: "SUCCESS",
      composeSociety: false,
      sendSociety: false,
      sendCommittees: [c],
    });
    expect(options.composeCommittees.map((x: Result) => x.id)).toEqual([c]);
  });
});
