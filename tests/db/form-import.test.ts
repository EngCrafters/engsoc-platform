import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { composeImport } from "../../lib/forms/import/compose";
import {
  extractPublicData,
  sourceFromPublicData,
} from "../../lib/forms/import/google-public";
import { normalize } from "../../lib/forms/import/normalize";
import {
  checkAnswers,
  type Item,
  type Structure,
} from "../../lib/forms/structure";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0063 (ADR 0052) under the real restricted roles: importing a Google Form's structure
// into a new draft form or an existing form's working copy. One transaction, never published by
// itself, answered questions protected, audited, and the imported form takes registrations.
describe("Google Forms import (0063, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  const ip = () =>
    `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0] || 1}`;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user() {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`gi.${tag()}@example.org`},now())`;
    return id;
  }
  async function member() {
    const id = await user();
    const email = (
      await admin`SELECT email FROM auth.users WHERE id = ${id}`
    )[0].email;
    await admin`INSERT INTO public.members ${admin({ id, full_name: `Member ${tag()}`, email, major: "civil", category: "industry_professional" })}`;
    return id;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `gi-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`GI ${slug}`},${slug})`;
    return id;
  }
  const formRow = async (id: string) =>
    (await admin`SELECT * FROM private.registration_forms WHERE id = ${id}`)[0];
  const audits = (id: string, action: string) =>
    admin`SELECT * FROM private.uc02_audit WHERE action = ${action} AND changes ->> 'formId' = ${id} ORDER BY occurred_at`;

  const opt = (id: string, en: string, ar = "") => ({ id, label: { en, ar } });
  const q = (id: string, extra: Partial<Item> = {}): Item => ({
    id,
    type: "single_choice",
    required: true,
    label: { en: `Question ${id}`, ar: "سؤال" },
    options: [opt("o_yesx", "Yes", "نعم"), opt("o_noxx", "No", "لا")],
    ...extra,
  });
  const SOURCE = { kind: "google_public", formId: null, title: "Robotics Day" };

  let board = "";
  let manager = "";
  let other = "";
  let c1 = "";
  let c2 = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    c1 = await committee();
    c2 = await committee();
    manager = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by) VALUES(${manager},'COMMITTEE_MANAGER',${c1},${board})`;
    other = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,committee_id,granted_by) VALUES(${other},'COMMITTEE_MANAGER',${c2},${board})`;
  });

  const create = (actor: string, draft: Structure, extra: R = {}) =>
    call("form_import", [
      actor,
      null,
      null,
      {
        mode: "new",
        create: {
          committeeId: c1,
          titleEn: `Imported ${tag()}`,
          titleAr: "نموذج مستورد",
        },
        draft,
        details: { descriptionEn: "From Google", descriptionAr: "من جوجل" },
        source: SOURCE,
        summary: {
          imported: draft.items.length,
          leftOut: 1,
          partial: 0,
          unsupported: 0,
          duplicates: 0,
        },
        ...extra,
      },
    ]);

  /** A published form of c1 with one registration answering q_answered1. */
  async function publishedWithAnswers() {
    const created = await create(board, {
      items: [
        q("q_answered1"),
        q("q_plain0001"),
        q("q_follow001", {
          condition: { question: "q_answered1", op: "equals", value: "o_yesx" },
        }),
      ],
    });
    expect(created.code).toBe("SUCCESS");
    const id = created.id as string;
    const f = await formRow(id);
    expect((await call("form_publish", [board, id, f.revision])).code).toBe(
      "SUCCESS"
    );
    const registered = await call("form_register", [
      id,
      null,
      ip(),
      {
        name: `Guest ${tag()}`,
        email: `g.${tag()}@example.org`,
        answers: { q_answered1: "o_noxx", q_plain0001: "o_yesx" },
      },
    ]);
    expect(registered.code).toBe("SUCCESS");
    return id;
  }

  it("is installed with the version, routines, grants and audit action", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(63);
    const [grants] = await admin`SELECT
      has_function_privilege('app_runtime', 'private.form_import(uuid,uuid,integer,jsonb)', 'EXECUTE') AS runtime,
      has_function_privilege('anon', 'private.form_import(uuid,uuid,integer,jsonb)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'private.form_import_context(uuid,uuid)', 'EXECUTE') AS authed,
      has_function_privilege('app_runtime', 'private.form_answered_questions(uuid)', 'EXECUTE') AS internal`;
    expect(grants).toEqual({
      runtime: true,
      anon: false,
      authed: false,
      internal: false,
    });
  });

  it("creates a new draft form with the imported questions, audited, in one step", async () => {
    const draft: Structure = {
      items: [
        q("q_first0001"),
        {
          id: "q_section01",
          type: "section",
          label: { en: "More", ar: "المزيد" },
        },
      ],
    };
    const result = await create(manager, draft);
    expect(result.code).toBe("SUCCESS");
    const f = await formRow(result.id);
    expect(f).toMatchObject({
      status: "draft",
      committee_id: c1,
      title_ar: "نموذج مستورد",
      description_en: "From Google",
      description_ar: "من جوجل",
      published_version: null,
    });
    expect(f.draft).toEqual(draft);
    expect(result.form.draft).toEqual(draft);
    expect(await audits(result.id, "form.created")).toHaveLength(1);
    const [audit] = await audits(result.id, "form.imported");
    expect(audit).toMatchObject({ actor_user_id: manager, committee_id: c1 });
    expect(audit.changes).toMatchObject({
      mode: "new",
      created: true,
      source: SOURCE,
      questions: 1,
      summary: { leftOut: 1 },
    });
  });

  it("creates nothing when any part is refused", async () => {
    const before = (
      await admin`SELECT count(*)::int AS n FROM private.registration_forms`
    )[0].n;
    // Another committee's form, an invalid structure, a missing title, a bad summary.
    expect((await create(other, { items: [q("q_first0002")] })).code).toBe(
      "FORBIDDEN"
    );
    expect(
      (
        await create(manager, {
          items: [{ id: "bad", type: "short_text" } as Item],
        })
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await create(
          manager,
          { items: [] },
          { create: { committeeId: c1, titleEn: " ", titleAr: "" } }
        )
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await create(
          manager,
          { items: [] },
          { details: { descriptionEn: "x".repeat(5001) } }
        )
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (await create(manager, { items: [] }, { summary: { imported: -1 } })).code
    ).toBe("VALIDATION_ERROR");
    expect((await create(manager, { items: [] }, { extra: 1 })).code).toBe(
      "VALIDATION_ERROR"
    );
    expect(
      (await create(manager, { items: [] }, { source: { kind: "web" } })).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (await create(manager, { items: [] }, { mode: "append" })).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.registration_forms`
      )[0].n
    ).toBe(before);
  });

  it("appends to a published form's working copy without publishing it", async () => {
    const id = await publishedWithAnswers();
    const before = await formRow(id);
    const version = (
      await admin`SELECT structure FROM private.registration_form_versions WHERE form_id = ${id} AND version = ${before.published_version}`
    )[0].structure;
    const context = await call("form_import_context", [manager, id]);
    expect(context).toMatchObject({
      code: "SUCCESS",
      answered: { q_answered1: 1, q_plain0001: 1 },
    });
    expect((await call("form_import_context", [other, id])).code).toBe(
      "NOT_FOUND"
    );

    const draft = { items: [...before.draft.items, q("q_added0001")] };
    const result = await call("form_import", [
      manager,
      id,
      before.revision,
      { mode: "append", draft, source: SOURCE },
    ]);
    expect(result.code).toBe("SUCCESS");
    const after = await formRow(id);
    expect(after).toMatchObject({
      status: "published",
      published_version: before.published_version,
      revision: before.revision + 1,
    });
    expect(after.draft).toEqual(draft);
    expect(
      (
        await admin`SELECT structure FROM private.registration_form_versions WHERE form_id = ${id} AND version = ${before.published_version}`
      )[0].structure
    ).toEqual(version);
    // The page read an older revision: refused.
    expect(
      (
        await call("form_import", [
          manager,
          id,
          before.revision,
          { mode: "append", draft, source: SOURCE },
        ])
      ).code
    ).toBe("STALE_REVISION");
    expect(
      (
        await call("form_import", [
          other,
          id,
          after.revision,
          { mode: "append", draft, source: SOURCE },
        ])
      ).code
    ).toBe("NOT_FOUND");
  });

  it("protects questions that have answers", async () => {
    const id = await publishedWithAnswers();
    const f = await formRow(id);
    const answersBefore = (
      await admin`SELECT count(*)::int AS n FROM private.registration_answers a JOIN public.registrations r ON r.id = a.registration_id WHERE r.form_id = ${id}`
    )[0].n;
    const replaced = { items: [q("q_newone001")] };
    const refused = await call("form_import", [
      manager,
      id,
      f.revision,
      { mode: "replace", draft: replaced, source: SOURCE },
    ]);
    expect(refused).toMatchObject({ code: "ANSWERED_QUESTIONS" });
    expect([...refused.questions].sort()).toEqual([
      "q_answered1",
      "q_plain0001",
    ]);
    // An answered question may not change, nor may its ID come back as another question.
    const changed = await call("form_import", [
      manager,
      id,
      f.revision,
      {
        mode: "replace",
        draft: {
          items: [
            q("q_answered1", { label: { en: "Changed", ar: "" } }),
            q("q_plain0001"),
          ],
        },
        source: SOURCE,
      },
    ]);
    expect(changed).toMatchObject({
      code: "VALIDATION_ERROR",
      reason: "answered_question_changed",
      questions: ["q_answered1"],
    });
    // Kept exactly as they are: allowed.
    const kept = f.draft.items.filter((i: Item) => i.id !== "q_follow001");
    const keptResult = await call("form_import", [
      manager,
      id,
      f.revision,
      {
        mode: "replace",
        draft: { items: [...kept, q("q_newone001")] },
        source: SOURCE,
      },
    ]);
    expect(keptResult.code).toBe("SUCCESS");
    // Removing them needs the explicit choice; their answers stay.
    const g = await formRow(id);
    const removed = await call("form_import", [
      manager,
      id,
      g.revision,
      {
        mode: "replace",
        draft: replaced,
        removeAnswered: true,
        source: SOURCE,
      },
    ]);
    expect(removed.code).toBe("SUCCESS");
    const [audit] = (await audits(id, "form.imported")).slice(-1);
    expect([...audit.changes.removedAnswered].sort()).toEqual([
      "q_answered1",
      "q_plain0001",
    ]);
    expect(
      (
        await admin`SELECT count(*)::int AS n FROM private.registration_answers a JOIN public.registrations r ON r.id = a.registration_id WHERE r.form_id = ${id}`
      )[0].n
    ).toBe(answersBefore);
    // The old ID, now gone from the working copy, can't return as a different question.
    const h = await formRow(id);
    const reused = await call("form_import", [
      manager,
      id,
      h.revision,
      {
        mode: "append",
        draft: {
          items: [
            ...h.draft.items,
            q("q_answered1", { type: "short_text", options: undefined }),
          ],
        },
        source: SOURCE,
      },
    ]);
    expect(reused).toMatchObject({
      code: "VALIDATION_ERROR",
      reason: "answered_question_changed",
    });
  });

  it("refuses archived forms and imports into an event's form without changing its state", async () => {
    const archivedForm = (await create(board, { items: [] })).id;
    expect(
      (await call("form_set_status", [board, archivedForm, "archive"])).code
    ).toBe("SUCCESS");
    const a = await formRow(archivedForm);
    expect(
      (
        await call("form_import", [
          board,
          archivedForm,
          a.revision,
          { mode: "append", draft: { items: [] }, source: SOURCE },
        ])
      ).code
    ).toBe("INVALID_TRANSITION");

    const eventId = randomUUID();
    await admin`INSERT INTO public.events ${admin({
      id: eventId,
      title: `Event ${tag()}`,
      description: "Synthetic.",
      event_date: new Date(Date.now() + 10 * 86400_000),
      committee_id: c1,
      status: "published",
    })}`;
    const ef = (
      await admin`SELECT * FROM private.registration_forms WHERE event_id = ${eventId}`
    )[0];
    const result = await call("form_import", [
      manager,
      ef.id,
      ef.revision,
      {
        mode: "append",
        draft: { items: [q("q_eventq001")] },
        source: { kind: "json", formId: "abc", title: "Event form" },
      },
    ]);
    expect(result.code).toBe("SUCCESS");
    const after = await formRow(ef.id);
    expect(after).toMatchObject({
      status: ef.status,
      published_version: ef.published_version,
    });
    const [audit] = await audits(ef.id, "form.imported");
    expect(audit.event_id).toBe(eventId);
  });

  it("gives a form imported from a Google page that registrations work with", async () => {
    const items = [
      // Civil submits the form at once; Software goes on to the Software section.
      [
        1,
        "Track",
        null,
        2,
        [
          [
            11,
            [
              ["Software", null, 3],
              ["Civil", null, -3],
            ],
            1,
          ],
        ],
      ],
      [
        2,
        "Your age",
        null,
        0,
        [[12, null, 1, null, [[1, 7, ["16", "99"], "16–99"]]]],
      ],
      [3, "Software", null, 8, null, null],
      [4, "Languages", null, 4, [[14, [["Python"], ["C++"]], 1]]],
    ];
    const data: unknown[] = new Array(20).fill(null);
    data[1] = [
      "Bring a laptop.",
      items,
      null,
      null,
      null,
      null,
      null,
      null,
      "Robotics Day",
    ];
    const html = `<script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(data)};</script>`;
    const source = sourceFromPublicData(extractPublicData(html)!, {
      publicId: null,
      formId: "1AbCdEfGhIjKlMnOpQrStUvWx",
    })!;
    const draft = normalize(source, { language: "auto" });
    const composed = composeImport({
      existing: { items: [] },
      answered: {},
      imported: draft.items,
      mode: "new",
      removeAnswered: false,
    });
    expect(composed.problems).toEqual([]);
    const created = await create(manager, composed.structure);
    expect(created.code).toBe("SUCCESS");
    const f = await formRow(created.id);
    expect(
      (await call("form_publish", [manager, created.id, f.revision])).code
    ).toBe("SUCCESS");

    const [track, age, section, languages] = composed.structure.items.filter(
      (i) => i.type !== "page_break"
    );
    expect(section.condition).toEqual({
      question: track.id,
      op: "equals",
      value: track.options![0].id,
    });
    // Civil: the Software section is hidden, so its required question isn't asked.
    const civil = { [track.id]: track.options![1].id, [age.id]: 30 };
    expect(
      checkAnswers(composed.structure, "individual", civil).problems
    ).toEqual([]);
    const registered = await call("form_register", [
      created.id,
      null,
      ip(),
      {
        name: `Guest ${tag()}`,
        email: `g.${tag()}@example.org`,
        answers: civil,
      },
    ]);
    expect(registered.code).toBe("SUCCESS");
    // Software: the section shows, and its required question is required by the database too.
    const software = { [track.id]: track.options![0].id, [age.id]: 30 };
    const missing = await call("form_register", [
      created.id,
      null,
      ip(),
      {
        name: `Guest ${tag()}`,
        email: `g.${tag()}@example.org`,
        answers: software,
      },
    ]);
    expect(missing.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(missing)).toContain(languages.id);
    const tooYoung = await call("form_register", [
      created.id,
      null,
      ip(),
      {
        name: `Guest ${tag()}`,
        email: `g.${tag()}@example.org`,
        answers: { ...civil, [age.id]: 12 },
      },
    ]);
    expect(tooYoung.code).toBe("VALIDATION_ERROR");
    const publicForm = await call("form_public", [created.id]);
    expect(publicForm.code).toBe("SUCCESS");
    expect(JSON.stringify(publicForm)).toContain(track.id);
    // A signed-in member registers the same way; responses and exports show the imported answers.
    const m = await member();
    const mine = await call("form_register", [
      created.id,
      m,
      null,
      { answers: { ...software, [languages.id]: [languages.options![0].id] } },
    ]);
    expect(mine.code).toBe("SUCCESS");
    const responses = await call("form_responses", [manager, created.id, {}]);
    expect(responses).toMatchObject({ code: "SUCCESS", total: 2 });
    expect(JSON.stringify(responses.responses)).toContain(
      languages.options![0].id
    );
    const exported = await call("form_responses_export", [
      manager,
      created.id,
      { format: "csv" },
    ]);
    expect(exported.rows).toHaveLength(2);
    expect(JSON.stringify(exported)).toContain(track.id);
  });
});
