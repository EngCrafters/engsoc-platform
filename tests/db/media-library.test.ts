import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0053 (ADR 0043) under the real restricted roles: the shared media library (reservations
// against the Society's own limits, permissions by owner, usage that blocks deletion, the deletion
// queue), recipient selection in the Email Centre, and certificate email delivery and permission.
describe("media library, recipient selection and certificate email (0053, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(async () => {
    await close(admin, runtime);
  });

  const tag = () => randomBytes(4).toString("hex");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function user() {
    const id = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`m.${tag()}@example.org`},now())`;
    return id;
  }
  async function member() {
    const id = await user();
    await admin`INSERT INTO public.members ${admin({
      id,
      full_name: `Member ${tag()}`,
      email: `member.${tag()}@example.org`,
      major: "civil",
      category: "industry_professional",
    })}`;
    return id;
  }
  async function committee() {
    const id = randomUUID();
    const slug = `ml-${tag()}`;
    await admin`INSERT INTO public.committees(id,name,slug) VALUES(${id},${`ML ${slug}`},${slug})`;
    return id;
  }
  async function grant(
    committeeId: string,
    permissions: { key: string; scope: "all" | "own" }[]
  ) {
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
  }
  async function leader(committeeId: string) {
    const id = await member();
    expect(
      (
        await call("assign_leadership", [
          board,
          id,
          committeeId,
          null,
          "chief",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    return id;
  }
  const sha = () => createHash("sha256").update(randomBytes(16)).digest("hex");
  const spec = (extra: R = {}) => ({
    name: `Logo ${tag()}`,
    category: "logo",
    committeeId: null,
    storage: "blob",
    mime: "image/png",
    sourceFormat: "png",
    bytes: 50_000,
    uploadBytes: 40_000,
    width: 800,
    height: 400,
    sha256: sha(),
    ...extra,
  });
  const files = (id: string) => ({
    url: `https://abc123.public.blob.vercel-storage.com/media/${id}/original-x1.png`,
    pathname: `media/${id}/original-x1.png`,
    webUrl: `https://abc123.public.blob.vercel-storage.com/media/${id}/original-x1.png`,
    webPathname: `media/${id}/original-x1.png`,
    thumbUrl: `https://abc123.public.blob.vercel-storage.com/media/${id}/thumb-x2.webp`,
    thumbPathname: `media/${id}/thumb-x2.webp`,
  });
  async function upload(actor: string, extra: R = {}) {
    const begun = await call("media_begin_upload", [actor, spec(extra)]);
    expect(begun.code).toBe("SUCCESS");
    const done = await call("media_finish_upload", [
      actor,
      begun.id,
      files(begun.id),
    ]);
    expect(done.code).toBe("SUCCESS");
    return begun.id as string;
  }

  let board = "";
  beforeAll(async () => {
    board = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    await admin`UPDATE private.media_settings SET storage_limit_bytes = 104857600, uploads_enabled = true,
      allowed_formats = ARRAY['png','jpeg','webp','svg'], max_upload_bytes = 3670016`;
  });

  it("adds the media and certificate email permissions, backfilled to the levels by their design and issuing permissions", async () => {
    const rows =
      await admin`SELECT key, area, scopable FROM private.permission_catalog
      WHERE key LIKE 'media.%' OR key = 'certificates.email_send' ORDER BY sort_order`;
    expect(rows.map((r) => `${r.key}:${r.scopable}`)).toEqual([
      "certificates.email_send:true",
      "media.view:true",
      "media.upload:true",
      "media.edit:true",
      "media.delete:true",
      "media.settings:false",
    ]);
    const levels =
      await admin`SELECT access_level, permission, scope FROM private.access_level_permissions
      WHERE permission LIKE 'media.%' OR permission = 'certificates.email_send' ORDER BY 1, 2`;
    const of = (level: string) =>
      levels
        .filter((l) => l.access_level === level)
        .map((l) => `${l.permission}:${l.scope}`);
    expect(of("COMMITTEE_MANAGER")).toEqual(["certificates.email_send:own"]);
    expect(of("BOARD_ADMIN")).toEqual(
      expect.arrayContaining([
        "media.settings:all",
        "media.upload:all",
        "media.delete:all",
      ])
    );
    expect(
      (
        await admin`SELECT core_schema_version FROM private.core_schema_version()`
      )[0].core_schema_version
    ).toBeGreaterThanOrEqual(53);
  });

  it("reserves room for an upload against the Society's limits, recognizes a duplicate, and records the stored files", async () => {
    const before = (await call("media_overview", [board])).usage
      .usedBytes as number;
    const id = await upload(board);
    const overview = await call("media_overview", [board]);
    expect(overview.usage.usedBytes).toBe(before + 50_000);
    expect(overview.abilities.settings).toBe(true);
    const got = await call("media_get", [board, id]);
    expect(got.asset).toMatchObject({
      id,
      storage: "blob",
      width: 800,
      height: 400,
      committeeId: null,
    });
    expect(got.usage).toEqual([]);
    const hash = (
      await admin`SELECT source_sha256 FROM private.media_assets WHERE id = ${id}`
    )[0].source_sha256;
    // The same file again: the library's copy is offered, nothing is reserved.
    expect(
      await call("media_begin_upload", [board, spec({ sha256: hash })])
    ).toMatchObject({
      code: "DUPLICATE",
      asset: { id },
    });
    // Limits: format, size, switch and storage.
    await admin`UPDATE private.media_settings SET allowed_formats = ARRAY['png','jpeg']`;
    expect(
      (await call("media_begin_upload", [board, spec({ sourceFormat: "svg" })]))
        .code
    ).toBe("FORMAT_NOT_ALLOWED");
    await admin`UPDATE private.media_settings SET allowed_formats = ARRAY['png','jpeg','webp','svg'], max_upload_bytes = 102400`;
    expect(
      (
        await call("media_begin_upload", [
          board,
          spec({ uploadBytes: 200_000 }),
        ])
      ).code
    ).toBe("FILE_TOO_LARGE");
    await admin`UPDATE private.media_settings SET max_upload_bytes = 3670016, uploads_enabled = false`;
    expect((await call("media_begin_upload", [board, spec()])).code).toBe(
      "UPLOADS_DISABLED"
    );
    await admin`UPDATE private.media_settings SET uploads_enabled = true, storage_limit_bytes = 10485760`;
    const used = (await call("media_overview", [board])).usage
      .usedBytes as number;
    expect(
      await call("media_begin_upload", [
        board,
        spec({ bytes: 10485760 - used + 1 }),
      ])
    ).toMatchObject({ code: "STORAGE_FULL", limitBytes: 10485760 });
    await admin`UPDATE private.media_settings SET storage_limit_bytes = 104857600`;
    // An abandoned upload releases its reservation and queues what it stored.
    const begun = await call("media_begin_upload", [board, spec()]);
    expect((await call("media_overview", [board])).usage.uploading).toBe(1);
    const stored = files(begun.id).url;
    expect(
      (
        await call("media_abort_upload", [
          board,
          begun.id,
          [stored, "https://evil.example/x.png"],
        ])
      ).code
    ).toBe("SUCCESS");
    const queued =
      await admin`SELECT targets FROM private.media_deletions WHERE ${stored} = ANY (targets)`;
    expect(queued).toEqual([{ targets: [stored] }]);
    // Only the uploader finishes an upload, with library URLs only.
    const other = await call("media_begin_upload", [board, spec()]);
    expect(
      (
        await call("media_finish_upload", [
          board,
          other.id,
          { ...files(other.id), url: "https://evil.example/a.png" },
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await call("media_finish_upload", [
          await user(),
          other.id,
          files(other.id),
        ])
      ).code
    ).toBe("NOT_FOUND");
    await call("media_abort_upload", [board, other.id, []]);
  });

  it("lets committees upload, edit and delete their own images only, and keeps settings to their holders", async () => {
    const c = await committee();
    const chief = await leader(c);
    await grant(c, [
      { key: "media.view", scope: "own" },
      { key: "media.upload", scope: "own" },
      { key: "media.edit", scope: "own" },
      { key: "media.delete", scope: "own" },
    ]);
    // Not for the Society, nor another committee.
    expect((await call("media_begin_upload", [chief, spec()])).code).toBe(
      "FORBIDDEN"
    );
    expect(
      (
        await call("media_begin_upload", [
          chief,
          spec({ committeeId: await committee() }),
        ])
      ).code
    ).toBe("FORBIDDEN");
    const own = await upload(chief, { committeeId: c });
    const society = await upload(board);
    // Every reader sees the shared library; abilities follow the owner.
    const list = await call("media_list", [
      chief,
      { search: "", sort: "recent", limit: 60 },
    ]);
    const byId = new Map(list.assets.map((a: R) => [a.id, a]));
    expect((byId.get(own) as R).abilities).toEqual({
      edit: true,
      delete: true,
    });
    expect((byId.get(society) as R).abilities).toEqual({
      edit: false,
      delete: false,
    });
    expect(
      (
        await call("media_update", [
          chief,
          own,
          {
            name: "Committee logo",
            category: "logo",
            altEn: "Logo",
            altAr: "شعار",
          },
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("media_update", [
          chief,
          society,
          { name: "Nope", category: "logo" },
        ])
      ).code
    ).toBe("FORBIDDEN");
    expect((await call("media_delete", [chief, society])).code).toBe(
      "FORBIDDEN"
    );
    expect(
      (await call("media_list", [chief, { owner: c, limit: 60 }])).assets.map(
        (a: R) => a.name
      )
    ).toEqual(["Committee logo"]);
    // Storage settings need media.settings.
    const settings = {
      storageLimitBytes: 209715200,
      maxUploadBytes: 2097152,
      warningPercent: 75,
      allowedFormats: ["png", "jpeg"],
      uploadsEnabled: true,
    };
    expect((await call("media_settings_save", [chief, settings])).code).toBe(
      "FORBIDDEN"
    );
    expect(
      (
        await call("media_settings_save", [
          board,
          { ...settings, maxUploadBytes: 9_000_000 },
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    expect((await call("media_settings_save", [board, settings])).code).toBe(
      "SUCCESS"
    );
    expect((await call("media_overview", [board])).settings).toMatchObject({
      storageLimitBytes: 209715200,
      warningPercent: 75,
      allowedFormats: ["jpeg", "png"],
    });
    await call("media_settings_save", [
      board,
      {
        ...settings,
        storageLimitBytes: 104857600,
        maxUploadBytes: 3670016,
        allowedFormats: ["png", "jpeg", "webp", "svg"],
      },
    ]);
    // Someone without a media permission sees nothing.
    expect((await call("media_list", [await user(), {}])).code).toBe(
      "FORBIDDEN"
    );
  });

  it("refuses to delete an image a template, an issued certificate or a waiting email uses, and queues the files of an unused one", async () => {
    const id = await upload(board);
    const url = files(id).webUrl;
    const [{ id: template }] =
      await admin`INSERT INTO private.email_templates (name, purpose, design)
      VALUES (${`Uses ${tag()}`}, 'general', ${admin.json({
        version: 1,
        theme: {},
        sections: [
          {
            id: "s1",
            role: "body",
            blocks: [
              { id: "b1", type: "image", src: { kind: "media", id, url } },
            ],
          },
        ],
      })}) RETURNING id`;
    const refused = await call("media_delete", [board, id]);
    expect(refused).toMatchObject({ code: "IN_USE", count: 1 });
    expect(refused.usage[0]).toMatchObject({
      kind: "email_template",
      id: template,
      status: "draft",
    });
    expect(
      (
        await call("media_list", [board, { search: "", limit: 60 }])
      ).assets.find((a: R) => a.id === id).usageCount
    ).toBe(1);
    // An archived template no longer counts.
    await admin`UPDATE private.email_templates SET archived_at = now() WHERE id = ${template}`;
    const deleted = await call("media_delete", [board, id]);
    expect(deleted).toMatchObject({ code: "SUCCESS", freedBytes: 50_000 });
    expect(
      await admin`SELECT 1 FROM private.media_assets WHERE id = ${id}`
    ).toHaveLength(0);
    const due = await call("media_deletions_due", [50]);
    const mine = due.deletions.find((d: R) => d.targets.includes(url));
    expect(mine.targets.sort()).toEqual(
      [files(id).url, files(id).thumbUrl].sort()
    );
    expect(
      (await call("media_deletion_done", [mine.id, true, null])).code
    ).toBe("SUCCESS");
    expect(
      await admin`SELECT 1 FROM private.media_deletions WHERE id = ${mine.id}`
    ).toHaveLength(0);
    // A certificate template using it as a media element blocks deletion too.
    const second = await upload(board);
    const created = await call("cert_template_create", [
      board,
      `Media ${tag()}`,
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
          imageAsset: { id: second, url: files(second).url },
        },
        elements: [],
      },
    ]);
    expect(created.code).toBe("SUCCESS");
    expect(await call("media_delete", [board, second])).toMatchObject({
      code: "IN_USE",
      usage: [
        expect.objectContaining({
          kind: "certificate_template",
          id: created.id,
        }),
      ],
    });
  });

  it("selects recipients one by one, lists everyone matching with whether they are selected, and shows the final list", async () => {
    const c = await committee();
    const [a, b, d] = [await member(), await member(), await member()];
    for (const m of [a, b, d])
      await admin`INSERT INTO private.committee_members(committee_id, member_id) VALUES(${c}, ${m})`;
    const preview = (audience: R, show = "all") =>
      call("email_audience_preview", [board, audience, null, 0, null, show]);
    const all = await preview({ committees: [c], exclude: [b] });
    expect(all).toMatchObject({ code: "SUCCESS", count: 2, listed: 3 });
    expect(all.recipients.find((r: R) => r.id === b).selected).toBe(false);
    const chosen = await preview({
      committees: [c],
      selection: ["chosen"],
      include: [a],
    });
    expect(chosen).toMatchObject({ count: 1, listed: 3 });
    expect(
      (
        await preview(
          { committees: [c], selection: ["chosen"], include: [a] },
          "selected"
        )
      ).recipients.map((r: R) => r.id)
    ).toEqual([a]);
    expect(
      (
        await preview(
          { committees: [c], selection: ["chosen"], include: [a] },
          "unselected"
        )
      ).recipients
    ).toHaveLength(2);
    // Nobody chosen: nobody receives it.
    expect(
      (await preview({ committees: [c], selection: ["chosen"] })).count
    ).toBe(0);
    expect((await preview({ committees: [c], selection: ["some"] })).code).toBe(
      "VALIDATION_ERROR"
    );
    // The five-argument call keeps working.
    const old = await runtime.unsafe(
      "SELECT private.email_audience_preview($1, $2, $3, $4, $5) AS result",
      [board, { committees: [c] }, null, 0, null] as never[]
    );
    expect(old[0].result).toMatchObject({ code: "SUCCESS", count: 3 });
  });

  it("issues by email only with certificates.email_send, and records delivery and bounces from the provider", async () => {
    const c = await committee();
    const chief = await leader(c);
    await grant(c, [
      { key: "certificates.view", scope: "own" },
      { key: "certificates.issue", scope: "own" },
    ]);
    const created = await call("cert_template_create", [
      board,
      `Email ${tag()}`,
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
    expect(
      (await call("cert_template_publish", [board, created.id, 1])).code
    ).toBe("SUCCESS");
    const issue = (
      actor: string,
      delivery: string,
      email = `ext.${tag()}@example.org`
    ) =>
      call("cert_issue_with_email", [
        actor,
        {
          kind: "bulk",
          templateId: created.id,
          committeeId: c,
          delivery,
          title: "Certificate of Recognition",
          recipients: [{ name: "External Person", email }],
        },
      ]);
    expect(await issue(chief, "profile_email")).toMatchObject({
      code: "FORBIDDEN",
      field: "delivery",
    });
    expect((await issue(chief, "profile")).code).toBe("SUCCESS");
    await grant(c, [
      { key: "certificates.view", scope: "own" },
      { key: "certificates.issue", scope: "own" },
      { key: "certificates.email_send", scope: "own" },
    ]);
    const issued = await issue(chief, "profile_email");
    expect(issued.code).toBe("SUCCESS");
    const [certificate] = issued.certificateIds as string[];
    // Sent and accepted (as the worker records it), then the provider reports delivery.
    const providerId = `msg-${tag()}`;
    const [row] =
      await admin`UPDATE private.issued_certificates SET status = 'issued', issued_at = now(),
      email_status = 'sent', email_sent_at = now() WHERE id = ${certificate} RETURNING recipient_email`;
    await admin`INSERT INTO private.email_provider_sends (status, source, source_id, email, provider_message_id, accepted_at)
      VALUES ('accepted', 'certificate', ${certificate}, ${row.recipient_email}, ${providerId}, now())`;
    expect(
      (
        await call("email_record_provider_event", [
          providerId,
          "delivered",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    const delivered = (
      await admin`SELECT email_status, email_delivered_at FROM private.issued_certificates WHERE id = ${certificate}`
    )[0];
    expect(delivered.email_status).toBe("sent");
    expect(delivered.email_delivered_at).toBeInstanceOf(Date);
    const got = await call("cert_get", [board, certificate]);
    expect(got.certificate.emailDeliveredAt).toBeTruthy();
    // A bounce marks it failed (to retry without reissuing) and suppresses the address.
    await admin`UPDATE private.issued_certificates SET email_delivered_at = NULL WHERE id = ${certificate}`;
    await admin`UPDATE private.email_provider_sends SET delivered_at = NULL WHERE provider_message_id = ${providerId}`;
    expect(
      (
        await call("email_record_provider_event", [
          providerId,
          "bounced",
          "Mailbox full",
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT email_status, email_error FROM private.issued_certificates WHERE id = ${certificate}`
      )[0]
    ).toEqual({ email_status: "failed", email_error: "Mailbox full" });
    expect(
      await admin`SELECT 1 FROM private.email_suppressions WHERE email = ${row.recipient_email}`
    ).toHaveLength(1);
  });

  it("keeps the media tables, internal routines and direct issuing away from the application role", async () => {
    await expect(runtime`SELECT * FROM private.media_assets`).rejects.toThrow();
    await expect(
      runtime`SELECT * FROM private.media_settings`
    ).rejects.toThrow();
    await expect(
      runtime.unsafe("SELECT private.media_usage($1)", [randomUUID()])
    ).rejects.toThrow();
    await expect(
      runtime.unsafe("SELECT private.cert_issue($1, $2)", [
        board,
        {},
      ] as never[])
    ).rejects.toThrow();
  });
});
