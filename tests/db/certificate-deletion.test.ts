import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, createFixture, runtimeDb } from "./helpers";

// Permanent certificate deletion and the event deletion it unblocks (migration 0059, ADR 0048) under
// the real restricted roles: app_runtime calls the routines as Core does; the admin connection
// arranges fixtures and inspects results.
describe("certificate deletion (0059, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  const design = {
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
  };
  async function member(name = `Member ${tag()}`) {
    const id = randomUUID();
    const email = `del.${tag()}@example.test`;
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${id},${name},${email})`;
    return { id, email, name };
  }
  async function committee() {
    const id = randomUUID();
    const slug = `cd-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`CD ${slug}`},${slug})`;
    return id;
  }
  let board = "";
  let template = "";
  beforeAll(async () => {
    board = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${board},${`b.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    const created = await call("cert_template_create", [
      board,
      `Deletion ${tag()}`,
      "participation",
      null,
      null,
      design,
    ]);
    expect(created.code).toBe("SUCCESS");
    template = created.id;
    expect(
      (await call("cert_template_publish", [board, template, 1])).code
    ).toBe("SUCCESS");
  });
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
  async function appoint(m: string, committeeId: string) {
    expect(
      (
        await call("assign_leadership", [
          board,
          m,
          committeeId,
          null,
          "chief",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
  }
  /** Certificates for these members, issued and rendered (the render step marks them issued). */
  async function issue(committeeId: string | null, people: { id: string }[]) {
    const r = await call("cert_issue_with_email", [
      board,
      {
        kind: "individual",
        templateId: template,
        committeeId,
        delivery: "profile",
        title: "Certificate of Appreciation",
        values: { activityName: "Synthetic activity" },
        recipients: people.map((p) => ({ memberId: p.id, role: "volunteer" })),
      },
    ]);
    expect(r.code).toBe("SUCCESS");
    for (const id of r.certificateIds as string[])
      await call("cert_process_complete", [id, true, null]);
    return r.certificateIds as string[];
  }
  const numberOf = async (id: string) =>
    (
      await admin`SELECT number FROM private.issued_certificates WHERE id = ${id}`
    )[0]?.number as string | undefined;
  const exists = async (id: string) =>
    (await admin`SELECT 1 FROM private.issued_certificates WHERE id = ${id}`)
      .length === 1;

  it("adds certificates.delete for the administrator levels that delete events, and nobody else", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(59);
    const [key] =
      await admin`SELECT area, scopable FROM private.permission_catalog WHERE key = 'certificates.delete'`;
    expect(key).toEqual({ area: "certificates", scopable: true });
    const levels =
      await admin`SELECT access_level, scope FROM private.access_level_permissions
        WHERE permission = 'certificates.delete' ORDER BY access_level`;
    expect(levels).toEqual(
      await admin`SELECT access_level, scope FROM private.access_level_permissions
        WHERE permission = 'events.delete' ORDER BY access_level`
    );
    expect(levels.map((l) => l.access_level)).not.toContain(
      "COMMITTEE_MANAGER"
    );
    // Only the routine is open to the application; the filter helper stays internal.
    const [grants] = await admin`SELECT
        has_function_privilege('app_runtime', 'private.cert_delete(uuid,jsonb)', 'EXECUTE') AS runtime,
        has_function_privilege('anon', 'private.cert_delete(uuid,jsonb)', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'private.cert_delete(uuid,jsonb)', 'EXECUTE') AS authenticated,
        has_function_privilege('app_runtime', 'private.cert_filtered_ids(uuid,text,text,text,uuid,uuid)', 'EXECUTE') AS helper`;
    expect(grants).toEqual({
      runtime: true,
      anon: false,
      authenticated: false,
      helper: false,
    });
  });

  it("deletes a certificate for good: record, links, profile and verification; the audit, template and member stay", async () => {
    const f = await createFixture(admin, { status: "published" });
    const m = await member();
    const [id] = await issue(f.committeeId, [m]);
    const number = await numberOf(id);
    const hash = randomBytes(32).toString("hex");
    expect((await call("cert_link_create", [id, hash])).code).toBe("SUCCESS");
    expect((await call("cert_verify", [number, null])).code).toBe("SUCCESS");
    expect((await call("cert_get", [board, id])).canDelete).toBe(true);

    // A Committee Manager holds no certificates.delete; a stranger sees nothing to delete.
    expect((await call("cert_delete", [f.managerId, { ids: [id] }])).code).toBe(
      "FORBIDDEN"
    );
    expect((await call("cert_get", [f.managerId, id])).canDelete).toBe(false);
    expect(
      (await call("cert_delete", [board, { ids: [id], filter: {} }])).code
    ).toBe("VALIDATION_ERROR");
    expect((await call("cert_delete", [board, { ids: ["x"] }])).code).toBe(
      "VALIDATION_ERROR"
    );

    const done = await call("cert_delete", [board, { ids: [id] }]);
    expect(done).toEqual({
      code: "SUCCESS",
      deleted: 1,
      numbers: [number],
      skipped: [],
    });
    expect(await exists(id)).toBe(false);
    expect(
      await admin`SELECT 1 FROM private.certificate_links WHERE token_hash = ${hash}`
    ).toHaveLength(0);
    expect((await call("cert_verify", [number, null])).code).toBe("NOT_FOUND");
    expect((await call("cert_link_resolve", [hash])).code).toBe("NOT_FOUND");
    expect((await call("cert_member_list", [m.id])).certificates).toEqual([]);
    expect((await call("cert_get", [board, id])).code).toBe("NOT_FOUND");
    // The history stays, with a deletion row; the template and the member are untouched.
    const history =
      await admin`SELECT action, actor_user_id, changes FROM private.uc02_audit
        WHERE changes ->> 'certificateId' = ${id} ORDER BY occurred_at`;
    expect(history.map((h) => h.action)).toEqual([
      "certificate.issued",
      "certificate.deleted",
    ]);
    expect(history[1]).toMatchObject({
      actor_user_id: board,
      changes: { number, status: "issued", source: "individual", bulk: false },
    });
    expect(
      await admin`SELECT 1 FROM private.certificate_templates WHERE id = ${template} AND status = 'published'`
    ).toHaveLength(1);
    expect(
      await admin`SELECT 1 FROM public.members WHERE id = ${m.id}`
    ).toHaveLength(1);
    // Deleting again finds nothing.
    expect(await call("cert_delete", [board, { ids: [id] }])).toMatchObject({
      deleted: 0,
      skipped: [{ id, reason: "NOT_FOUND" }],
    });
  });

  it("keeps a reissue chain consistent when either side is deleted", async () => {
    const f = await createFixture(admin, { status: "published" });
    const [old] = await issue(f.committeeId, [await member()]);
    const re = await call("cert_reissue", [board, old, "Name corrected", true]);
    expect(re.code).toBe("SUCCESS");
    await call("cert_process_complete", [re.id, true, null]);
    const oldNumber = await numberOf(old);
    // The replacement goes: the original stays revoked, no longer pointing at it.
    expect((await call("cert_delete", [board, { ids: [re.id] }])).deleted).toBe(
      1
    );
    expect(
      (
        await admin`SELECT status, replaced_by_id FROM private.issued_certificates WHERE id = ${old}`
      )[0]
    ).toEqual({ status: "revoked", replaced_by_id: null });
    expect(await call("cert_verify", [oldNumber, null])).toMatchObject({
      code: "SUCCESS",
      status: "revoked",
      replacedBy: null,
    });
    // Revocation and deletion stay separate: the revoked original is deleted on its own.
    expect((await call("cert_delete", [board, { ids: [old] }])).deleted).toBe(
      1
    );
    expect((await call("cert_verify", [oldNumber, null])).code).toBe(
      "NOT_FOUND"
    );
  });

  it("deletes a selection within the actor's scope and reports every certificate it could not delete", async () => {
    const own = await committee();
    const seen = await committee();
    const hidden = await committee();
    const deleter = await member();
    // Chief of `own` (view and delete) and of `seen` (view only); nothing in `hidden`.
    await grant(own, ["certificates.view", "certificates.delete"]);
    await grant(seen, ["certificates.view"]);
    await appoint(deleter.id, own);
    await appoint(deleter.id, seen);
    // One person per certificate: the same person and role is a duplicate to the issuer.
    const people = [
      await member(),
      await member(),
      await member(),
      await member(),
      await member(),
    ];
    const mine = await issue(own, people.slice(0, 2));
    const [visibleOnly] = await issue(seen, [people[2]]);
    const [elsewhere] = await issue(hidden, [people[3]]);
    const [society] = await issue(null, [people[4]]);
    const missing = randomUUID();
    const result = await call("cert_delete", [
      deleter.id,
      { ids: [...mine, visibleOnly, elsewhere, society, missing] },
    ]);
    expect(result.code).toBe("SUCCESS");
    expect(result.deleted).toBe(2);
    const reasons = Object.fromEntries(
      (result.skipped as R[]).map((s) => [s.id, s.reason])
    );
    expect(reasons).toEqual({
      [visibleOnly]: "FORBIDDEN",
      [elsewhere]: "NOT_FOUND",
      [society]: "NOT_FOUND",
      [missing]: "NOT_FOUND",
    });
    for (const id of mine) expect(await exists(id)).toBe(false);
    for (const id of [visibleOnly, elsewhere, society])
      expect(await exists(id)).toBe(true);
    expect(
      await admin`SELECT count(*)::int AS n FROM private.uc02_audit
        WHERE action = 'certificate.deleted' AND actor_user_id = ${deleter.id}
          AND (changes ->> 'bulk')::boolean`
    ).toEqual([{ n: 2 }]);
  });

  it("deletes what the list's filters select, only when the confirmed number still matches", async () => {
    const f = await createFixture(admin, { status: "published" });
    const search = `Filter ${tag()}`;
    const people = [await member(search), await member(search)];
    const ids = await issue(f.committeeId, people);
    const filter = { status: "issued", kind: "individual", search };
    const listed = await call("cert_list", [
      board,
      "issued",
      "individual",
      search,
      null,
      null,
      0,
    ]);
    expect(listed.total).toBe(2);
    expect(await call("cert_delete", [board, { filter, expected: 3 }])).toEqual(
      { code: "COUNT_CHANGED", count: 2 }
    );
    for (const id of ids) expect(await exists(id)).toBe(true);
    expect(
      await call("cert_delete", [board, { filter, expected: 2 }])
    ).toMatchObject({ code: "SUCCESS", deleted: 2, skipped: [] });
    for (const id of ids) expect(await exists(id)).toBe(false);
    expect(
      (
        await call("cert_delete", [
          board,
          { filter: { kind: "nope" }, expected: 1 },
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
  });

  it("lists the source of registration forms' certificates", async () => {
    expect(
      (await call("cert_list", [board, "all", "form", "", null, null, 0])).code
    ).toBe("SUCCESS");
  });

  it("lets an event be deleted once its certificates are deleted, with its empty batches", async () => {
    const f = await createFixture(admin, { status: "published" });
    const a = await member();
    expect(
      (await call("register_event_member", [a.id, f.eventId, "register", null]))
        .code
    ).toBe("SUCCESS");
    const [reg] =
      await admin`SELECT id FROM public.registrations WHERE event_id = ${f.eventId}`;
    const issued = await call("cert_issue_with_email", [
      board,
      {
        kind: "event",
        templateId: template,
        eventId: f.eventId,
        delivery: "profile",
        title: "",
        recipients: [{ registrationId: reg.id, role: "participant" }],
      },
    ]);
    expect(issued.code).toBe("SUCCESS");
    const [certificate] = issued.certificateIds as string[];
    await admin`UPDATE public.events SET archived_at = now() WHERE id = ${f.eventId}`;
    const preview = await call("preview_event_deletion", [board, f.eventId]);
    expect(preview.preview).toMatchObject({
      certificates: 1,
      certificateBatches: 1,
      blockers: ["CERTIFICATES_EXIST"],
    });
    expect(
      await call("delete_event_permanently", [
        board,
        f.eventId,
        "UC-02 test event",
        "events",
      ])
    ).toMatchObject({
      code: "BLOCKED",
      blockers: ["CERTIFICATES_EXIST"],
      certificates: 1,
    });

    // Deleted through the list filtered to the event, as the dialog's link offers.
    const listed = await call("cert_list", [
      board,
      "all",
      "all",
      "",
      null,
      f.eventId,
      0,
    ]);
    expect(listed.rows.map((r: R) => r.id)).toEqual([certificate]);
    expect(
      (
        await call("cert_delete", [
          board,
          { filter: { event: f.eventId }, expected: 1 },
        ])
      ).deleted
    ).toBe(1);
    expect(
      (await call("preview_event_deletion", [board, f.eventId])).preview
    ).toMatchObject({ certificates: 0, certificateBatches: 1, blockers: [] });
    // Still only for who may delete events.
    expect(
      (
        await call("delete_event_permanently", [
          f.managerId,
          f.eventId,
          "UC-02 test event",
          "events",
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("delete_event_permanently", [
          board,
          f.eventId,
          "UC-02 test event",
          "events",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      await admin`SELECT 1 FROM public.events WHERE id = ${f.eventId}`
    ).toHaveLength(0);
    expect(
      await admin`SELECT 1 FROM private.certificate_batches WHERE event_id = ${f.eventId}`
    ).toHaveLength(0);
    // Both deletions stay in the history.
    const actions = (
      await admin`SELECT action FROM private.uc02_audit WHERE event_id = ${f.eventId}
        AND action IN ('certificate.deleted', 'event.deleted') ORDER BY occurred_at`
    ).map((r) => r.action);
    expect(actions).toEqual(["certificate.deleted", "event.deleted"]);
  });
});
