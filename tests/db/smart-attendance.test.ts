import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, createFixture, runtimeDb } from "./helpers";

// Smart QR attendance (Development Cycle 3.1, ADR 0032, migration 0041) under the real restricted
// roles: app_runtime calls the routines exactly as Core does; the admin connection only arranges
// fixtures and inspects the result.
describe("smart QR attendance (0041, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  const secret = () => randomBytes(32).toString("hex");
  let seq = 0;
  const ip = () => `198.18.${Math.floor(++seq / 250)}.${(seq % 250) + 1}`;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function member(confirmed = true, name = `Synthetic ${tag()}`) {
    const id = randomUUID();
    const email = `walk.${tag()}@example.test`;
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},${confirmed ? new Date() : null})`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${id},${name},${email})`;
    return { id, email, name };
  }
  const session = (
    actor: string,
    event: string,
    operation: string,
    extra: {
      opens?: Date | null;
      closes?: Date | null;
      mode?: string | null;
      key?: string | null;
    } = {}
  ) =>
    call("manage_attendance_session", [
      actor,
      event,
      operation,
      extra.key === undefined
        ? ["open", "rotate", "resume"].includes(operation)
          ? secret()
          : null
        : extra.key,
      extra.opens ?? null,
      extra.closes === undefined
        ? operation === "open"
          ? new Date(Date.now() + 3600_000)
          : null
        : extra.closes,
      extra.mode ?? null,
    ]);
  const code = async (manager: string, event: string) =>
    (await session(manager, event, "read")).checkinCode as string;
  const confirm = (actor: string, event: string, c: string) =>
    call("confirm_member_attendance", [actor, event, c]);
  const pass = async (actor: string) =>
    (await call("issue_member_pass", [actor])).token as string;
  const scan = (actor: string, event: string, token: string) =>
    call("scan_member_pass", [actor, event, token]);
  const register = (actor: string, event: string, intent = "register") =>
    call("register_event_member", [actor, event, intent, ip()]);
  const row = async (event: string, memberId: string) =>
    (
      await admin`SELECT * FROM public.registrations WHERE event_id=${event} AND member_id=${memberId}
        AND status IN ('confirmed','waitlisted')`
    )[0];
  const audit = (event: string, action: string) =>
    admin`SELECT * FROM private.uc02_audit WHERE event_id=${event} AND action=${action} ORDER BY occurred_at, id`;
  /** Keeps a multi-step code assertion inside one minute. */
  async function awayFromMinuteEdge() {
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 5_000) await new Promise((r) => setTimeout(r, left + 500));
  }

  // A committee whose Chief and Assistant Chief hold only what the committee grants.
  const people: Record<"board", string> = {} as never;
  beforeAll(async () => {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`b.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${id},'BOARD_ADMIN',${id})`;
    people.board = id;
  });
  async function grantCommittee(
    committee: string,
    permissions: { key: string; scope: "all" | "own" }[]
  ) {
    const previous =
      (await call("get_permission_group", [people.board, committee, null]))
        .permissions ?? [];
    const result = await call("set_group_permissions", [
      people.board,
      committee,
      null,
      permissions,
      previous,
      true,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
  }
  async function appoint(m: string, committee: string, position: string) {
    const result = await call("assign_leadership", [
      people.board,
      m,
      committee,
      null,
      position,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
  }

  it("keeps settings per event: mode, schedule, pause, resume and close, audited and validated", async () => {
    const f = await createFixture(admin, { status: "published" });
    const read = await session(f.managerId, f.eventId, "read");
    expect(read).toMatchObject({
      code: "SUCCESS",
      state: "closed",
      mode: "registration_required",
      canManage: true,
      checkinCode: null,
    });
    // Mode is a setting: it can be chosen before any session and survives closing.
    expect(
      await session(f.managerId, f.eventId, "set_mode", { mode: "open" })
    ).toMatchObject({ code: "SUCCESS", mode: "open", state: "closed" });
    expect(
      (await session(f.managerId, f.eventId, "set_mode", { mode: "bogus" }))
        .code
    ).toBe("VALIDATION_ERROR");
    expect(await audit(f.eventId, "attendance.settings_changed")).toEqual([
      expect.objectContaining({
        actor_user_id: f.managerId,
        changes: {
          mode: "open",
          previousMode: "registration_required",
          formId: expect.any(String),
        },
      }),
    ]);
    // Unchanged mode writes nothing.
    await session(f.managerId, f.eventId, "set_mode", { mode: "open" });
    expect(await audit(f.eventId, "attendance.settings_changed")).toHaveLength(
      1
    );

    // Window rules: at most 12 hours, start before end, start within 30 days.
    const now = Date.now();
    for (const [opens, closes] of [
      [null, new Date(now + 13 * 3600_000)],
      [new Date(now + 2 * 3600_000), new Date(now + 3600_000)],
      [new Date(now + 31 * 86400_000), new Date(now + 31 * 86400_000 + 60_000)],
      [new Date(now + 3600_000), new Date(now + 14 * 3600_000)],
    ] as const)
      expect(
        (await session(f.managerId, f.eventId, "open", { opens, closes })).code
      ).toBe("VALIDATION_ERROR");

    // A scheduled session shows no code and tells screens when to refresh.
    const opens = new Date(now + 2 * 3600_000);
    const scheduled = await session(f.managerId, f.eventId, "open", {
      opens,
      closes: new Date(now + 5 * 3600_000),
    });
    expect(scheduled).toMatchObject({
      code: "SUCCESS",
      state: "scheduled",
      isOpen: true,
      checkinCode: null,
      mode: "open",
    });
    expect(Date.parse(scheduled.refreshAt)).toBe(opens.getTime());
    const m = await member();
    expect((await confirm(m.id, f.eventId, "a".repeat(64))).code).toBe(
      "CHECKIN_NOT_STARTED"
    );

    // Start now, then pause: no code is shown and nothing is accepted.
    await session(f.managerId, f.eventId, "close");
    expect((await session(f.managerId, f.eventId, "open")).state).toBe("live");
    await awayFromMinuteEdge();
    const before = await code(f.managerId, f.eventId);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    const paused = await session(f.managerId, f.eventId, "pause");
    expect(paused).toMatchObject({ state: "paused", checkinCode: null });
    expect((await confirm(m.id, f.eventId, before)).code).toBe(
      "CHECKIN_PAUSED"
    );
    // Pausing twice is a no-op; rotating a paused session is allowed.
    expect((await session(f.managerId, f.eventId, "pause")).state).toBe(
      "paused"
    );
    // Resume issues a new secret: the code shown before the pause no longer works.
    expect((await session(f.managerId, f.eventId, "resume")).state).toBe(
      "live"
    );
    expect((await confirm(m.id, f.eventId, before)).code).toBe(
      "INVALID_CHALLENGE"
    );
    expect(
      (await confirm(m.id, f.eventId, await code(f.managerId, f.eventId))).code
    ).toBe("SUCCESS");

    const closed = await session(f.managerId, f.eventId, "close");
    expect(closed).toMatchObject({ state: "closed", mode: "open" });
    expect((await session(f.managerId, f.eventId, "pause")).code).toBe(
      "CHECKIN_CLOSED"
    );
    const operations = (
      await audit(f.eventId, "attendance.session_changed")
    ).map((a) => a.changes.operation);
    expect(operations).toEqual([
      "open",
      "close",
      "open",
      "pause",
      "resume",
      "close",
    ]);
  });

  it("limits reading and acting to the event's committee and the right permission", async () => {
    const f = await createFixture(admin, { status: "published" });
    // Another committee's manager sees nothing and changes nothing.
    for (const op of ["read", "open", "set_mode", "pause"])
      expect(
        (
          await session(f.otherManagerId, f.eventId, op, {
            mode: op === "set_mode" ? "open" : null,
          })
        ).code
      ).toBe("NOT_FOUND");
    expect(
      (
        await call("list_attendance_history", [
          f.otherManagerId,
          f.eventId,
          0,
          50,
        ])
      ).code
    ).toBe("NOT_FOUND");

    // A Chief whose committee grants only attendance.view reads state without the live code,
    // and cannot act (0058: attendance has its own keys).
    const c = await member();
    await grantCommittee(f.committeeId, [
      { key: "attendance.view", scope: "own" },
    ]);
    await appoint(c.id, f.committeeId, "chief");
    await session(f.managerId, f.eventId, "open");
    const viewer = await session(c.id, f.eventId, "read");
    expect(viewer).toMatchObject({
      code: "SUCCESS",
      state: "live",
      canManage: false,
      checkinCode: null,
    });
    expect((await session(c.id, f.eventId, "close")).code).toBe("NOT_FOUND");
    expect(
      (await call("list_attendance_history", [c.id, f.eventId, 0, 50])).code
    ).toBe("SUCCESS");

    // Unpublished events cannot open; the 0030 contract still works for the previous release.
    const draft = await createFixture(admin);
    expect((await session(draft.managerId, draft.eventId, "open")).code).toBe(
      "INVALID_TRANSITION"
    );
    const legacy = await call("manage_event_checkin", [
      f.managerId,
      f.eventId,
      "read",
      null,
      null,
    ]);
    expect(legacy).toMatchObject({ code: "SUCCESS", isOpen: true });
    expect(legacy.checkinCode).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (
        await call("manage_event_checkin", [
          f.managerId,
          f.eventId,
          "pause",
          null,
          null,
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
  });

  it("gives Chiefs and Assistant Chiefs exactly the same attendance powers", async () => {
    const f = await createFixture(admin, { status: "published" });
    await grantCommittee(f.committeeId, [
      { key: "attendance.view", scope: "own" },
      { key: "attendance.configure", scope: "own" },
      { key: "attendance.scan", scope: "own" },
      { key: "attendance.record", scope: "own" },
      { key: "attendance.export", scope: "own" },
    ]);
    const chief = await member();
    const assistant = await member();
    const plain = await member();
    await appoint(chief.id, f.committeeId, "chief");
    await appoint(assistant.id, f.committeeId, "assistant_chief");
    const guest = await member();
    expect((await register(guest.id, f.eventId)).code).toBe("SUCCESS");
    for (const leader of [chief, assistant]) {
      const opened = await session(leader.id, f.eventId, "open");
      expect(opened).toMatchObject({ code: "SUCCESS", canManage: true });
      expect(opened.checkinCode).toMatch(/^[0-9a-f]{64}$/);
      expect(
        (
          await call("list_event_attendance", [
            leader.id,
            f.eventId,
            "all",
            "",
            0,
            51,
            false,
            "csv",
          ])
        ).code
      ).toBe("SUCCESS");
      expect((await session(leader.id, f.eventId, "close")).code).toBe(
        "SUCCESS"
      );
    }
    // A member without an appointment has no attendance powers at all.
    expect((await session(plain.id, f.eventId, "read")).code).toBe("NOT_FOUND");
    await session(assistant.id, f.eventId, "open");
    expect((await scan(plain.id, f.eventId, await pass(guest.id))).code).toBe(
      "NOT_FOUND"
    );
    // Own-committee scope: the same leaders have nothing in another committee.
    const other = await createFixture(admin, { status: "published" });
    expect((await session(chief.id, other.eventId, "read")).code).toBe(
      "NOT_FOUND"
    );
    expect((await session(assistant.id, other.eventId, "read")).code).toBe(
      "NOT_FOUND"
    );
    // The Assistant Chief scans like the Chief.
    const scanned = await scan(assistant.id, f.eventId, await pass(guest.id));
    expect(scanned).toMatchObject({ code: "SUCCESS", alreadyAttended: false });
  });

  it("admits walk-ins only in open mode, without duplicates, and keeps the waitlist out otherwise", async () => {
    const f = await createFixture(admin, { status: "published", capacity: 1 });
    const seated = await member();
    const waiting = await member();
    const stranger = await member();
    expect((await register(seated.id, f.eventId)).code).toBe("SUCCESS");
    expect((await register(waiting.id, f.eventId, "join_waitlist")).code).toBe(
      "WAITLISTED"
    );
    await session(f.managerId, f.eventId, "open");
    await awayFromMinuteEdge();
    let live = await code(f.managerId, f.eventId);

    // Registration required (the default): unregistered and waitlisted members are refused.
    expect((await confirm(stranger.id, f.eventId, live)).code).toBe(
      "NOT_REGISTERED"
    );
    expect((await confirm(waiting.id, f.eventId, live)).code).toBe(
      "WAITLISTED"
    );
    expect(await row(f.eventId, stranger.id)).toBeUndefined();

    // Open: the stranger walks in (even though the event is at capacity), once.
    await session(f.managerId, f.eventId, "set_mode", { mode: "open" });
    await awayFromMinuteEdge();
    live = await code(f.managerId, f.eventId);
    const walked = await confirm(stranger.id, f.eventId, live);
    expect(walked).toMatchObject({
      code: "SUCCESS",
      alreadyAttended: false,
      walkIn: true,
    });
    const again = await confirm(stranger.id, f.eventId, live);
    expect(again).toMatchObject({ code: "SUCCESS", alreadyAttended: true });
    const strangerRow = await row(f.eventId, stranger.id);
    expect(strangerRow).toMatchObject({
      status: "confirmed",
      walk_in: true,
      attended: true,
      checkin_method: "qr",
      attendee_email: stranger.email,
      attendee_name: stranger.name,
    });
    expect(
      (
        await admin`SELECT count(*)::int n FROM public.registrations WHERE event_id=${f.eventId} AND member_id=${stranger.id}`
      )[0].n
    ).toBe(1);
    // The waitlisted member's own row becomes their walk-in.
    expect(await confirm(waiting.id, f.eventId, live)).toMatchObject({
      code: "SUCCESS",
      walkIn: true,
    });
    expect(await row(f.eventId, waiting.id)).toMatchObject({
      status: "confirmed",
      walk_in: true,
      attended: true,
    });
    // The registered member is a regular check-in, not a walk-in.
    expect(await confirm(seated.id, f.eventId, live)).toMatchObject({
      code: "SUCCESS",
      walkIn: false,
    });
    const walkIns = await audit(f.eventId, "attendance.walk_in");
    expect(walkIns.map((a) => a.changes.fromWaitlist)).toEqual([false, true]);
    expect(walkIns.every((a) => a.actor_user_id !== f.managerId)).toBe(true);
    // A walk-in holds the person's one active record: registering again is refused.
    expect((await register(stranger.id, f.eventId)).code).toMatch(
      /ALREADY_REGISTERED|EVENT_FULL/
    );
    // The member's own view says what happened.
    const own = await call("get_member_event", [stranger.id, f.eventId]);
    expect(own).toMatchObject({
      code: "SUCCESS",
      mode: "open",
      checkinState: "live",
      checkinOpen: true,
      registration: { status: "confirmed", attended: true, walkIn: true },
    });
  });

  it("issues short-lived member passes and lets organizers scan them, with every refusal", async () => {
    const f = await createFixture(admin, { status: "published" });
    const registered = await member();
    const stranger = await member();
    expect((await register(registered.id, f.eventId)).code).toBe("SUCCESS");

    // Only members with a confirmed email get a pass.
    const unconfirmed = await member(false);
    expect((await call("issue_member_pass", [unconfirmed.id])).code).toBe(
      "EMAIL_UNCONFIRMED"
    );
    const noMember = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${noMember},${`n.${tag()}@example.test`},now())`;
    expect((await call("issue_member_pass", [noMember])).code).toBe(
      "MEMBER_REQUIRED"
    );
    const issued = await call("issue_member_pass", [registered.id]);
    expect(issued).toMatchObject({
      code: "SUCCESS",
      name: registered.name,
      validMinutes: 3,
    });
    expect(issued.token).toMatch(
      new RegExp(`^ESSQU-P1\\.${registered.id}\\.[0-9a-f]{32}$`)
    );
    expect(Date.parse(issued.refreshAt)).toBeGreaterThan(Date.now() - 1000);

    // Closed session: nothing is recorded.
    expect((await scan(f.managerId, f.eventId, issued.token)).code).toBe(
      "CHECKIN_CLOSED"
    );
    await session(f.managerId, f.eventId, "open");
    await awayFromMinuteEdge();
    const token = await pass(registered.id);

    // Forged, tampered, expired and someone else's passes are refused.
    const [{ expired }] =
      await admin`SELECT private.member_pass_code(${registered.id}::uuid,
      private.checkin_window(clock_timestamp()) - 5) AS expired`;
    const [, , sig] = token.split(".");
    for (const [bad, expected] of [
      ["ESSQU-P1.not-a-pass", "INVALID_PASS"],
      [`ESSQU-P1.${registered.id}.${"0".repeat(32)}`, "INVALID_PASS"],
      [`ESSQU-P1.${stranger.id}.${sig}`, "INVALID_PASS"],
      [`ESSQU-P1.${registered.id}.${expired}`, "PASS_EXPIRED"],
      [`${token}x`, "INVALID_PASS"],
      ["x".repeat(500), "INVALID_PASS"],
    ] as const)
      expect((await scan(f.managerId, f.eventId, bad)).code).toBe(expected);
    // Other committees cannot scan into this event; organizers cannot scan themselves in.
    expect((await scan(f.otherManagerId, f.eventId, token)).code).toBe(
      "NOT_FOUND"
    );

    // Registration required: the pass of an unregistered member names them and records nothing.
    expect(await scan(f.managerId, f.eventId, await pass(stranger.id))).toEqual(
      {
        code: "NOT_REGISTERED",
        name: stranger.name,
      }
    );
    expect(await row(f.eventId, stranger.id)).toBeUndefined();

    // A valid scan records attendance once, attributed to the organizer.
    expect(await scan(f.managerId, f.eventId, token)).toMatchObject({
      code: "SUCCESS",
      alreadyAttended: false,
      walkIn: false,
      name: registered.name,
    });
    expect(await scan(f.managerId, f.eventId, token)).toMatchObject({
      code: "SUCCESS",
      alreadyAttended: true,
    });
    expect(await row(f.eventId, registered.id)).toMatchObject({
      attended: true,
      checkin_method: "pass",
      walk_in: false,
    });
    expect(await audit(f.eventId, "attendance.pass_scanned")).toEqual([
      expect.objectContaining({
        actor_user_id: f.managerId,
        changes: expect.objectContaining({ method: "pass" }),
      }),
    ]);

    // Open: the stranger's pass admits them as a walk-in.
    await session(f.managerId, f.eventId, "set_mode", { mode: "open" });
    expect(
      await scan(f.managerId, f.eventId, await pass(stranger.id))
    ).toMatchObject({
      code: "SUCCESS",
      walkIn: true,
      name: stranger.name,
    });
    expect(await row(f.eventId, stranger.id)).toMatchObject({
      walk_in: true,
      checkin_method: "pass",
    });

    // A self-scan is refused even for a member who manages the event.
    const leader = await member();
    await grantCommittee(f.committeeId, [
      { key: "attendance.scan", scope: "own" },
    ]);
    await appoint(leader.id, f.committeeId, "chief");
    expect(await scan(leader.id, f.eventId, await pass(leader.id))).toEqual({
      code: "SELF_CHECKIN",
      name: leader.name,
    });
    // Pausing stops scanning too.
    await session(f.managerId, f.eventId, "pause");
    expect(
      (await scan(f.managerId, f.eventId, await pass(leader.id))).code
    ).toBe("CHECKIN_PAUSED");
  });

  it("reports statistics, filters walk-ins, records the export format and reads the history", async () => {
    const f = await createFixture(admin, { status: "published" });
    const a = await member(true, "Alpha Registered");
    const b = await member(true, "Bravo Registered");
    const c = await member(true, "Charlie Walkin");
    const d = await member(true, "Delta Waiting");
    for (const m of [a, b])
      expect((await register(m.id, f.eventId)).code).toBe("SUCCESS");
    expect((await register(d.id, f.eventId, "join_waitlist")).code).toBe(
      "REGISTRATION_AVAILABLE"
    );
    await session(f.managerId, f.eventId, "set_mode", { mode: "open" });
    await session(f.managerId, f.eventId, "open");
    await awayFromMinuteEdge();
    expect(
      (await confirm(a.id, f.eventId, await code(f.managerId, f.eventId))).code
    ).toBe("SUCCESS");
    expect((await scan(f.managerId, f.eventId, await pass(c.id))).code).toBe(
      "SUCCESS"
    );
    const list = (filter: string, exporting = false, format = "csv") =>
      call("list_event_attendance", [
        f.managerId,
        f.eventId,
        filter,
        "",
        0,
        exporting ? 10000 : 51,
        exporting,
        format,
      ]);
    const all = await list("all");
    expect(all).toMatchObject({
      code: "SUCCESS",
      total: 3,
      confirmed: 2,
      attended: 2,
      registeredAttended: 1,
      absent: 1,
      walkIns: 1,
      waitlisted: 0,
      methods: { qr: 1, pass: 1, manual: 0 },
    });
    expect(Date.parse(all.lastCheckInAt)).toBeGreaterThan(Date.now() - 120_000);
    expect(all.rows.map((r: Result) => [r.name, r.walkIn, r.method])).toEqual([
      ["Alpha Registered", false, "qr"],
      ["Bravo Registered", false, null],
      ["Charlie Walkin", true, "pass"],
    ]);
    expect((await list("walk_in")).rows.map((r: Result) => r.name)).toEqual([
      "Charlie Walkin",
    ]);
    expect((await list("absent")).rows.map((r: Result) => r.name)).toEqual([
      "Bravo Registered",
    ]);
    expect((await list("registered")).total).toBe(2);
    expect((await list("bogus")).code).toBe("VALIDATION_ERROR");
    expect((await list("all", true, "pdf")).code).toBe("VALIDATION_ERROR");
    expect((await list("all", true, "xlsx")).code).toBe("SUCCESS");
    expect((await audit(f.eventId, "attendance.exported"))[0].changes).toEqual({
      rowCount: 3,
      filter: "all",
      format: "xlsx",
      formId: expect.any(String),
    });

    // Correcting a walk-in: undone, it no longer counts as present or absent.
    const walkRow = await row(f.eventId, c.id);
    expect(
      (
        await call("record_manual_attendance", [
          f.managerId,
          f.eventId,
          walkRow.id,
          false,
          "recorded_in_error",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await list("all")).toMatchObject({
      attended: 1,
      absent: 1,
      walkIns: 0,
    });

    // The history, newest first, names the actors and participants.
    const history = await call("list_attendance_history", [
      f.managerId,
      f.eventId,
      0,
      50,
    ]);
    expect(history.code).toBe("SUCCESS");
    expect(history.rows.map((r: Result) => r.action)).toEqual([
      "attendance.manual_reverted",
      "attendance.exported",
      "attendance.walk_in",
      "attendance.confirmed",
      "attendance.session_changed",
      "attendance.settings_changed",
    ]);
    const confirmed = history.rows.find(
      (r: Result) => r.action === "attendance.confirmed"
    );
    expect(confirmed).toMatchObject({
      actor: "Alpha Registered",
      participant: "Alpha Registered",
      selfService: true,
    });
    const walkIn = history.rows.find(
      (r: Result) => r.action === "attendance.walk_in"
    );
    expect(walkIn).toMatchObject({
      participant: "Charlie Walkin",
      selfService: false,
      details: expect.objectContaining({ method: "pass" }),
    });
    expect(
      (await call("list_attendance_history", [f.managerId, f.eventId, 0, 500]))
        .code
    ).toBe("VALIDATION_ERROR");
  });

  it("keeps the pass key and the internal routines out of reach of every API role", async () => {
    for (const [role, fn] of [
      [
        "app_runtime",
        "private.record_member_checkin(uuid,uuid,text,text,uuid)",
      ],
      ["app_runtime", "private.member_pass_code(uuid,bigint)"],
      ["anon", "private.issue_member_pass(uuid)"],
      ["authenticated", "private.scan_member_pass(uuid,uuid,text)"],
      [
        "app_maintenance",
        "private.list_attendance_history(uuid,uuid,integer,integer)",
      ],
    ] as const) {
      const [{ ok }] =
        await admin`SELECT has_function_privilege(${role}, ${fn}, 'EXECUTE') AS ok`;
      expect(ok, `${role} ${fn}`).toBe(false);
    }
    await expect(
      runtime`SELECT secret FROM private.member_pass_keys`
    ).rejects.toThrow(/permission denied/);
    await expect(
      runtime`SELECT private.member_pass_code(${randomUUID()}::uuid, 1)`
    ).rejects.toThrow(/permission denied/);
    const [{ n }] =
      await admin`SELECT count(*)::int n FROM private.member_pass_keys`;
    expect(n).toBe(1);
  });
});
