import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0064 (ADR 0053) under the real restricted roles: four registration methods stored on the
// event, the form's dates and status applied to each, nothing registered here for the others, the
// confirmation and audit of a change, and what the public (anon, and the website through Core) sees.
describe("event registration methods (0064, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const DAY = 86_400_000;
  const URL = "https://docs.google.com/forms/d/e/1FAIpQLSexample/viewform";
  const EMAIL = "events@example.org";
  const tag = () => randomBytes(4).toString("hex");
  const at = (offset: number) => {
    const d = new Date(Date.now() + offset);
    d.setUTCSeconds(0, 0);
    return d;
  };
  const ip = () =>
    `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0] || 1}`;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user(email = `rm.${tag()}@example.org`) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    return id;
  }
  async function member() {
    const email = `rmm.${tag()}@example.org`;
    const id = await user(email);
    await admin`INSERT INTO public.members ${admin({ id, full_name: `Member ${tag()}`, email, major: "civil", category: "industry_professional" })}`;
    return { id, email };
  }
  async function committee() {
    const id = randomUUID();
    const slug = `rm-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`RM ${slug}`},${slug})`;
    return id;
  }
  async function manager(committeeId: string) {
    const id = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by)
      VALUES(${id},'COMMITTEE_MANAGER',${committeeId},${id})`;
    return id;
  }

  let board = "";
  let home = "";
  let own = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    home = await committee();
    own = await manager(home);
  });

  type Registration = {
    method?: string;
    url?: string | null;
    email?: string | null;
    opensAt?: string | null;
    closesAt?: string | null;
    acknowledged?: boolean;
  };
  const CONTENT = {
    titleEn: "Robot sumo",
    titleAr: "سومو الروبوت",
    descriptionEn: "A complete description.",
    descriptionAr: null,
  };
  /** The dashboard's create (`save_event` with the registration settings). */
  const create = (
    actor: string,
    registration: Registration | null,
    options: { committee?: string; start?: Date } = {}
  ) =>
    call("save_event", [
      actor,
      null,
      options.committee ?? home,
      null,
      CONTENT,
      options.start ?? at(20 * DAY),
      "Hall 4",
      null,
      null,
      false,
      null,
      registration,
    ]);
  const row = async (id: string) =>
    (
      await admin`SELECT * FROM public.events WHERE id = ${id}`
    )[0] as unknown as R;
  const formOf = async (id: string) =>
    (
      await admin`SELECT * FROM private.registration_forms WHERE event_id = ${id}`
    )[0] as unknown as R;
  /** The dashboard's edit: everything as it is except what `change` and `registration` say. */
  async function edit(
    actor: string,
    id: string,
    registration: Registration | null,
    change: { start?: Date; capacity?: number | null; revision?: number } = {}
  ) {
    const e = await row(id);
    return call("save_event", [
      actor,
      id,
      null,
      change.revision ?? e.revision,
      {
        titleEn: e.title_en,
        titleAr: e.title_ar,
        descriptionEn: e.description_en,
        descriptionAr: e.description_ar,
      },
      change.start ?? e.event_date,
      e.location,
      change.capacity === undefined ? e.capacity : change.capacity,
      e.cover_image_key,
      e.phone_required,
      e.ends_at,
      registration,
    ]);
  }
  async function published(
    registration: Registration | null = null,
    start = at(20 * DAY)
  ) {
    const created = await create(own, registration, { start });
    expect(created.code).toBe("SUCCESS");
    expect(
      (await call("publish_event", [own, created.eventId, created.revision]))
        .code
    ).toBe("SUCCESS");
    return created.eventId as string;
  }
  /** What the website gets: availability, the registration object and the event's form. */
  async function seen(id: string) {
    const [event] =
      await runtime`SELECT availability FROM private.get_public_event(${id})`;
    const [options] =
      await runtime`SELECT registration FROM private.public_event_options(${[id]}::uuid[])`;
    return {
      availability: event?.availability as string | undefined,
      registration: options?.registration as R | undefined,
      form: await call("event_form_summary", [id]),
    };
  }
  const guest = async (id: string, spec: R = {}) =>
    call("form_register", [
      (await formOf(id)).id,
      null,
      ip(),
      { name: `Guest ${tag()}`, email: `g.${tag()}@example.org`, ...spec },
    ]);
  const audits = (id: string, action: string) =>
    admin`SELECT actor_user_id, changes FROM private.uc02_audit
      WHERE event_id = ${id} AND action = ${action} ORDER BY occurred_at, id`;

  it("keeps every existing event internal, and the settings out of anon's reach", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(64);
    // An event saved by a caller that knows nothing of methods is internal, as before.
    const id = randomUUID();
    await admin`INSERT INTO public.events ${admin({ id, title: "Older event", description: "Synthetic.", event_date: at(9 * DAY), committee_id: home, status: "published" })}`;
    expect(await row(id)).toMatchObject({
      registration_method: "internal",
      registration_url: null,
      registration_email: null,
    });
    expect(await seen(id)).toMatchObject({
      availability: "open",
      registration: {
        method: "internal",
        state: "open",
        url: null,
        email: null,
      },
      form: { code: "SUCCESS", custom: false },
    });
    // anon still reads a published event, but none of the new columns.
    const rows = await admin.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE anon");
      return tx`SELECT id, title FROM public.events WHERE id = ${id}`;
    });
    expect(rows).toHaveLength(1);
    for (const column of [
      "registration_method",
      "registration_url",
      "registration_email",
    ])
      await expect(
        admin.begin(async (tx) => {
          await tx.unsafe("SET LOCAL ROLE anon");
          return tx.unsafe(`SELECT ${column} FROM public.events`);
        })
      ).rejects.toThrow(/permission denied/);
  });

  it("refuses unsafe links and addresses in the routine and in the table", async () => {
    const problem = async (registration: Registration) => {
      const r = await create(own, registration);
      return `${r.code}:${r.field}:${r.reason}`;
    };
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "ftp://example.com/form",
      "//example.com/form",
      "forms.gle/abc",
      "https://user:secret@example.com/form",
      "https://forms.gle@evil.example/form",
      "https://localhost/form",
      "https://127.0.0.1/form",
      "https://example.com/a b",
      'https://example.com/"onclick',
      "https://example.com/<script>",
      "https://example.com/\\evil",
      "https://example.com/\nSet-Cookie:x",
    ])
      expect([url, await problem({ method: "external", url })]).toEqual([
        url,
        "VALIDATION_ERROR:registrationUrl:invalid",
      ]);
    expect(
      await problem({
        method: "external",
        url: `https://example.com/${"a".repeat(2000)}`,
      })
    ).toBe("VALIDATION_ERROR:registrationUrl:too_long");
    expect(await problem({ method: "external" })).toBe(
      "VALIDATION_ERROR:registrationUrl:required"
    );
    for (const email of [
      "not-an-address",
      "a@b",
      "a@example.com?bcc=b@example.com",
      "a@example.com,b@example.com",
      "a b@example.com",
      "<a@example.com>",
      "a..b@example.com",
      "a@example.com\nBcc: b@example.com",
    ])
      expect([email, await problem({ method: "email", email })]).toEqual([
        email,
        "VALIDATION_ERROR:registrationEmail:invalid",
      ]);
    expect(await problem({ method: "email", email: "  " })).toBe(
      "VALIDATION_ERROR:registrationEmail:required"
    );
    expect(await problem({ method: "phone" })).toBe(
      "VALIDATION_ERROR:registrationMethod:required"
    );
    expect(
      await problem({ method: "none", extra: 1 } as unknown as Registration)
    ).toBe("VALIDATION_ERROR:registration:invalid");
    // The table refuses the same values whatever writes them.
    const id = await published();
    await expect(
      admin`UPDATE public.events SET registration_url = 'javascript:alert(1)' WHERE id = ${id}`
    ).rejects.toThrow(/events_registration_url_check/);
    await expect(
      admin`UPDATE public.events SET registration_email = 'a@example.com?cc=b@example.com' WHERE id = ${id}`
    ).rejects.toThrow(/events_registration_email_check/);
    await expect(
      admin`UPDATE public.events SET registration_method = 'external' WHERE id = ${id}`
    ).rejects.toThrow(/events_registration_target_check/);
    // Usual links and addresses are accepted.
    for (const url of [
      URL,
      `${URL}?usp=pp_url&entry.123=Robot%20sumo#top`,
      "http://forms.example.org:8080/r/AbCd",
      "https://xn--mgbah1a3hjkrd.xn--mgbx4cd0ab/form",
    ])
      expect([
        url,
        (await create(own, { method: "external", url })).code,
      ]).toEqual([url, "SUCCESS"]);
    for (const email of [EMAIL, "Robotics.Team+sumo@example.org"])
      expect([
        email,
        (await create(own, { method: "email", email })).code,
      ]).toEqual([email, "SUCCESS"]);
  });

  it("shows each method's registration, with the link or address only while it is open", async () => {
    const external = await published({ method: "external", url: URL });
    expect(await seen(external)).toEqual({
      availability: "closed",
      registration: {
        method: "external",
        state: "open",
        opensAt: null,
        closesAt: expect.any(String),
        url: URL,
        email: null,
      },
      form: { code: "NOT_FOUND" },
    });
    const email = await published({ method: "email", email: EMAIL });
    expect((await seen(email)).registration).toMatchObject({
      method: "email",
      state: "open",
      url: null,
      email: EMAIL,
    });
    const none = await published({ method: "none" });
    expect((await seen(none)).registration).toEqual({
      method: "none",
      state: "none",
      opensAt: null,
      closesAt: null,
      url: null,
      email: null,
    });

    // Not open yet, closed by date, closed by an organizer, marked full, started: no link.
    const form = await formOf(external);
    const states = async () => (await seen(external)).registration;
    const dates = (opensAt: Date | null, closesAt: Date | null) =>
      admin`UPDATE private.registration_forms SET opens_at = ${opensAt}, closes_at = ${closesAt} WHERE id = ${form.id}`;
    await dates(at(2 * DAY), null);
    expect(await states()).toMatchObject({ state: "not_open", url: null });
    await dates(at(-3 * DAY), at(-DAY));
    expect(await states()).toMatchObject({ state: "closed", url: null });
    await dates(null, null);
    expect(await states()).toMatchObject({ state: "open", url: URL });
    expect((await call("form_set_status", [own, form.id, "close"])).code).toBe(
      "SUCCESS"
    );
    expect(await states()).toMatchObject({ state: "closed", url: null });
    expect((await call("form_set_status", [own, form.id, "reopen"])).code).toBe(
      "SUCCESS"
    );
    expect(
      (
        await call("hold_event_full", [
          own,
          external,
          (await row(external)).revision,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(await states()).toMatchObject({ state: "full", url: null });
    const past = await published(
      { method: "external", url: URL },
      at(-2 * DAY)
    );
    expect((await seen(past)).registration).toMatchObject({
      state: "closed",
      url: null,
    });
    const pastNone = await published({ method: "none" }, at(-2 * DAY));
    expect((await seen(pastNone)).registration).toMatchObject({
      state: "none",
    });
    // A draft shows nothing to the public.
    const draft = await create(own, { method: "external", url: URL });
    expect(await seen(draft.eventId)).toEqual({
      availability: undefined,
      registration: undefined,
      form: { code: "NOT_FOUND" },
    });
  });

  it("derives the ESSQU form's state: open, waitlist, full and manual acceptance", async () => {
    const id = await published();
    expect((await edit(own, id, null, { capacity: 1 })).code).toBe("SUCCESS");
    expect((await guest(id)).code).toBe("SUCCESS");
    expect(await seen(id)).toMatchObject({
      availability: "waitlist",
      registration: { state: "waitlist" },
    });
    // Without a waitlist nobody can register: closed for older readers, full for new ones.
    const form = await formOf(id);
    await admin`UPDATE private.registration_forms SET waitlist = false WHERE id = ${form.id}`;
    expect(await seen(id)).toMatchObject({
      availability: "closed",
      registration: { state: "full" },
    });
    expect(await guest(id)).toEqual({ code: "FULL", waitlist: false });
    // Organizers who accept by hand keep taking requests.
    await admin`UPDATE private.registration_forms SET acceptance = 'manual' WHERE id = ${form.id}`;
    expect(await seen(id)).toMatchObject({
      availability: "open",
      registration: { state: "open" },
    });
    expect((await guest(id)).code).toBe("PENDING");
  });

  it("takes no registration, upload or answer here while another method is chosen", async () => {
    const id = await published();
    const form = await formOf(id);
    // A registration made before the change, by a member who may edit and withdraw.
    await admin`UPDATE private.registration_forms SET allow_edit = true, allow_withdraw = true WHERE id = ${form.id}`;
    const person = await member();
    expect(
      (await call("form_register", [form.id, person.id, null, {}])).code
    ).toBe("SUCCESS");
    const changed = await edit(own, id, {
      method: "external",
      url: URL,
      acknowledged: true,
    });
    expect(changed).toMatchObject({
      code: "SUCCESS",
      registrationMethodChanged: true,
    });

    expect((await guest(id)).code).toBe("REGISTRATION_CLOSED");
    expect(
      (await call("form_register", [form.id, (await member()).id, null, {}]))
        .code
    ).toBe("REGISTRATION_CLOSED");
    // The earlier event routines (an older website) are refused as well.
    expect(
      (
        await call("register_event_guest", [
          id,
          "Guest",
          `g.${tag()}@example.org`,
          "register",
          ip(),
          null,
        ])
      ).code
    ).toBe("REGISTRATION_CLOSED");
    expect(
      (
        await call("register_event_member", [
          (await member()).id,
          id,
          "register",
          ip(),
        ])
      ).code
    ).toBe("REGISTRATION_CLOSED");
    expect(
      (
        await call("form_upload_begin", [
          form.id,
          null,
          ip(),
          {
            questionId: "q_aaaaaaaa",
            mediaType: "application/pdf",
            byteSize: 10,
            sha256: "a".repeat(64),
            fileName: "a.pdf",
            bucket: "bucket",
          },
        ])
      ).code
    ).toBe("REGISTRATION_CLOSED");
    expect(
      (await call("form_update_answers", [person.id, form.id, { answers: {} }]))
        .code
    ).toBe("REGISTRATION_CLOSED");
    // The member still sees the registration, and may withdraw.
    expect(
      await call("form_my_registration", [person.id, form.id])
    ).toMatchObject({
      code: "SUCCESS",
      registration: { status: "confirmed" },
      canEdit: false,
      canWithdraw: true,
    });
    // The form stays readable and says why it is closed.
    const publicForm = await call("form_public", [form.id]);
    expect(publicForm).toMatchObject({
      code: "SUCCESS",
      form: { state: { open: false, reason: "method" } },
    });
    const dashboard = await call("form_get", [own, form.id]);
    expect(dashboard.form.state).toMatchObject({
      method: "external",
      open: false,
      reason: "method",
      confirmed: 1,
    });
    // Back to the form: it takes registrations again, with the link kept for later.
    expect(
      await edit(own, id, { method: "internal", acknowledged: true })
    ).toMatchObject({
      code: "SUCCESS",
    });
    expect((await row(id)).registration_url).toBe(URL);
    expect((await guest(id)).code).toBe("SUCCESS");
  });

  it("asks before changing the method of an event with registrations, and deletes nothing", async () => {
    const id = await published();
    const form = await formOf(id);
    await admin`UPDATE private.registration_forms SET title_en = 'Sign up', confirmation_en = 'See you there.' WHERE id = ${form.id}`;
    expect((await guest(id)).code).toBe("SUCCESS");
    expect((await guest(id)).code).toBe("SUCCESS");
    const before = {
      event: await row(id),
      form: await formOf(id),
      registrations:
        await admin`SELECT * FROM public.registrations WHERE event_id = ${id} ORDER BY id`,
      versions:
        await admin`SELECT * FROM private.registration_form_versions WHERE form_id = ${form.id}`,
    };
    expect(await edit(own, id, { method: "email", email: EMAIL })).toEqual({
      code: "METHOD_CHANGE_UNCONFIRMED",
      field: "registrationMethod",
      from: "internal",
      to: "email",
      registrations: 2,
      confirmed: 2,
      waitlisted: 0,
      pending: 0,
    });
    expect(await row(id)).toEqual(before.event);
    // A stale page answers for its own problem first.
    expect(
      (
        await edit(
          own,
          id,
          { method: "email", email: EMAIL },
          { revision: before.event.revision - 1 }
        )
      ).code
    ).toBe("CONFLICT");

    expect(
      await edit(own, id, { method: "email", email: EMAIL, acknowledged: true })
    ).toMatchObject({
      code: "SUCCESS",
      revision: before.event.revision + 1,
      registrationMethodChanged: true,
    });
    expect(await formOf(id)).toEqual(before.form);
    expect(
      await admin`SELECT * FROM public.registrations WHERE event_id = ${id} ORDER BY id`
    ).toEqual(before.registrations);
    expect(
      await admin`SELECT * FROM private.registration_form_versions WHERE form_id = ${form.id}`
    ).toEqual(before.versions);
    const [audit] = await audits(id, "event.registration_changed");
    expect(audit).toEqual({
      actor_user_id: own,
      changes: {
        before: { method: "internal", url: null, email: null },
        after: { method: "email", url: null, email: EMAIL },
        registrationsKept: 2,
      },
    });
    // Counts stay ESSQU's own: two confirmed, whatever happens by email.
    const [listed] =
      await runtime`SELECT confirmed_count, registration_method FROM private.list_admin_events(${own}::uuid, ${home}::uuid, 'all') WHERE id = ${id}`;
    expect(listed).toEqual({
      confirmed_count: 2,
      registration_method: "email",
    });
    // The same method with another address needs no confirmation, and is audited.
    expect(
      await edit(own, id, { method: "email", email: "robotics@example.org" })
    ).toMatchObject({ code: "SUCCESS", registrationMethodChanged: false });
    expect(await audits(id, "event.registration_changed")).toHaveLength(2);
    // Saving again without a change writes nothing.
    const { revision } = await row(id);
    expect(
      (await edit(own, id, { method: "email", email: "robotics@example.org" }))
        .revision
    ).toBe(revision);
    expect(await audits(id, "event.registration_changed")).toHaveLength(2);
    // An event nobody registered for changes at once.
    const empty = await published();
    expect((await edit(own, empty, { method: "none" })).code).toBe("SUCCESS");
  });

  it("keeps the settings when a caller that knows nothing of methods saves the event", async () => {
    const id = await published({ method: "external", url: URL });
    const e = await row(id);
    const values = [
      own,
      id,
      null,
      e.revision,
      {
        titleEn: "Renamed",
        titleAr: null,
        descriptionEn: "Changed.",
        descriptionAr: null,
      },
      e.event_date,
      "Hall 5",
      null,
      null,
      false,
    ];
    const viaEleven = await call("save_event", [...values, null]);
    expect(viaEleven.code).toBe("SUCCESS");
    expect(await row(id)).toMatchObject({
      title: "Renamed",
      registration_method: "external",
      registration_url: URL,
    });
    values[3] = viaEleven.revision;
    expect((await call("save_event", values)).code).toBe("SUCCESS");
    expect((await row(id)).registration_method).toBe("external");
    // A new event through the older signatures is internal.
    const made = await call("save_event", [
      own,
      null,
      home,
      null,
      CONTENT,
      at(5 * DAY),
      "Hall",
      null,
      null,
      false,
      null,
    ]);
    expect((await row(made.eventId)).registration_method).toBe("internal");
  });

  it("sets the opening and closing dates on the event's form, for those who may edit forms", async () => {
    const opens = at(2 * DAY);
    const closes = at(10 * DAY);
    const created = await create(own, {
      method: "external",
      url: URL,
      opensAt: opens.toISOString(),
      closesAt: closes.toISOString(),
    });
    expect(created.code).toBe("SUCCESS");
    const id = created.eventId as string;
    expect(await formOf(id)).toMatchObject({
      opens_at: opens,
      closes_at: closes,
    });
    expect((await audits(id, "form.saved"))[0].changes).toMatchObject({
      via: "event",
      before: { opensAt: null, closesAt: null },
    });
    // Dates of the wrong kind name the field.
    const tries: [Registration, string][] = [
      [
        { opensAt: closes.toISOString(), closesAt: opens.toISOString() },
        "VALIDATION_ERROR:registrationClosesAt:before_open",
      ],
      [
        { closesAt: "2101-02-01T00:00:00+04:00" },
        "VALIDATION_ERROR:registrationClosesAt:out_of_range",
      ],
      [
        { opensAt: "not a date" },
        "VALIDATION_ERROR:registrationOpensAt:invalid",
      ],
    ];
    for (const [registration, expected] of tries) {
      const r = await edit(own, id, registration);
      expect(`${r.code}:${r.field}:${r.reason}`).toBe(expected);
    }
    // Sending the same dates changes nothing; a missing key keeps its value.
    const { revision } = await formOf(id);
    await edit(own, id, {
      opensAt: opens.toISOString(),
      closesAt: closes.toISOString(),
    });
    expect((await formOf(id)).revision).toBe(revision);
    expect((await edit(own, id, { closesAt: null })).code).toBe("SUCCESS");
    expect(await formOf(id)).toMatchObject({
      opens_at: opens,
      closes_at: null,
    });

    // An organizer with events.edit but not forms.edit changes the method, not the dates.
    const c = await committee();
    const editor = await member();
    await call("set_group_permissions", [
      board,
      c,
      null,
      [
        { key: "events.view", scope: "own" },
        { key: "events.create", scope: "own" },
        { key: "events.edit", scope: "own" },
      ],
      (await call("get_permission_group", [board, c, null])).permissions ?? [],
      true,
      null,
    ]);
    expect(
      (
        await call("assign_leadership", [
          board,
          editor.id,
          c,
          null,
          "chief",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    const theirs = await create(editor.id, null, { committee: c });
    expect(theirs.code).toBe("SUCCESS");
    expect(
      (await edit(editor.id, theirs.eventId, { method: "none" })).code
    ).toBe("SUCCESS");
    expect(
      await edit(editor.id, theirs.eventId, { opensAt: opens.toISOString() })
    ).toMatchObject({ code: "FORBIDDEN", field: "registrationOpensAt" });
    expect((await formOf(theirs.eventId)).opens_at).toBeNull();
    // Another committee's manager sees no event at all.
    expect(
      (await edit(own, theirs.eventId, { method: "external", url: URL })).code
    ).toBe("NOT_FOUND");
  });

  it("never reopens registration when an event moves, unless the dates are set in the same save", async () => {
    // Took place last week; moved to next week: registration stays closed whatever the method.
    const id = await published({ method: "external", url: URL }, at(-7 * DAY));
    expect(await edit(own, id, null, { start: at(7 * DAY) })).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: true,
    });
    expect((await seen(id)).registration).toMatchObject({
      state: "closed",
      url: null,
    });
    // A new closing date reopens it.
    expect(
      (await edit(own, id, { closesAt: at(6 * DAY).toISOString() })).code
    ).toBe("SUCCESS");
    expect((await seen(id)).registration).toMatchObject({
      state: "open",
      url: URL,
    });

    // In one save: the organizer moves the event and sets when registration closes.
    const both = await published({ method: "internal" }, at(-7 * DAY));
    expect(
      await edit(
        own,
        both,
        { closesAt: at(6 * DAY).toISOString() },
        { start: at(7 * DAY) }
      )
    ).toMatchObject({ code: "SUCCESS", registrationKeptClosed: false });
    expect((await seen(both)).registration?.state).toBe("open");

    // Clearing the opening date in the same save does not reopen it.
    const opened = await published({ method: "internal" }, at(-7 * DAY));
    await admin`UPDATE private.registration_forms SET opens_at = ${at(-9 * DAY)} WHERE event_id = ${opened}`;
    expect(
      await edit(own, opened, { opensAt: null }, { start: at(7 * DAY) })
    ).toMatchObject({ code: "SUCCESS", registrationKeptClosed: true });
    expect((await seen(opened)).registration?.state).toBe("closed");

    // Registration scheduled to open later was never open: it keeps its own opening date.
    const later = await published({ method: "internal" }, at(-DAY));
    await admin`UPDATE private.registration_forms SET opens_at = ${at(2 * DAY)} WHERE event_id = ${later}`;
    expect(await edit(own, later, null, { start: at(9 * DAY) })).toMatchObject({
      code: "SUCCESS",
      registrationKeptClosed: false,
    });
    expect((await seen(later)).registration?.state).toBe("not_open");
    expect((await formOf(later)).closes_at).toBeNull();
  });

  it("clears an approval when the method changes on an event under review", async () => {
    const created = await create(own, null);
    const id = created.eventId as string;
    expect(
      (await call("flag_review", [own, id, created.revision, true])).code
    ).toBe("SUCCESS");
    const flagged = await row(id);
    expect(
      (await call("approve_event", [board, id, flagged.revision])).code
    ).toBe("SUCCESS");
    const approved = await row(id);
    expect(approved.approved_by).toBe(board);
    expect((await edit(own, id, { method: "none" })).code).toBe("SUCCESS");
    expect(await row(id)).toMatchObject({
      approved_by: null,
      flagged_by: own,
      revision: approved.revision + 1,
    });
  });

  it("shows an event's form when only its own text or member options are set", async () => {
    const id = await published();
    const form = await formOf(id);
    expect((await seen(id)).form).toEqual({
      code: "SUCCESS",
      formId: form.id,
      custom: false,
    });
    for (const spec of [
      { titleEn: "Sign up for the workshop" },
      { descriptionAr: "أحضر حاسوبك المحمول." },
      { confirmationEn: "See you on Sunday." },
      { allowEdit: true },
      { allowWithdraw: true },
    ]) {
      const before = await formOf(id);
      expect(
        (await call("form_save", [own, form.id, before.revision, spec])).code
      ).toBe("SUCCESS");
      expect([Object.keys(spec)[0], (await seen(id)).form.custom]).toEqual([
        Object.keys(spec)[0],
        true,
      ]);
      await admin`UPDATE private.registration_forms SET title_en = '', description_ar = '', confirmation_en = '',
        allow_edit = false, allow_withdraw = false WHERE id = ${form.id}`;
    }
  });

  it("accepts a question's teammate setting on questions only", async () => {
    const id = await published();
    const form = await formOf(id);
    const save = async (items: R[]) =>
      (
        await call("form_save", [
          own,
          form.id,
          (await formOf(id)).revision,
          { draft: { items } },
        ])
      ).code;
    const question = {
      id: "q_studentid1",
      type: "short_text",
      label: { en: "Student ID", ar: "الرقم الجامعي" },
    };
    expect(await save([{ ...question, teammate: true }])).toBe("SUCCESS");
    expect(await save([{ ...question, teammate: false }])).toBe("SUCCESS");
    expect(await save([{ ...question, teammate: "yes" }])).toBe(
      "VALIDATION_ERROR"
    );
    expect(
      await save([
        {
          id: "q_heading001",
          type: "section",
          label: { en: "Team", ar: "الفريق" },
          teammate: true,
        },
      ])
    ).toBe("VALIDATION_ERROR");
  });

  it("lets organizers add participants once an event registering elsewhere, or not at all, has started", async () => {
    // People who came are recorded on the event's form whatever the method (ADR 0049, 0053).
    for (const registration of [
      { method: "external", url: URL },
      { method: "email", email: EMAIL },
      { method: "none" },
    ]) {
      const id = await published(registration, at(-2 * DAY));
      const added = await call("event_add_participant", [
        own,
        id,
        `Came ${tag()}`,
        `came.${tag()}@example.org`,
        true,
      ]);
      expect(added, registration.method).toMatchObject({
        code: "SUCCESS",
        attended: true,
      });
      const [counted] =
        await admin`SELECT count(*)::int AS n FROM public.registrations r
          JOIN private.registration_forms f ON f.id = r.form_id
          WHERE f.event_id = ${id} AND r.status = 'confirmed' AND r.attended`;
      expect(counted.n).toBe(1);
      // The public still can't register.
      expect((await guest(id)).code).toBe("REGISTRATION_CLOSED");
    }
  });

  it("gives the dashboard the settings and what a change of method keeps", async () => {
    const id = await published({ method: "external", url: URL });
    const [{ options }] =
      await runtime`SELECT private.admin_event_options(${own}::uuid, ${id}::uuid) AS options`;
    expect(options.registration).toEqual({
      open: false,
      reason: "method",
      closesAt: expect.any(String),
      method: "external",
      url: URL,
      email: null,
      state: "open",
      formStatus: "published",
      formOpensAt: null,
      formClosesAt: null,
      confirmed: 0,
      waitlisted: 0,
      pending: 0,
    });
  });
});
