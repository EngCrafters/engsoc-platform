import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";
import { EVENT_COMM_KINDS, KIND_INFO } from "../../lib/event-comms/kinds";

// Migration 0052 (ADR 0042) under the real restricted roles: event communications on the Email
// Centre's campaigns and deliveries. app_runtime calls the routines exactly as Core does; the
// owner connection only arranges fixtures and reads results.
describe("event communications (0052, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    // Leave no due work for other suites.
    await admin`UPDATE private.event_reminder_rules SET enabled = false`;
    await admin`UPDATE private.email_campaigns SET status = 'cancelled', cancelled_at = now()
      WHERE status IN ('queued', 'sending', 'scheduled')`;
    await admin`UPDATE private.email_deliveries SET status = 'skipped', skip_reason = 'cancelled', lease_until = NULL
      WHERE status IN ('pending', 'sending')`;
    await close(admin, runtime);
  });

  const tag = () => randomBytes(4).toString("hex");
  const DAY = 86_400_000;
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
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`ec.${tag()}@example.org`},now())`;
    return id;
  }
  async function member(fields: Record<string, unknown> = {}) {
    const id = await user();
    await admin`INSERT INTO public.members ${admin({
      id,
      full_name: `Member ${tag()}`,
      email: `member.${tag()}@example.org`,
      major: "civil",
      category: "industry_professional",
      ...fields,
    })}`;
    return id;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `ec-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,name_ar,slug) VALUES(${id},${`EC ${slug}`},${`لجنة ${slug}`},${slug})`;
    return id;
  }
  async function manager(committeeId: string) {
    const id = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${id},'COMMITTEE_MANAGER',${committeeId},${board})`;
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
  async function leader(committeeId: string) {
    const id = await member();
    const result = await call("assign_leadership", [
      board,
      id,
      committeeId,
      null,
      "chief",
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
    return id;
  }
  async function publishedEvent(committeeId: string, days = 10) {
    const id = randomUUID();
    await admin`INSERT INTO public.events(id,title,description,event_date,location,committee_id,status)
      VALUES(${id},${`Workshop ${tag()}`},'A complete description.',${new Date(Date.now() + days * DAY)},
        'Hall 2',${committeeId},'published')`;
    return id;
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
    expect(result.code).toBe("SUCCESS");
    return { email, id: result.registrationId as string };
  }
  const template = (kind: string) =>
    `0e000000-0000-4000-8000-0000000001${String(
      EVENT_COMM_KINDS.indexOf(kind as never) + 1
    ).padStart(2, "0")}`;
  const spec = (kind: string, extra: Record<string, unknown> = {}) => ({
    kind,
    templateId: template(kind),
    language: "both",
    recipients: KIND_INFO[kind as keyof typeof KIND_INFO].recipients,
    requestKey: randomUUID(),
    ...extra,
  });
  const deliveries = (campaignId: string) =>
    admin`SELECT email, status, skip_reason, member_id, registration_id, round, attempts
      FROM private.email_deliveries WHERE campaign_id = ${campaignId} ORDER BY email`;
  const claim = (campaignId: string) =>
    call("email_claim_deliveries", [25, 60, campaignId]);

  let board = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
  });

  it("adds six scopable permissions backfilled from event permissions, and twelve published event templates", async () => {
    const rows =
      await admin`SELECT key, area, scopable FROM private.permission_catalog
        WHERE key LIKE 'events.comms\\_%' ORDER BY sort_order`;
    expect(rows.map((r) => r.key)).toEqual([
      "events.comms_view",
      "events.comms_send",
      "events.comms_reminders",
      "events.comms_templates",
      "events.comms_history",
      "events.comms_retry",
    ]);
    expect(
      rows.every((r) => r.area === "event_communications" && r.scopable)
    ).toBe(true);
    // Committee managers keep their own committee's scope; Board Administration has them all.
    const levels =
      await admin`SELECT access_level, permission, scope FROM private.access_level_permissions
      WHERE permission LIKE 'events.comms\\_%' ORDER BY access_level, permission`;
    expect(
      levels
        .filter((l) => l.access_level === "COMMITTEE_MANAGER")
        .every((l) => l.scope === "own")
    ).toBe(true);
    expect(
      levels.filter((l) => l.access_level === "COMMITTEE_MANAGER")
    ).toHaveLength(6);
    for (const key of rows.map((r) => r.key as string))
      expect(
        (
          await admin`SELECT private.has_permission(${board}::uuid, ${key}) AS ok`
        )[0].ok
      ).toBe(true);
    const templates =
      await admin`SELECT t.id, t.purpose, t.committee_id, v.version, v.fields
      FROM private.email_templates t JOIN private.email_template_versions v ON v.id = t.published_version_id
      WHERE t.id::text LIKE '0e000000-0000-4000-8000-0000000001__' ORDER BY t.id`;
    // Twelve from 0052, and the three review kinds from 0058 (ADR 0047).
    expect(templates).toHaveLength(15);
    expect(
      templates.every(
        (t) =>
          t.purpose === "event" && t.committee_id === null && t.version === 1
      )
    ).toBe(true);
    expect(templates[0].fields).toContain("previousEventDate");
  });

  it("keeps the tables and internal routines away from the application role", async () => {
    await expect(
      runtime`SELECT * FROM private.event_comm_settings`
    ).rejects.toThrow();
    await expect(
      runtime`SELECT * FROM private.event_reminder_rules`
    ).rejects.toThrow();
    await expect(
      runtime.unsafe("SELECT private.event_comm_fill($1, true)", [randomUUID()])
    ).rejects.toThrow();
    await expect(
      runtime`SELECT private.event_comm_materialize()`
    ).rejects.toThrow();
  });

  it("shows an event's communications only within the committee, with defaults for every kind", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    await guest(eventId);
    const own = await manager(c);
    const outsider = await manager(await committee());
    const overview = await call("event_comm_overview", [own, eventId]);
    expect(overview.code).toBe("SUCCESS");
    expect(overview.abilities).toEqual({
      view: true,
      send: true,
      reminders: true,
      templates: true,
      history: true,
      retry: true,
    });
    expect(overview.settings.map((s: Result) => s.kind)).toEqual([
      ...EVENT_COMM_KINDS,
    ]);
    const byKind = new Map(overview.settings.map((s: Result) => [s.kind, s]));
    expect(byKind.get("date_changed")).toMatchObject({
      enabled: true,
      recipients: "registered",
      problem: null,
    });
    expect(byKind.get("registration_confirmation")).toMatchObject({
      enabled: false,
      recipients: "confirmed",
    });
    expect(overview.groups).toMatchObject({
      confirmed: 1,
      waitlisted: 0,
      registered: 1,
    });
    expect(overview.people).toHaveLength(1);
    expect(overview.templates.map((t: Result) => t.id)).toEqual(
      expect.arrayContaining(EVENT_COMM_KINDS.map(template))
    );
    expect((await call("event_comm_overview", [outsider, eventId])).code).toBe(
      "NOT_FOUND"
    );
  });

  it("sends to a group, leaves out people who already received it unless resent, and repeats a request once", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    const a = await guest(eventId);
    const b = await guest(eventId);
    await admin`UPDATE public.registrations SET status = 'waitlisted' WHERE id = ${b.id}`;

    const first = spec("reminder");
    const sent = await call("event_comm_send", [own, eventId, first]);
    expect(sent).toMatchObject({
      code: "SUCCESS",
      status: "queued",
      recipients: 1,
      excluded: 0,
    });
    const rows = await deliveries(sent.campaignId);
    expect(rows).toEqual([
      expect.objectContaining({
        email: a.email,
        status: "pending",
        member_id: null,
        registration_id: a.id,
        round: 0,
      }),
    ]);
    // The same request again (a double click) returns the first result and queues nothing more.
    const again = await call("event_comm_send", [own, eventId, first]);
    expect(again).toMatchObject({
      code: "SUCCESS",
      campaignId: sent.campaignId,
      repeated: true,
    });
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.email_campaigns WHERE event_id = ${eventId}`
      )[0].n
    ).toBe(1);
    // A second reminder for the same date: nobody left, unless the organizer resends.
    expect(
      await call("event_comm_send", [own, eventId, spec("reminder")])
    ).toMatchObject({
      code: "NO_RECIPIENTS",
      total: 1,
    });
    const preview = await call("event_comm_preview", [
      own,
      eventId,
      spec("reminder"),
    ]);
    expect(preview.recipients).toEqual([
      expect.objectContaining({ email: a.email, alreadySent: true }),
    ]);
    expect(
      await call("event_comm_send", [
        own,
        eventId,
        spec("reminder", { resend: true }),
      ])
    ).toMatchObject({ code: "SUCCESS", recipients: 1 });
    // Both groups and a selection of people.
    expect(
      await call("event_comm_send", [
        own,
        eventId,
        spec("announcement", { recipients: "registered" }),
      ])
    ).toMatchObject({ code: "SUCCESS", recipients: 2 });
    expect(
      await call("event_comm_send", [
        own,
        eventId,
        spec("announcement", { recipients: "selected", registrations: [b.id] }),
      ])
    ).toMatchObject({ code: "SUCCESS", recipients: 1 });
    // Another event's registration cannot be selected.
    const elsewhere = await guest(await publishedEvent(c));
    expect(
      await call("event_comm_send", [
        own,
        eventId,
        spec("announcement", {
          recipients: "selected",
          registrations: [elsewhere.id],
        }),
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "registrations" });
    // Audited, with who sent what to whom.
    const audit =
      await admin`SELECT actor_user_id, changes FROM private.uc02_audit
      WHERE event_id = ${eventId} AND action = 'event.comm_queued' ORDER BY occurred_at`;
    expect(audit[0]).toMatchObject({ actor_user_id: own });
    expect(audit[0].changes).toMatchObject({
      campaignId: sent.campaignId,
      kind: "reminder",
      queued: 1,
      excluded: 0,
    });
  });

  it("keeps event emails out of the Email Centre's campaign routines", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    await guest(eventId);
    const sent = await call("event_comm_send", [
      board,
      eventId,
      spec("announcement"),
    ]);
    expect(sent.code).toBe("SUCCESS");
    const list = await call("email_list_campaigns", [board, 0]);
    expect(list.campaigns.map((x: Result) => x.id)).not.toContain(
      sent.campaignId
    );
    expect(
      (await call("email_get_campaign", [board, sent.campaignId])).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("email_cancel_campaign", [board, sent.campaignId])).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("email_queue_campaign", [board, sent.campaignId, 1, 1])).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("event_comm_cancel", [board, sent.campaignId])).code
    ).toBe("SUCCESS");
  });

  it("claims event emails as service messages with the event's current values and the registration's status", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    const optedOut = await member();
    await admin`INSERT INTO private.email_preferences(member_id, announcements, source) VALUES(${optedOut}, false, 'member')`;
    const memberReg = await call("register_event_member", [
      optedOut,
      eventId,
      "register",
      null,
    ]);
    expect(memberReg.code).toBe("SUCCESS");
    const suppressed = await guest(eventId);
    const leaving = await guest(eventId);
    await admin`INSERT INTO private.email_suppressions(email, reason) VALUES(${suppressed.email}, 'bounced')`;
    const sent = await call("event_comm_send", [
      own,
      eventId,
      spec("reminder"),
    ]);
    expect(sent).toMatchObject({ code: "SUCCESS", recipients: 3 });
    await admin`UPDATE public.registrations SET status = 'superseded', superseded_by = ${suppressed.id} WHERE id = ${leaving.id}`;
    await admin`UPDATE public.events SET title = 'Renamed workshop', location = 'Hall 9' WHERE id = ${eventId}`;

    const got = await claim(sent.campaignId);
    expect(got.code).toBe("SUCCESS");
    // The member who turned announcements off still gets this service message.
    expect(got.deliveries).toHaveLength(1);
    const [d] = got.deliveries;
    expect(d).toMatchObject({
      round: 0,
      eventKind: "reminder",
      attempt: 1,
      language: "both",
    });
    expect(d.context).toMatchObject({
      eventId,
      eventName: "Renamed workshop",
      eventLocation: "Hall 9",
      registrationStatus: "confirmed",
    });
    expect(d.context.committeeName).toMatch(/^EC /);
    expect(d.context.committeeNameAr).toMatch(/^لجنة /);
    const rows = new Map(
      (await deliveries(sent.campaignId)).map((r) => [r.email, r])
    );
    expect(rows.get(suppressed.email)).toMatchObject({
      status: "skipped",
      skip_reason: "suppressed",
    });
    expect(rows.get(leaving.email)).toMatchObject({
      status: "skipped",
      skip_reason: "registration_ended",
    });
  });

  it("retries only failed deliveries, with a new round, and only for holders of the retry permission", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    const a = await guest(eventId);
    const b = await guest(eventId);
    const sent = await call("event_comm_send", [
      own,
      eventId,
      spec("announcement"),
    ]);
    const got = await claim(sent.campaignId);
    expect(got.deliveries).toHaveLength(2);
    const byEmail = new Map<string, Result>(
      got.deliveries.map((d: Result) => [d.email, d])
    );
    await call("email_complete_delivery", [
      byEmail.get(a.email)!.id,
      "accepted",
      `msg-${tag()}`,
      null,
      false,
    ]);
    await call("email_complete_delivery", [
      byEmail.get(b.email)!.id,
      "failed",
      null,
      "Rejected",
      false,
    ]);
    expect(
      (
        await admin`SELECT status FROM private.email_campaigns WHERE id = ${sent.campaignId}`
      )[0].status
    ).toBe("completed");

    // Someone who may view but not retry is refused.
    const viewC = c;
    const viewer = await leader(viewC);
    await grant(viewC, [{ key: "events.comms_view", scope: "own" }]);
    expect(
      (
        await call("event_comm_retry", [
          viewer,
          eventId,
          { campaignId: sent.campaignId },
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("event_comm_deliveries", [
          viewer,
          eventId,
          { campaignId: sent.campaignId },
        ])
      ).code
    ).toBe("FORBIDDEN");

    const retried = await call("event_comm_retry", [
      own,
      eventId,
      { campaignId: sent.campaignId },
    ]);
    expect(retried).toMatchObject({ code: "SUCCESS", retried: 1 });
    const rows = new Map(
      (await deliveries(sent.campaignId)).map((r) => [r.email, r])
    );
    expect(rows.get(a.email)).toMatchObject({ status: "accepted", round: 0 });
    expect(rows.get(b.email)).toMatchObject({
      status: "pending",
      round: 1,
      attempts: 0,
    });
    const again = await claim(sent.campaignId);
    expect(again.deliveries.map((d: Result) => [d.email, d.round])).toEqual([
      [b.email, 1],
    ]);
    expect(
      (
        await call("event_comm_retry", [
          own,
          eventId,
          { campaignId: sent.campaignId },
        ])
      ).code
    ).toBe("NOTHING_TO_RETRY");
    const history = await call("event_comm_deliveries", [
      own,
      eventId,
      { campaignId: sent.campaignId },
    ]);
    expect(history.code).toBe("SUCCESS");
    expect(history.deliveries).toHaveLength(2);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit WHERE event_id = ${eventId}
        AND action = 'event.comm_retried'`
      )[0].n
    ).toBe(1);
  });

  it("stops an email whose sender lost the permission, and a retry sends it as the retrying organizer", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    await guest(eventId);
    const sent = await call("event_comm_send", [
      own,
      eventId,
      spec("announcement"),
    ]);
    await admin`DELETE FROM public.administrative_access WHERE user_id = ${own}`;
    expect((await claim(sent.campaignId)).deliveries).toHaveLength(0);
    expect(
      (
        await admin`SELECT status, halt_reason FROM private.email_campaigns WHERE id = ${sent.campaignId}`
      )[0]
    ).toMatchObject({ status: "halted", halt_reason: "SENDER_NOT_AUTHORIZED" });
    expect((await deliveries(sent.campaignId))[0]).toMatchObject({
      status: "skipped",
      skip_reason: "sender_not_authorized",
    });
    const other = await manager(c);
    expect(
      await call("event_comm_retry", [
        other,
        eventId,
        { campaignId: sent.campaignId },
      ])
    ).toMatchObject({ code: "SUCCESS", retried: 1 });
    expect(
      (
        await admin`SELECT status, queued_by FROM private.email_campaigns WHERE id = ${sent.campaignId}`
      )[0]
    ).toMatchObject({ status: "queued", queued_by: other });
    expect((await claim(sent.campaignId)).deliveries).toHaveLength(1);
  });

  it("schedules a send (recipients chosen when due), keeps drafts, and cancels", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    await guest(eventId);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await call("event_comm_send", [
      own,
      eventId,
      spec("reminder", { sendAfter: at }),
    ]);
    expect(scheduled).toMatchObject({
      code: "SUCCESS",
      status: "scheduled",
      recipients: 0,
    });
    expect(await deliveries(scheduled.campaignId)).toHaveLength(0);
    const late = await guest(eventId);
    // Not due yet: nothing happens.
    await claim(scheduled.campaignId);
    expect(
      (
        await admin`SELECT status FROM private.email_campaigns WHERE id = ${scheduled.campaignId}`
      )[0].status
    ).toBe("scheduled");
    await admin`UPDATE private.email_campaigns SET send_after = now() - interval '1 minute' WHERE id = ${scheduled.campaignId}`;
    const got = await claim(scheduled.campaignId);
    // Both people, including the one who registered after it was scheduled.
    expect(got.deliveries.map((d: Result) => d.email)).toContain(late.email);
    expect(got.deliveries).toHaveLength(2);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit WHERE event_id = ${eventId}
        AND action = 'event.comm_queued' AND actor_kind = 'migration'`
      )[0].n
    ).toBe(1);
    // A scheduled time in the past is refused.
    expect(
      await call("event_comm_send", [
        own,
        eventId,
        spec("reminder", {
          sendAfter: new Date(Date.now() - 60_000).toISOString(),
        }),
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "sendAfter" });

    // A draft queues nothing; sending it later uses the same record.
    const draft = await call("event_comm_send", [
      own,
      eventId,
      spec("announcement", { draft: true }),
    ]);
    expect(draft).toMatchObject({ code: "SUCCESS", status: "draft" });
    const fromDraft = await call("event_comm_send", [
      own,
      eventId,
      spec("announcement", { draftId: draft.campaignId }),
    ]);
    expect(fromDraft).toMatchObject({
      code: "SUCCESS",
      status: "queued",
      campaignId: draft.campaignId,
      recipients: 2,
    });
    // Cancelling stops whatever has not gone out.
    const cancelled = await call("event_comm_cancel", [
      own,
      fromDraft.campaignId,
    ]);
    expect(cancelled).toMatchObject({ code: "SUCCESS", notSent: 2 });
    expect(
      (await deliveries(fromDraft.campaignId)).every(
        (d) => d.status === "skipped" && d.skip_reason === "cancelled"
      )
    ).toBe(true);
    const another = await call("event_comm_send", [
      own,
      eventId,
      spec("announcement", { draft: true }),
    ]);
    expect(
      await call("event_comm_cancel", [own, another.campaignId])
    ).toMatchObject({ code: "SUCCESS", discarded: true });
  });

  it("fires a reminder rule once for each date, records one no dispatch reached in time as missed, and sends nothing for one saved after its time", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    await guest(eventId);
    const rule = await call("event_reminder_save", [
      own,
      eventId,
      null,
      { ...spec("reminder"), offsetMinutes: 1440 },
    ]);
    expect(rule).toMatchObject({ code: "SUCCESS", passed: false });
    // The event moves to tomorrow morning: the 24-hour reminder is due.
    await admin`UPDATE public.events SET event_date = now() + interval '20 hours' WHERE id = ${eventId}`;
    await call("email_claim_deliveries", [1, 60, randomUUID()]);
    const fired =
      await admin`SELECT id, origin, status, reminder_rule_id, recipient_count FROM private.email_campaigns
      WHERE event_id = ${eventId}`;
    expect(fired).toEqual([
      expect.objectContaining({
        origin: "reminder_rule",
        reminder_rule_id: rule.ruleId,
        recipient_count: 1,
      }),
    ]);
    // Once per date.
    await call("email_claim_deliveries", [1, 60, randomUUID()]);
    expect(
      await admin`SELECT id FROM private.email_campaigns WHERE event_id = ${eventId}`
    ).toHaveLength(1);

    // A rule whose time came while no dispatch ran, until the event started: missed, not sent late.
    const c2 = await committee();
    const started = await publishedEvent(c2);
    const own2 = await manager(c2);
    await guest(started);
    const missed = await call("event_reminder_save", [
      own2,
      started,
      null,
      { ...spec("reminder"), offsetMinutes: 120 },
    ]);
    expect(missed.passed).toBe(false);
    await admin`UPDATE public.events SET event_date = now() - interval '5 minutes' WHERE id = ${started}`;
    await call("email_claim_deliveries", [1, 60, randomUUID()]);
    expect(
      await admin`SELECT status, halt_reason, recipient_count FROM private.email_campaigns WHERE event_id = ${started}`
    ).toEqual([
      { status: "halted", halt_reason: "MISSED", recipient_count: 0 },
    ]);

    // Saved after its time for the current date: kept for later dates, nothing sent now.
    const passed = await call("event_reminder_save", [
      own,
      eventId,
      null,
      { ...spec("reminder"), offsetMinutes: 10080 },
    ]);
    expect(passed).toMatchObject({ code: "SUCCESS", passed: true });
    await call("email_claim_deliveries", [1, 60, randomUUID()]);
    expect(
      await admin`SELECT id FROM private.email_campaigns WHERE event_id = ${eventId}`
    ).toHaveLength(1);
    expect(
      (await call("event_reminder_delete", [own, passed.ruleId])).code
    ).toBe("SUCCESS");
  });

  it("queues confirmation, waitlist and promotion emails automatically while turned on, once per person", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    // Off by default: registering queues nothing.
    await guest(eventId);
    expect(
      await admin`SELECT id FROM private.email_campaigns WHERE event_id = ${eventId}`
    ).toHaveLength(0);
    for (const kind of ["registration_confirmation", "waitlist", "promoted"])
      expect(
        (
          await call("event_comm_settings_save", [
            own,
            eventId,
            { ...spec(kind), enabled: true },
          ])
        ).code
      ).toBe("SUCCESS");
    const a = await guest(eventId);
    const auto =
      await admin`SELECT c.event_kind, c.origin, c.queued_by, d.email, d.registration_id
      FROM private.email_campaigns c JOIN private.email_deliveries d ON d.campaign_id = c.id
      WHERE c.event_id = ${eventId}`;
    expect(auto).toEqual([
      {
        event_kind: "registration_confirmation",
        origin: "automatic",
        queued_by: own,
        email: a.email,
        registration_id: a.id,
      },
    ]);
    // Waitlisted, then promoted by an organizer.
    await admin`UPDATE public.registrations SET status = 'waitlisted' WHERE id = ${a.id}`;
    const promoted = await call("promote_waitlist", [own, eventId, a.id, true]);
    expect(promoted.code).toBe("SUCCESS");
    const kinds =
      await admin`SELECT event_kind FROM private.email_campaigns WHERE event_id = ${eventId} ORDER BY created_at`;
    expect(kinds.map((k) => k.event_kind)).toEqual([
      "registration_confirmation",
      "promoted",
    ]);
    const overview = await call("event_comm_overview", [own, eventId]);
    expect(overview.automatic.map((x: Result) => [x.kind, x.messages])).toEqual(
      [
        ["promoted", 1],
        ["registration_confirmation", 1],
      ]
    );

    // Turning automatic emails on needs the send permission (it sends as the editor).
    const templatesOnly = await leader(c);
    await grant(c, [
      { key: "events.comms_view", scope: "own" },
      { key: "events.comms_templates", scope: "own" },
    ]);
    expect(
      await call("event_comm_settings_save", [
        templatesOnly,
        eventId,
        { ...spec("waitlist"), enabled: true },
      ])
    ).toMatchObject({ code: "FORBIDDEN", field: "enabled" });
    // If the person who turned it on loses the permission, nothing is queued and the overview says so.
    await admin`DELETE FROM public.administrative_access WHERE user_id = ${own}`;
    await guest(eventId);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.email_campaigns WHERE event_id = ${eventId}`
      )[0].n
    ).toBe(2);
    const after = await call("event_comm_overview", [board, eventId]);
    expect(
      after.settings.find((s: Result) => s.kind === "registration_confirmation")
        .senderAuthorized
    ).toBe(false);
  });

  it("fills a date-change notice's previous date from the recorded change, and a newer notice replaces a waiting one", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    const own = await manager(c);
    await guest(eventId);
    // Before any change, the default template's previous date cannot be filled ...
    const before = await call("event_comm_preview", [
      own,
      eventId,
      spec("date_changed"),
    ]);
    expect(before.content).toMatchObject({
      code: "FIELDS_UNAVAILABLE",
      fields: ["previousEventDate", "previousEventTime"],
    });
    // ... unless the organizer is about to save the change (the dialog before saving).
    const pending = await call("event_comm_preview", [
      own,
      eventId,
      spec("date_changed", { pendingChange: true }),
    ]);
    expect(pending.content.code).toBe("SUCCESS");
    expect(pending.total).toBe(1);

    const [e] =
      await admin`SELECT event_date, revision FROM public.events WHERE id = ${eventId}`;
    const move = (to: Date, revision: number) =>
      call("save_event_details", [
        own,
        eventId,
        null,
        revision,
        "Moved",
        "A complete description.",
        to,
        "Hall 2",
        null,
        null,
        false,
      ]);
    const to = new Date(Date.now() + 20 * DAY);
    expect((await move(to, e.revision)).code).toBe("SUCCESS");
    const first = await call("event_comm_send", [
      own,
      eventId,
      spec("date_changed"),
    ]);
    expect(first).toMatchObject({ code: "SUCCESS", recipients: 1 });
    const [ctx] =
      await admin`SELECT context FROM private.email_campaigns WHERE id = ${first.campaignId}`;
    expect(new Date(ctx.context.previousEventDate).getTime()).toBe(
      e.event_date.getTime()
    );

    const [e2] =
      await admin`SELECT revision FROM public.events WHERE id = ${eventId}`;
    expect(
      (await move(new Date(Date.now() + 21 * DAY), e2.revision)).code
    ).toBe("SUCCESS");
    const second = await call("event_comm_send", [
      own,
      eventId,
      spec("date_changed"),
    ]);
    expect(second).toMatchObject({ code: "SUCCESS", recipients: 1 });
    expect((await deliveries(first.campaignId))[0]).toMatchObject({
      status: "skipped",
      skip_reason: "cancelled",
    });
    expect(
      (
        await admin`SELECT status FROM private.email_campaigns WHERE id = ${first.campaignId}`
      )[0].status
    ).toBe("completed");
  });

  it("refuses senders outside the committee, viewers without the send permission, and unusable templates", async () => {
    const c = await committee();
    const eventId = await publishedEvent(c);
    await guest(eventId);
    const outsider = await manager(await committee());
    expect(
      (await call("event_comm_send", [outsider, eventId, spec("announcement")]))
        .code
    ).toBe("NOT_FOUND");
    const viewer = await leader(c);
    await grant(c, [{ key: "events.comms_view", scope: "own" }]);
    expect(
      (await call("event_comm_send", [viewer, eventId, spec("announcement")]))
        .code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("event_reminder_save", [
          viewer,
          eventId,
          null,
          { ...spec("reminder"), offsetMinutes: 60 },
        ])
      ).code
    ).toBe("FORBIDDEN");
    // The certificate template is not an event email.
    expect(
      await call("event_comm_send", [
        board,
        eventId,
        spec("announcement", {
          templateId: "0e000000-0000-4000-8000-000000000001",
        }),
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "template" });
    // Another committee's published template is not offered.
    const otherId = randomUUID();
    const otherVersion = randomUUID();
    const source = template("announcement");
    await admin`INSERT INTO private.email_templates (id, name, purpose, committee_id, design)
      SELECT ${otherId}, 'Other committee', 'event', ${await committee()}, design
      FROM private.email_templates WHERE id = ${source}`;
    await admin`INSERT INTO private.email_template_versions (id, template_id, version, name, purpose, subject_en,
        subject_ar, design, fields)
      SELECT ${otherVersion}, ${otherId}, 1, 'Other committee', 'event', subject_en, subject_ar, design, fields
      FROM private.email_template_versions WHERE template_id = ${source}`;
    await admin`UPDATE private.email_templates SET published_version_id = ${otherVersion}, published_revision = 1
      WHERE id = ${otherId}`;
    expect(
      await call("event_comm_send", [
        board,
        eventId,
        spec("announcement", { templateId: otherId }),
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "template" });
    expect(
      (await call("event_comm_overview", [board, eventId])).templates.map(
        (t: Result) => t.id
      )
    ).not.toContain(otherId);
    // Archived events send nothing.
    await admin`UPDATE public.events SET archived_at = now() WHERE id = ${eventId}`;
    expect(
      (await call("event_comm_send", [board, eventId, spec("announcement")]))
        .code
    ).toBe("EVENT_UNAVAILABLE");
  });
});
