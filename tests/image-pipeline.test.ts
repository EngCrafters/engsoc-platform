import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  contentTypeOf,
  isImageKey,
  isStoredImageKey,
  objectsOf,
  renditionKey,
  requestedRendition,
} from "@/lib/images/keys";
import { ImageError, optimizeImage, sniffImage } from "@/lib/images/optimize";
import {
  decodeReport,
  describeOptimization,
  encodeReport,
  IMAGE_PROFILES,
} from "@/lib/images/profiles";

// The shared image pipeline (ADR 0044) for profile photos, event covers and project images.

const ID = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

const photo = (
  width: number,
  height: number,
  format: "jpeg" | "png" | "webp" = "jpeg"
) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 90, b: 160 },
    },
  })
    .composite([
      // Some detail, so the encoder has something to keep.
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}"><circle cx="${width / 3}" cy="${height / 2}" r="${Math.min(width, height) / 4}" fill="#e2bd4a"/></svg>`
        ),
      },
    ])
    .toFormat(format)
    .toBuffer();

const code = async (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (error) => (error instanceof ImageError ? error.code : String(error))
  );

describe("the image pipeline", () => {
  it("knows a file by its bytes, not by its name or declared type", async () => {
    expect(sniffImage(await photo(32, 32, "jpeg"))).toBe("jpeg");
    expect(sniffImage(await photo(32, 32, "png"))).toBe("png");
    expect(sniffImage(await photo(32, 32, "webp"))).toBe("webp");
    for (const other of [
      "<svg onload='alert(1)'/>",
      "<html>not an image</html>",
      "GIF89a......",
      "%PDF-1.7",
    ])
      expect(sniffImage(Buffer.from(other))).toBeNull();
  });

  it("makes a profile photo a 512 px square WebP, filling transparency, never enlarging", async () => {
    const out = await optimizeImage("profile", await photo(3024, 2016));
    expect(out.source).toMatchObject({
      format: "jpeg",
      width: 3024,
      height: 2016,
    });
    expect(out.renditions.map((r) => [r.name, r.width, r.height])).toEqual([
      ["main", 512, 512],
    ]);
    const meta = await sharp(out.renditions[0]!.file).metadata();
    expect(meta).toMatchObject({
      format: "webp",
      width: 512,
      height: 512,
      hasAlpha: false,
    });
    expect(out.renditions[0]!.bytes).toBeLessThanOrEqual(
      IMAGE_PROFILES.profile.targetBytes
    );

    const small = await optimizeImage("profile", await photo(300, 200, "png"));
    expect(small.renditions[0]).toMatchObject({ width: 200, height: 200 });
  });

  it("fits event and project images inside their longest side, with card and thumbnail copies", async () => {
    const event = await optimizeImage("event", await photo(4032, 3024));
    expect(event.renditions.map((r) => [r.name, r.width, r.height])).toEqual([
      ["main", 1600, 1200],
      ["card", 600, 450],
      ["thumb", 300, 225],
    ]);
    const project = await optimizeImage("project", await photo(3024, 4032));
    expect(project.renditions.map((r) => [r.name, r.width, r.height])).toEqual([
      ["main", 1440, 1920],
      ["card", 450, 600],
      ["thumb", 225, 300],
    ]);
    // A small image is never enlarged; its copies are no larger than it.
    const small = await optimizeImage("project", await photo(400, 300));
    expect(small.renditions.map((r) => [r.width, r.height])).toEqual([
      [400, 300],
      [400, 300],
      [300, 225],
    ]);
  });

  it("turns a photo upright from its EXIF orientation, then drops every piece of metadata", async () => {
    const turned = await sharp(await photo(300, 200))
      .withMetadata({ orientation: 6 })
      .withExif({ IFD0: { Copyright: "Someone", Artist: "Camera owner" } })
      .jpeg()
      .toBuffer();
    expect((await sharp(turned).metadata()).exif).toBeDefined();
    const out = await optimizeImage("project", turned);
    expect(out.source).toMatchObject({ width: 200, height: 300 });
    const meta = await sharp(out.renditions[0]!.file).metadata();
    expect(meta).toMatchObject({ width: 200, height: 300 });
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it("keeps transparency only where an image has some", async () => {
    const transparent = await sharp({
      create: {
        width: 400,
        height: 300,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg width="400" height="300"><rect x="50" y="50" width="200" height="120" fill="#1b3a6b"/></svg>`
          ),
        },
      ])
      .png()
      .toBuffer();
    for (const r of (await optimizeImage("project", transparent)).renditions)
      expect((await sharp(r.file).metadata()).hasAlpha).toBe(true);
    const opaque = await sharp(await photo(400, 300))
      .ensureAlpha()
      .png()
      .toBuffer();
    expect(
      (
        await sharp(
          (await optimizeImage("event", opaque)).renditions[0]!.file
        ).metadata()
      ).hasAlpha
    ).toBe(false);
  });

  it("meets the size target even for an image with no repeating detail", async () => {
    const noise = Buffer.alloc(2400 * 1800 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    const hard = await sharp(noise, {
      raw: { width: 2400, height: 1800, channels: 3 },
    })
      .png()
      .toBuffer();
    const out = await optimizeImage("project", hard);
    expect(out.renditions[0]!.bytes).toBeLessThanOrEqual(
      IMAGE_PROFILES.project.targetBytes
    );
  }, 60_000);

  it("refuses what is not a readable JPEG, PNG or WebP of reasonable size", async () => {
    const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(await code(optimizeImage("event", Buffer.alloc(0)))).toBe(
      "INVALID_IMAGE"
    );
    expect(
      await code(
        optimizeImage("event", Buffer.from("<svg onload='alert(1)'/>"))
      )
    ).toBe("UNSUPPORTED_IMAGE");
    expect(
      await code(
        optimizeImage("event", Buffer.concat([pngHeader, Buffer.alloc(64)]))
      )
    ).toBe("INVALID_IMAGE");
    // A JPEG signature in front of PNG data: the decoder and the signature disagree.
    const png = await photo(64, 64, "png");
    expect(
      await code(
        optimizeImage(
          "event",
          Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), png])
        )
      )
    ).toBe("INVALID_IMAGE");
    expect(await code(optimizeImage("profile", await photo(8, 8)))).toBe(
      "INVALID_IMAGE"
    );
    expect(
      await code(
        optimizeImage(
          "project",
          Buffer.concat([await photo(64, 64), Buffer.alloc(10 * 1024 * 1024)])
        )
      )
    ).toBe("IMAGE_TOO_LARGE");
    // A decompression bomb: tiny on disk, 81 megapixels once decoded. Refused from its header.
    const bomb = await sharp({
      create: { width: 9000, height: 9000, channels: 3, background: "white" },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await code(optimizeImage("project", bomb))).toBe("IMAGE_TOO_LARGE");
  }, 60_000);

  it("reports what an upload became, for the person and for a redirect", () => {
    const report = {
      source: { width: 4032, height: 3024, bytes: 7_130_000 },
      stored: { width: 1920, height: 1440, bytes: 759_000 },
    };
    expect(describeOptimization(report)).toBe(
      "4032 × 3024 → 1920 × 1440 · 6.8 MB → 741 KB"
    );
    expect(decodeReport(encodeReport(report))).toEqual(report);
    for (const bad of [null, "", "1x2x3", "4032x3024x7130000-1920x1440", "a-b"])
      expect(decodeReport(bad)).toBeNull();
  });
});

describe("the pipeline's storage keys", () => {
  it("accepts optimized WebP images and older JPEG and PNG ones, in their own namespace", () => {
    expect(isImageKey("event", `event-covers/${ID}.webp`)).toBe(true);
    expect(isImageKey("event", `event-covers/${ID}.png`)).toBe(true);
    expect(isImageKey("profile", `member-photos/${ID}.jpg`)).toBe(true);
    for (const key of [
      `member-photos/${ID}.png`,
      `event-covers/${ID}.card.webp`,
      `project-images/${ID}.webp`,
      `event-covers/../${ID}.webp`,
      `event-covers/${ID}.webp?x=1`,
    ])
      expect(
        isImageKey(key.startsWith("member") ? "profile" : "event", key)
      ).toBe(false);
    expect(isStoredImageKey("event", `event-covers/${ID}.card.webp`)).toBe(
      true
    );
    expect(isStoredImageKey("profile", `member-photos/${ID}.thumb.webp`)).toBe(
      false
    );
  });

  it("finds each copy beside its image; older images and profile photos have none", () => {
    const key = `project-images/${ID}.webp`;
    expect(renditionKey(key, "card")).toBe(`project-images/${ID}.card.webp`);
    expect(objectsOf(key)).toEqual([
      key,
      `project-images/${ID}.card.webp`,
      `project-images/${ID}.thumb.webp`,
    ]);
    expect(renditionKey(`project-images/${ID}.jpg`, "thumb")).toBe(
      `project-images/${ID}.jpg`
    );
    expect(objectsOf(`event-covers/${ID}.png`)).toEqual([
      `event-covers/${ID}.png`,
    ]);
    expect(objectsOf(`member-photos/${ID}.webp`)).toEqual([
      `member-photos/${ID}.webp`,
    ]);
    expect(renditionKey(`member-photos/${ID}.webp`, "thumb")).toBe(
      `member-photos/${ID}.webp`
    );
    expect(contentTypeOf(`event-covers/${ID}.thumb.webp`)).toBe("image/webp");
    expect(contentTypeOf(`event-covers/${ID}.png`)).toBe("image/png");
    expect(contentTypeOf(`member-photos/${ID}.jpg`)).toBe("image/jpeg");
    expect(
      ["card", "thumb", "main", "huge", null].map(requestedRendition)
    ).toEqual(["card", "thumb", "main", "main", "main"]);
  });
});
