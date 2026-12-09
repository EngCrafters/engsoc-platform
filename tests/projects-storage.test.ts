import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundedBytes,
  uploadProjectImage,
  readProjectImage,
  removeProjectImage,
} from "@/lib/projects/storage";

const MEDIA = "33333333-3333-4333-8333-333333333333";
beforeEach(() => {
  for (const [name, value] of Object.entries({
    SUPABASE_S3_ENDPOINT: "http://127.0.0.1:9999/storage/v1/s3",
    SUPABASE_S3_REGION: "local-test",
    SUPABASE_S3_ACCESS_KEY_ID: "synthetic-access-key",
    SUPABASE_S3_SECRET_ACCESS_KEY: "synthetic-secret",
    SUPABASE_S3_MEMBERSHIP_BUCKET: "private-ids ",
    SUPABASE_S3_EVENT_BUCKET: "private-events ",
    SUPABASE_S3_PROJECT_BUCKET: "private-projects",
    VERCEL: "",
  }))
    vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "white" } })
    .jpeg()
    .withMetadata({ orientation: 1 })
    .toBuffer();

describe("project image private storage", () => {
  it("fails before network access for shared/missing buckets and foreign/path traversal keys", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const key = `project-images/${MEDIA}.png`;
    for (const bucket of ["", "private-ids", "private-events"]) {
      vi.stubEnv("SUPABASE_S3_PROJECT_BUCKET", bucket);
      await expect(readProjectImage(key)).rejects.toThrow(
        "Image storage for project is not configured"
      );
    }
    vi.stubEnv("SUPABASE_S3_PROJECT_BUCKET", "private-projects");
    for (const key of [
      `event-covers/${MEDIA}.png`,
      `membership-id-cards/${MEDIA}.png`,
      `project-images/../${MEDIA}.png`,
      `project-images/${MEDIA}.svg`,
      `project-images/${MEDIA}.png?signature=forged`,
    ])
      await expect(readProjectImage(key)).rejects.toThrow("Invalid image key");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stores the pipeline's WebP and its copies under one random key in the separate bucket, signed", async () => {
    const original = await image(2400, 1600);
    const calls: { url: URL; init: RequestInit }[] = [];
    const stored = new Map<string, Uint8Array>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL, init: RequestInit) => {
        expect(url.origin).toBe("http://127.0.0.1:9999");
        expect(url.pathname).toMatch(
          /^\/storage\/v1\/s3\/private-projects\/project-images\/[0-9a-f-]{36}(\.card|\.thumb)?\.webp$/
        );
        expect((init.headers as Record<string, string>).authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=synthetic-access-key\//
        );
        expect(init.redirect).toBe("error");
        calls.push({ url, init });
        if (init.method === "PUT")
          stored.set(url.pathname, init.body as Uint8Array);
        const body = stored.get(url.pathname);
        return init.method !== "GET"
          ? new Response(null)
          : body
            ? new Response(new Uint8Array(body))
            : new Response(null, { status: 404 });
      })
    );
    const { key, report } = await uploadProjectImage(original);
    expect(key).toMatch(/^project-images\/[0-9a-f-]{36}\.webp$/);
    expect(report).toEqual({
      source: { width: 2400, height: 1600, bytes: original.length },
      stored: { width: 1920, height: 1280, bytes: expect.any(Number) },
    });
    expect(calls.filter((c) => c.init.method === "PUT")).toHaveLength(3);
    for (const bytes of stored.values())
      expect((await sharp(bytes).metadata()).exif).toBeUndefined();
    const main = await readProjectImage(key);
    expect(main?.type).toBe("image/webp");
    expect((await sharp(main!.bytes).metadata()).width).toBe(1920);
    const thumb = await readProjectImage(key, "thumb");
    expect((await sharp(thumb!.bytes).metadata()).width).toBe(300);
    calls.length = 0;
    await removeProjectImage(key);
    expect(calls.map((c) => c.init.method)).toEqual([
      "DELETE",
      "DELETE",
      "DELETE",
    ]);
  });

  it("serves an older image as it is for every size, and keeps nothing when a copy cannot be stored", async () => {
    const legacy = `project-images/${MEDIA}.jpg`;
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL, init: RequestInit) => {
        requested.push(`${init.method} ${url.pathname.split("/").pop()}`);
        if (init.method === "PUT" && url.pathname.includes(".thumb."))
          return new Response(null, { status: 500 });
        return init.method === "GET"
          ? new Response(new Uint8Array([0xff, 0xd8, 0xff]))
          : new Response(null);
      })
    );
    expect((await readProjectImage(legacy, "card"))?.type).toBe("image/jpeg");
    expect(requested).toEqual([`GET ${MEDIA}.jpg`]);
    requested.length = 0;
    await expect(uploadProjectImage(await image(800, 600))).rejects.toThrow(
      "IMAGE_UPLOAD_FAILED"
    );
    const puts = requested
      .filter((r) => r.startsWith("PUT ") && !r.includes(".thumb."))
      .map((r) => r.slice(4));
    const deletes = requested
      .filter((r) => r.startsWith("DELETE "))
      .map((r) => r.slice(7));
    expect(deletes.sort()).toEqual(puts.sort());
  });

  it("rejects corrupt uploads before storage and bounds streamed bytes even without a trustworthy length", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      uploadProjectImage(Buffer.from("<svg onload='alert(1)'/>"))
    ).rejects.toThrow("INVALID_IMAGE");
    expect(fetch).not.toHaveBeenCalled();
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8));
      },
      cancel() {
        canceled = true;
      },
    });
    expect(
      await boundedBytes(
        new Response(stream, { headers: { "content-length": "1" } }),
        12
      )
    ).toBeNull();
    expect(canceled).toBe(true);
    expect(
      await boundedBytes(
        new Response(new Uint8Array(4), {
          headers: { "content-length": "100" },
        }),
        12
      )
    ).toBeNull();
  });
});
