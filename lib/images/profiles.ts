// The image pipeline's profiles (ADR 0044): what Core keeps of a member's profile photo, an event's
// cover and a project's images. One pipeline (optimize.ts) reads them and one storage module
// (storage.ts) keeps what it makes; nothing else compresses these images. The media library
// (ADR 0043) keeps its originals for print and has its own rules: it never uses these profiles.
//
// No server-only imports: the dashboard's forms read the limits too.

export type ImageKind = "profile" | "event" | "project";

/** The stored image, and the smaller copies made from it for cards and lists. */
export type Rendition = "main" | "card" | "thumb";

export interface ImageProfile {
  /** The largest upload accepted, in bytes. */
  maxUploadBytes: number;
  /** A square of this side, cropped to fill it; or at most this long on its longest side. */
  shape: { square: number } | { longest: number };
  /** WebP quality to start from, and the lowest that the size target may push it to. */
  quality: { start: number; floor: number };
  /** The stored image's size target, in bytes. */
  targetBytes: number;
  /** Smaller copies, by the longest side in pixels. */
  variants: readonly { name: Exclude<Rendition, "main">; longest: number }[];
  /** Transparent areas are filled with this colour; null keeps transparency. */
  background: string | null;
}

/** The formats accepted; each is checked from the file's own bytes, not from this declaration. */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** What a member or organizer may choose: photos straight from a phone. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Refused before decoding (decompression bombs): enough for 64-megapixel phone cameras. */
export const MAX_SOURCE_PIXELS = 70_000_000;
export const MAX_SOURCE_SIDE = 16_384;
export const MIN_SOURCE_SIDE = 16;

const LISTS = [
  { name: "card", longest: 600 },
  { name: "thumb", longest: 300 },
] as const;

export const IMAGE_PROFILES: Record<ImageKind, ImageProfile> = {
  // Shown small everywhere (menus, the profile, the leadership tree): one 512 px square.
  profile: {
    maxUploadBytes: MAX_UPLOAD_BYTES,
    shape: { square: 512 },
    quality: { start: 82, floor: 60 },
    targetBytes: 300 * 1024,
    variants: [],
    background: "#ffffff",
  },
  event: {
    maxUploadBytes: MAX_UPLOAD_BYTES,
    shape: { longest: 1600 },
    quality: { start: 80, floor: 60 },
    targetBytes: 900 * 1024,
    variants: LISTS,
    background: null,
  },
  // Prototypes, components and diagrams: more detail is kept.
  project: {
    maxUploadBytes: MAX_UPLOAD_BYTES,
    shape: { longest: 1920 },
    quality: { start: 84, floor: 66 },
    targetBytes: 1024 * 1024,
    variants: LISTS,
    background: null,
  },
};

/** An image's size: in pixels, and the bytes of its file. */
export type ImageFacts = { width: number; height: number; bytes: number };

/** What an upload became, for the person who uploaded it. */
export type OptimizationReport = { source: ImageFacts; stored: ImageFacts };

const megabytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** A report in a URL, for a page reached by redirect: `4032x3024x7130000-1920x1440x759000`. */
export const encodeReport = ({ source, stored }: OptimizationReport) =>
  [source, stored].map((f) => `${f.width}x${f.height}x${f.bytes}`).join("-");

export function decodeReport(value: string | null): OptimizationReport | null {
  const match =
    /^(\d{1,5})x(\d{1,5})x(\d{1,9})-(\d{1,5})x(\d{1,5})x(\d{1,9})$/.exec(
      value ?? ""
    );
  if (!match) return null;
  const n = match.slice(1).map(Number);
  return {
    source: { width: n[0]!, height: n[1]!, bytes: n[2]! },
    stored: { width: n[3]!, height: n[4]!, bytes: n[5]! },
  };
}

/** "4032 × 3024 → 1920 × 1440 · 6.8 MB → 742 KB" */
export function describeOptimization({ source, stored }: OptimizationReport) {
  return `${source.width} × ${source.height} → ${stored.width} × ${stored.height} · ${megabytes(source.bytes)} → ${megabytes(stored.bytes)}`;
}
