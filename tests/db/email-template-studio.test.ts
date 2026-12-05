import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, createFixture, runtimeDb } from "./helpers";

// Migration 0051 (ADR 0041) under the real restricted roles: the permissions and their backfill,
// templates (owners, drafts, versions, duplicates, archive), images, event recipients, the
// sender's audience permissions, template fields when queuing, and certificate email templates
// with retries.
describe("email template studio (0051, real restricted roles)", () => {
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
  const design = (text = "Hello {{recipientName}}") => ({
    version: 1,
    theme: {},
    sections: [
      {
        id: "b",
        role: "body",
        blocks: [{ id: "t", type: "text", text: { en: text, ar: "" } }],
      },
    ],
  });
  async function member(name = `Member ${tag()}`) {
    const id = randomUUID();
    const email = `tpl.${tag()}@example.test`;
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    await admin`INSERT INTO public.members(id,full_name,email) VALUES(${id},${name},${email})`;
    return { id, email, name };
  }
  let board = "";
  let f: Awaited<ReturnType<typeof createFixture>>;
  async function grant(committee: string, keys: string[]) {
    const previous =
      (await call("get_permission_group", [board, committee, null]))
        .permissions ?? [];
    const r = await call("set_group_permissions", [
      board,
      committee,
      null,
      keys.map((key) => ({ key, scope: "own" })),
      previous,
      true,
      null,
    ]);
    expect(r.code).toBe("SUCCESS");
  }

  beforeAll(async () => {
    board = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${board},${`tb.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    f = await createFixture(admin);
  });

  it("adds seven permissions, backfilled from the closest existing ones with their scope", async () => {
    const keys =
      await admin`SELECT key, scopable FROM private.permission_catalog WHERE key IN
      ('email.templates','email.templates_publish','email.audience_society','email.audience_events','email.history',
       'certificates.email_templates','certificates.email_retry') ORDER BY key`;
    expect(keys).toHaveLength(7);
    expect(keys.find((k) => k.key === "email.audience_society")?.scopable).toBe(
      false
    );
    // Every level that held the source permission holds the new one with the same scope.
    const [{ missing }] =
      await admin`SELECT count(*)::int AS missing FROM private.access_level_permissions a
      JOIN (VALUES ('email.manage','email.templates'), ('email.send','email.audience_events'),
        ('email.view','email.history'), ('certificates.revoke','certificates.email_retry')) m(old_key, new_key)
        ON m.old_key = a.permission
      WHERE NOT EXISTS (SELECT 1 FROM private.access_level_permissions b
        WHERE b.access_level = a.access_level AND b.permission = m.new_key AND b.scope = a.scope)`;
    expect(missing).toBe(0);
    expect(
      (await runtime`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(51);
  });

  it("creates, saves, publishes, restores, duplicates and archives templates within their owner's permissions", async () => {
    // The committee manager has no template permission until the committee is given one.
    const refused = await call("email_template_create", [
      f.managerId,
      {
        name: "Workshop",
        purpose: "event",
        committeeId: f.committeeId,
        design: design(),
      },
    ]);
    expect(refused.code).toBe("FORBIDDEN");
    await grant(f.committeeId, [
      "email.view",
      "email.templates",
      "email.templates_publish",
    ]);
    const created = await call("email_template_create", [
      f.managerId,
      {
        name: "Workshop",
        purpose: "event",
        committeeId: f.committeeId,
        subjectEn: "Join {{eventName}}",
        design: design(),
      },
    ]);
    expect(created.code).toBe("SUCCESS");
    // A Society template needs Society email templates (email.manage).
    expect(
      (
        await call("email_template_create", [
          f.managerId,
          { name: "Society", committeeId: null, design: design() },
        ])
      ).code
    ).toBe("FORBIDDEN");
    // Other committees neither see nor change it.
    expect(
      (await call("email_template_get", [f.otherManagerId, created.id])).code
    ).toBe("NOT_FOUND");

    const saved = await call("email_template_save", [
      f.managerId,
      created.id,
      1,
      {
        name: "Workshop invitation",
        purpose: "event",
        subjectEn: "Join {{eventName}}",
        design: design("v2 {{recipientName}}"),
      },
    ]);
    expect(saved).toMatchObject({ code: "SUCCESS", revision: 2 });
    expect(
      (
        await call("email_template_save", [
          f.managerId,
          created.id,
          1,
          { name: "Stale" },
        ])
      ).code
    ).toBe("STALE_REVISION");
    const published = await call("email_template_publish", [
      f.managerId,
      created.id,
      2,
      ["eventName", "recipientName"],
    ]);
    expect(published).toMatchObject({ code: "SUCCESS", version: 1 });
    const detail = await call("email_template_get", [f.managerId, created.id]);
    expect(detail.template).toMatchObject({
      status: "published",
      changed: false,
      publishedVersion: 1,
      kind: "designed",
    });
    expect(detail.versions[0].fields).toEqual(["eventName", "recipientName"]);

    // Editing does not change the published version; restoring copies it back into the draft.
    await call("email_template_save", [
      f.managerId,
      created.id,
      2,
      { name: "Changed", purpose: "event", design: design("v3") },
    ]);
    expect(
      (await call("email_template_get", [f.managerId, created.id])).template
        .changed
    ).toBe(true);
    const version = await call("email_template_published", [
      f.managerId,
      created.id,
    ]);
    expect(version.version.design.sections[0].blocks[0].text.en).toBe(
      "v2 {{recipientName}}"
    );
    expect(
      (
        await call("email_template_restore_version", [
          f.managerId,
          created.id,
          3,
          version.version.id,
        ])
      ).code
    ).toBe("SUCCESS");

    // A copy into the Society needs email.manage: refused for the manager, allowed for Board.
    expect(
      (
        await call("email_template_duplicate", [
          f.managerId,
          created.id,
          { name: "Copy", committeeId: null },
        ])
      ).code
    ).toBe("FORBIDDEN");
    const copy = await call("email_template_duplicate", [
      board,
      created.id,
      { name: "Society copy", committeeId: null },
    ]);
    expect(copy.code).toBe("SUCCESS");
    expect(
      (await call("email_template_get", [board, copy.id])).template
    ).toMatchObject({ status: "draft", committeeId: null });

    // Archived templates can no longer be edited or used, and can be restored.
    expect(
      (
        await call("email_template_set_archived", [
          f.managerId,
          created.id,
          true,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("email_template_save", [
          f.managerId,
          created.id,
          5,
          { name: "x", design: design() },
        ])
      ).code
    ).toBe("ARCHIVED");
    expect(
      (await call("email_template_published", [f.managerId, created.id])).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await call("email_template_set_archived", [
          f.managerId,
          created.id,
          false,
        ])
      ).code
    ).toBe("SUCCESS");

    const listed = await call("email_templates_list", [
      f.managerId,
      { status: "published", purpose: "event" },
    ]);
    expect(listed.templates.map((t: R) => t.id)).toContain(created.id);
    const audit =
      await admin`SELECT action FROM private.uc02_audit WHERE changes ->> 'templateId' = ${created.id}`;
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "email.template_created",
        "email.template_published",
        "email.template_archived",
      ])
    );
  });

  it("seeds the default certificate template as a published Society template", async () => {
    const seeded = await call("email_template_published", [
      board,
      "0e000000-0000-4000-8000-000000000001",
    ]);
    expect(seeded.version).toMatchObject({
      id: "0e000000-0000-4000-8000-000000000002",
      purpose: "certificate",
    });
    expect(seeded.version.fields).toContain("certificateLink");
  });

  it("registers images for a template's owner and serves only registered ones", async () => {
    // Since 0053 (ADR 0043) new images go through the media library: Core can no longer register
    // email images or list them, only serve those registered before. The rules are checked as
    // the routine owner.
    const key = `email-images/${randomUUID()}.png`;
    await expect(
      call("email_image_register", [
        f.managerId,
        f.committeeId,
        key,
        "image/png",
        600,
        200,
        1000,
      ])
    ).rejects.toThrow(/permission denied/);
    await expect(
      call("email_images_list", [f.managerId, f.committeeId])
    ).rejects.toThrow(/permission denied/);
    const owner = async (fn: string, values: unknown[]) =>
      (
        await admin.unsafe(
          `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
          values as never[]
        )
      )[0].result as R;
    const image = await owner("email_image_register", [
      f.managerId,
      f.committeeId,
      key,
      "image/png",
      600,
      200,
      1000,
    ]);
    expect(image.code).toBe("SUCCESS");
    expect(await call("email_image_get", [image.id])).toMatchObject({
      code: "SUCCESS",
      key,
      type: "image/png",
    });
    expect((await call("email_image_get", [randomUUID()])).code).toBe(
      "NOT_FOUND"
    );
    expect(
      (
        await owner("email_image_register", [
          f.otherManagerId,
          f.committeeId,
          `email-images/${randomUUID()}.png`,
          "image/png",
          1,
          1,
          1,
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await owner("email_image_register", [
          f.managerId,
          f.committeeId,
          "../secret.png",
          "image/png",
          1,
          1,
          1,
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
  });

  it("filters recipients by event registration and attendance, from members' own records", async () => {
    const [registered, attended, absent, walkIn] = [
      await member(),
      await member(),
      await member(),
      await member(),
    ];
    await admin`INSERT INTO public.registrations (event_id, member_id, attendee_name, attendee_email, status, attended, walk_in)
      VALUES (${f.eventId}, ${registered.id}, ${registered.name}, ${registered.email}, 'waitlisted', false, false),
        (${f.eventId}, ${attended.id}, ${attended.name}, ${attended.email}, 'confirmed', true, false),
        (${f.eventId}, ${absent.id}, ${absent.name}, ${absent.email}, 'confirmed', false, false),
        (${f.eventId}, ${walkIn.id}, ${walkIn.name}, ${walkIn.email}, 'confirmed', true, true),
        (${f.eventId}, NULL, 'Guest', ${`guest.${tag()}@example.test`}, 'confirmed', true, false)`;
    const ids = async (participation: string[]) =>
      (
        await admin`SELECT member_id FROM private.audience_member_ids(${admin.json(
          {
            events: [f.eventId],
            ...(participation.length ? { participation } : {}),
          }
        )})`
      )
        .map((r) => r.member_id)
        .sort();
    const sorted = (...list: { id: string }[]) => list.map((m) => m.id).sort();
    expect(await ids(["registered"])).toEqual(
      sorted(registered, attended, absent)
    );
    expect(await ids(["attended"])).toEqual(sorted(attended, walkIn));
    expect(await ids(["registered_not_attended"])).toEqual(sorted(absent));
    expect(await ids(["open_attendance"])).toEqual(sorted(walkIn));
    expect(await ids(["all"])).toEqual(
      sorted(registered, attended, absent, walkIn)
    );
    expect(await ids([])).toEqual(sorted(registered, attended, absent, walkIn));
    // Participation without events is not an audience.
    expect(
      (
        await admin`SELECT private.email_audience_valid(${admin.json({ participation: ["attended"] })}) AS ok`
      )[0].ok
    ).toBe(false);
  });

  it("checks the sender's audience permissions when previewing, saving and queuing", async () => {
    await grant(f.committeeId, [
      "email.view",
      "email.compose",
      "email.send",
      "email.templates",
      "email.templates_publish",
    ]);
    const audience = { events: [f.eventId], participation: ["attended"] };
    // Event filters need email.audience_events in the scope.
    expect(
      (
        await call("email_audience_preview", [
          f.managerId,
          audience,
          null,
          0,
          f.committeeId,
        ])
      ).code
    ).toBe("EVENT_FILTER_FORBIDDEN");
    // A Society campaign needs Society-wide recipients.
    expect(
      (await call("email_audience_preview", [f.managerId, {}, null, 0, null]))
        .code
    ).toBe("FORBIDDEN");
    await grant(f.committeeId, [
      "email.view",
      "email.compose",
      "email.send",
      "email.templates",
      "email.templates_publish",
      "email.audience_events",
    ]);
    expect(
      (
        await call("email_audience_preview", [
          f.managerId,
          audience,
          null,
          0,
          f.committeeId,
        ])
      ).code
    ).toBe("SUCCESS");
    // A committee campaign may use only its own committee's events.
    const [{ id: otherEvent }] =
      await admin`INSERT INTO public.events (title, description, event_date, committee_id, status)
      VALUES ('Other committee event', 'A complete test event description.', now() + interval '2 days', ${f.otherCommitteeId}, 'draft')
      RETURNING id`;
    expect(
      (
        await call("email_audience_preview", [
          f.managerId,
          { events: [otherEvent] },
          null,
          0,
          f.committeeId,
        ])
      ).code
    ).toBe("EVENT_FILTER_FORBIDDEN");
    const [{ allowed }] =
      await admin`SELECT private.email_audience_allowed(${board}, ${admin.json({})}, NULL) AS allowed`;
    expect(allowed).toBeNull();
  });

  it("lets a society-wide composer read a Society audience, but write to it only with Society-wide recipients", async () => {
    const society = (keys: string[]) =>
      call("set_group_permissions", [
        board,
        f.otherCommitteeId,
        null,
        keys.map((key) => ({ key, scope: "all" })),
        [],
        true,
        null,
      ]);
    expect((await society(["email.view", "email.compose"])).code).toBe(
      "SUCCESS"
    );
    const actor = f.otherManagerId;
    const content = {
      language: "en",
      subjectEn: "News",
      bodyEn: "Hello",
      audience: {},
    };
    expect(
      (await call("email_audience_preview", [actor, {}, null, 0, null])).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("email_save_campaign", [
          actor,
          null,
          null,
          { ...content, committeeId: null },
        ])
      ).code
    ).toBe("SOCIETY_AUDIENCE_FORBIDDEN");
    // Their committee drafts are unaffected.
    expect(
      (
        await call("email_save_campaign", [
          actor,
          null,
          null,
          { ...content, committeeId: f.committeeId },
        ])
      ).code
    ).toBe("SUCCESS");
    const previous = (
      await call("get_permission_group", [board, f.otherCommitteeId, null])
    ).permissions;
    expect(
      (
        await call("set_group_permissions", [
          board,
          f.otherCommitteeId,
          null,
          ["email.view", "email.compose", "email.audience_society"].map(
            (key) => ({ key, scope: "all" })
          ),
          previous,
          true,
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("email_save_campaign", [
          actor,
          null,
          null,
          { ...content, committeeId: null },
        ])
      ).code
    ).toBe("SUCCESS");
  });

  it("refuses to queue a campaign whose template needs fields it cannot supply, and records the context", async () => {
    const tpl = await call("email_template_create", [
      f.managerId,
      {
        name: `Fields ${tag()}`,
        purpose: "event",
        committeeId: f.committeeId,
        subjectEn: "{{eventName}}",
        design: design("{{eventName}} {{customText}}"),
      },
    ]);
    expect(
      (
        await call("email_template_publish", [
          f.managerId,
          tpl.id,
          1,
          ["customText", "eventName"],
        ])
      ).code
    ).toBe("SUCCESS");
    const attendee = await member();
    await admin`INSERT INTO private.committee_members (committee_id, member_id) VALUES (${f.committeeId}, ${attendee.id})
      ON CONFLICT DO NOTHING`;
    await admin`INSERT INTO public.registrations (event_id, member_id, attendee_name, attendee_email, status, attended)
      VALUES (${f.eventId}, ${attendee.id}, ${attendee.name}, ${attendee.email}, 'confirmed', true)`;
    const saved = await call("email_save_campaign", [
      f.managerId,
      null,
      null,
      {
        language: "en",
        subjectEn: "News",
        committeeId: f.committeeId,
        templateId: tpl.id,
        audience: {},
      },
    ]);
    expect(saved.code).toBe("SUCCESS");
    const [{ revision }] =
      await admin`SELECT revision FROM private.email_campaigns WHERE id = ${saved.id}`;
    const count = (
      await call("email_audience_preview", [
        f.managerId,
        {},
        null,
        0,
        f.committeeId,
      ])
    ).count;
    const queued = await call("email_queue_campaign", [
      f.managerId,
      saved.id,
      revision,
      count,
    ]);
    expect(queued).toMatchObject({
      code: "FIELDS_UNAVAILABLE",
      fields: ["customText", "eventName"],
    });
    // With custom text and exactly one event, it can be sent; the event is fixed in the context.
    const resaved = await call("email_save_campaign", [
      f.managerId,
      saved.id,
      revision,
      {
        language: "en",
        subjectEn: "News",
        customTextEn: "See you",
        committeeId: f.committeeId,
        templateId: tpl.id,
        audience: { events: [f.eventId], participation: ["attended"] },
      },
    ]);
    expect(resaved.code).toBe("SUCCESS");
    const audienceCount = (
      await call("email_audience_preview", [
        f.managerId,
        { events: [f.eventId], participation: ["attended"] },
        null,
        0,
        f.committeeId,
      ])
    ).count;
    const ok = await call("email_queue_campaign", [
      f.managerId,
      saved.id,
      resaved.revision,
      audienceCount,
    ]);
    expect(ok.code).toBe("SUCCESS");
    const [campaign] =
      await admin`SELECT template_version_id, context FROM private.email_campaigns WHERE id = ${saved.id}`;
    expect(campaign.template_version_id).not.toBeNull();
    expect(campaign.context).toMatchObject({
      eventId: f.eventId,
      eventName: "UC-02 test event",
    });
    const claimed = await call("email_claim_deliveries", [10, 60, saved.id]);
    expect(claimed.deliveries[0]).toMatchObject({
      templateVersionId: campaign.template_version_id,
      customTextEn: "See you",
      context: { eventName: "UC-02 test event" },
    });
  });

  it("issues certificates with an email template in one transaction, and retries failed emails without reissuing", async () => {
    const certTemplate = await call("cert_template_create", [
      board,
      `Cert ${tag()}`,
      "attendance",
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
    expect(certTemplate.code).toBe("SUCCESS");
    expect(
      (await call("cert_template_publish", [board, certTemplate.id, 1])).code
    ).toBe("SUCCESS");
    const recipient = await member();
    const spec = {
      kind: "individual",
      templateId: certTemplate.id,
      committeeId: null,
      delivery: "profile",
      title: "Certificate of Appreciation",
      emailTemplateId: "0e000000-0000-4000-8000-000000000001",
      recipients: [{ memberId: recipient.id, role: "volunteer" }],
    };
    // A template with profile-only delivery is refused, and nothing is issued.
    const [{ before }] =
      await admin`SELECT count(*)::int AS before FROM private.certificate_batches`;
    expect((await call("cert_issue_with_email", [board, spec])).code).toBe(
      "VALIDATION_ERROR"
    );
    const [{ after }] =
      await admin`SELECT count(*)::int AS after FROM private.certificate_batches`;
    expect(after).toBe(before);
    // A template needing a field these certificates cannot supply is refused, and nothing is issued.
    const projectOnly = await call("email_template_create", [
      board,
      {
        name: `Project ${tag()}`,
        purpose: "certificate",
        committeeId: null,
        subjectEn: "Your certificate",
        design: design("{{projectName}} {{recipientName}}"),
      },
    ]);
    expect(
      (
        await call("email_template_publish", [
          board,
          projectOnly.id,
          1,
          ["projectName", "recipientName"],
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      await call("cert_issue_with_email", [
        board,
        { ...spec, delivery: "profile_email", emailTemplateId: projectOnly.id },
      ])
    ).toMatchObject({ code: "FIELDS_UNAVAILABLE", fields: ["projectName"] });
    const [{ still }] =
      await admin`SELECT count(*)::int AS still FROM private.certificate_batches`;
    expect(still).toBe(before);

    const issued = await call("cert_issue_with_email", [
      board,
      { ...spec, delivery: "profile_email" },
    ]);
    expect(issued.code).toBe("SUCCESS");
    expect(issued.emailTemplateVersionId).toBe(
      "0e000000-0000-4000-8000-000000000002"
    );
    const certificate = issued.certificateIds[0];
    const claimedPdf = await call("cert_process_claim", [
      50,
      null,
      `{${certificate}}`,
    ]);
    for (const c of claimedPdf.certificates)
      await call("cert_process_complete", [c.id, true, null]);

    const emails = await call("cert_email_claim", [10]);
    const mine = emails.deliveries.find((d: R) => d.id === certificate);
    expect(mine).toMatchObject({
      templateVersionId: "0e000000-0000-4000-8000-000000000002",
      batchKind: "individual",
      fields: { certificateTitle: "Certificate of Appreciation" },
    });
    // The email fails for good; the certificate stays issued, and the email can be retried.
    expect(
      (
        await call("cert_email_complete", [
          certificate,
          "permanent",
          "Rejected",
        ])
      ).code
    ).toBe("SUCCESS");
    const [failed] =
      await admin`SELECT status, email_status, email_round FROM private.issued_certificates WHERE id = ${certificate}`;
    expect(failed).toMatchObject({ status: "issued", email_status: "failed" });
    expect(
      (await call("cert_email_retry", [f.otherManagerId, [certificate]])).code
    ).toBe("NOTHING_TO_RETRY");
    expect(
      await call("cert_email_retry", [board, [certificate]])
    ).toMatchObject({ code: "SUCCESS", retried: 1 });
    const [again] =
      await admin`SELECT status, email_status, email_round FROM private.issued_certificates WHERE id = ${certificate}`;
    expect(again).toMatchObject({
      status: "issued",
      email_status: "queued",
      email_round: failed.email_round + 1,
    });
    // Retrying again does nothing while it is queued.
    expect((await call("cert_email_retry", [board, [certificate]])).code).toBe(
      "NOTHING_TO_RETRY"
    );
  });
});
