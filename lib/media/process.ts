import "server-only";

import { createHash } from "node:crypto";
import sharp, { type Sharp, type SharpOptions } from "sharp";

// Every upload to the media library (ADR 0043) is decoded and re-encoded, so only clean PNG or
// JPEG files are stored, whatever arrived: PNG, JPEG or WebP (alpha kept as PNG, otherwise JPEG),
// or an SVG that passes a strict check and is rasterized to PNG (no SVG is ever stored or served:
// mail clients do not show it, and rasterizing removes anything active). Three files: the original
// up to A4 at 300 dpi (certificates print it), a web copy at most 1200 px wide when the original is
// larger (emails load it), and a thumbnail for the library and the pickers.

/** A server action accepts 4 MB (next.config.ts); this leaves room for the form. */
export const HARD_MAX_UPLOAD_BYTES = 3.5 * 1024 * 1024;
const ORIGINAL_MAX = 3508;
const WEB_MAX_WIDTH = 1200;
const THUMB_MAX = 320;

export type SourceFormat = "png" | "jpeg" | "webp" | "svg";

export type ProcessedImage = {
  sourceFormat: SourceFormat;
  mime: "image/png" | "image/jpeg";
  ext: "png" | "jpg";
  width: number;
  height: number;
  original: Buffer;
  /** Null when the original is already at most 1200 px wide (emails use the original). */
  web: Buffer | null;
  thumb: Buffer;
  /** Every stored file together. */
  bytes: number;
  /** Of the uploaded bytes: the same file uploaded twice is recognized. */
  sha256: string;
};

export class MediaImageError extends Error {
  constructor(
    readonly code: "INVALID_IMAGE" | "UNSAFE_SVG" | "FILE_TOO_LARGE"
  ) {
    super(code);
    this.name = "MediaImageError";
  }
}

/** The format of the uploaded bytes from their signature (the declared type is not trusted). */
export function detectFormat(bytes: Buffer): SourceFormat | null {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpeg";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "webp";
  const head = bytes
    .subarray(0, 2048)
    .toString("utf8")
    .replace(/^﻿/, "")
    .replace(/<\?xml[^>]*\?>/i, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trimStart();
  if (/^<svg[\s>]/i.test(head)) return "svg";
  return null;
}

/**
 * Why an SVG is refused, or null. Anything that could run, fetch or include something is refused:
 * scripts, event handlers, foreign content, embedded or linked images, external references
 * (href, url(), @import), entities and document types.
 */
export function svgProblem(text: string): string | null {
  if (!/<svg[\s>]/i.test(text)) return "not an SVG";
  const checks: [RegExp, string][] = [
    [/<!DOCTYPE|<!ENTITY/i, "document types and entities"],
    [
      /<\s*(script|foreignObject|iframe|embed|object|image|img|audio|video|canvas|animate\w*|set|handler|listener)\b/i,
      "active or embedded content",
    ],
    [/\son[a-z]+\s*=/i, "event handlers"],
    // A reference must point inside the drawing (#id), quoted or not.
    [
      /(?:xlink:)?href\s*=\s*(?:"\s*(?!#)|'\s*(?!#)|(?!["'\s#]))/i,
      "links to other files",
    ],
    [
      /url\(\s*(?:"\s*(?!#)|'\s*(?!#)|(?!["'\s#]))/i,
      "external references in styles",
    ],
    [/@import|javascript:|vbscript:/i, "imports and scripts"],
  ];
  for (const [pattern, what] of checks) if (pattern.test(text)) return what;
  return null;
}

const pipeline = (input: Buffer, options: SharpOptions = {}) =>
  sharp(input, {
    limitInputPixels: 40_000_000,
    animated: false,
    failOn: "warning",
    ...options,
  });

/** Checks and processes one upload; throws MediaImageError. */
export async function processImage(
  upload: Buffer,
  maxUploadBytes = HARD_MAX_UPLOAD_BYTES
): Promise<ProcessedImage> {
  if (
    !upload.length ||
    upload.length > Math.min(maxUploadBytes, HARD_MAX_UPLOAD_BYTES)
  )
    throw new MediaImageError("FILE_TOO_LARGE");
  const sourceFormat = detectFormat(upload);
  if (!sourceFormat) throw new MediaImageError("INVALID_IMAGE");
  let source = upload;
  let input: Sharp;
  try {
    if (sourceFormat === "svg") {
      const text = upload.toString("utf8");
      if (svgProblem(text)) throw new MediaImageError("UNSAFE_SVG");
      // Rasterized at 300 dpi, then bounded like any other image.
      source = await pipeline(Buffer.from(text, "utf8"), { density: 300 })
        .resize({
          width: 2400,
          height: 2400,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png()
        .toBuffer();
      input = pipeline(source);
    } else input = pipeline(source);
    const metadata = await input.metadata();
    const expected = sourceFormat === "svg" ? "png" : sourceFormat;
    if (metadata.format !== expected || (metadata.pages ?? 1) > 1)
      throw new MediaImageError("INVALID_IMAGE");
    // PNG and SVG (graphics, logos, designs with text) and anything transparent stay lossless PNG;
    // opaque JPEG and WebP (photos) become JPEG.
    const lossless =
      Boolean(metadata.hasAlpha) ||
      sourceFormat === "svg" ||
      sourceFormat === "png";
    const encode = (image: Sharp) =>
      lossless
        ? image.png({ compressionLevel: 9, adaptiveFiltering: true })
        : image.jpeg({ quality: 86, mozjpeg: true });
    const original = await encode(
      pipeline(source).rotate().resize({
        width: ORIGINAL_MAX,
        height: ORIGINAL_MAX,
        fit: "inside",
        withoutEnlargement: true,
      })
    ).toBuffer();
    const size = await sharp(original).metadata();
    const width = size.width ?? 0;
    const height = size.height ?? 0;
    if (!width || !height) throw new MediaImageError("INVALID_IMAGE");
    const web =
      width > WEB_MAX_WIDTH
        ? await encode(
            pipeline(original).resize({ width: WEB_MAX_WIDTH })
          ).toBuffer()
        : null;
    const thumb = await pipeline(original)
      .resize({
        width: THUMB_MAX,
        height: THUMB_MAX,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 72 })
      .toBuffer();
    return {
      sourceFormat,
      mime: lossless ? "image/png" : "image/jpeg",
      ext: lossless ? "png" : "jpg",
      width,
      height,
      original,
      web,
      thumb,
      bytes: original.length + (web?.length ?? 0) + thumb.length,
      sha256: createHash("sha256").update(upload).digest("hex"),
    };
  } catch (error) {
    if (error instanceof MediaImageError) throw error;
    throw new MediaImageError("INVALID_IMAGE");
  }
}
