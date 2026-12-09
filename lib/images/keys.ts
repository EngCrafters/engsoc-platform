import { IMAGE_PROFILES, type ImageKind, type Rendition } from "./profiles";

/*
 * Where the pipeline's images live (ADR 0044). The database keeps only the stored image's key,
 * `<prefix>/<uuid>.webp`; its smaller copies sit beside it as `<uuid>.card.webp` and
 * `<uuid>.thumb.webp`. Images stored before the pipeline keep their `.jpg` or `.png` keys and have
 * no copies: they are served as they are.
 */

export const IMAGE_PREFIX: Record<ImageKind, string> = {
  profile: "member-photos",
  event: "event-covers",
  project: "project-images",
};

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LEGACY: Record<ImageKind, string> = {
  profile: "jpg",
  event: "(?:jpg|png)",
  project: "(?:jpg|png)",
};

/** A key the database may hold for this kind: an optimized image, or an older JPEG or PNG. */
export function isImageKey(kind: ImageKind, key: string) {
  return new RegExp(
    `^${IMAGE_PREFIX[kind]}/${UUID}\\.(?:webp|${LEGACY[kind]})$`
  ).test(key);
}

/** Any object of this kind in storage: an image, or one of the copies its kind has. */
export function isStoredImageKey(kind: ImageKind, key: string) {
  const copies = IMAGE_PROFILES[kind].variants.map((v) => v.name).join("|");
  return (
    isImageKey(kind, key) ||
    (copies !== "" &&
      new RegExp(`^${IMAGE_PREFIX[kind]}/${UUID}\\.(?:${copies})\\.webp$`).test(
        key
      ))
  );
}

/** Optimized images have smaller copies; older ones do not. */
export const hasRenditions = (key: string) => key.endsWith(".webp");

/** The copies an optimized image of this key's kind has (profile photos have none). */
function copiesOf(key: string): Exclude<Rendition, "main">[] {
  const kind = hasRenditions(key) ? kindOfKey(key) : null;
  return kind ? IMAGE_PROFILES[kind].variants.map((v) => v.name) : [];
}

/** The object holding one rendition of a stored image (the image itself when it has no copy). */
export function renditionKey(key: string, rendition: Rendition) {
  return rendition !== "main" && copiesOf(key).includes(rendition)
    ? key.replace(/\.webp$/, `.${rendition}.webp`)
    : key;
}

/** Every object that belongs to a stored image: the image and its copies. */
export function objectsOf(key: string) {
  return [key, ...copiesOf(key).map((copy) => renditionKey(key, copy))];
}

export const contentTypeOf = (key: string) =>
  key.endsWith(".webp")
    ? "image/webp"
    : key.endsWith(".png")
      ? "image/png"
      : "image/jpeg";

/** The kind a stored key belongs to, if any. */
export function kindOfKey(key: string): ImageKind | null {
  for (const kind of Object.keys(IMAGE_PREFIX) as ImageKind[])
    if (isStoredImageKey(kind, key)) return kind;
  return null;
}

/** A requested rendition: `?size=card` or `?size=thumb`; anything else is the stored image. */
export function requestedRendition(value: string | null): Rendition {
  return value === "card" || value === "thumb" ? value : "main";
}
