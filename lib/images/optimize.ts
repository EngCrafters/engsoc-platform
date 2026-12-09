import "server-only";

import sharp, { type OutputInfo } from "sharp";
import {
  IMAGE_PROFILES,
  MAX_SOURCE_PIXELS,
  MAX_SOURCE_SIDE,
  MIN_SOURCE_SIDE,
  type ImageFacts,
  type ImageKind,
  type Rendition,
} from "./profiles";

/*
 * The one image pipeline (ADR 0044) for profile photos, event covers and project images:
 *
 *   validate → orient → crop (profile photos) → resize → compress → strip metadata → derivatives
 *
 * Everything happens in memory; only what this returns is ever stored, so no upload is kept and
 * nothing temporary is left behind. Every output is WebP without metadata: EXIF orientation is
 * applied first, then location, camera details and colour profiles are dropped (colours are
 * converted to sRGB). Nothing is enlarged.
 */

export type SourceFormat = "jpeg" | "png" | "webp";

export class ImageError extends Error {
  constructor(
    /** Not a JPEG, PNG or WebP; too large to accept; or unreadable. */
    readonly code: "UNSUPPORTED_IMAGE" | "IMAGE_TOO_LARGE" | "INVALID_IMAGE"
  ) {
    super(code);
    this.name = "ImageError";
  }
}

export type RenditionFile = ImageFacts & { name: Rendition; file: Buffer };

export type OptimizedImage = {
  kind: ImageKind;
  source: ImageFacts & { format: SourceFormat };
  /** The stored image first, then its smaller copies. */
  renditions: RenditionFile[];
};

/** The format the bytes really are, from their signature; the declared type is never trusted. */
export function sniffImage(bytes: Uint8Array): SourceFormat | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return "jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "png";
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString("latin1") === "RIFF" &&
    b.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "webp";
  return null;
}

// A malformed file can make a decoder spin; no image takes this long.
const TIMEOUT = { seconds: 20 };
const decode = (bytes: Buffer) =>
  sharp(bytes, {
    limitInputPixels: MAX_SOURCE_PIXELS,
    // Phone cameras often write JPEGs with harmless warnings; real damage is still refused.
    failOn: "error",
    // An animation keeps only its first frame.
    animated: false,
  }).timeout(TIMEOUT);

const webp = (
  pixels: { data: Buffer; width: number; height: number; channels: 3 | 4 },
  options: { quality: number } | { lossless: true },
  longest?: number
) => {
  let image = sharp(pixels.data, {
    raw: {
      width: pixels.width,
      height: pixels.height,
      channels: pixels.channels,
    },
  }).timeout(TIMEOUT);
  if (longest)
    image = image.resize({
      width: longest,
      height: longest,
      fit: "inside",
      withoutEnlargement: true,
    });
  return image
    .webp(
      "lossless" in options
        ? { lossless: true, effort: 4 }
        : {
            quality: options.quality,
            alphaQuality: 90,
            effort: 4,
            smartSubsample: true,
          }
    )
    .toBuffer({ resolveWithObject: true });
};

export async function optimizeImage(
  kind: ImageKind,
  input: Buffer
): Promise<OptimizedImage> {
  const profile = IMAGE_PROFILES[kind];
  if (!input.length) throw new ImageError("INVALID_IMAGE");
  if (input.length > profile.maxUploadBytes)
    throw new ImageError("IMAGE_TOO_LARGE");
  const format = sniffImage(input);
  if (!format) throw new ImageError("UNSUPPORTED_IMAGE");

  let metadata;
  try {
    // The header only: nothing is decoded yet, so the pixel limit is applied below, by hand.
    metadata = await sharp(input, { limitInputPixels: false }).metadata();
  } catch {
    throw new ImageError("INVALID_IMAGE");
  }
  // The decoder must agree with the signature: a JPEG header on something else is refused.
  if (metadata.format !== format || !metadata.width || !metadata.height)
    throw new ImageError("INVALID_IMAGE");
  // Measured before anything is decoded, so a decompression bomb costs nothing.
  if (
    metadata.width * metadata.height > MAX_SOURCE_PIXELS ||
    Math.max(metadata.width, metadata.height) > MAX_SOURCE_SIDE
  )
    throw new ImageError("IMAGE_TOO_LARGE");
  if (Math.min(metadata.width, metadata.height) < MIN_SOURCE_SIDE)
    throw new ImageError("INVALID_IMAGE");
  // As the photo is seen: orientations 5 to 8 turn it on its side.
  const turned = (metadata.orientation ?? 1) >= 5;
  const source = {
    format,
    width: turned ? metadata.height : metadata.width,
    height: turned ? metadata.width : metadata.height,
    bytes: input.length,
  };

  // Orient, then crop or fit, in one decode (JPEGs are shrunk while they are read).
  let pipeline = decode(input).rotate();
  if ("square" in profile.shape) {
    const side = Math.min(source.width, source.height, profile.shape.square);
    pipeline = pipeline.resize(side, side, {
      fit: "cover",
      position: "attention",
    });
  } else {
    pipeline = pipeline.resize({
      width: profile.shape.longest,
      height: profile.shape.longest,
      fit: "inside",
      withoutEnlargement: true,
    });
  }
  if (profile.background)
    pipeline = pipeline.flatten({ background: profile.background });
  let raw;
  try {
    // sRGB in 8 bits whatever arrived: CMYK, greyscale, 16-bit PNG or a wide-gamut phone photo.
    raw = await pipeline
      .toColourspace("srgb")
      .raw({ depth: "uchar" })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageError("INVALID_IMAGE");
  }
  let pixels = {
    data: raw.data,
    width: raw.info.width,
    height: raw.info.height,
    channels: raw.info.channels as 3 | 4,
  };
  // Transparency is kept only where there is some.
  if (pixels.channels === 4 && opaque(pixels.data)) {
    const rgb = await sharp(pixels.data, { raw: { ...raw.info, channels: 4 } })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    pixels = { ...pixels, data: rgb.data, channels: 3 };
  }

  const main = await fit(pixels, kind, format);
  const renditions: RenditionFile[] = [main];
  for (const variant of profile.variants) {
    let out = await webp(
      pixels,
      { quality: profile.quality.start },
      variant.longest
    );
    // A drawing's copies stay as sharp as the drawing, when that costs no more.
    if (format === "png") {
      const lossless = await webp(pixels, { lossless: true }, variant.longest);
      if (lossless.data.length <= out.data.length) out = lossless;
    }
    renditions.push({
      name: variant.name,
      file: out.data,
      width: out.info.width,
      height: out.info.height,
      bytes: out.data.length,
    });
  }
  return { kind, source, renditions };
}

/**
 * The stored image within its size target: the starting quality first, then lower steps down to
 * the floor, then (rarely, for very detailed images) a smaller size. A drawing uploaded as PNG is
 * also tried losslessly, which keeps its lines sharp and is often smaller still.
 */
async function fit(
  start: { data: Buffer; width: number; height: number; channels: 3 | 4 },
  kind: ImageKind,
  format: SourceFormat
): Promise<RenditionFile> {
  const { quality, targetBytes } = IMAGE_PROFILES[kind];
  let pixels = start;
  let best: { data: Buffer; info: OutputInfo } | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    for (let q = quality.start; q >= quality.floor; q -= 6) {
      const out = await webp(pixels, { quality: q });
      if (!best || out.data.length < best.data.length) best = out;
      if (out.data.length <= targetBytes) break;
    }
    if (format === "png" && attempt === 0) {
      const lossless = await webp(pixels, { lossless: true });
      if (
        lossless.data.length <= Math.min(best!.data.length * 1.15, targetBytes)
      )
        best = lossless;
    }
    if (best!.data.length <= targetBytes) break;
    const width = Math.max(1, Math.round(pixels.width * 0.85));
    const height = Math.max(1, Math.round(pixels.height * 0.85));
    const smaller = await sharp(pixels.data, {
      raw: {
        width: pixels.width,
        height: pixels.height,
        channels: pixels.channels,
      },
    })
      .resize(width, height)
      .raw()
      .toBuffer({ resolveWithObject: true });
    pixels = { ...pixels, data: smaller.data, width, height };
    best = null;
  }
  return {
    name: "main",
    file: best!.data,
    width: best!.info.width,
    height: best!.info.height,
    bytes: best!.data.length,
  };
}

/** Whether every pixel of an RGBA buffer is fully opaque. */
function opaque(rgba: Buffer) {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return false;
  return true;
}
