import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0054 (ADR 0045) under the real restricted roles: the media library on a private
// Vercel Blob store. Private storage URLs are accepted and kept inside the database; everything
// handed out is a Core delivery path; media_file gives Core one stored file, checking the
// signed-in person when there is one.
describe("media library on a private Blob store (0054, real restricted roles)", () => {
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
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`p.${tag()}@example.org`},now())`;
    return id;
  }
  const STORE = "https://abc123.private.blob.vercel-storage.com";
  const files = (id: string) => ({
    url: `${STORE}/media/${id}/original-x1.png`,
    pathname: `media/${id}/original-x1.png`,
    webUrl: `${STORE}/media/${id}/web-x2.png`,
    webPathname: `media/${id}/web-x2.png`,
    thumbUrl: `${STORE}/media/${id}/thumb-x3.webp`,
    thumbPathname: `media/${id}/thumb-x3.webp`,
  });
  const spec = () => ({
    name: `Signature ${tag()}`,
    category: "signature",
    committeeId: null,
    storage: "blob",
    mime: "image/png",
    sourceFormat: "png",
    bytes: 60_000,
    uploadBytes: 40_000,
    width: 2400,
    height: 800,
    sha256: createHash("sha256").update(randomBytes(16)).digest("hex"),
  });

  let board = "";
  let outsider = "";
  beforeAll(async () => {
    board = await user();
    outsider = await user();
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${board},'BOARD_ADMIN',${board})`;
    await admin`UPDATE private.media_settings SET storage_limit_bytes = 104857600, uploads_enabled = true,
      allowed_formats = ARRAY['png','jpeg','webp','svg'], max_upload_bytes = 3670016`;
  });

  async function upload() {
    const begun = await call("media_begin_upload", [board, spec()]);
    expect(begun.code).toBe("SUCCESS");
    const id = begun.id as string;
    // While the files are stored, there is nothing to serve.
    expect((await call("media_file", [null, id, "web"])).code).toBe(
      "NOT_FOUND"
    );
    const done = await call("media_finish_upload", [board, id, files(id)]);
    expect(done.code).toBe("SUCCESS");
    return { id, asset: done.asset as R };
  }

  it("stores private Blob URLs and hands out only Core's delivery paths", async () => {
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(54);
    const { id, asset } = await upload();
    const delivery = {
      url: `/admin/media/${id}/original`,
      webUrl: `/v1/media/${id}/web`,
      thumbUrl: `/admin/media/${id}/thumb`,
    };
    expect(asset).toMatchObject(delivery);
    expect((await call("media_get", [board, id])).asset).toMatchObject(
      delivery
    );
    expect(
      (await call("media_resolve", [board, [id]])).assets[id]
    ).toMatchObject({ ...delivery, storage: "blob" });
    const listed = await call("media_list", [board, { search: asset.name }]);
    expect(listed.assets[0]).toMatchObject(delivery);
    const overview = await call("media_overview", [board]);
    // No storage address leaves the database.
    for (const result of [asset, listed, overview])
      expect(JSON.stringify(result)).not.toContain("blob.vercel-storage.com");
    // The storage URLs are kept for reading and deleting.
    const [row] =
      await admin`SELECT url, web_url, thumb_url FROM private.media_assets WHERE id = ${id}`;
    expect(row).toEqual({
      url: files(id).url,
      web_url: files(id).webUrl,
      thumb_url: files(id).thumbUrl,
    });
  });

  it("refuses storage URLs from anywhere but a Blob store or the test storage", async () => {
    const begun = await call("media_begin_upload", [board, spec()]);
    for (const url of [
      "https://evil.example/media/a.png",
      "https://abc123.private.blob.vercel-storage.com.evil.example/media/a.png",
      "/v1/media/abc/web",
    ])
      expect(
        (
          await call("media_finish_upload", [
            board,
            begun.id,
            { ...files(begun.id), url },
          ])
        ).code
      ).toBe("VALIDATION_ERROR");
    expect(
      (
        await call("media_abort_upload", [
          board,
          begun.id,
          [files(begun.id).url],
        ])
      ).code
    ).toBe("SUCCESS");
  });

  it("gives Core one stored file: the web copy to anyone through Core, every file to people who see the library", async () => {
    const { id } = await upload();
    // Core's own reads (the public web copy, a renderer's original): no actor.
    expect(await call("media_file", [null, id, "web"])).toEqual({
      code: "SUCCESS",
      storage: "blob",
      url: files(id).webUrl,
      type: "image/png",
    });
    expect(await call("media_file", [null, id, "original"])).toMatchObject({
      url: files(id).url,
      type: "image/png",
    });
    expect(await call("media_file", [null, id, "thumb"])).toMatchObject({
      url: files(id).thumbUrl,
      type: "image/webp",
    });
    // The dashboard: someone who sees the library gets every file; anyone else nothing.
    expect((await call("media_file", [board, id, "original"])).code).toBe(
      "SUCCESS"
    );
    expect(await call("media_file", [outsider, id, "original"])).toEqual({
      code: "FORBIDDEN",
    });
    expect(await call("media_file", [outsider, id, "thumb"])).toEqual({
      code: "FORBIDDEN",
    });
    expect((await call("media_file", [null, id, "everything"])).code).toBe(
      "VALIDATION_ERROR"
    );
    expect((await call("media_file", [null, randomUUID(), "web"])).code).toBe(
      "NOT_FOUND"
    );
  });

  it("leaves email images from before the library to their own route", async () => {
    const id = randomUUID();
    await admin`INSERT INTO private.media_assets ${admin({
      id,
      status: "ready",
      storage: "supabase",
      name: `Old email image ${tag()}`,
      mime: "image/png",
      source_format: "png",
      width: 600,
      height: 200,
      bytes: 9000,
      url: `/v1/email/images/${id}`,
      pathname: `email-images/${id}.png`,
      web_url: `/v1/email/images/${id}`,
      web_pathname: `email-images/${id}.png`,
      thumb_url: `/v1/email/images/${id}`,
      thumb_pathname: `email-images/${id}.png`,
    })}`;
    expect((await call("media_get", [board, id])).asset).toMatchObject({
      url: `/v1/email/images/${id}`,
      webUrl: `/v1/email/images/${id}`,
      thumbUrl: `/v1/email/images/${id}`,
    });
    expect((await call("media_file", [null, id, "web"])).code).toBe(
      "NOT_FOUND"
    );
  });

  it("stops serving a deleted asset and queues its private files for deletion", async () => {
    const { id } = await upload();
    expect((await call("media_delete", [board, id])).code).toBe("SUCCESS");
    expect((await call("media_file", [null, id, "web"])).code).toBe(
      "NOT_FOUND"
    );
    const due = await call("media_deletions_due", [50]);
    const mine = due.deletions.find((d: R) =>
      d.targets.includes(files(id).url)
    );
    expect(mine.storage).toBe("blob");
    expect([...mine.targets].sort()).toEqual(
      [files(id).url, files(id).webUrl, files(id).thumbUrl].sort()
    );
  });

  it("grants the file lookup to Core's runtime only, and keeps the helper internal", async () => {
    const [grants] = await admin`SELECT
      has_function_privilege('app_runtime', 'private.media_file(uuid,uuid,text)', 'EXECUTE') AS runtime,
      has_function_privilege('anon', 'private.media_file(uuid,uuid,text)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'private.media_file(uuid,uuid,text)', 'EXECUTE') AS authed,
      has_function_privilege('app_runtime', 'private.media_delivery_url(private.media_assets,text)', 'EXECUTE') AS helper`;
    expect(grants).toEqual({
      runtime: true,
      anon: false,
      authed: false,
      helper: false,
    });
    await expect(
      runtime`SELECT private.media_url_valid('blob', 'x')`
    ).rejects.toThrow(/permission denied/);
  });
});
