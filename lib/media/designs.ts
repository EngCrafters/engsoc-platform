import "server-only";

import type { Design as CertificateDesign } from "@/lib/certificates/design";
import type { Design as EmailDesign, ImageSource } from "@/lib/email/design";
import { mediaResolve, type ResolvedAsset } from "./server";

// Designs name library images by id; the URLs they carry are always the library's own (ADR 0043).
// Saving a design looks each image up and writes its stored URL: an image no longer in the
// library is refused rather than saved with a broken or foreign address.

export type MediaCheck<T> = { design: T } | { problem: string };

async function resolve(actor: string, ids: string[]) {
  if (!ids.length) return { assets: {} as Record<string, ResolvedAsset> };
  const result = await mediaResolve(actor, [...new Set(ids)]);
  if (result.code !== "SUCCESS" || !result.assets) return null;
  return { assets: result.assets };
}

/** Email designs: a library image becomes its web copy (at most 1200 px wide). */
export async function normalizeEmailMedia(
  actor: string,
  design: EmailDesign
): Promise<MediaCheck<EmailDesign>> {
  const ids: string[] = [];
  for (const s of design.sections)
    if ("blocks" in s)
      for (const b of s.blocks)
        if (b.type === "image" && b.src.kind === "media") ids.push(b.src.id);
  const found = await resolve(actor, ids);
  if (!found)
    return { problem: "The media library could not be read. Try again." };
  let missing = false;
  const sections = design.sections.map((s) =>
    "blocks" in s
      ? {
          ...s,
          blocks: s.blocks.map((b) => {
            if (b.type !== "image" || b.src.kind !== "media") return b;
            const asset = found.assets[b.src.id];
            if (!asset) {
              missing = true;
              return b;
            }
            const src: ImageSource =
              asset.storage === "supabase"
                ? { kind: "upload", id: b.src.id }
                : { kind: "media", id: b.src.id, url: asset.webUrl };
            return { ...b, src };
          }),
        }
      : s
  );
  if (missing)
    return {
      problem:
        "An image in this template is no longer in the media library. Choose another image.",
    };
  return { design: { ...design, sections } };
}

/**
 * Certificate designs: a library image or background becomes its original file (printed at A4,
 * 300 dpi). Images uploaded before the library (email images) cannot be printed and are refused.
 */
export async function normalizeCertificateMedia(
  actor: string,
  design: CertificateDesign
): Promise<MediaCheck<CertificateDesign>> {
  const ids = [
    ...design.elements.flatMap((e) => (e.type === "media" ? [e.asset.id] : [])),
    ...(design.background.imageAsset ? [design.background.imageAsset.id] : []),
  ];
  const found = await resolve(actor, ids);
  if (!found) return { problem: "MEDIA_UNAVAILABLE" };
  const url = (id: string) => {
    const asset = found.assets[id];
    return asset && asset.storage !== "supabase" ? asset.url : null;
  };
  if (ids.some((id) => !url(id))) return { problem: "MEDIA_MISSING" };
  return {
    design: {
      ...design,
      elements: design.elements.map((e) =>
        e.type === "media"
          ? { ...e, asset: { id: e.asset.id, url: url(e.asset.id)! } }
          : e
      ),
      background: design.background.imageAsset
        ? {
            ...design.background,
            imageKey: null,
            imageAsset: {
              id: design.background.imageAsset.id,
              url: url(design.background.imageAsset.id)!,
            },
          }
        : design.background,
    },
  };
}
