import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0058 (ADR 0047) under the real restricted roles: attendance, communications and
// certificates on registration forms. A form without an event carries its own activity and may take
// attendance; review emails; certificate rules; the completion mark; the waitlist head; members'
// own form registrations; the attendance permissions; the form context kept by the database.
describe("registration form engines (0058, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    await close(admin, runtime);
  });

  const tag = () => randomBytes(4).toString("hex");
  const secret = () => randomBytes(32).toString("hex");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user(email = `fe.${tag()}@example.org`) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    return id;
  }
  async function member(name = `Member ${tag()}`) {
    const email = `fem.${tag()}@example.org`;
    const id = await user(email);
    await admin`INSERT INTO public.members ${admin({ id, full_name: name, email, major: "civil", category: "industry_professional" })}`;
    return { id, email, name };
  }
  async function committee() {
    const id = randomUUID();
    const slug = `fe-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`FE ${slug}`},${slug})`;
    return id;
  }
  async function event(committeeId: string) {
    const id = randomUUID();
    await admin`INSERT INTO public.events ${admin({
      id,
      title: `Event ${tag()}`,
      description: "Synthetic.",
      event_date: new Date(Date.now() + 10 * 86400_000),
      committee_id: committeeId,
      status: "published",
    })}`;
    return id;
  }
  const formOf = async (eventId: string) =>
    (
      await admin`SELECT id FROM private.registration_forms WHERE event_id = ${eventId}`
    )[0].id as string;
  const registration = async (form: string, memberId: string) =>
    (
      await admin`SELECT * FROM public.registrations WHERE form_id = ${form} AND member_id = ${memberId}`
    )[0];
  const audit = (form: string, action: string) =>
    admin`SELECT * FROM private.uc02_audit WHERE changes->>'formId' = ${form} AND action = ${action}
      ORDER BY occurred_at, id`;

  let board = "";
  let c1 = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    c1 = await committee();
  });

  /** A published form of a committee without an event, with these settings. */
  async function standalone(settings: R = {}, owner: string = c1) {
    const created = await call("form_create", [
      board,
      { committeeId: owner, titleEn: `Form ${tag()}` },
    ]);
    expect(created.code).toBe("SUCCESS");
    const saved = await call("form_save", [
      board,
      created.id,
      1,
      { draft: { items: [] }, ...settings },
    ]);
    expect(saved.code).toBe("SUCCESS");
    expect(
      (await call("form_publish", [board, created.id, saved.form.revision]))
        .code
    ).toBe("SUCCESS");
    return created.id as string;
  }
  const revision = async (form: string) =>
    (
      await admin`SELECT revision FROM private.registration_forms WHERE id = ${form}`
    )[0].revision as number;
  const save = async (form: string, spec: R) =>
    call("form_save", [board, form, await revision(form), spec]);
  const session = (
    actor: string,
    form: string,
    operation: string,
    mode: string | null = null
  ) =>
    call("form_attendance_session", [
      actor,
      form,
      operation,
      ["open", "rotate", "resume"].includes(operation) ? secret() : null,
      null,
      operation === "open" ? new Date(Date.now() + 3600_000) : null,
      mode,
    ]);
  async function grant(committeeId: string, keys: string[]) {
    const previous =
      (await call("get_permission_group", [board, committeeId, null]))
        .permissions ?? [];
    const result = await call("set_group_permissions", [
      board,
      committeeId,
      null,
      keys.map((key) => ({ key, scope: "own" })),
      previous,
      true,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
  }
  /** A published Society certificate template. */
  async function certTemplate() {
    const tpl = await call("cert_template_create", [
      board,
      `Template ${tag()}`,
      "participation",
      null,
      null,
      {
        version: 1,
        page: { size: "A4", orientation: "landscape" },
        background: {
          color: "#ffffff",
          gradient: null,
          imageKey: null,
          imageFit: "cover",
        },
        elements: [
          {
            id: "t1",
            type: "text",
            x: 40,
            y: 40,
            width: 400,
            text: "{{recipientName}}",
            fontFamily: "Inter",
            fontSize: 24,
            bold: false,
            underline: false,
            fill: "#111111",
            align: "center",
            lineHeight: 1.2,
            letterSpacing: 0,
            direction: "ltr",
            rotation: 0,
            opacity: 1,
          },
        ],
      },
    ]);
    expect(tpl.code).toBe("SUCCESS");
    expect((await call("cert_template_publish", [board, tpl.id, 1])).code).toBe(
      "SUCCESS"
    );
    return tpl.id as string;
  }
  async function appoint(m: string, committeeId: string, position: string) {
    const result = await call("assign_leadership", [
      board,
      m,
      committeeId,
      null,
      position,
      null,
    ]);
    expect(result.code).toBe("SUCCESS");
  }

  it("adds five scopable attendance permissions, backfilled from the registrations keys", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(58);
    const keys =
      await admin`SELECT key, scopable FROM private.permission_catalog WHERE area = 'attendance' ORDER BY sort_order`;
    expect(keys.map((k) => k.key)).toEqual([
      "attendance.view",
      "attendance.configure",
      "attendance.scan",
      "attendance.record",
      "attendance.export",
    ]);
    expect(keys.every((k) => k.scopable)).toBe(true);
    // Every level that reads or manages registrations has the matching attendance keys.
    const missing = await admin`
      SELECT l.access_level, b.new_key FROM private.access_level_permissions l
      JOIN (VALUES ('registrations.view', 'attendance.view'), ('registrations.view', 'attendance.export'),
        ('registrations.manage', 'attendance.configure'), ('registrations.manage', 'attendance.scan'),
        ('registrations.manage', 'attendance.record')) b(old_key, new_key) ON b.old_key = l.permission
      WHERE NOT EXISTS (SELECT 1 FROM private.access_level_permissions n
        WHERE n.access_level = l.access_level AND n.permission = b.new_key)`;
    expect(missing).toEqual([]);
  });

  it("keeps an activity and an attendance switch on forms without an event, and never on an event's", async () => {
    const form = await standalone();
    const starts = new Date(Date.now() + 5 * 86400_000);
    const ends = new Date(starts.getTime() + 3 * 3600_000);
    const saved = await save(form, {
      activityStartsAt: starts.toISOString(),
      activityEndsAt: ends.toISOString(),
      activityLocation: "  Hall B  ",
      attendanceEnabled: true,
    });
    expect(saved.code).toBe("SUCCESS");
    expect(saved.form).toMatchObject({
      attendanceEnabled: true,
      activityLocation: "Hall B",
      activity: { location: "Hall B" },
      abilities: { attendance: true, communications: true, certificates: true },
    });
    expect(new Date(saved.form.activity.startsAt)).toEqual(starts);
    // An end before the start, or a bad value, is refused.
    expect(
      (
        await save(form, {
          activityEndsAt: new Date(starts.getTime() - 60_000).toISOString(),
        })
      ).code
    ).toBe("VALIDATION_ERROR");
    expect((await save(form, { attendanceEnabled: "maybe" })).code).toBe(
      "VALIDATION_ERROR"
    );
    // The public form shows the activity and the switch.
    const pub = await call("form_public", [form]);
    expect(pub.form ?? pub).toMatchObject({
      activity: { location: "Hall B" },
      attendance: true,
    });

    // An event's form takes all of it from the event.
    const eventForm = await formOf(await event(c1));
    expect(
      await call("form_save", [
        board,
        eventForm,
        await revision(eventForm),
        { activityLocation: "Elsewhere" },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "event" });
    expect(
      await call("form_save", [
        board,
        eventForm,
        await revision(eventForm),
        { attendanceEnabled: false },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "event" });
    expect(
      (
        await admin`SELECT attendance_enabled, activity_location FROM private.registration_forms WHERE id = ${eventForm}`
      )[0]
    ).toEqual({ attendance_enabled: true, activity_location: null });
    // A copy keeps the switch and the place, not the dates.
    const copy = await call("form_duplicate", [board, form]);
    expect(
      (
        await admin`SELECT attendance_enabled, activity_location, activity_starts_at FROM private.registration_forms WHERE id = ${copy.id}`
      )[0]
    ).toEqual({
      attendance_enabled: true,
      activity_location: "Hall B",
      activity_starts_at: null,
    });
  });

  it("keeps every engine row's event equal to its form's, whatever a caller writes", async () => {
    const form = await standalone();
    const eventId = await event(c1);
    const eventForm = await formOf(eventId);
    // A legacy caller that gives only the event gets the event's form.
    await admin`INSERT INTO private.event_reminder_rules (event_id, offset_minutes, kind, template_id, recipients, created_by)
      VALUES (${eventId}, 1440, 'reminder', '0e000000-0000-4000-8000-000000000103', 'confirmed', ${board})`;
    expect(
      (
        await admin`SELECT form_id FROM private.event_reminder_rules WHERE event_id = ${eventId}`
      )[0].form_id
    ).toBe(eventForm);
    // A form's row cannot claim another event.
    await expect(
      admin`INSERT INTO private.event_reminder_rules (form_id, event_id, offset_minutes, kind, template_id, recipients, created_by)
        VALUES (${form}, ${eventId}, 1440, 'reminder', '0e000000-0000-4000-8000-000000000103', 'confirmed', ${board})`
    ).rejects.toMatchObject({ code: "23514" });
    expect((await session(board, form, "set_mode", "open")).code).toBe(
      "SUCCESS"
    );
    await expect(
      admin`UPDATE private.event_checkin_sessions SET event_id = ${eventId} WHERE form_id = ${form}`
    ).rejects.toMatchObject({ code: "23514" });
    // The tables stay closed to the application role.
    for (const table of [
      "event_checkin_sessions",
      "event_comm_settings",
      "certificate_event_settings",
    ])
      await expect(
        runtime.unsafe(`SELECT * FROM private.${table}`)
      ).rejects.toThrow();
  });

  it("takes attendance on a form without an event: sessions, codes, passes, walk-ins, manual records, lists and history", async () => {
    const off = await standalone();
    expect(await session(board, off, "read")).toMatchObject({
      code: "SUCCESS",
      available: false,
    });
    expect((await session(board, off, "open")).code).toBe("INVALID_TRANSITION");

    const form = await standalone({
      attendanceEnabled: true,
      activityStartsAt: new Date(Date.now() + 3600_000).toISOString(),
      activityLocation: "Lab 3",
    });
    const seated = await member("Seated Person");
    const stranger = await member("Walk In");
    expect(
      (await call("form_register", [form, seated.id, null, {}])).code
    ).toBe("SUCCESS");
    const opened = await session(board, form, "open");
    expect(opened).toMatchObject({
      code: "SUCCESS",
      canManage: true,
      canScan: true,
      canRecord: true,
      canExport: true,
      available: true,
      formId: form,
      eventId: null,
    });
    const live = (await session(board, form, "read")).checkinCode as string;
    expect(live).toMatch(/^[0-9a-f]{64}$/);
    // The member's view, then their check-in with the live code.
    expect(
      await call("form_member_attendance", [seated.id, form])
    ).toMatchObject({
      code: "SUCCESS",
      checkinOpen: true,
      registration: { status: "confirmed", attended: false },
      activity: { location: "Lab 3" },
    });
    expect(
      (await call("form_confirm_attendance", [seated.id, form, live])).code
    ).toBe("SUCCESS");
    expect((await registration(form, seated.id)).attended).toBe(true);
    // Registration required: a stranger is refused; open mode admits them as a walk-in by pass.
    expect(
      (await call("form_confirm_attendance", [stranger.id, form, live])).code
    ).toBe("NOT_REGISTERED");
    expect((await session(board, form, "set_mode", "open")).code).toBe(
      "SUCCESS"
    );
    const token = (await call("issue_member_pass", [stranger.id])).token;
    expect(await call("form_scan_pass", [board, form, token])).toMatchObject({
      code: "SUCCESS",
      alreadyAttended: false,
    });
    expect(await registration(form, stranger.id)).toMatchObject({
      walk_in: true,
      attended: true,
      checkin_method: "pass",
    });
    // A manual correction with a reason, audited with the form.
    const seatedRow = await registration(form, seated.id);
    expect(
      (
        await call("form_manual_attendance", [
          board,
          form,
          seatedRow.id,
          false,
          "recorded_in_error",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await audit(form, "attendance.manual_reverted")).toHaveLength(1);
    // Lists, export and history.
    const list = await call("form_attendance_list", [
      board,
      form,
      "all",
      "",
      0,
      50,
      false,
      "csv",
    ]);
    expect(list).toMatchObject({ code: "SUCCESS", total: 2 });
    expect(
      (
        await call("form_attendance_list", [
          board,
          form,
          "walk_in",
          "",
          0,
          50,
          true,
          "xlsx",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await audit(form, "attendance.exported")).toHaveLength(1);
    const history = await call("form_attendance_history", [board, form, 0, 50]);
    expect(history.code).toBe("SUCCESS");
    expect(history.rows.length).toBeGreaterThanOrEqual(3);
    // Turning attendance off stops check-in at once.
    expect((await save(form, { attendanceEnabled: false })).code).toBe(
      "SUCCESS"
    );
    expect(
      (await call("form_confirm_attendance", [seated.id, form, live])).code
    ).toBe("NOT_FOUND");
  });

  it("gives Chiefs and Assistant Chiefs the same attendance powers from their committee's grants", async () => {
    const c = await committee();
    const form = await standalone({ attendanceEnabled: true }, c);
    const chief = await member();
    const assistant = await member();
    const viewer = await member();
    await grant(c, ["attendance.view"]);
    await appoint(viewer.id, c, "chief");
    expect(await session(viewer.id, form, "read")).toMatchObject({
      code: "SUCCESS",
      canManage: false,
      canScan: false,
      checkinCode: null,
    });
    expect((await session(viewer.id, form, "open")).code).toBe("NOT_FOUND");
    expect(
      (
        await call("form_attendance_list", [
          viewer.id,
          form,
          "all",
          "",
          0,
          50,
          true,
          "csv",
        ])
      ).code
    ).toBe("NOT_FOUND");

    const other = await committee();
    const otherForm = await standalone({ attendanceEnabled: true }, other);
    await grant(other, [
      "attendance.view",
      "attendance.configure",
      "attendance.scan",
      "attendance.record",
      "attendance.export",
    ]);
    await appoint(chief.id, other, "chief");
    await appoint(assistant.id, other, "assistant_chief");
    for (const leader of [chief, assistant]) {
      expect(await session(leader.id, otherForm, "open")).toMatchObject({
        code: "SUCCESS",
        canManage: true,
        canRecord: true,
      });
      expect((await session(leader.id, otherForm, "close")).code).toBe(
        "SUCCESS"
      );
      // Own committee only.
      expect((await session(leader.id, form, "read")).code).toBe("NOT_FOUND");
    }
  });

  it("emails review outcomes only once turned on, and keeps the event-only kinds to events", async () => {
    const form = await standalone({ acceptance: "manual" });
    const campaigns = () =>
      admin`SELECT c.event_kind, c.origin, d.email FROM private.email_campaigns c
        JOIN private.email_deliveries d ON d.campaign_id = c.id WHERE c.form_id = ${form} ORDER BY c.created_at, d.email`;
    // Off until turned on: a registration queues nothing.
    const early = await member();
    expect((await call("form_register", [form, early.id, null, {}])).code).toBe(
      "PENDING"
    );
    expect(await campaigns()).toEqual([]);

    const overview = await call("form_comm_overview", [board, form]);
    expect(overview.code).toBe("SUCCESS");
    const kinds = overview.settings.map((s: R) => s.kind);
    expect(kinds).toContain("submission_received");
    expect(kinds).not.toContain("date_changed");
    expect(overview.event).toMatchObject({ id: null, formId: form });
    const setting = (kind: string, recipients: string, n: string) => ({
      kind,
      templateId: `0e000000-0000-4000-8000-0000000001${n}`,
      language: "both",
      recipients,
      enabled: true,
    });
    for (const [kind, recipients, n] of [
      ["submission_received", "pending", "13"],
      ["accepted", "confirmed", "14"],
      ["rejected", "rejected", "15"],
    ])
      expect(
        (
          await call("form_comm_settings_save", [
            board,
            form,
            setting(kind, recipients, n),
          ])
        ).code
      ).toBe("SUCCESS");
    expect(
      await call("form_comm_settings_save", [
        board,
        form,
        { ...setting("date_changed", "registered", "01"), enabled: false },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "kind" });

    const a = await member();
    const b = await member();
    for (const m of [a, b])
      expect((await call("form_register", [form, m.id, null, {}])).code).toBe(
        "PENDING"
      );
    const ra = await registration(form, a.id);
    const rb = await registration(form, b.id);
    expect(
      (
        await call("form_review", [
          board,
          form,
          { ids: [ra.id], decision: "approve" },
        ])
      ).approved
    ).toBe(1);
    expect(
      (
        await call("form_review", [
          board,
          form,
          { ids: [rb.id], decision: "reject" },
        ])
      ).rejected
    ).toBe(1);
    const sent = await campaigns();
    expect(sent.filter((s) => s.origin !== "automatic")).toEqual([]);
    expect(sent.map((s) => `${s.event_kind}:${s.email}`).sort()).toEqual(
      [
        `submission_received:${a.email}`,
        `submission_received:${b.email}`,
        `accepted:${a.email}`,
        `rejected:${b.email}`,
      ].sort()
    );
    // A reversed decision is a new outcome: rejected, then accepted, then rejected again.
    for (const decision of ["approve", "reject"])
      expect(
        (await call("form_review", [board, form, { ids: [rb.id], decision }]))
          .code
      ).toBe("SUCCESS");
    expect(
      (await campaigns())
        .filter((s) => s.email === b.email)
        .map((s) => s.event_kind)
    ).toEqual(["submission_received", "rejected", "accepted", "rejected"]);
    // A reminder rule needs the activity's start.
    expect(
      await call("form_reminder_save", [
        board,
        form,
        null,
        {
          offsetMinutes: 1440,
          kind: "reminder",
          templateId: "0e000000-0000-4000-8000-000000000103",
          language: "both",
          recipients: "confirmed",
        },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "activity" });
  });

  it("sends to the form's groups now, with a preview of the real recipients", async () => {
    const form = await standalone({ acceptance: "manual" });
    const a = await member();
    const b = await member();
    for (const m of [a, b]) await call("form_register", [form, m.id, null, {}]);
    const rb = await registration(form, b.id);
    await call("form_review", [
      board,
      form,
      { ids: [rb.id], decision: "approve" },
    ]);
    const spec = (recipients: string) => ({
      kind: "announcement",
      templateId: "0e000000-0000-4000-8000-000000000110",
      language: "both",
      recipients,
      requestKey: randomUUID(),
    });
    const preview = await call("form_comm_preview", [
      board,
      form,
      spec("pending"),
    ]);
    expect(preview.code).toBe("SUCCESS");
    const sent = await call("form_comm_send", [board, form, spec("all")]);
    expect(sent).toMatchObject({ code: "SUCCESS" });
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.email_deliveries d
          JOIN private.email_campaigns c ON c.id = d.campaign_id WHERE c.form_id = ${form} AND c.event_kind = 'announcement'`
      )[0].n
    ).toBe(2);
    // A reminder is sent once, even from a form without a date.
    const reminder = () => ({
      ...spec("confirmed"),
      kind: "reminder",
      templateId: "0e000000-0000-4000-8000-000000000103",
    });
    expect(
      await call("form_comm_send", [board, form, reminder()])
    ).toMatchObject({ code: "SUCCESS", recipients: 1 });
    expect((await call("form_comm_send", [board, form, reminder()])).code).toBe(
      "NO_RECIPIENTS"
    );
    // Only this form's responses can be selected.
    const elsewhere = await standalone();
    const other = await member();
    await call("form_register", [elsewhere, other.id, null, {}]);
    expect(
      await call("form_comm_send", [
        board,
        form,
        {
          ...spec("selected"),
          registrations: [(await registration(elsewhere, other.id)).id],
        },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "registrations" });
    // Without the permission, nothing.
    const outsider = await user();
    expect(
      (await call("form_comm_send", [outsider, form, spec("all")])).code
    ).toBe("NOT_FOUND");
  });

  it("issues certificates by the form's rule: disabled, manual, on acceptance and on completion", async () => {
    const tpl = { id: await certTemplate() };
    const form = await standalone({ acceptance: "manual" });
    const a = await member();
    await call("form_register", [form, a.id, null, {}]);
    const ra = await registration(form, a.id);
    const issue = (role = "participant") =>
      call("cert_issue_with_email", [
        board,
        {
          kind: "form",
          formId: form,
          templateId: tpl.id,
          delivery: "profile",
          recipients: [{ registrationId: ra.id, role }],
        },
      ]);
    // Disabled by default for a form without an event.
    expect(
      (await call("cert_form_overview", [board, form])).settings
    ).toMatchObject({ rule: "disabled" });
    expect((await issue()).code).toBe("CERTIFICATES_DISABLED");
    // On attendance needs attendance.
    expect(
      await call("cert_form_settings_save", [
        board,
        form,
        { rule: "on_attendance", templateId: tpl.id },
      ])
    ).toMatchObject({ code: "VALIDATION_ERROR", field: "attendance" });
    // Manual: only accepted responses, once, under the form's key.
    expect(
      (
        await call("cert_form_settings_save", [
          board,
          form,
          { rule: "manual", templateId: tpl.id },
        ])
      ).code
    ).toBe("SUCCESS");
    expect((await issue()).code).toBe("NOTHING_TO_ISSUE");
    await call("form_review", [
      board,
      form,
      { ids: [ra.id], decision: "approve" },
    ]);
    const issued = await issue();
    expect(issued).toMatchObject({ code: "SUCCESS", created: 1 });
    expect(
      (
        await admin`SELECT dedupe_key, form_id, event_id FROM private.issued_certificates WHERE id = ${issued.certificateIds[0]}`
      )[0]
    ).toEqual({
      dedupe_key: `form:${form}:participant:${a.id}`,
      form_id: form,
      event_id: null,
    });
    expect((await issue()).skipped[0].reason).toBe("DUPLICATE");

    // On acceptance: accepting issues at once.
    const accepting = await standalone({ acceptance: "manual" });
    expect(
      (
        await call("cert_form_settings_save", [
          board,
          accepting,
          { rule: "on_acceptance", templateId: tpl.id },
        ])
      ).code
    ).toBe("SUCCESS");
    const b = await member();
    await call("form_register", [accepting, b.id, null, {}]);
    const rb = await registration(accepting, b.id);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.issued_certificates WHERE form_id = ${accepting}`
      )[0].n
    ).toBe(0);
    await call("form_review", [
      board,
      accepting,
      { ids: [rb.id], decision: "approve" },
    ]);
    expect(
      (
        await admin`SELECT dedupe_key FROM private.issued_certificates WHERE form_id = ${accepting}`
      ).map((r) => r.dedupe_key)
    ).toEqual([`form:${accepting}:participant:${b.id}`]);

    // On completion: the organizers' mark issues; clearing it does not revoke.
    const completing = await standalone();
    expect(
      (
        await call("cert_form_settings_save", [
          board,
          completing,
          { rule: "on_completion", templateId: tpl.id },
        ])
      ).code
    ).toBe("SUCCESS");
    const c = await member();
    await call("form_register", [completing, c.id, null, {}]);
    const rc = await registration(completing, c.id);
    const count = async () =>
      (
        await admin`SELECT count(*)::int AS n FROM private.issued_certificates WHERE form_id = ${completing}`
      )[0].n;
    expect(await count()).toBe(0);
    expect(
      await call("form_review", [
        board,
        completing,
        { ids: [rc.id], decision: "complete" },
      ])
    ).toMatchObject({ code: "SUCCESS", completed: 1 });
    expect(await count()).toBe(1);
    expect(await audit(completing, "registration.completed")).toHaveLength(1);
    expect(
      await call("form_review", [
        board,
        completing,
        { ids: [rc.id], decision: "uncomplete" },
      ])
    ).toMatchObject({ code: "SUCCESS", uncompleted: 1 });
    expect((await registration(completing, c.id)).completed_at).toBeNull();
    expect(await count()).toBe(1);
  });

  it("shows a form's people only to who issues or automates certificates, within the committee", async () => {
    const c = await committee();
    const form = await standalone({}, c);
    const person = await member();
    await call("form_register", [form, person.id, null, {}]);
    const chief = await member();
    await grant(c, ["certificates.view"]);
    await appoint(chief.id, c, "chief");
    expect(await call("cert_form_overview", [chief.id, form])).toMatchObject({
      code: "SUCCESS",
      recipients: [],
      abilities: { configure: false, issue: false },
    });
    expect(
      (
        await call("cert_form_settings_save", [
          chief.id,
          form,
          { rule: "disabled" },
        ])
      ).code
    ).toBe("NOT_FOUND");
    await grant(c, ["certificates.view", "certificates.issue_linked"]);
    expect(
      (await call("cert_form_overview", [chief.id, form])).recipients
    ).toHaveLength(1);
    expect(
      (await call("cert_form_overview", [chief.id, await standalone()])).code
    ).toBe("NOT_FOUND");
  });

  it("keeps an event's certificate settings: automatic issuing stays on attendance under the event key", async () => {
    const eventId = await event(c1);
    const form = await formOf(eventId);
    expect(
      (await call("cert_form_overview", [board, form])).settings
    ).toMatchObject({ rule: "manual" });
    // Turning attendance off is refused while certificates follow attendance.
    const standaloneForm = await standalone({ attendanceEnabled: true });
    const tpl = [{ id: await certTemplate() }];
    expect(
      (
        await call("cert_form_settings_save", [
          board,
          standaloneForm,
          { rule: "on_attendance", templateId: tpl[0].id },
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      await save(standaloneForm, { attendanceEnabled: false })
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      field: "attendanceEnabled",
    });
  });

  it("marks completion on confirmed responses only, and points organizers to the head of the waitlist", async () => {
    const form = await standalone({
      capacity: 1,
      waitlist: true,
      allowWithdraw: true,
    });
    const [a, b, c] = [await member(), await member(), await member()];
    expect((await call("form_register", [form, a.id, null, {}])).code).toBe(
      "SUCCESS"
    );
    for (const m of [b, c])
      expect(
        (
          await call("form_register", [
            form,
            m.id,
            null,
            { intent: "join_waitlist" },
          ])
        ).code
      ).toBe("WAITLISTED");
    const rb = await registration(form, b.id);
    expect(rb.status).toBe("waitlisted");
    // A page of one, sorted by name, still names the first person on the waitlist.
    const page = await call("form_responses", [
      board,
      form,
      { status: "confirmed", limit: 1 },
    ]);
    expect(page.nextWaitlisted).toMatchObject({ id: rb.id, name: b.name });
    // Completion skips anyone not confirmed.
    expect(
      await call("form_review", [
        board,
        form,
        { ids: [rb.id], decision: "complete" },
      ])
    ).toMatchObject({ completed: 0, skipped: 1 });
    const ra = await registration(form, a.id);
    await call("form_review", [
      board,
      form,
      { ids: [ra.id], decision: "complete" },
    ]);
    const one = await call("form_response", [board, ra.id]);
    expect(
      one.response?.completedAt ?? one.registration?.completedAt
    ).toBeTruthy();
    expect(
      (await call("form_responses", [board, form, {}])).counts.completed
    ).toBe(1);
    // A completed response can still be withdrawn: the mark never blocks a status change.
    expect((await call("form_withdraw", [a.id, form])).code).toBe("SUCCESS");
  });

  it("lists a member's own form registrations, linking guest ones made with their confirmed email", async () => {
    const m = await member();
    const form = await standalone({
      activityStartsAt: new Date(Date.now() + 86400_000).toISOString(),
      activityLocation: "Studio",
    });
    // A guest registration with the member's address, made before signing in.
    expect(
      (
        await call("form_register", [
          form,
          null,
          "10.9.8.7",
          { name: m.name, email: m.email },
        ])
      ).code
    ).toBe("SUCCESS");
    const mine = await call("form_own_registrations", [m.id]);
    expect(mine.code).toBe("SUCCESS");
    expect(mine.registrations).toEqual([
      expect.objectContaining({
        formId: form,
        status: "confirmed",
        context: { kind: "standalone" },
        activity: expect.objectContaining({ location: "Studio" }),
        attendance: false,
      }),
    ]);
    expect((await registration(form, m.id)).member_id).toBe(m.id);
    // An event's registrations stay in list_own_registrations, not here.
    const eventForm = await formOf(await event(c1));
    await call("form_register", [eventForm, m.id, null, {}]);
    expect(
      (await call("form_own_registrations", [m.id])).registrations
    ).toHaveLength(1);
  });

  it("opens only the entry points to the application, never the internal routines", async () => {
    for (const fn of [
      "form_attendance_session",
      "form_comm_send",
      "cert_form_settings_save",
      "form_own_registrations",
    ])
      expect(
        (
          await admin`SELECT bool_and(has_function_privilege('app_runtime', p.oid, 'EXECUTE')) AS ok
            FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = ${fn}`
        )[0].ok
      ).toBe(true);
    for (const fn of [
      "cert_issue",
      "cert_issue_base",
      "cert_issue_form",
      "form_record_checkin",
      "form_comm_recipients",
    ])
      expect(
        (
          await admin`SELECT bool_or(has_function_privilege('app_runtime', p.oid, 'EXECUTE')) AS ok
            FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname = ${fn}`
        )[0].ok
      ).toBe(false);
  });
});
