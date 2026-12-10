import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkAnswers,
  structureValid,
  type Participation,
  type Structure,
} from "../../lib/forms/structure";
import { adminDb, close, runtimeDb } from "./helpers";

// Migrations 0056 and 0057 (ADR 0046) under the real restricted roles: registration forms that
// own registrations, every event's form, the one registration engine behind the event routines,
// versions, answers and conditions (checked against the TypeScript copy of the rules), teams,
// review, waitlists, files, responses and exports, templates, permissions and account erasure.
describe("registration forms (0056, 0057, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    await close(admin, runtime);
  });

  const tag = () => randomBytes(4).toString("hex");
  const ip = () =>
    `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0] || 1}`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user(email = `f.${tag()}@example.org`) {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    return id;
  }
  async function member(email = `fm.${tag()}@example.org`) {
    const id = await user(email);
    await admin`INSERT INTO public.members ${admin({ id, full_name: `Member ${tag()}`, email, major: "civil", category: "industry_professional" })}`;
    return { id, email };
  }
  async function committee() {
    const id = randomUUID();
    const slug = `rf-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`RF ${slug}`},${slug})`;
    return id;
  }
  async function event(committeeId: string, extra: R = {}) {
    const id = randomUUID();
    await admin`INSERT INTO public.events ${admin({
      id,
      title: `Event ${tag()}`,
      description: "Synthetic.",
      event_date: new Date(Date.now() + 10 * 86400_000),
      committee_id: committeeId,
      status: "published",
      ...extra,
    })}`;
    return id;
  }
  const formOf = async (eventId: string) =>
    (
      await admin`SELECT * FROM private.registration_forms WHERE event_id = ${eventId}`
    )[0];
  const guest = (form: string, spec: R) =>
    call("form_register", [
      form,
      null,
      ip(),
      { name: `Guest ${tag()}`, email: `g.${tag()}@example.org`, ...spec },
    ]);

  const opt = (id: string, en: string) => ({ id, label: { en, ar: en } });
  const STRUCTURE: Structure = {
    items: [
      {
        id: "q_level00001",
        type: "single_choice",
        required: true,
        label: { en: "Level", ar: "المستوى" },
        options: [opt("o_begin", "Beginner"), opt("o_adv1", "Advanced")],
      },
      {
        id: "q_years00001",
        type: "number",
        required: true,
        label: { en: "Years", ar: "سنوات" },
        condition: { question: "q_level00001", op: "equals", value: "o_adv1" },
        validation: { min: 1, max: 40, integer: true },
      },
      {
        id: "q_idea000001",
        type: "short_text",
        required: true,
        label: { en: "Idea", ar: "الفكرة" },
      },
      { id: "q_page000001", type: "page_break" },
      {
        id: "q_agree00001",
        type: "consent",
        required: true,
        label: { en: "I agree", ar: "أوافق" },
      },
      // A section's condition hides everything after it, up to the next section.
      {
        id: "q_sect000001",
        type: "section",
        label: { en: "About the team", ar: "عن الفريق" },
        condition: { question: "$participation", op: "equals", value: "team" },
      },
      {
        id: "q_teamq00001",
        type: "short_text",
        required: true,
        label: { en: "Team skills", ar: "مهارات الفريق" },
      },
    ],
  };

  let board = "";
  let manager = "";
  let outsider = "";
  let c1 = "";
  let c2 = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    c1 = await committee();
    c2 = await committee();
    manager = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by) VALUES(${manager},'COMMITTEE_MANAGER',${c1},${board})`;
    outsider = await user();
  });

  /** A published standalone form of committee c1 with this structure and settings. */
  async function standalone(
    settings: R = {},
    structure: Structure = { items: [] },
    owner: string | null = c1
  ) {
    const created = await call("form_create", [
      board,
      { committeeId: owner, titleEn: `Form ${tag()}` },
    ]);
    expect(created.code).toBe("SUCCESS");
    const saved = await call("form_save", [
      board,
      created.id,
      1,
      { draft: structure, ...settings },
    ]);
    expect(saved.code).toBe("SUCCESS");
    const published = await call("form_publish", [
      board,
      created.id,
      saved.form.revision,
    ]);
    expect(published.code).toBe("SUCCESS");
    return created.id as string;
  }

  it("gives every event exactly one published form, and joins event registrations to it", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(57);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.permission_catalog WHERE key LIKE 'forms.%'`
      )[0].n
    ).toBe(8);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.registration_templates WHERE built_in AND status = 'published'`
      )[0].n
    ).toBe(8);
    const e = await event(c1);
    const f = await formOf(e);
    expect(f).toMatchObject({
      status: "published",
      published_version: 1,
      committee_id: c1,
      capacity: null,
      phone_mode: null,
    });
    // A registration made by an event path joins the event's form and version.
    const walkIn = `walk.${tag()}@example.org`;
    const [r] =
      await admin`INSERT INTO public.registrations(event_id,attendee_name,attendee_email)
      VALUES(${e},'Walk In',${walkIn}) RETURNING form_id, form_version`;
    expect(r).toEqual({ form_id: f.id, form_version: 1 });
    // A registration can't claim another form's event.
    const other = await standalone();
    const stranger = `x.${tag()}@example.org`;
    await expect(admin`INSERT INTO public.registrations(event_id,form_id,attendee_name,attendee_email)
      VALUES(${e},${other},'X',${stranger})`).rejects.toThrow();
    // The form follows its event's committee.
    await admin`UPDATE public.events SET committee_id = ${c2} WHERE id = ${e}`;
    expect((await formOf(e)).committee_id).toBe(c2);
  });

  it("keeps the event registration routines' contract, and answers FORM_REQUIRED once the form needs more", async () => {
    const e = await event(c1, { capacity: 1 });
    const g = (email: string, intent = "register") =>
      call("register_event_guest", [e, "Guest", email, intent, ip(), null]);
    const first = `a.${tag()}@example.org`;
    expect((await g(first)).code).toBe("SUCCESS");
    expect((await g(first)).code).toBe("ALREADY_REGISTERED");
    expect((await g(`b.${tag()}@example.org`)).code).toBe("EVENT_FULL");
    expect((await g(`b.${tag()}@example.org`, "join_waitlist")).code).toBe(
      "WAITLISTED"
    );
    expect(
      (
        await call("register_event_guest", [
          randomUUID(),
          "G",
          `c.${tag()}@example.org`,
          "register",
          ip(),
          null,
        ])
      ).code
    ).toBe("EVENT_NOT_FOUND");
    const f = await formOf(e);
    const saved = await call("form_save", [
      board,
      f.id,
      f.revision,
      {
        draft: {
          items: [
            {
              id: "q_needed0001",
              type: "short_text",
              required: true,
              label: { en: "Why?", ar: "لماذا؟" },
            },
          ],
        },
      },
    ]);
    expect(saved.code).toBe("SUCCESS");
    expect(
      (await call("form_publish", [board, f.id, saved.form.revision])).code
    ).toBe("SUCCESS");
    expect(await g(`d.${tag()}@example.org`, "join_waitlist")).toMatchObject({
      code: "FORM_REQUIRED",
    });
    // An event's form keeps the event's capacity and phone rule.
    expect(
      (
        await call("form_save", [
          board,
          f.id,
          saved.form.revision + 1,
          { capacity: 5 },
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(await call("event_form_summary", [e])).toMatchObject({
      code: "SUCCESS",
      formId: f.id,
      custom: true,
    });
  });

  it("drafts, saves and publishes versions; the public sees only published forms", async () => {
    const created = await call("form_create", [
      manager,
      { committeeId: c1, titleEn: "Volunteers", titleAr: "المتطوعون" },
    ]);
    expect(created.code).toBe("SUCCESS");
    expect((await call("form_public", [created.id])).code).toBe("NOT_FOUND");
    const unlabelled = {
      items: [{ ...STRUCTURE.items[0], label: { en: "", ar: "" } }],
    };
    const s1 = await call("form_save", [
      manager,
      created.id,
      1,
      { draft: unlabelled, phoneMode: "required" },
    ]);
    expect(s1.code).toBe("SUCCESS");
    expect(
      await call("form_publish", [manager, created.id, s1.form.revision])
    ).toMatchObject({ code: "NOT_READY", problems: ["label:q_level00001"] });
    expect(
      (await call("form_save", [manager, created.id, 1, { draft: STRUCTURE }]))
        .code
    ).toBe("STALE_REVISION");
    expect(
      (
        await call("form_save", [
          manager,
          created.id,
          s1.form.revision,
          { draft: { items: [{ id: "bad", type: "short_text" }] } },
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    const s2 = await call("form_save", [
      manager,
      created.id,
      s1.form.revision,
      { draft: STRUCTURE },
    ]);
    const p1 = await call("form_publish", [
      manager,
      created.id,
      s2.form.revision,
    ]);
    expect(p1).toMatchObject({ code: "SUCCESS", version: 1 });
    expect(p1.form.status).toBe("published");
    const again = await call("form_publish", [
      manager,
      created.id,
      p1.form.revision,
    ]);
    expect(again.version).toBe(1);
    const s3 = await call("form_save", [
      manager,
      created.id,
      again.form.revision,
      { draft: { items: STRUCTURE.items.slice(0, 1) } },
    ]);
    expect(
      (await call("form_publish", [manager, created.id, s3.form.revision]))
        .version
    ).toBe(2);
    const pub = await call("form_public", [created.id]);
    expect(pub.form).toMatchObject({
      version: 2,
      title: { en: "Volunteers", ar: "المتطوعون" },
      state: { phoneMode: "required", open: true },
    });
    // Versions are frozen and out of the runtime's reach.
    await expect(
      runtime`UPDATE private.registration_form_versions SET structure = '{"items": []}'`
    ).rejects.toThrow(/permission denied/);
    expect(
      (
        await admin`SELECT jsonb_array_length(structure -> 'items')::int AS n FROM private.registration_form_versions WHERE form_id = ${created.id} AND version = 1`
      )[0].n
    ).toBe(STRUCTURE.items.length);
  });

  it("lists a published project's forms, and never shows an unpublished project's draft", async () => {
    const m = await member();
    const published = { title: { en: "Solar boat", ar: "قارب شمسي" } };
    const [shown] =
      await admin`INSERT INTO private.projects (member_id, committee_id, content, status, published_revision, published_content)
      VALUES (${m.id}, ${c1}, ${admin.json(published)}, 'approved', 1, ${admin.json(published)}) RETURNING id`;
    const draft = { title: { en: "Secret draft", ar: "" } };
    const [hidden] =
      await admin`INSERT INTO private.projects (member_id, committee_id, content) VALUES (${m.id}, ${c1}, ${admin.json(draft)}) RETURNING id`;
    const formFor = async (project: string) => {
      const created = await call("form_create", [
        board,
        { committeeId: c1, titleEn: `Join ${tag()}`, projectId: project },
      ]);
      const saved = await call("form_save", [
        board,
        created.id,
        1,
        { draft: { items: [STRUCTURE.items[2]] } },
      ]);
      expect(
        (await call("form_publish", [board, created.id, saved.form.revision]))
          .code
      ).toBe("SUCCESS");
      return created.id as string;
    };
    const open = await formFor(shown.id);
    const secret = await formFor(hidden.id);
    await call("form_create", [
      board,
      { committeeId: c1, titleEn: "Unpublished", projectId: shown.id },
    ]);

    const listed = await call("project_public_forms", [shown.id]);
    expect(listed.code).toBe("SUCCESS");
    expect(listed.forms).toHaveLength(1);
    expect(listed.forms[0]).toMatchObject({
      id: open,
      status: "published",
      open: true,
    });
    expect((await call("project_public_forms", [hidden.id])).code).toBe(
      "NOT_FOUND"
    );
    expect((await call("project_public_forms", [randomUUID()])).code).toBe(
      "NOT_FOUND"
    );

    expect((await call("form_public", [open])).form.context).toEqual({
      kind: "project",
      projectId: shown.id,
      title: published.title,
    });
    // The form is public; the unpublished project it belongs to is not.
    const context = (await call("form_public", [secret])).form.context;
    expect(context).toEqual({ kind: "project", projectId: null, title: {} });
    expect(JSON.stringify(context)).not.toContain("Secret");
  });

  it("checks answers against the frozen version, with conditions, and keeps them readable after a change", async () => {
    const form = await standalone({ phoneMode: "hidden" }, STRUCTURE);
    const bad = await guest(form, {
      answers: { q_level00001: "o_adv1", q_idea000001: "x", q_nothere001: "?" },
    });
    expect(bad.code).toBe("VALIDATION_ERROR");
    expect(bad.problems).toEqual(
      expect.arrayContaining([
        { question: "q_nothere001", code: "unknown" },
        { question: "q_years00001", code: "required" },
        { question: "q_agree00001", code: "required" },
      ])
    );
    const ok = await guest(form, {
      answers: {
        q_level00001: "o_begin",
        q_years00001: 5,
        q_idea000001: "  A drone  ",
        q_agree00001: true,
      },
    });
    expect(ok).toMatchObject({ code: "SUCCESS", status: "confirmed" });
    const stored =
      await admin`SELECT question_id, value FROM private.registration_answers WHERE registration_id = ${ok.registrationId} ORDER BY question_id`;
    // The hidden "years" answer was dropped; text is trimmed.
    expect(stored).toEqual([
      { question_id: "q_agree00001", value: true },
      { question_id: "q_idea000001", value: "A drone" },
      { question_id: "q_level00001", value: "o_begin" },
    ]);
    const f = (
      await admin`SELECT revision FROM private.registration_forms WHERE id = ${form}`
    )[0];
    const s = await call("form_save", [
      board,
      form,
      f.revision,
      {
        draft: {
          items: STRUCTURE.items.filter((i) => i.id !== "q_idea000001"),
        },
      },
    ]);
    await call("form_publish", [board, form, s.form.revision]);
    const read = await call("form_response", [board, ok.registrationId]);
    expect(read.response).toMatchObject({
      formVersion: 1,
      answers: { q_idea000001: "A drone" },
    });
    expect(read.structure.items.some((i: R) => i.id === "q_idea000001")).toBe(
      true
    );
  });

  it("applies the same answer and structure rules as the TypeScript copy", async () => {
    const cases: [Structure, Participation, R][] = [
      [
        STRUCTURE,
        "individual",
        {
          q_level00001: "o_adv1",
          q_years00001: 2.5,
          q_idea000001: "x",
          q_agree00001: false,
        },
      ],
      [
        STRUCTURE,
        "team",
        {
          q_level00001: "o_begin",
          q_idea000001: "",
          q_agree00001: true,
          q_years00001: 3,
        },
      ],
      [
        STRUCTURE,
        "individual",
        { q_level00001: "o_none", q_years00001: "3", q_idea000001: "a\nb" },
      ],
      [
        {
          items: [
            {
              id: "q_multi00001",
              type: "multiple_choice",
              validation: { minSelected: 2, maxSelected: 2 },
              options: [
                opt("o_aaaa", "A"),
                opt("o_bbbb", "B"),
                opt("o_cccc", "C"),
              ],
            },
            {
              id: "q_shown00001",
              type: "email",
              required: true,
              condition: {
                question: "q_multi00001",
                op: "includes",
                value: "o_cccc",
              },
            },
            {
              id: "q_date000001",
              type: "date",
              validation: { min: "2026-01-01", max: "2026-12-31" },
            },
            { id: "q_phone00001", type: "phone" },
            {
              id: "q_long000001",
              type: "long_text",
              validation: { maxLength: 5 },
            },
            { id: "q_yesno00001", type: "yes_no" },
            { id: "q_file000001", type: "file" },
          ],
        },
        "individual",
        {
          q_multi00001: ["o_aaaa", "o_cccc"],
          q_shown00001: " A@B.CO ",
          q_date000001: "2026-02-30",
          q_phone00001: "+96890000000",
          q_long000001: "toolong",
          q_yesno00001: false,
          q_file000001: "not-a-uuid",
        },
      ],
      [
        {
          items: [
            {
              id: "q_multi00001",
              type: "multiple_choice",
              options: [opt("o_aaaa", "A")],
            },
            {
              id: "q_date000001",
              type: "date",
              validation: { min: "2026-01-01" },
            },
            {
              id: "q_shown00001",
              type: "email",
              required: true,
              condition: {
                question: "q_multi00001",
                op: "includes",
                value: "o_aaaa",
              },
            },
          ],
        },
        "individual",
        { q_multi00001: ["o_aaaa", "o_aaaa"], q_date000001: "2025-12-31" },
      ],
    ];
    for (const [structure, participation, answers] of cases) {
      const [{ result }] =
        await admin`SELECT private.form_answers(${admin.json(structure as never)}, ${participation}, ${admin.json(answers as never)}) AS result`;
      const mine = checkAnswers(structure, participation, answers);
      expect(result.answers).toEqual(mine.answers);
      expect(
        [...result.problems].sort((a: R, b: R) =>
          String(a.question).localeCompare(String(b.question))
        )
      ).toEqual(
        [...mine.problems].sort((a, b) =>
          String(a.question).localeCompare(String(b.question))
        )
      );
    }
    const structures: unknown[] = [
      STRUCTURE,
      { items: [] },
      { items: [{ id: "q_x", type: "short_text" }] },
      {
        items: [
          { id: "q_dup0000001", type: "yes_no" },
          { id: "q_dup0000001", type: "yes_no" },
        ],
      },
      {
        items: [
          {
            id: "q_later00001",
            type: "short_text",
            condition: { question: "q_after00001", op: "equals", value: true },
          },
          { id: "q_after00001", type: "yes_no" },
        ],
      },
      {
        items: [{ id: "q_pb00000001", type: "page_break", label: { en: "x" } }],
      },
      { items: [{ id: "q_drop000001", type: "dropdown", options: [] }] },
      {
        items: [
          {
            id: "q_num0000001",
            type: "number",
            validation: { min: 5, max: 1 },
          },
        ],
      },
      {
        items: [
          {
            id: "q_file000001",
            type: "file",
            validation: { types: ["pdf", "pdf"] },
          },
        ],
      },
      {
        items: [
          { id: "q_yn00000001", type: "yes_no" },
          {
            id: "q_c000000001",
            type: "short_text",
            condition: { question: "q_yn00000001", op: "equals", value: "yes" },
          },
        ],
      },
      { items: [{ id: "q_s000000001", type: "section", required: true }] },
      { items: [{ id: "q_t000000001", type: "short_text", extra: 1 }] },
    ];
    for (const s of structures) {
      const [{ ok }] =
        await admin`SELECT private.form_structure_valid(${admin.json(s as never)}) AS ok`;
      expect(ok, JSON.stringify(s)).toBe(structureValid(s));
    }
  });

  it("takes team entries as one registration, linking members and refusing conflicts", async () => {
    const friend = await member();
    const form = await standalone(
      { participation: "either", teamMin: 2, teamMax: 3, phoneMode: "hidden" },
      { items: [] }
    );
    const lead = `lead.${tag()}@example.org`;
    const tooBig = await guest(form, {
      email: lead,
      participation: "team",
      team: {
        name: "Big",
        members: [1, 2, 3].map((n) => ({
          name: `P${n}`,
          email: `p${n}.${tag()}@example.org`,
        })),
      },
    });
    expect(tooBig.problems).toContainEqual(
      expect.objectContaining({ question: "team.members", code: "team_size" })
    );
    expect((await guest(form, { email: lead })).problems).toContainEqual({
      question: "participation",
      code: "required",
    });
    const dup = await guest(form, {
      email: lead,
      participation: "team",
      team: { name: "Dup", members: [{ name: "Me", email: lead }] },
    });
    expect(dup.problems).toContainEqual({
      question: "team.members.0",
      code: "duplicate",
    });
    const entered = await guest(form, {
      email: lead,
      participation: "team",
      team: {
        name: "Rockets",
        members: [{ name: "Friend", email: friend.email.toUpperCase() }],
      },
    });
    expect(entered.code).toBe("SUCCESS");
    const [team] =
      await admin`SELECT t.name, m.email, m.member_id FROM private.registration_teams t
      JOIN private.registration_team_members m ON m.registration_id = t.registration_id WHERE t.registration_id = ${entered.registrationId}`;
    expect(team).toEqual({
      name: "Rockets",
      email: friend.email,
      member_id: friend.id,
    });
    // The friend can't register again, alone or in another team.
    expect(
      (await guest(form, { email: friend.email, participation: "individual" }))
        .code
    ).toBe("ALREADY_IN_TEAM");
    const again = await guest(form, {
      participation: "team",
      team: {
        name: "Other",
        members: [{ name: "Friend", email: friend.email }],
      },
    });
    expect(again.problems).toContainEqual({
      question: "team.members.0",
      code: "already_registered",
    });
    expect(
      (
        await guest(form, {
          participation: "individual",
          team: { name: "X", members: [] },
        })
      ).problems
    ).toContainEqual({ question: "team", code: "not_allowed" });
    const membersOnly = await standalone({
      participation: "team",
      teamMin: 2,
      teamMax: 2,
      teamMembers: "members",
      phoneMode: "hidden",
    });
    const notMember = await guest(membersOnly, {
      team: {
        name: "T",
        members: [{ name: "Out", email: `out.${tag()}@example.org` }],
      },
    });
    expect(notMember.problems).toContainEqual({
      question: "team.members.0",
      code: "not_member",
    });
  });

  it("reviews responses: pending holds no seat; approval seats, then waitlists; promotion is first in first out", async () => {
    const form = await standalone({
      acceptance: "manual",
      capacity: 1,
      waitlist: true,
      phoneMode: "hidden",
    });
    const [a, b, c] = [
      await guest(form, {}),
      await guest(form, {}),
      await guest(form, {}),
    ];
    expect([a.code, b.code, c.code]).toEqual(["PENDING", "PENDING", "PENDING"]);
    expect((await call("form_public", [form])).form.state.full).toBe(false);
    expect(
      await call("form_review", [
        manager,
        form,
        {
          ids: [c.registrationId, b.registrationId, a.registrationId],
          decision: "approve",
        },
      ])
    ).toMatchObject({ code: "SUCCESS", approved: 1, waitlisted: 2 });
    expect(
      await call("form_review", [
        manager,
        form,
        { ids: [c.registrationId], decision: "reject" },
      ])
    ).toMatchObject({ rejected: 1 });
    expect(
      (await call("form_promote", [manager, form, b.registrationId, true])).code
    ).toBe("CAPACITY_BELOW_COUNT");
    await call("form_review", [
      manager,
      form,
      { ids: [a.registrationId], decision: "reject" },
    ]);
    expect(
      (await call("form_promote", [manager, form, b.registrationId, false]))
        .code
    ).toBe("VALIDATION_ERROR");
    expect(
      (await call("form_promote", [manager, form, b.registrationId, true])).code
    ).toBe("SUCCESS");
    const statuses =
      await admin`SELECT id, status, reviewed_by FROM public.registrations WHERE form_id = ${form}`;
    const by = Object.fromEntries(statuses.map((r) => [r.id, r]));
    expect([
      by[a.registrationId].status,
      by[b.registrationId].status,
      by[c.registrationId].status,
    ]).toEqual(["rejected", "confirmed", "rejected"]);
    expect(by[a.registrationId].reviewed_by).toBe(manager);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.uc02_audit WHERE action IN ('registration.approved','registration.rejected') AND changes ->> 'formId' = ${form}`
      )[0].n
    ).toBe(5);
    const noWaitlist = await standalone({
      acceptance: "manual",
      capacity: 1,
      waitlist: false,
      phoneMode: "hidden",
    });
    const [x, y] = [await guest(noWaitlist, {}), await guest(noWaitlist, {})];
    expect(
      await call("form_review", [
        manager,
        noWaitlist,
        { ids: [x.registrationId, y.registrationId], decision: "approve" },
      ])
    ).toMatchObject({ approved: 1, full: 1 });
  });

  it("accepts automatically while seats remain, then offers the waitlist; respects opening, closing and audience", async () => {
    const form = await standalone({ capacity: 1, phoneMode: "optional" });
    expect((await guest(form, { phone: "12345" })).problems).toEqual([
      { question: "phone", code: "invalid" },
    ]);
    expect((await guest(form, {})).code).toBe("SUCCESS");
    expect(await guest(form, {})).toMatchObject({
      code: "FULL",
      waitlist: true,
    });
    expect((await guest(form, { intent: "join_waitlist" })).code).toBe(
      "WAITLISTED"
    );
    const empty = await standalone({ capacity: 5 });
    expect((await guest(empty, { intent: "join_waitlist" })).code).toBe(
      "REGISTRATION_AVAILABLE"
    );
    const noWaitlist = await standalone({ capacity: 1, waitlist: false });
    await guest(noWaitlist, {});
    expect(await guest(noWaitlist, { intent: "join_waitlist" })).toMatchObject({
      code: "FULL",
      waitlist: false,
    });
    const later = await standalone({
      opensAt: new Date(Date.now() + 86400_000).toISOString(),
    });
    expect((await guest(later, {})).code).toBe("NOT_OPEN");
    const ended = await standalone({
      closesAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect((await guest(ended, {})).code).toBe("REGISTRATION_CLOSED");
    const required = await standalone({ phoneMode: "required" });
    expect((await guest(required, {})).code).toBe("PHONE_REQUIRED");
    expect((await call("form_set_status", [board, empty, "close"])).code).toBe(
      "SUCCESS"
    );
    expect((await guest(empty, {})).code).toBe("REGISTRATION_CLOSED");
    const members = await standalone({
      audience: "members",
      phoneMode: "hidden",
    });
    expect((await guest(members, {})).code).toBe("MEMBERS_ONLY");
    const m = await member();
    // A guest registration made earlier with the member's email becomes theirs.
    const open = await standalone({ phoneMode: "hidden" });
    await guest(open, { email: m.email });
    expect((await call("form_register", [open, m.id, null, {}])).code).toBe(
      "ALREADY_REGISTERED"
    );
    expect(
      (
        await admin`SELECT member_id FROM public.registrations WHERE form_id = ${open}`
      )[0].member_id
    ).toBe(m.id);
    const r = await call("form_register", [members, m.id, null, {}]);
    expect(r.code).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT attendee_email, member_id FROM public.registrations WHERE id = ${r.registrationId}`
      )[0]
    ).toEqual({ attendee_email: m.email, member_id: m.id });
    expect(
      (await call("form_register", [members, outsider, null, {}])).code
    ).toBe("MEMBER_REQUIRED");
  });

  it("lets members edit and withdraw only when the form allows it", async () => {
    const m = await member();
    const structure: Structure = { items: [STRUCTURE.items[2]] };
    const fixed = await standalone({ phoneMode: "hidden" }, structure);
    await call("form_register", [
      fixed,
      m.id,
      null,
      { answers: { q_idea000001: "First" } },
    ]);
    expect(
      (
        await call("form_update_answers", [
          m.id,
          fixed,
          { answers: { q_idea000001: "Second" } },
        ])
      ).code
    ).toBe("EDIT_NOT_ALLOWED");
    expect((await call("form_withdraw", [m.id, fixed])).code).toBe(
      "WITHDRAW_NOT_ALLOWED"
    );
    const open = await standalone(
      { phoneMode: "hidden", allowEdit: true, allowWithdraw: true },
      structure
    );
    await call("form_register", [
      open,
      m.id,
      null,
      { answers: { q_idea000001: "First" } },
    ]);
    expect(await call("form_my_registration", [m.id, open])).toMatchObject({
      code: "SUCCESS",
      canEdit: true,
      canWithdraw: true,
      registration: { answers: { q_idea000001: "First" } },
    });
    expect(
      (await call("form_update_answers", [m.id, open, { answers: {} }]))
        .problems
    ).toEqual([{ question: "q_idea000001", code: "required" }]);
    expect(
      (
        await call("form_update_answers", [
          m.id,
          open,
          { answers: { q_idea000001: "Second" } },
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (await call("form_my_registration", [m.id, open])).registration.answers
    ).toEqual({ q_idea000001: "Second" });
    expect((await call("form_withdraw", [m.id, open])).code).toBe("SUCCESS");
    expect(await call("form_my_registration", [m.id, open])).toMatchObject({
      registration: { status: "withdrawn" },
      canEdit: false,
      canWithdraw: false,
    });
    // Withdrawn frees the person to register again.
    expect(
      (
        await call("form_register", [
          open,
          m.id,
          null,
          { answers: { q_idea000001: "Back" } },
        ])
      ).code
    ).toBe("SUCCESS");
  });

  it("reserves, readies and attaches file answers, and queues removed files for deletion", async () => {
    const structure: Structure = {
      items: [
        {
          id: "q_cv00000001",
          type: "file",
          required: true,
          label: { en: "CV", ar: "السيرة" },
          validation: { types: ["pdf"] },
        },
      ],
    };
    const form = await standalone({ phoneMode: "hidden" }, structure);
    const spec = (extra: R = {}) => ({
      questionId: "q_cv00000001",
      mediaType: "application/pdf",
      byteSize: 1000,
      sha256: "a".repeat(64),
      fileName: "cv.pdf",
      bucket: "events-test",
      ...extra,
    });
    const address = ip();
    expect(
      (
        await call("form_upload_begin", [
          form,
          null,
          address,
          spec({ mediaType: "image/png" }),
        ])
      ).code
    ).toBe("UNSUPPORTED_TYPE");
    expect(
      (
        await call("form_upload_begin", [
          form,
          null,
          address,
          spec({ byteSize: 5 * 1024 * 1024 }),
        ])
      ).code
    ).toBe("TOO_LARGE");
    expect(
      (
        await call("form_upload_begin", [
          form,
          null,
          address,
          spec({ questionId: "q_nope0000001" }),
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    const up = await call("form_upload_begin", [form, null, address, spec()]);
    expect(up).toMatchObject({
      code: "SUCCESS",
      key: `form-uploads/${up.id}.pdf`,
    });
    expect(
      (await guest(form, { answers: { q_cv00000001: up.id } })).problems
    ).toEqual([{ question: "q_cv00000001", code: "file" }]);
    expect((await call("form_upload_ready", [up.id])).code).toBe("SUCCESS");
    const r = await guest(form, { answers: { q_cv00000001: up.id } });
    expect(r.code).toBe("SUCCESS");
    expect(
      (await guest(form, { answers: { q_cv00000001: up.id } })).problems
    ).toEqual([{ question: "q_cv00000001", code: "file" }]);
    expect((await call("form_upload_file", [board, up.id])).key).toBe(up.key);
    expect((await call("form_upload_file", [outsider, up.id])).code).toBe(
      "NOT_FOUND"
    );
    await admin`DELETE FROM public.registrations WHERE id = ${r.registrationId}`;
    expect(
      (
        await admin`SELECT reason FROM private.membership_storage_deletions WHERE storage_key = ${up.key}`
      )[0].reason
    ).toBe("record_deleted");
    // A file never attached is removed after a day by the next upload.
    const old = await call("form_upload_begin", [form, null, ip(), spec()]);
    await admin`UPDATE private.registration_uploads SET status = 'ready', created_at = now() - interval '2 days' WHERE id = ${old.id}`;
    await call("form_upload_begin", [form, null, ip(), spec()]);
    expect(
      (
        await admin`SELECT reason FROM private.membership_storage_deletions WHERE storage_key = ${old.key}`
      )[0].reason
    ).toBe("upload_abandoned");
    // At most 20 a person or address in ten minutes.
    const busy = ip();
    for (let n = 0; n < 20; n++)
      await call("form_upload_begin", [form, null, busy, spec()]);
    expect(
      (await call("form_upload_begin", [form, null, busy, spec()])).code
    ).toBe("RATE_LIMITED");
  });

  it("lists, filters and exports responses, auditing every export", async () => {
    const form = await standalone(
      { participation: "either", teamMin: 2, teamMax: 2, phoneMode: "hidden" },
      { items: [STRUCTURE.items[2]] }
    );
    await guest(form, {
      name: "Alice Able",
      participation: "individual",
      answers: { q_idea000001: "One" },
    });
    await guest(form, {
      name: "Bob Team",
      participation: "team",
      team: {
        name: "Blue",
        members: [{ name: "Cy", email: `cy.${tag()}@example.org` }],
      },
      answers: { q_idea000001: "Two" },
    });
    const all = await call("form_responses", [manager, form, {}]);
    expect(all).toMatchObject({
      code: "SUCCESS",
      total: 2,
      counts: { confirmed: 2, all: 2 },
    });
    expect(Object.keys(all.versions)).toEqual(["1"]);
    expect(
      (
        await call("form_responses", [manager, form, { participation: "team" }])
      ).responses.map((r: R) => r.team.name)
    ).toEqual(["Blue"]);
    expect(
      (await call("form_responses", [manager, form, { search: "blue" }])).total
    ).toBe(1);
    expect(
      (
        await call("form_responses", [manager, form, { sort: "name" }])
      ).responses.map((r: R) => r.name)
    ).toEqual(["Alice Able", "Bob Team"]);
    expect(
      (await call("form_responses", [manager, form, { status: "bogus" }])).code
    ).toBe("VALIDATION_ERROR");
    const exported = await call("form_responses_export", [
      manager,
      form,
      { format: "xlsx" },
    ]);
    expect(exported.rows).toHaveLength(2);
    expect(
      (
        await admin`SELECT changes FROM private.uc02_audit WHERE action = 'form.responses_exported' AND changes ->> 'formId' = ${form}`
      )[0].changes
    ).toMatchObject({ count: 2, format: "xlsx" });
    expect((await call("form_responses", [outsider, form, {}])).code).toBe(
      "NOT_FOUND"
    );
  });

  it("follows the committee and Society scopes of the forms permissions", async () => {
    expect(
      (
        await call("form_create", [
          manager,
          { committeeId: c2, titleEn: "Nope" },
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("form_create", [
          manager,
          { committeeId: null, titleEn: "Nope" },
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (await call("form_create", [manager, { committeeId: c1, titleEn: "" }]))
        .code
    ).toBe("VALIDATION_ERROR");
    const society = await standalone({}, { items: [] }, null);
    const other = await standalone({}, { items: [] }, c2);
    expect((await call("form_get", [manager, society])).code).toBe("NOT_FOUND");
    expect((await call("form_get", [manager, other])).code).toBe("NOT_FOUND");
    expect((await call("form_get", [board, society])).code).toBe("SUCCESS");
    const listed = await call("forms_list", [
      manager,
      { link: "standalone", limit: 60 },
    ]);
    expect(listed.forms.every((f: R) => f.committeeId === c1)).toBe(true);
    expect((await call("forms_list", [outsider, {}])).code).toBe("FORBIDDEN");
    expect(
      (
        await call("form_review", [
          manager,
          other,
          { ids: [randomUUID()], decision: "approve" },
        ])
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("form_set_status", [manager, other, "close"])).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("form_for_event", [manager, await event(c2)])).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("form_for_event", [manager, await event(c1)])).code
    ).toBe("SUCCESS");
  });

  it("starts forms from templates and saves forms as templates without linking them", async () => {
    const workshop = "0f000000-0000-4000-8000-000000000302";
    const created = await call("form_create", [
      manager,
      { committeeId: c1, titleEn: "Robotics workshop", templateId: workshop },
    ]);
    const [f] =
      await admin`SELECT capacity, waitlist, acceptance, draft FROM private.registration_forms WHERE id = ${created.id}`;
    expect(f).toMatchObject({
      capacity: 30,
      waitlist: true,
      acceptance: "automatic",
    });
    expect(f.draft.items).toHaveLength(3);
    expect(
      (await call("form_template_save", [board, workshop, 1, { name: "Mine" }]))
        .code
    ).toBe("BUILT_IN");
    // Starters belong to the Society: a committee's manager doesn't reach them.
    expect(
      (
        await call("form_template_save", [
          manager,
          workshop,
          1,
          { name: "Mine" },
        ])
      ).code
    ).toBe("FORBIDDEN");
    const saved = await call("form_template_from_form", [
      manager,
      created.id,
      {
        committeeId: c1,
        name: "Our workshop",
        category: "workshop",
        publish: true,
      },
    ]);
    expect(saved.template).toMatchObject({
      status: "published",
      committeeId: c1,
      settings: { capacity: 30 },
    });
    expect(
      (
        await call("form_template_from_form", [
          manager,
          created.id,
          { committeeId: c2, name: "Theirs" },
        ])
      ).code
    ).toBe("FORBIDDEN");
    const copy = await call("form_template_duplicate", [
      manager,
      saved.template.id,
      { committeeId: c1 },
    ]);
    expect(copy.template).toMatchObject({
      status: "draft",
      name: "Copy of Our workshop",
    });
    expect(
      (
        await call("form_template_set_status", [
          manager,
          copy.template.id,
          "archive",
        ])
      ).template.status
    ).toBe("archived");
    expect(
      (
        await call("form_template_set_status", [
          manager,
          copy.template.id,
          "restore",
        ])
      ).template.status
    ).toBe("draft");
    expect((await call("form_templates_list", [outsider, {}])).code).toBe(
      "FORBIDDEN"
    );
    const visible = await call("form_templates_list", [
      manager,
      { status: "all" },
    ]);
    expect(visible.templates.some((t: R) => t.id === copy.template.id)).toBe(
      true
    );
    // The form keeps no link: changing the template changes nothing in the form.
    await call("form_template_save", [
      manager,
      saved.template.id,
      saved.template.revision,
      { structure: { items: [] } },
    ]);
    expect(
      (
        await admin`SELECT jsonb_array_length(draft -> 'items')::int AS n FROM private.registration_forms WHERE id = ${created.id}`
      )[0].n
    ).toBe(3);
  });

  it("deletes only standalone forms nobody registered with, and moves statuses as allowed", async () => {
    const e = await event(c1);
    const ef = (await formOf(e)).id;
    expect((await call("form_delete", [board, ef])).code).toBe("EVENT_FORM");
    expect((await call("form_set_status", [board, ef, "archive"])).code).toBe(
      "INVALID_TRANSITION"
    );
    const used = await standalone();
    await guest(used, {});
    expect((await call("form_delete", [board, used])).code).toBe(
      "HAS_REGISTRATIONS"
    );
    const draft = (
      await call("form_create", [board, { committeeId: c1, titleEn: "Draft" }])
    ).id;
    expect((await call("form_set_status", [board, draft, "close"])).code).toBe(
      "INVALID_TRANSITION"
    );
    expect(
      (await call("form_set_status", [board, draft, "archive"])).form.status
    ).toBe("archived");
    expect(
      (await call("form_set_status", [board, draft, "restore"])).form.status
    ).toBe("draft");
    expect((await call("form_delete", [board, draft])).code).toBe("SUCCESS");
    const dup = await call("form_duplicate", [board, ef]);
    const [copy] =
      await admin`SELECT event_id, status, phone_mode FROM private.registration_forms WHERE id = ${dup.id}`;
    expect(copy).toEqual({
      event_id: null,
      status: "draft",
      phone_mode: "optional",
    });
  });

  it("removes answers, teams and files when an account is erased", async () => {
    const m = await member();
    const friend = await member();
    const form = await standalone(
      { participation: "team", teamMin: 2, teamMax: 2, phoneMode: "hidden" },
      { items: [STRUCTURE.items[2]] }
    );
    const r = await call("form_register", [
      form,
      m.id,
      null,
      {
        answers: { q_idea000001: "Secret" },
        team: {
          name: "Pair",
          members: [{ name: "Friend", email: friend.email }],
        },
      },
    ]);
    expect(r.code).toBe("SUCCESS");
    const other = await guest(form, {
      team: {
        name: "Other",
        members: [{ name: "Again", email: `again.${tag()}@example.org` }],
      },
      answers: { q_idea000001: "x" },
    });
    expect(other.code).toBe("SUCCESS");
    await admin`SELECT private.purge_member_data(${friend.id}::uuid, 'photos-test')`;
    const [place] =
      await admin`SELECT name, member_id FROM private.registration_team_members WHERE registration_id = ${r.registrationId}`;
    expect(place).toEqual({ name: "Deleted member", member_id: null });
    const result = (
      await admin`SELECT private.purge_member_data(${m.id}::uuid, 'photos-test') AS r`
    )[0].r;
    expect(result).toMatchObject({ formAnswersDeleted: 1 });
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.registration_answers WHERE registration_id = ${r.registrationId}`
      )[0].n
    ).toBe(0);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.registration_teams WHERE registration_id = ${r.registrationId}`
      )[0].n
    ).toBe(0);
    expect(
      (
        await admin`SELECT attendee_name FROM public.registrations WHERE id = ${r.registrationId}`
      )[0].attendee_name
    ).toBe("Deleted member");
  });

  it("grants the runtime only its entry points, and nothing to anonymous or signed-in database roles", async () => {
    const [g] = await admin`SELECT
      has_function_privilege('app_runtime', 'private.form_register(uuid,uuid,inet,jsonb)', 'EXECUTE') AS register,
      has_function_privilege('anon', 'private.form_register(uuid,uuid,inet,jsonb)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'private.form_public(uuid)', 'EXECUTE') AS authed,
      has_function_privilege('app_runtime', 'private.project_public_forms(uuid)', 'EXECUTE') AS project_forms,
      has_function_privilege('anon', 'private.project_public_forms(uuid)', 'EXECUTE') AS project_forms_anon,
      has_function_privilege('app_runtime', 'private.form_register_core(uuid,uuid,inet,jsonb,boolean)', 'EXECUTE') AS core,
      has_function_privilege('app_runtime', 'private.form_answers(jsonb,text,jsonb)', 'EXECUTE') AS answers,
      has_table_privilege('app_runtime', 'private.registration_answers', 'SELECT') AS answers_table,
      has_table_privilege('anon', 'private.registration_forms', 'SELECT') AS forms_table`;
    expect(g).toEqual({
      register: true,
      anon: false,
      authed: false,
      project_forms: true,
      project_forms_anon: false,
      core: false,
      answers: false,
      answers_table: false,
      forms_table: false,
    });
  });
});
