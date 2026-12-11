import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, createFixture, runtimeDb } from "./helpers";
import { LEVEL_PERMISSIONS } from "../support/manager-fixture";

// Certificate Management (Development Cycle 3, ADR 0033, migration 0042) under the real restricted
// roles: app_runtime calls the routines exactly as Core does; the admin connection only arranges
// fixtures and inspects results.
describe("certificates (0042, real restricted roles)", () => {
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
  // postgres.js encodes objects for jsonb parameters itself (a JSON string would be encoded twice).
  const json = (v: unknown) => v;
  const design = (text = "{{recipientName}}") => ({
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
        text,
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
  });
  async function member(confirmed = true, name = `Member ${tag()}`) {
    const id = randomUUID();
    const email = `cert.${tag()}@example.test`;
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},${confirmed ? new Date() : null})`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${id},${name},${email})`;
    return { id, email, name };
  }
  const people: { board: string } = { board: "" };
  beforeAll(async () => {
    people.board = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${people.board},${`b.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${people.board},'BOARD_ADMIN',${people.board})`;
    await admin`UPDATE private.certificate_settings SET signatory_name = 'Synthetic Signatory', signatory_title = 'President'`;
  });
  async function grant(committee: string, keys: string[]) {
    const previous =
      (await call("get_permission_group", [people.board, committee, null]))
        .permissions ?? [];
    const r = await call("set_group_permissions", [
      people.board,
      committee,
      null,
      keys.map((key) => ({ key, scope: "own" })),
      previous,
      true,
      null,
    ]);
    expect(r.code).toBe("SUCCESS");
  }
  async function appoint(m: string, committee: string, position: string) {
    expect(
      (
        await call("assign_leadership", [
          people.board,
          m,
          committee,
          null,
          position,
          null,
        ])
      ).code
    ).toBe("SUCCESS");
  }
  async function template(
    actor: string,
    committee: string | null,
    publish = true,
    text?: string
  ) {
    const created = await call("cert_template_create", [
      actor,
      `Template ${tag()}`,
      "attendance",
      committee,
      null,
      json(design(text)),
    ]);
    expect(created.code).toBe("SUCCESS");
    if (publish)
      expect(
        (await call("cert_template_publish", [actor, created.id, 1])).code
      ).toBe("SUCCESS");
    return created.id as string;
  }
  /** Renders nothing: marks every processing certificate as issued, as Core does after a render. */
  async function processAll(ids?: string[]) {
    const claimed = await call("cert_process_claim", [
      50,
      null,
      ids ? `{${ids.join(",")}}` : null,
    ]);
    for (const c of claimed.certificates)
      await call("cert_process_complete", [c.id, true, null]);
    return claimed.certificates as R[];
  }
  const cert = async (id: string) =>
    (await admin`SELECT * FROM private.issued_certificates WHERE id=${id}`)[0];

  it("adds nine scoped certificate permissions, given to the levels as decided", async () => {
    const catalog =
      await admin`SELECT key, scopable FROM private.permission_catalog WHERE area='certificates' ORDER BY sort_order`;
    expect(catalog.map((r) => r.key)).toEqual([
      "certificates.view",
      "certificates.design",
      "certificates.publish",
      "certificates.global",
      "certificates.issue",
      "certificates.issue_linked",
      "certificates.automation",
      "certificates.revoke",
      "certificates.settings",
      // 0051 (ADR 0041): email templates for issuing, and retrying failed emails.
      "certificates.email_templates",
      "certificates.email_retry",
      // 0053 (ADR 0043): sending certificates by email.
      "certificates.email_send",
      // 0059 (ADR 0048): permanent deletion.
      "certificates.delete",
    ]);
    expect(catalog.filter((r) => !r.scopable).map((r) => r.key)).toEqual([
      "certificates.global",
      "certificates.settings",
    ]);
    const manager =
      await admin`SELECT permission, scope FROM private.access_level_permissions WHERE access_level='COMMITTEE_MANAGER' AND permission LIKE 'certificates.%' ORDER BY permission`;
    expect(manager.map((r) => `${r.permission}:${r.scope}`)).toEqual([
      "certificates.automation:own",
      "certificates.email_send:own",
      "certificates.issue_linked:own",
      "certificates.view:own",
    ]);
    expect(
      LEVEL_PERMISSIONS.COMMITTEE_MANAGER.filter((k) =>
        k.startsWith("certificates.")
      )
    ).toHaveLength(4);
  });

  it("templates: committee and Society ownership, drafts, revisions, versions, archive and duplicate", async () => {
    const f = await createFixture(admin, { status: "published" });
    // A Committee Manager (level) cannot design; the committee's configuration decides.
    expect(
      (
        await call("cert_template_create", [
          f.managerId,
          "Nope",
          "attendance",
          f.committeeId,
          null,
          json(design()),
        ])
      ).code
    ).toBe("FORBIDDEN");
    const chief = await member();
    await grant(f.committeeId, [
      "certificates.view",
      "certificates.design",
      "certificates.publish",
    ]);
    await appoint(chief.id, f.committeeId, "chief");
    expect(
      (
        await call("cert_template_create", [
          chief.id,
          "Society",
          "attendance",
          null,
          null,
          json(design()),
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await call("cert_template_create", [
          chief.id,
          "Bad",
          "attendance",
          f.committeeId,
          null,
          json({ version: 2 }),
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    const id = (
      await call("cert_template_create", [
        chief.id,
        "Workshop",
        "attendance",
        f.committeeId,
        null,
        json(design()),
      ])
    ).id;
    // Stale editors are refused; saving bumps the revision.
    expect(
      (
        await call("cert_template_save", [
          chief.id,
          id,
          1,
          "Workshop v2",
          null,
          "attendance",
          json(design("Hello {{recipientName}}")),
        ])
      ).revision
    ).toBe(2);
    expect(
      (
        await call("cert_template_save", [
          chief.id,
          id,
          1,
          "Stale",
          null,
          "attendance",
          json(design()),
        ])
      ).code
    ).toBe("STALE_REVISION");
    expect(
      await call("cert_template_publish", [chief.id, id, 2])
    ).toMatchObject({ code: "SUCCESS", version: 1 });
    // Publishing an unchanged draft creates nothing new.
    expect(
      await call("cert_template_publish", [chief.id, id, 3])
    ).toMatchObject({ code: "SUCCESS", unchanged: true });
    expect(
      (
        await call("cert_template_save", [
          chief.id,
          id,
          3,
          "Workshop v3",
          "desc",
          "attendance",
          json(design("v3 {{recipientName}}")),
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (await call("cert_template_publish", [chief.id, id, 4])).version
    ).toBe(2);
    const got = await call("cert_template_get", [chief.id, id]);
    expect(got.versions.map((v: R) => v.version)).toEqual([2, 1]);
    expect(
      (await call("cert_template_version_design", [chief.id, id, 1])).design
        .elements[0].text
    ).toBe("Hello {{recipientName}}");
    expect(
      (await call("cert_template_load_version", [chief.id, id, 1, 5])).code
    ).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT draft FROM private.certificate_templates WHERE id=${id}`
      )[0].draft.elements[0].text
    ).toBe("Hello {{recipientName}}");
    // Another committee's manager sees nothing of it.
    expect((await call("cert_template_get", [f.otherManagerId, id])).code).toBe(
      "NOT_FOUND"
    );
    expect(
      (await call("cert_template_archive", [chief.id, id, true])).status
    ).toBe("archived");
    expect(
      (
        await call("cert_template_save", [
          chief.id,
          id,
          6,
          "x",
          null,
          "attendance",
          json(design()),
        ])
      ).code
    ).toBe("ARCHIVED");
    expect(
      (await call("cert_template_archive", [chief.id, id, false])).status
    ).toBe("published");
    const copy = await call("cert_template_duplicate", [
      chief.id,
      id,
      "Copy",
      f.committeeId,
    ]);
    expect(copy.code).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT status, draft FROM private.certificate_templates WHERE id=${copy.id}`
      )[0]
    ).toMatchObject({ status: "draft" });
    // Society templates need certificates.global (Board Administration has it).
    expect(
      (
        await call("cert_template_create", [
          people.board,
          "Society",
          "appreciation",
          null,
          null,
          json(design()),
        ])
      ).code
    ).toBe("SUCCESS");
    const audit =
      await admin`SELECT action FROM private.uc02_audit WHERE changes->>'templateId' = ${id} ORDER BY occurred_at`;
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "certificate.template_created",
        "certificate.template_saved",
        "certificate.template_published",
        "certificate.template_version_loaded",
        "certificate.template_archived",
        "certificate.template_restored",
      ])
    );
  });

  it("event certificates: attendees only, frozen fields, numbering, no duplicates, scoped templates", async () => {
    const f = await createFixture(admin, { status: "published" });
    const tpl = await template(people.board, f.committeeId);
    const otherTpl = await template(people.board, f.otherCommitteeId);
    const a = await member(true, "Alpha Attendee");
    const b = await member(true, "Bravo Absent");
    for (const m of [a, b])
      expect(
        (
          await call("register_event_member", [
            m.id,
            f.eventId,
            "register",
            null,
          ])
        ).code
      ).toBe("SUCCESS");
    await admin`UPDATE public.registrations SET attended = true, checked_in_at = now(), checkin_method = 'manual' WHERE event_id=${f.eventId} AND member_id=${a.id}`;
    const regs =
      await admin`SELECT id, member_id FROM public.registrations WHERE event_id=${f.eventId}`;
    const regOf = (m: string) => regs.find((r) => r.member_id === m)!.id;
    const spec = (template: string) => ({
      kind: "event",
      templateId: template,
      eventId: f.eventId,
      delivery: "profile",
      title: "",
      recipients: [
        { registrationId: regOf(a.id), role: "attendee" },
        { registrationId: regOf(b.id), role: "attendee" },
      ],
    });
    // The event's Committee Manager may issue event certificates (level), with a Society or own template.
    expect(
      (await call("cert_issue_with_email", [f.managerId, json(spec(otherTpl))]))
        .code
    ).toBe("TEMPLATE_UNAVAILABLE");
    expect(
      (await call("cert_issue_with_email", [f.otherManagerId, json(spec(tpl))]))
        .code
    ).toBe("FORBIDDEN");
    const issued = await call("cert_issue_with_email", [
      f.managerId,
      json(spec(tpl)),
    ]);
    expect(issued).toMatchObject({
      code: "SUCCESS",
      created: 1,
      skipped: [{ index: 1, reason: "NOT_ATTENDED", name: "Bravo Absent" }],
    });
    const c = await cert(issued.certificateIds[0]);
    expect(c).toMatchObject({
      status: "processing",
      member_id: a.id,
      role: "attendee",
      registration_id: regOf(a.id),
      committee_id: f.committeeId,
    });
    expect(c.number).toMatch(/^ES-\d{2}-\d{4}-[A-Z2-9]{5}$/);
    expect(c.fields).toMatchObject({
      recipientName: "Alpha Attendee",
      certificateTitle: "Certificate of Attendance",
      certificateTypeAr: "شهادة حضور",
      activityName: "UC-02 test event",
      signatoryName: "Synthetic Signatory",
      role: "attendee",
    });
    // The same purpose and person again: skipped as a duplicate.
    expect(
      (
        await call("cert_issue_with_email", [
          f.managerId,
          json({ ...spec(tpl), recipients: [spec(tpl).recipients[0]] }),
        ])
      ).code
    ).toBe("NOTHING_TO_ISSUE");
    // Editing and republishing the template never changes the certificate's version or fields.
    const version = c.template_version_id;
    expect(
      (
        await call("cert_template_save", [
          people.board,
          tpl,
          2,
          "Changed",
          null,
          "attendance",
          json(design("NEW {{recipientName}}")),
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (await call("cert_template_publish", [people.board, tpl, 3])).version
    ).toBe(2);
    expect((await cert(c.id)).template_version_id).toBe(version);
    // Processing: issued, profile only (no email for a member).
    await processAll([c.id]);
    expect(await cert(c.id)).toMatchObject({
      status: "issued",
      email_status: "none",
    });
    const batch = await call("cert_batch_progress", [
      f.managerId,
      issued.batchId,
    ]);
    expect(batch.counts).toMatchObject({ total: 1, issued: 1, processing: 0 });
  });

  it("project, individual and bulk certificates, external recipients and the issuing scope", async () => {
    const f = await createFixture(admin, { status: "published" });
    const leader = await member(true, "Project Leader");
    const teammate = await member(true, "Team Member");
    const [{ id: project }] =
      await admin`INSERT INTO private.projects (member_id, committee_id, status, content)
      VALUES (${leader.id}, ${f.committeeId}, 'approved', ${JSON.stringify({
        title: { en: "Solar Car", ar: "سيارة شمسية" },
        team: [
          {
            name: { en: teammate.name, ar: "" },
            role: { en: "Builder", ar: "" },
            memberId: teammate.id,
          },
          {
            name: { en: "Guest Helper", ar: "" },
            role: { en: "Helper", ar: "" },
          },
        ],
      })}::text::jsonb) RETURNING id`;
    const tpl = await template(people.board, null); // a Society template, usable by every committee
    const recipients = await call("cert_project_recipients", [
      people.board,
      project,
    ]);
    expect(recipients.recipients.map((r: R) => `${r.role}:${r.name}`)).toEqual([
      "leader:Project Leader",
      "member:Team Member",
      "contributor:Guest Helper",
    ]);
    const p = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "project",
        templateId: tpl,
        projectId: project,
        delivery: "profile_email",
        title: "Certificate of Completion",
        recipients: [
          { memberId: leader.id, role: "leader" },
          { memberId: teammate.id, role: "member" },
          {
            name: "Guest Helper",
            email: "guest.helper@example.org",
            role: "contributor",
          },
        ],
      }),
    ]);
    expect(p).toMatchObject({ code: "SUCCESS", created: 3 });
    const helper = await cert(p.certificateIds[2]);
    expect(helper).toMatchObject({
      member_id: null,
      recipient_email: "guest.helper@example.org",
      committee_id: f.committeeId,
    });
    expect(helper.fields.activityName).toBe("Solar Car");
    // A draft project cannot have certificates.
    const [{ id: draft }] =
      await admin`INSERT INTO private.projects (member_id, committee_id, content) VALUES (${leader.id}, ${f.committeeId}, '{}'::jsonb) RETURNING id`;
    expect(
      (
        await call("cert_issue_with_email", [
          people.board,
          json({
            kind: "project",
            templateId: tpl,
            projectId: draft,
            recipients: [{ memberId: leader.id, role: "leader" }],
          }),
        ])
      ).code
    ).toBe("INVALID_TRANSITION");
    // Individual: needs certificates.issue in the chosen scope; the Committee Manager level lacks it.
    const outsider = await member(true, "Outside Person");
    const one = {
      kind: "individual",
      templateId: tpl,
      committeeId: f.committeeId,
      delivery: "profile",
      title: "Certificate of Appreciation",
      values: {
        activityName: "Volunteering week",
        customText: "for outstanding help",
      },
      recipients: [{ memberId: outsider.id, role: "volunteer" }],
    };
    expect(
      (await call("cert_issue_with_email", [f.managerId, json(one)])).code
    ).toBe("FORBIDDEN");
    const ind = await call("cert_issue_with_email", [people.board, json(one)]);
    expect(ind.code).toBe("SUCCESS");
    expect((await cert(ind.certificateIds[0])).fields).toMatchObject({
      activityName: "Volunteering week",
      customText: "for outstanding help",
      certificateTitle: "Certificate of Appreciation",
    });
    // Bulk: invalid, duplicate and member-owned emails are handled per row.
    const bulk = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "bulk",
        templateId: tpl,
        committeeId: null,
        delivery: "profile_email",
        title: "Certificate of Recognition",
        recipients: [
          { name: "List One", email: "list.one@example.org" },
          { name: "List Two", email: "not-an-email" },
          { name: "List One Again", email: "LIST.ONE@example.org" },
          { name: "Member By Email", email: outsider.email },
        ],
      }),
    ]);
    expect(bulk.created).toBe(2);
    expect(bulk.skipped.map((s: R) => `${s.index}:${s.reason}`)).toEqual([
      "1:INVALID_EMAIL",
      "2:DUPLICATE",
    ]);
    expect((await cert(bulk.certificateIds[1])).member_id).toBe(outsider.id);
    // External recipients can be turned off.
    await admin`UPDATE private.certificate_settings SET allow_external = false`;
    const off = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "bulk",
        templateId: tpl,
        committeeId: null,
        title: "x",
        recipients: [{ name: "Nope", email: "nope@example.org" }],
      }),
    ]);
    await admin`UPDATE private.certificate_settings SET allow_external = true`;
    expect(off).toMatchObject({
      code: "NOTHING_TO_ISSUE",
      skipped: [{ reason: "EXTERNAL_DISABLED" }],
    });
    // Issued with email delivery: members and externals are queued; failed render three times → failed.
    await processAll(p.certificateIds.slice(0, 2));
    expect((await cert(p.certificateIds[0])).email_status).toBe("queued");
    for (let i = 0; i < 3; i++) {
      const claimed = await call("cert_process_claim", [
        5,
        null,
        `{${p.certificateIds[2]}}`,
      ]);
      expect(claimed.certificates).toHaveLength(1);
      await call("cert_process_complete", [
        p.certificateIds[2],
        false,
        "Background unavailable",
      ]);
    }
    expect(await cert(p.certificateIds[2])).toMatchObject({
      status: "failed",
      last_error: "Background unavailable",
    });
    expect(
      (await call("cert_retry", [people.board, p.certificateIds[2]])).code
    ).toBe("SUCCESS");
    await processAll([p.certificateIds[2]]);
    expect(await cert(p.certificateIds[2])).toMatchObject({
      status: "issued",
      email_status: "queued",
    });
  });

  it("revokes, reissues, resends, verifies publicly and limits verification", async () => {
    const f = await createFixture(admin, { status: "published" });
    const tpl = await template(people.board, null);
    const m = await member(true, "Verified Person");
    const issued = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "individual",
        templateId: tpl,
        committeeId: f.committeeId,
        title: "Certificate",
        values: { activityName: "Hackathon" },
        recipients: [{ memberId: m.id }],
      }),
    ]);
    const id = issued.certificateIds[0];
    const number = (await cert(id)).number;
    expect((await call("cert_verify", [number, "198.51.100.77"])).code).toBe(
      "NOT_FOUND"
    ); // still processing
    await processAll([id]);
    expect(
      await call("cert_verify", [number.toLowerCase(), "198.51.100.77"])
    ).toMatchObject({
      code: "SUCCESS",
      status: "valid",
      recipientName: "Verified Person",
      activityName: "Hackathon",
    });
    expect(
      JSON.stringify(await call("cert_verify", [number, "198.51.100.77"]))
    ).not.toContain(m.email);
    expect(
      (await call("cert_verify", ["ES-26-0001-AAAAA", "198.51.100.77"])).code
    ).toBe("NOT_FOUND");
    // The certificate's committee scope decides who may revoke.
    expect((await call("cert_revoke", [f.otherManagerId, id, "x"])).code).toBe(
      "NOT_FOUND"
    );
    expect((await call("cert_revoke", [people.board, id, ""])).code).toBe(
      "VALIDATION_ERROR"
    );
    const re = await call("cert_reissue", [
      people.board,
      id,
      "Name corrected",
      true,
    ]);
    expect(re.code).toBe("SUCCESS");
    const old = await cert(id);
    expect(old).toMatchObject({
      status: "revoked",
      replaced_by_id: re.id,
      revocation_reason: "Name corrected",
    });
    expect(await cert(re.id)).toMatchObject({
      status: "processing",
      replaces_id: id,
      dedupe_key: old.dedupe_key,
    });
    expect(
      (await call("cert_reissue", [people.board, id, "again", false])).code
    ).toBe("ALREADY_REPLACED");
    await processAll([re.id]);
    const newNumber = (await cert(re.id)).number;
    expect(await call("cert_verify", [number, "198.51.100.77"])).toMatchObject({
      status: "replaced",
      replacedBy: newNumber,
    });
    expect((await call("cert_resend", [people.board, re.id])).code).toBe(
      "SUCCESS"
    );
    expect(await cert(re.id)).toMatchObject({
      email_status: "queued",
      email_round: 1,
    });
    expect(
      (await call("cert_revoke", [people.board, re.id, "Issued in error"])).code
    ).toBe("SUCCESS");
    expect(
      (await call("cert_verify", [newNumber, "198.51.100.77"])).status
    ).toBe("revoked");
    expect((await cert(re.id)).email_status).toBe("skipped");
    // Sixty look-ups per address per ten minutes.
    const ip = `203.0.113.${(Date.now() % 200) + 20}`;
    for (let i = 0; i < 60; i++)
      await call("cert_verify", [`ES-26-0001-AAAA${i % 10}`, ip]);
    expect((await call("cert_verify", [newNumber, ip])).code).toBe(
      "RATE_LIMITED"
    );
    const history = await call("cert_get", [people.board, id]);
    expect(history.history.map((h: R) => h.action)).toEqual(
      expect.arrayContaining(["certificate.issued", "certificate.reissued"])
    );
  });

  it("external links expire or stop with revocation; members find their certificates, linked by email", async () => {
    const f = await createFixture(admin, { status: "published" });
    const tpl = await template(people.board, null);
    const email = `later.${tag()}@example.test`;
    const issued = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "individual",
        templateId: tpl,
        committeeId: f.committeeId,
        delivery: "profile_email",
        title: "Certificate",
        values: { activityName: "Talk" },
        recipients: [{ name: "Future Member", email }],
      }),
    ]);
    const id = issued.certificateIds[0];
    const token = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(token).digest("hex");
    expect((await call("cert_link_create", [id, hash])).code).toBe("NOT_FOUND"); // not issued yet
    await processAll([id]);
    const claimed = await call("cert_email_claim", [50]);
    expect(claimed.deliveries.find((d: R) => d.id === id)).toMatchObject({
      external: true,
      email,
      round: 0,
      attempt: 1,
    });
    expect((await call("cert_link_create", [id, hash])).code).toBe("SUCCESS");
    expect((await call("cert_email_complete", [id, "sent", null])).code).toBe(
      "SUCCESS"
    );
    expect((await call("cert_link_resolve", [hash])).render.number).toBe(
      (await cert(id)).number
    );
    await admin`UPDATE private.certificate_links SET expires_at = now() - interval '1 minute' WHERE token_hash=${hash}`;
    expect((await call("cert_link_resolve", [hash])).code).toBe("EXPIRED");
    // The person joins with the same (confirmed) email: the certificate becomes theirs.
    const joined = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${joined},${email},now())`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${joined},'Future Member',${email})`;
    const mine = await call("cert_member_list", [joined]);
    expect(mine.certificates.map((c: R) => c.id)).toEqual([id]);
    expect((await call("cert_member_render", [joined, id])).render.number).toBe(
      (await cert(id)).number
    );
    const stranger = await member();
    expect((await call("cert_member_render", [stranger.id, id])).code).toBe(
      "NOT_FOUND"
    );
    expect(
      (await call("cert_member_list", [(await member(false)).id])).code
    ).toBe("EMAIL_UNCONFIRMED");
  });

  it("issues attendance certificates automatically on every attendance path, never blocking attendance", async () => {
    const f = await createFixture(admin, { status: "published" });
    const tpl = await template(people.board, null);
    const m = await member(true, "Auto Attendee");
    const walker = await member(true, "Auto Walker");
    expect(
      (await call("register_event_member", [m.id, f.eventId, "register", null]))
        .code
    ).toBe("SUCCESS");
    // Only the event's committee (automation permission) can turn it on.
    expect(
      (
        await call("cert_event_settings_save", [
          f.otherManagerId,
          f.eventId,
          tpl,
          true,
          "profile",
          "",
        ])
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await call("cert_event_settings_save", [
          f.managerId,
          f.eventId,
          tpl,
          true,
          "profile",
          "",
        ])
      ).code
    ).toBe("SUCCESS");
    const [reg] =
      await admin`SELECT id FROM public.registrations WHERE event_id=${f.eventId} AND member_id=${m.id}`;
    expect(
      (
        await call("record_manual_attendance", [
          f.managerId,
          f.eventId,
          reg.id,
          true,
          "organizer_verified",
        ])
      ).code
    ).toBe("SUCCESS");
    // Open attendance walk-in by member pass: the INSERT path.
    await call("manage_attendance_session", [
      f.managerId,
      f.eventId,
      "set_mode",
      null,
      null,
      null,
      "open",
    ]);
    await call("manage_attendance_session", [
      f.managerId,
      f.eventId,
      "open",
      "c".repeat(64),
      null,
      new Date(Date.now() + 3600_000),
      null,
    ]);
    const pass = (await call("issue_member_pass", [walker.id])).token;
    expect(
      (await call("scan_member_pass", [f.managerId, f.eventId, pass])).walkIn
    ).toBe(true);
    const auto =
      await admin`SELECT c.*, b.kind FROM private.issued_certificates c JOIN private.certificate_batches b ON b.id=c.batch_id WHERE c.event_id=${f.eventId} ORDER BY c.created_at`;
    expect(
      auto.map((c) => [c.recipient_name, c.role, c.kind, c.status])
    ).toEqual([
      ["Auto Attendee", "attendee", "automatic", "processing"],
      ["Auto Walker", "attendee", "automatic", "processing"],
    ]);
    expect(new Set(auto.map((c) => c.batch_id)).size).toBe(1);
    // Undo and check in again: still one certificate.
    await call("record_manual_attendance", [
      f.managerId,
      f.eventId,
      reg.id,
      false,
      "recorded_in_error",
    ]);
    await call("record_manual_attendance", [
      f.managerId,
      f.eventId,
      reg.id,
      true,
      "organizer_verified",
    ]);
    expect(
      (
        await admin`SELECT count(*)::int n FROM private.issued_certificates WHERE event_id=${f.eventId}`
      )[0].n
    ).toBe(2);
    // A broken automation (unpublished template) is recorded and attendance still succeeds.
    await admin`UPDATE private.certificate_templates SET status='draft' WHERE id=${tpl}`;
    const late = await member(true, "Late Arrival");
    expect(
      (
        await call("register_event_member", [
          late.id,
          f.eventId,
          "register",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    const [lateReg] =
      await admin`SELECT id FROM public.registrations WHERE event_id=${f.eventId} AND member_id=${late.id}`;
    expect(
      (
        await call("record_manual_attendance", [
          f.managerId,
          f.eventId,
          lateReg.id,
          true,
          "organizer_verified",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT count(*)::int n FROM private.uc02_audit WHERE event_id=${f.eventId} AND action='certificate.failed'`
      )[0].n
    ).toBe(1);
    await admin`UPDATE private.certificate_templates SET status='published' WHERE id=${tpl}`;
    // Events with certificates are permanent: deletion is blocked.
    expect(
      (await admin`SELECT private.event_deletion_summary(${f.eventId}) AS s`)[0]
        .s.blockers
    ).toContain("CERTIFICATES_EXIST");
  });

  it("gives Chiefs and Assistant Chiefs the same certificate powers and nothing outside their committee", async () => {
    const f = await createFixture(admin, { status: "published" });
    await grant(f.committeeId, [
      "certificates.view",
      "certificates.issue",
      "certificates.revoke",
    ]);
    const chief = await member();
    const assistant = await member();
    await appoint(chief.id, f.committeeId, "chief");
    await appoint(assistant.id, f.committeeId, "assistant_chief");
    const tpl = await template(people.board, null);
    const target = await member();
    for (const leader of [chief, assistant]) {
      const r = await call("cert_issue_with_email", [
        leader.id,
        json({
          kind: "individual",
          templateId: tpl,
          committeeId: f.committeeId,
          title: `T ${tag()}`,
          values: { activityName: "x" },
          recipients: [{ memberId: target.id }],
        }),
      ]);
      expect(r.code).toBe("SUCCESS");
      expect(
        (
          await call("cert_issue_with_email", [
            leader.id,
            json({
              kind: "individual",
              templateId: tpl,
              committeeId: f.otherCommitteeId,
              title: "T",
              recipients: [{ memberId: target.id }],
            }),
          ])
        ).code
      ).toBe("FORBIDDEN");
      expect(
        (
          await call("cert_issue_with_email", [
            leader.id,
            json({
              kind: "individual",
              templateId: tpl,
              committeeId: null,
              title: "T",
              recipients: [{ memberId: target.id }],
            }),
          ])
        ).code
      ).toBe("FORBIDDEN");
      // Each sees every certificate of the committee: one after the Chief's, two after the Assistant's.
      expect(
        (await call("cert_list", [leader.id, "all", "all", "", null, null, 0]))
          .total
      ).toBe(leader === chief ? 1 : 2);
      expect(
        (await call("cert_settings_save", [leader.id, json({})])).code
      ).toBe("FORBIDDEN");
    }
    const overview = await call("cert_overview", [assistant.id]);
    expect(overview).toMatchObject({ code: "SUCCESS", societyWide: false });
    expect(overview.certificates.total).toBe(2);
  });

  it("anonymizes and revokes on erasure, and keeps tables and internal routines out of reach", async () => {
    const f = await createFixture(admin, { status: "published" });
    const tpl = await template(people.board, null);
    const m = await member(true, "To Be Erased");
    const r = await call("cert_issue_with_email", [
      people.board,
      json({
        kind: "individual",
        templateId: tpl,
        committeeId: f.committeeId,
        title: "T",
        values: { activityName: "x" },
        recipients: [{ memberId: m.id }],
      }),
    ]);
    await processAll(r.certificateIds);
    await admin`SELECT private.purge_member_data(${m.id}::uuid, 'member-photos')`;
    expect(await cert(r.certificateIds[0])).toMatchObject({
      status: "revoked",
      member_id: null,
      recipient_email: null,
      recipient_name: "Deleted member",
      revocation_reason: "Account erased",
    });
    expect((await cert(r.certificateIds[0])).fields.recipientName).toBe(
      "Deleted member"
    );
    for (const [role, fn] of [
      [
        "app_runtime",
        "private.cert_create(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,jsonb,text,text,uuid)",
      ],
      ["app_runtime", "private.cert_next_number()"],
      [
        "app_runtime",
        "private.cert_build_fields(text,text,jsonb,uuid,uuid,uuid,text,text)",
      ],
      ["anon", "private.cert_verify(text,inet)"],
      ["authenticated", "private.cert_member_list(uuid)"],
    ] as const) {
      const [{ ok }] =
        await admin`SELECT has_function_privilege(${role}, ${fn}, 'EXECUTE') AS ok`;
      expect(ok, `${role} ${fn}`).toBe(false);
    }
    for (const table of [
      "issued_certificates",
      "certificate_templates",
      "certificate_links",
      "certificate_settings",
    ])
      await expect(
        runtime.unsafe(`SELECT 1 FROM private.${table} LIMIT 1`)
      ).rejects.toThrow(/permission denied/);
  });
});
