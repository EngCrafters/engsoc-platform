import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

vi.mock("server-only", () => ({}));

import {
  HARD_MAX_UPLOAD_BYTES,
  MediaImageError,
  detectFormat,
  processImage,
  svgProblem,
} from "../lib/media/process";
import {
  BlobStorage,
  MediaStorageError,
  TestStorage,
  mediaConfiguration,
  readTestFile,
  storageErrorDetails,
} from "../lib/media/storage";
import {
  imageUrl,
  parseDesign,
  renderDesign,
  type Design,
} from "../lib/email/design";
import { parseDesign as parseCertificate } from "../lib/certificates/design";

// ADR 0043: the media library's processing and storage adapters, and how the email and
// certificate designs carry library images; ADR 0045: the private Blob store. The database side is
// tests/db/media-library.test.ts and tests/db/media-private-storage.test.ts.

const TOKEN = "vercel_blob_rw_AbC123xyz_secretpart0123";
const ORIGIN = "https://abc123xyz.private.blob.vercel-storage.com/";

const png = (width: number, height: number, alpha = true) =>
  sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha
        ? { r: 10, g: 80, b: 200, alpha: 0.5 }
        : { r: 10, g: 80, b: 200 },
    },
  })
    .png()
    .toBuffer();

describe("processing uploads", () => {
  it("knows formats by their bytes, not their names", async () => {
    expect(detectFormat(await png(4, 4))).toBe("png");
    expect(
      detectFormat(
        await sharp(await png(4, 4, false))
          .jpeg()
          .toBuffer()
      )
    ).toBe("jpeg");
    expect(
      detectFormat(
        await sharp(await png(4, 4))
          .webp()
          .toBuffer()
      )
    ).toBe("webp");
    expect(
      detectFormat(
        Buffer.from(
          '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'
        )
      )
    ).toBe("svg");
    expect(detectFormat(Buffer.from("GIF89a...."))).toBeNull();
    expect(detectFormat(Buffer.from("<html><svg></svg></html>"))).toBeNull();
  });

  it("refuses SVGs that could run, fetch or include anything", () => {
    const ok =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="10" height="10"/><use href="#g"/></svg>';
    expect(svgProblem(ok)).toBeNull();
    for (const bad of [
      "<svg><script>alert(1)</script></svg>",
      '<svg><rect onload="x()"/></svg>',
      '<svg><image href="https://example.org/a.png"/></svg>',
      '<svg><use xlink:href="https://example.org/a.svg#x"/></svg>',
      '<svg><a href="javascript:alert(1)"><rect/></a></svg>',
      "<svg><style>@import url(https://example.org/x.css)</style></svg>",
      '<svg><rect fill="url(https://example.org/x)"/></svg>',
      "<svg><rect fill=\"url('https://example.org/x')\"/></svg>",
      '<svg><use href=" https://example.org/a.svg"/></svg>',
      '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>',
      "<svg><foreignObject><div/></foreignObject></svg>",
    ])
      expect(svgProblem(bad)).not.toBeNull();
  });

  it("re-encodes an image with a web copy and a thumbnail, keeping transparency as PNG", async () => {
    const image = await processImage(await png(2400, 1200));
    expect(image).toMatchObject({
      sourceFormat: "png",
      mime: "image/png",
      ext: "png",
      width: 2400,
      height: 1200,
    });
    expect((await sharp(image.web!).metadata()).width).toBe(1200);
    const thumb = await sharp(image.thumb).metadata();
    expect(thumb.format).toBe("webp");
    expect(Math.max(thumb.width!, thumb.height!)).toBeLessThanOrEqual(320);
    expect(image.bytes).toBe(
      image.original.length + image.web!.length + image.thumb.length
    );
    expect(image.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps PNG lossless, stores opaque photos as JPEG, no web copy for small ones, and bounds the original to A4 at 300 dpi", async () => {
    expect(await processImage(await png(600, 300, false))).toMatchObject({
      sourceFormat: "png",
      mime: "image/png",
      web: null,
    });
    const small = await processImage(
      await sharp(await png(600, 300, false))
        .webp()
        .toBuffer()
    );
    expect(small).toMatchObject({
      sourceFormat: "webp",
      mime: "image/jpeg",
      ext: "jpg",
      web: null,
    });
    const big = await processImage(
      await sharp(await png(5000, 1000, false))
        .jpeg()
        .toBuffer()
    );
    expect(big.width).toBe(3508);
  });

  it("rasterizes a safe SVG to PNG and refuses unsafe, unreadable or oversized files", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#0f2a4a"/></svg>'
    );
    const image = await processImage(svg);
    expect(image).toMatchObject({ sourceFormat: "svg", mime: "image/png" });
    expect((await sharp(image.original).metadata()).format).toBe("png");
    await expect(
      processImage(
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')
      )
    ).rejects.toMatchObject({
      code: "UNSAFE_SVG",
    });
    await expect(
      processImage(Buffer.from("not an image at all"))
    ).rejects.toBeInstanceOf(MediaImageError);
    await expect(
      processImage(Buffer.alloc(HARD_MAX_UPLOAD_BYTES + 1))
    ).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
    await expect(
      processImage(Buffer.concat([await png(10, 10), Buffer.alloc(200)]), 100)
    ).rejects.toMatchObject({
      code: "FILE_TOO_LARGE",
    });
  });
});

describe("storage adapters", () => {
  it("uploads privately to Vercel Blob with the SDK's protocol and keeps only this store's URLs", async () => {
    const fetcher = vi.fn<
      (url: string, init: RequestInit) => Promise<Response>
    >(async () =>
      Response.json({
        url: `${ORIGIN.replace("abc123xyz", "ABC123XYZ")}media/a/original-k9.png`,
        pathname: "media/a/original-k9.png",
      })
    );
    const storage = new BlobStorage(TOKEN, fetcher as unknown as typeof fetch);
    const stored = await storage.put(
      "media/a/original.png",
      Buffer.from([1, 2, 3]),
      "image/png"
    );
    expect(stored).toEqual({
      url: `${ORIGIN}media/a/original-k9.png`,
      pathname: "media/a/original-k9.png",
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://vercel.com/api/blob/?pathname=media%2Fa%2Foriginal.png"
    );
    expect(init.method).toBe("PUT");
    expect(init.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
      "x-api-version": "13",
      "x-vercel-blob-store-id": "AbC123xyz",
      "x-vercel-blob-access": "private",
      "x-content-type": "image/png",
      "x-add-random-suffix": "1",
      "x-content-length": "3",
    });
    await expect(
      storage.put("../etc/passwd", Buffer.from([1]), "image/png")
    ).rejects.toThrow();
    // A response pointing anywhere else is refused.
    fetcher.mockResolvedValueOnce(
      Response.json({ url: "https://evil.example/x.png", pathname: "x" })
    );
    await expect(
      storage.put("media/a/b.png", Buffer.from([1]), "image/png")
    ).rejects.toBeInstanceOf(MediaStorageError);
    // Errors keep the provider's code, the operation, the status and Vercel's request id.
    fetcher.mockResolvedValueOnce(
      Response.json(
        { error: { code: "store_suspended", message: "Suspended" } },
        { status: 403, headers: { "x-vercel-id": "fra1::abc" } }
      )
    );
    await expect(
      storage.put("media/a/b.png", Buffer.from([1]), "image/png")
    ).rejects.toMatchObject({
      code: "store_suspended",
      operation: "put",
      status: 403,
      vercelId: "fra1::abc",
    });
    // Deleting sends this store's files only (including files from a public upload).
    fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await storage.delete([
      `${ORIGIN}media/a/original-k9.png`,
      "https://abc123xyz.public.blob.vercel-storage.com/media/a/old.png",
      "https://evil.example/x.png",
    ]);
    const [deleteUrl, deleteInit] = fetcher.mock.calls.at(-1)!;
    expect(deleteUrl).toBe("https://vercel.com/api/blob/delete");
    expect(JSON.parse(deleteInit.body as string)).toEqual({
      urls: [
        `${ORIGIN}media/a/original-k9.png`,
        "https://abc123xyz.public.blob.vercel-storage.com/media/a/old.png",
      ],
    });
  });

  it("reads private files with the token, bounded, and never other addresses", async () => {
    const fetcher = vi.fn<
      (url: string, init: RequestInit) => Promise<Response>
    >(async () => new Response(new Uint8Array([7, 8, 9])));
    const storage = new BlobStorage(TOKEN, fetcher as unknown as typeof fetch);
    const bytes = await storage.read(`${ORIGIN}media/a/web-k9.png`);
    expect(bytes).toEqual(Buffer.from([7, 8, 9]));
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(`${ORIGIN}media/a/web-k9.png`);
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ authorization: `Bearer ${TOKEN}` });
    // Missing is null; a refusal is an error with Blob's status.
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await storage.read(`${ORIGIN}media/a/gone.png`)).toBeNull();
    fetcher.mockResolvedValueOnce(
      Response.json(
        { error: { code: "forbidden", message: "Access denied" } },
        { status: 403 }
      )
    );
    await expect(
      storage.read(`${ORIGIN}media/a/web-k9.png`)
    ).rejects.toMatchObject({
      code: "forbidden",
      operation: "read",
      status: 403,
    });
    // Too large to read.
    fetcher.mockResolvedValueOnce(
      new Response(new Uint8Array(1), {
        headers: { "content-length": String(13 * 1024 * 1024) },
      })
    );
    await expect(
      storage.read(`${ORIGIN}media/a/web-k9.png`)
    ).rejects.toMatchObject({ code: "file_too_large" });
    // Another store's file, or anything else, is never fetched with the token.
    const calls = fetcher.mock.calls.length;
    await expect(
      storage.read(
        "https://other1.private.blob.vercel-storage.com/media/a/x.png"
      )
    ).rejects.toThrow();
    await expect(
      storage.read("https://evil.example/media/a.png")
    ).rejects.toThrow();
    expect(fetcher.mock.calls.length).toBe(calls);
  });

  it("logs storage failures without credentials", () => {
    const leaked = new MediaStorageError(
      "bad_request",
      `Access must match the store (token ${TOKEN}, Bearer ${TOKEN})`,
      "put",
      400,
      "fra1::xyz"
    );
    const details = storageErrorDetails(leaked);
    expect(details).toMatchObject({
      name: "MediaStorageError",
      code: "bad_request",
      operation: "put",
      status: 400,
      vercelId: "fra1::xyz",
    });
    expect(JSON.stringify(details)).not.toContain("secretpart0123");
    expect(JSON.stringify(details)).toContain("[redacted]");
    expect(storageErrorDetails(new Error(`x ${TOKEN}`)).message).toBe(
      "x [redacted]"
    );
  });

  it("says why uploads are off, and refuses the test storage on Vercel", () => {
    expect(mediaConfiguration({})).toMatchObject({ configured: false });
    expect(
      mediaConfiguration({ BLOB_READ_WRITE_TOKEN: "nonsense" })
    ).toMatchObject({ configured: false });
    const blob = mediaConfiguration({ BLOB_READ_WRITE_TOKEN: TOKEN });
    expect(blob.configured && blob.storage.kind).toBe("blob");
    expect(
      mediaConfiguration({ MEDIA_STORAGE: "test", VERCEL: "1" })
    ).toMatchObject({ configured: false });
    const test = mediaConfiguration({ MEDIA_STORAGE: "test" });
    expect(test.configured && test.storage.kind).toBe("test");
  });

  it("keeps test files on disk and deletes them", async () => {
    const storage = new TestStorage();
    const stored = await storage.put(
      "media/unit/original.png",
      await png(4, 4)
    );
    expect(stored.url).toMatch(
      /^\/v1\/media\/test\/media\/unit\/original-[a-z0-9]+\.png$/
    );
    expect(await readTestFile(stored.pathname)).not.toBeNull();
    expect(await storage.read(stored.url)).toEqual(
      await readTestFile(stored.pathname)
    );
    expect(await storage.read("https://evil.example/x.png")).toBeNull();
    expect(await readTestFile("media/../../secret")).toBeNull();
    await storage.delete([stored.url]);
    expect(await readTestFile(stored.pathname)).toBeNull();
  });
});

describe("library images in designs", () => {
  const blobUrl = "/v1/media/11111111-1111-4111-8111-111111111111/web";
  const design = (src: unknown, role = "body"): Design =>
    parseDesign({
      version: 1,
      theme: {},
      sections: [
        {
          id: "s",
          role,
          blocks: [
            {
              id: "i",
              type: "image",
              src,
              alt: { en: "Logo", ar: "شعار" },
              width: 40,
            },
            {
              id: "h",
              type: "heading",
              level: 1,
              text: { en: "Welcome", ar: "أهلًا" },
            },
            { id: "d", type: "divider" },
          ],
        },
      ],
    })!;

  it("accepts library URLs only, and loads library images from Core by id", () => {
    const ok = design({
      kind: "media",
      id: "11111111-1111-4111-8111-111111111111",
      url: blobUrl,
    });
    const block = (
      ok.sections[0] as { blocks: { type: string; src?: unknown }[] }
    ).blocks[0];
    expect(block.src).toEqual({
      kind: "media",
      id: "11111111-1111-4111-8111-111111111111",
      url: blobUrl,
    });
    const bad = design({
      kind: "media",
      id: "11111111-1111-4111-8111-111111111111",
      url: "https://evil.example/x.png",
    });
    expect((bad.sections[0] as { blocks: unknown[] }).blocks).toHaveLength(2);
    // A private Blob address never goes into a design.
    const privateUrl = design({
      kind: "media",
      id: "11111111-1111-4111-8111-111111111111",
      url: `${ORIGIN}media/a/web-x.png`,
    });
    expect(
      (privateUrl.sections[0] as { blocks: unknown[] }).blocks
    ).toHaveLength(2);
    // Addresses saved before 0054 still parse, and every one loads through Core by id.
    for (const url of [
      "https://abc123xyz.public.blob.vercel-storage.com/media/a/web-x.png",
      "/v1/media/test/media/a/b.png",
      blobUrl,
    ]) {
      const old = design({
        kind: "media",
        id: "11111111-1111-4111-8111-111111111111",
        url,
      });
      expect((old.sections[0] as { blocks: unknown[] }).blocks).toHaveLength(3);
      expect(
        imageUrl(
          { kind: "media", id: "11111111-1111-4111-8111-111111111111", url },
          "https://core.example"
        )
      ).toBe(
        "https://core.example/v1/media/11111111-1111-4111-8111-111111111111/web"
      );
    }
    expect(imageUrl({ kind: "media", id: "x", url: blobUrl }, null)).toBeNull();
    expect(imageUrl({ kind: "media", id: "x", url: blobUrl }, "")).toBe(
      "/v1/media/x/web"
    );
    expect(imageUrl({ kind: "logo", logo: "squ-vertical" }, "")).toBe(
      "/certificates/logos/squ-vertical.png"
    );
  });

  it("shows a shared header once in both languages: one logo and divider, the heading in English then Arabic", () => {
    const header = design(
      {
        kind: "media",
        id: "11111111-1111-4111-8111-111111111111",
        url: blobUrl,
      },
      "header"
    );
    const { html, text } = renderDesign(header, {
      language: "both",
      subject: "S",
      values: {},
      assetOrigin: "",
      unsubscribeUrl: null,
    });
    expect(html.split(blobUrl).length - 1).toBe(1);
    expect(html.split("border-top:1px solid #e2e8f0").length - 1).toBe(1);
    expect(html).toContain("Welcome");
    expect(html).toContain("أهلًا");
    expect(html.indexOf("Welcome")).toBeLessThan(html.indexOf("أهلًا"));
    expect(text.split("---").length - 1).toBeGreaterThanOrEqual(1);
    // The body, by contrast, appears once per language.
    const body = design(
      {
        kind: "media",
        id: "11111111-1111-4111-8111-111111111111",
        url: blobUrl,
      },
      "body"
    );
    const both = renderDesign(body, {
      language: "both",
      subject: "S",
      values: {},
      assetOrigin: "",
      unsubscribeUrl: null,
    });
    expect(both.html.split(blobUrl).length - 1).toBe(2);
    const english = renderDesign(body, {
      language: "en",
      subject: "S",
      values: {},
      assetOrigin: null,
      unsubscribeUrl: null,
    });
    expect(english.html).not.toContain("أهلًا");
    expect(english.html).toContain('dir="ltr"');
    const arabic = renderDesign(body, {
      language: "ar",
      subject: "S",
      values: {},
      assetOrigin: null,
      unsubscribeUrl: null,
    });
    expect(arabic.html).toContain('dir="rtl"');
    expect(arabic.html).toContain("text-align:right");
  });

  it("parses certificate media elements and library backgrounds, dropping foreign URLs", () => {
    const url = "/admin/media/22222222-2222-4222-8222-222222222222/original";
    const parsed = parseCertificate({
      version: 1,
      page: { orientation: "landscape" },
      background: {
        color: "#ffffff",
        imageKey:
          "certificate-backgrounds/33333333-3333-4333-8333-333333333333.png",
        imageAsset: { id: "22222222-2222-4222-8222-222222222222", url },
      },
      elements: [
        {
          id: "m",
          type: "media",
          x: 10,
          y: 10,
          width: 100,
          height: 50,
          asset: { id: "22222222-2222-4222-8222-222222222222", url },
        },
        {
          id: "n",
          type: "media",
          x: 10,
          y: 10,
          width: 100,
          height: 50,
          asset: {
            id: "22222222-2222-4222-8222-222222222222",
            url: "https://evil.example/a.png",
          },
        },
      ],
    })!;
    expect(parsed.background.imageAsset).toEqual({
      id: "22222222-2222-4222-8222-222222222222",
      url,
    });
    expect(parsed.background.imageKey).toBeNull();
    expect(parsed.elements.map((e) => e.id)).toEqual(["m"]);
    expect(parsed.elements[0]).toMatchObject({
      type: "media",
      width: 100,
      height: 50,
    });
  });
});
