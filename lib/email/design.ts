// The Email Template Studio's document (ADR 0041): a theme and sections of blocks, validated here
// and rendered to email-safe HTML (tables, inline styles, 600 px and fluid on phones) and plain
// text. Every value is escaped; links must be https or mailto (or a link field); colours must be
// hex; unknown blocks are dropped. Pure: no I/O, so it is unit tested directly.

import { MEDIA_FILE_URL, mediaWebPath } from "@/lib/media/types";
import { safeHref } from "./format";

export type Language = "en" | "ar";
export type Localized = { en: string; ar: string };
export type Align = "start" | "left" | "center" | "right";

export const LOGOS = {
  "engineering-society": "Engineering Society",
  "squ-horizontal": "Sultan Qaboos University",
  "squ-horizontal-white": "Sultan Qaboos University (white)",
  "squ-vertical": "Sultan Qaboos University (vertical)",
  "squ-vertical-white": "Sultan Qaboos University (vertical, white)",
  "squ-college-of-engineering": "SQU College of Engineering",
  "squ-college-of-engineering-white": "SQU College of Engineering (white)",
  "college-of-engineering-emblem": "College of Engineering emblem",
} as const;
export type LogoId = keyof typeof LOGOS;

export const FONTS = {
  system: "system-ui,-apple-system,'Segoe UI',Tahoma,Arial,sans-serif",
  sans: "Arial,Helvetica,Tahoma,sans-serif",
  serif: "Georgia,'Times New Roman',serif",
  arabic: "Tahoma,'Segoe UI',Arial,sans-serif",
} as const;
export type FontId = keyof typeof FONTS;

/**
 * A bundled logo, an image uploaded with the Template Studio before the media library (served by
 * /v1/email/images/{id}), or a media library image (ADR 0043): its id and the URL of its web copy,
 * which Core sets from the library when saving. Emails load a library image from Core's public
 * /v1/media/{id}/web (ADR 0045: the store is private), whatever URL the design carries.
 */
export type ImageSource =
  | { kind: "logo"; logo: LogoId }
  | { kind: "upload"; id: string }
  | { kind: "media"; id: string; url: string };

/** A media library file (the same pattern as lib/media/types.ts MEDIA_FILE_URL). */
export const MEDIA_URL = MEDIA_FILE_URL;

export type Block =
  | {
      id: string;
      type: "heading";
      text: Localized;
      level: 1 | 2 | 3;
      color?: string;
      align?: Align;
      size?: number;
    }
  | {
      id: string;
      type: "text";
      text: Localized;
      color?: string;
      align?: Align;
      size?: number;
      weight?: 400 | 600 | 700;
    }
  | {
      id: string;
      type: "button";
      label: Localized;
      url: string;
      background?: string;
      color?: string;
      align?: Align;
      radius?: number;
    }
  | {
      id: string;
      type: "image";
      src: ImageSource;
      alt: Localized;
      width?: number;
      align?: Align;
      url?: string;
    }
  | {
      id: string;
      type: "divider";
      color?: string;
      thickness?: number;
      spacing?: number;
    }
  | { id: string; type: "spacer"; height: number };

export type BlockType = Block["type"];

export type Section =
  | {
      id: string;
      role: "header" | "body" | "footer";
      background?: string;
      padding?: number;
      blocks: Block[];
    }
  | { id: string; role: "header" | "footer"; shared: string };

export type Theme = {
  font: FontId;
  fontSize: number;
  textColor: string;
  linkColor: string;
  background: string;
  contentBackground: string;
};

export type Design = { version: 1; theme: Theme; sections: Section[] };

/**
 * The dynamic fields (ADR 0041; the event time, location, registration status and previous values
 * since ADR 0042). `{{name}}` is kept as an alias of recipientName.
 */
export const FIELDS = {
  recipientName: "Recipient's name",
  recipientEmail: "Recipient's email",
  committeeName: "Committee",
  teamName: "Team",
  eventName: "Event",
  eventDate: "Event date",
  eventTime: "Event time",
  eventLocation: "Event location",
  eventLink: "Event page link",
  registrationStatus: "Registration status",
  previousEventDate: "Previous event date",
  previousEventTime: "Previous event time",
  previousEventLocation: "Previous event location",
  projectName: "Project",
  projectDate: "Project date",
  certificateTitle: "Certificate title",
  certificateNumber: "Certificate number",
  certificateType: "Certificate type",
  certificateLink: "Certificate link",
  verificationLink: "Verification link",
  issueDate: "Issue date",
  customText: "Custom text",
} as const;
export type FieldKey = keyof typeof FIELDS;
export const FIELD_KEYS = Object.keys(FIELDS) as FieldKey[];
/** Fields that hold a link, so a button may point at them. */
export const LINK_FIELDS: FieldKey[] = [
  "certificateLink",
  "verificationLink",
  "eventLink",
];
export type FieldValues = Partial<Record<FieldKey, string | null>>;

export const DEFAULT_THEME: Theme = {
  font: "system",
  fontSize: 16,
  textColor: "#1f2937",
  linkColor: "#1d4ed8",
  background: "#f1f5f9",
  contentBackground: "#ffffff",
};

const LIMITS = {
  sections: 12,
  blocks: 80,
  text: 5000,
  label: 80,
  url: 2000,
};

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD = /\{\{\s*([A-Za-z]+)\s*\}\}/g;

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
const color = (value: unknown) =>
  typeof value === "string" && HEX.test(value)
    ? value.toLowerCase()
    : undefined;
const align = (value: unknown): Align | undefined =>
  value === "start" ||
  value === "left" ||
  value === "center" ||
  value === "right"
    ? value
    : undefined;
const text = (value: unknown, max: number) =>
  typeof value === "string"
    ? [...value.replace(/\r\n?/g, "\n")]
        .filter((ch) => {
          const code = ch.charCodeAt(0);
          return code === 9 || code === 10 || (code >= 32 && code !== 127);
        })
        .join("")
        .slice(0, max)
    : "";
const localized = (value: unknown, max: number): Localized => {
  const v = (value ?? {}) as Record<string, unknown>;
  return { en: text(v.en, max), ar: text(v.ar, max) };
};

/** A button or image link: https, mailto, or exactly one link field such as {{certificateLink}}. */
export function validLink(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > LIMITS.url) return false;
  const only = /^\{\{\s*([A-Za-z]+)\s*\}\}$/.exec(value);
  if (only) return (LINK_FIELDS as string[]).includes(only[1]);
  return safeHref(value) !== null;
}

function block(value: unknown): Block | null {
  if (!value || typeof value !== "object") return null;
  const b = value as Record<string, unknown>;
  const id = typeof b.id === "string" && ID.test(b.id) ? b.id : null;
  if (!id) return null;
  switch (b.type) {
    case "heading":
      return {
        id,
        type: "heading",
        text: localized(b.text, 300),
        level: b.level === 2 ? 2 : b.level === 3 ? 3 : 1,
        color: color(b.color),
        align: align(b.align),
        size: b.size === undefined ? undefined : clamp(b.size, 14, 40, 24),
      };
    case "text":
      return {
        id,
        type: "text",
        text: localized(b.text, LIMITS.text),
        color: color(b.color),
        align: align(b.align),
        size: b.size === undefined ? undefined : clamp(b.size, 11, 24, 16),
        weight: b.weight === 600 || b.weight === 700 ? b.weight : undefined,
      };
    case "button": {
      const url = text(b.url, LIMITS.url).trim();
      return {
        id,
        type: "button",
        label: localized(b.label, LIMITS.label),
        url: validLink(url) ? url : "",
        background: color(b.background),
        color: color(b.color),
        align: align(b.align),
        radius: b.radius === undefined ? undefined : clamp(b.radius, 0, 24, 6),
      };
    }
    case "image": {
      const s = (b.src ?? {}) as Record<string, unknown>;
      const src: ImageSource | null =
        s.kind === "logo" && typeof s.logo === "string" && s.logo in LOGOS
          ? { kind: "logo", logo: s.logo as LogoId }
          : s.kind === "upload" && typeof s.id === "string" && UUID.test(s.id)
            ? { kind: "upload", id: s.id.toLowerCase() }
            : s.kind === "media" &&
                typeof s.id === "string" &&
                UUID.test(s.id) &&
                typeof s.url === "string" &&
                MEDIA_URL.test(s.url)
              ? { kind: "media", id: s.id.toLowerCase(), url: s.url }
              : null;
      if (!src) return null;
      const url = text(b.url, LIMITS.url).trim();
      return {
        id,
        type: "image",
        src,
        alt: localized(b.alt, 200),
        width: clamp(b.width, 10, 100, 40),
        align: align(b.align),
        url: url && validLink(url) ? url : undefined,
      };
    }
    case "divider":
      return {
        id,
        type: "divider",
        color: color(b.color),
        thickness: clamp(b.thickness, 1, 6, 1),
        spacing: clamp(b.spacing, 0, 48, 16),
      };
    case "spacer":
      return { id, type: "spacer", height: clamp(b.height, 4, 96, 16) };
    default:
      return null;
  }
}

function section(value: unknown): Section | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Record<string, unknown>;
  const id = typeof s.id === "string" && ID.test(s.id) ? s.id : null;
  const role =
    s.role === "header" || s.role === "footer" || s.role === "body"
      ? s.role
      : null;
  if (!id || !role) return null;
  if (typeof s.shared === "string") {
    if (role === "body" || !UUID.test(s.shared)) return null;
    return { id, role, shared: s.shared.toLowerCase() };
  }
  const blocks = Array.isArray(s.blocks)
    ? s.blocks.map(block).filter((b): b is Block => b !== null)
    : [];
  return {
    id,
    role,
    background: color(s.background),
    padding: clamp(s.padding, 0, 64, 24),
    blocks,
  };
}

/**
 * The cleaned design, or null when it is not a design at all. Limits are enforced by trimming
 * (sections, blocks, text) so a saved design is always within bounds.
 */
export function parseDesign(value: unknown): Design | null {
  if (!value || typeof value !== "object") return null;
  const d = value as Record<string, unknown>;
  if (d.version !== 1 || !Array.isArray(d.sections)) return null;
  const t = (d.theme ?? {}) as Record<string, unknown>;
  const theme: Theme = {
    font:
      typeof t.font === "string" && t.font in FONTS
        ? (t.font as FontId)
        : DEFAULT_THEME.font,
    fontSize: clamp(t.fontSize, 12, 20, DEFAULT_THEME.fontSize),
    textColor: color(t.textColor) ?? DEFAULT_THEME.textColor,
    linkColor: color(t.linkColor) ?? DEFAULT_THEME.linkColor,
    background: color(t.background) ?? DEFAULT_THEME.background,
    contentBackground:
      color(t.contentBackground) ?? DEFAULT_THEME.contentBackground,
  };
  let budget = LIMITS.blocks;
  const sections: Section[] = [];
  for (const raw of d.sections.slice(0, LIMITS.sections)) {
    const s = section(raw);
    if (!s) continue;
    if ("blocks" in s) {
      s.blocks = s.blocks.slice(0, Math.max(0, budget));
      budget -= s.blocks.length;
    }
    sections.push(s);
  }
  return { version: 1, theme, sections };
}

/** Problems that block saving or publishing, in words the studio shows. */
export function designProblems(design: Design): string[] {
  const problems: string[] = [];
  if (!design.sections.some((s) => "blocks" in s && s.blocks.length))
    problems.push("Add at least one block.");
  for (const s of design.sections)
    if ("blocks" in s)
      for (const b of s.blocks)
        if (b.type === "button" && !b.url)
          problems.push(
            "Every button needs a link: https://…, mailto:… or a link field such as {{certificateLink}}."
          );
  return [...new Set(problems)];
}

/** Every {{field}} a design and its subjects use (unknown names included, to be reported). */
export function fieldsUsed(
  design: Design | null,
  extra: (string | null | undefined)[] = []
): string[] {
  const found = new Set<string>();
  const scan = (value: string | undefined | null) => {
    if (!value) return;
    for (const m of value.matchAll(FIELD))
      found.add(m[1] === "name" ? "recipientName" : m[1]);
  };
  extra.forEach(scan);
  for (const s of design?.sections ?? []) {
    if (!("blocks" in s)) continue;
    for (const b of s.blocks) {
      if (b.type === "heading" || b.type === "text") {
        scan(b.text.en);
        scan(b.text.ar);
      } else if (b.type === "button") {
        scan(b.label.en);
        scan(b.label.ar);
        scan(b.url);
      } else if (b.type === "image") scan(b.url);
    }
  }
  return [...found].sort();
}

export const unknownFields = (fields: string[]) =>
  fields.filter((f) => !(FIELD_KEYS as string[]).includes(f));

/** Fields a design uses that the sending context cannot supply. */
export const missingFields = (fields: string[], available: FieldKey[]) =>
  fields.filter((f) => !(available as string[]).includes(f));

/** Sample values for previews in the studio. */
export const SAMPLE_VALUES: Record<FieldKey, string> = {
  recipientName: "Sara Al-Balushi",
  recipientEmail: "sara@example.org",
  committeeName: "Media Committee",
  teamName: "Design Team",
  eventName: "Engineering Gathering",
  eventDate: "12 March 2027",
  eventTime: "6:00 pm",
  eventLocation: "College of Engineering, Hall 2",
  eventLink: "https://example.org/events/engineering-gathering",
  registrationStatus: "Confirmed",
  previousEventDate: "5 March 2027",
  previousEventTime: "4:00 pm",
  previousEventLocation: "Main Auditorium",
  projectName: "Solar Rover",
  projectDate: "May 2027",
  certificateTitle: "Certificate of Participation",
  certificateNumber: "ES-27-0142-K7QDX",
  certificateType: "Participation",
  certificateLink: "https://example.org/certificates",
  verificationLink: "https://example.org/certificates/verify/ES-27-0142-K7QDX",
  issueDate: "14 March 2027",
  customText: "Thank you for being part of the day.",
};

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

export const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const fieldValue = (values: FieldValues, name: string) => {
  const key = name === "name" ? "recipientName" : name;
  return (values as Record<string, string | null | undefined>)[key] ?? "";
};

/** Fills fields in plain text (no markup). */
export const fillText = (value: string, values: FieldValues) =>
  value.replace(FIELD, (_, name: string) => fieldValue(values, name));

const DETAIL_LINE = /^\s*\*\*[^*\n]+\*\*\s*\{\{\s*([A-Za-z]+)\s*\}\}\s*$/;

/**
 * The design without its empty details: a "**Date:** {{eventDate}}" line whose field has no value
 * is left out. For registration forms without an event (ADR 0047), which may have no date or place.
 */
export function withoutEmptyDetails(
  design: Design,
  values: { en: FieldValues; ar: FieldValues }
): Design {
  const clean = (text: string, v: FieldValues) =>
    text
      .split("\n")
      .filter((line) => {
        const field = DETAIL_LINE.exec(line)?.[1];
        return !field || fieldValue(v, field).trim() !== "";
      })
      .join("\n");
  return {
    ...design,
    sections: design.sections.map((s) =>
      "blocks" in s
        ? {
            ...s,
            blocks: s.blocks.map((b) =>
              b.type === "text"
                ? {
                    ...b,
                    text: {
                      en: clean(b.text.en, values.en),
                      ar: clean(b.text.ar, values.ar),
                    },
                  }
                : b
            ),
          }
        : s
    ),
  };
}

/** Inline markup on escaped text, then fields (their values escaped too). */
function inlineHtml(raw: string, values: FieldValues, linkColor: string) {
  const escaped = escapeHtml(raw)
    .replace(
      /\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g,
      (match, label: string, href: string) => {
        const unescaped = href
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">");
        const target = resolveLink(unescaped, values);
        return target
          ? `<a href="${escapeHtml(target)}" style="color:${linkColor};text-decoration:underline">${label}</a>`
          : match;
      }
    )
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/\n/g, "<br>");
  return escaped.replace(FIELD, (_, name: string) =>
    escapeHtml(fieldValue(values, name))
  );
}

function inlineText(raw: string, values: FieldValues) {
  return fillText(
    raw
      .replace(
        /\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g,
        (match, label: string, href: string) => {
          const target = resolveLink(href, values);
          return target
            ? `${label} (${target.replace(/^mailto:/i, "")})`
            : match;
        }
      )
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2"),
    values
  );
}

/** A link after its fields are filled: https or mailto, or null. */
export function resolveLink(raw: string, values: FieldValues): string | null {
  const filled = fillText(raw.trim(), values);
  return filled ? safeHref(filled) : null;
}

export type RenderOptions = {
  language: Language | "both";
  subject: string;
  values: FieldValues;
  /** Values for the Arabic text, where they differ (an Arabic committee name, custom text). */
  valuesAr?: FieldValues;
  /**
   * Where bundled logos and uploaded images are served from: Core's origin when sending, "" in the
   * dashboard preview, null when unknown (images are then left out rather than broken).
   */
  assetOrigin: string | null;
  unsubscribeUrl: string | null;
  /** Published header and footer sections, by template id. */
  shared?: Record<string, Section[]>;
  /** Society footer line; certificate emails and campaigns both carry it. */
  footerNote?: boolean;
};

/**
 * One block as the email shows it (a table row of escaped, inline-styled HTML), for the studio's
 * canvas: the same renderer as sending, so what is designed is what is sent.
 */
export function renderBlockRow(
  block: Block,
  lang: Language,
  theme: Theme,
  values: FieldValues,
  assetOrigin: string | null
): string {
  return blockHtml(block, lang, theme, {
    language: lang,
    subject: "",
    values,
    valuesAr: values,
    assetOrigin,
    unsubscribeUrl: null,
  });
}

/** Expanded sections (shared headers and footers resolved), for the studio's canvas. */
export function expandSections(
  design: Design,
  shared: Record<string, Section[]> = {}
) {
  return expand(design, shared);
}

/** Blocks with no language of their own: shown once in a shared header or footer (ADR 0043). */
const NEUTRAL = new Set<BlockType>(["image", "divider", "spacer"]);

const alignFor = (a: Align | undefined, lang: Language) =>
  !a || a === "start" ? (lang === "ar" ? "right" : "left") : a;

/** Where an image is loaded from; null when it needs Core's origin and that is unknown. */
export function imageUrl(src: ImageSource, origin: string | null) {
  if (origin === null) return null;
  return src.kind === "logo"
    ? `${origin}/certificates/logos/${src.logo}.png`
    : src.kind === "upload"
      ? `${origin}/v1/email/images/${src.id}`
      : `${origin}${mediaWebPath(src.id)}`;
}

function blockHtml(
  b: Block,
  lang: Language,
  theme: Theme,
  o: RenderOptions
): string {
  const dir = lang === "ar" ? "rtl" : "ltr";
  const values = lang === "ar" && o.valuesAr ? o.valuesAr : o.values;
  const font =
    lang === "ar" && theme.font !== "arabic"
      ? `${FONTS[theme.font]},Tahoma`
      : FONTS[theme.font];
  switch (b.type) {
    case "heading": {
      const content = b.text[lang].trim();
      if (!content) return "";
      const size = b.size ?? (b.level === 1 ? 26 : b.level === 2 ? 21 : 18);
      return `<tr><td dir="${dir}" style="padding:0 0 12px;text-align:${alignFor(b.align, lang)};font-family:${font};font-size:${size}px;line-height:1.3;font-weight:700;color:${b.color ?? theme.textColor}">${inlineHtml(content, values, theme.linkColor)}</td></tr>`;
    }
    case "text": {
      const content = b.text[lang].trim();
      if (!content) return "";
      const inner = inlineHtml(content, values, theme.linkColor);
      // A paragraph that is only an empty field (custom text left blank) leaves no gap.
      if (!inner.replace(/<br>/g, "").trim()) return "";
      return `<tr><td dir="${dir}" style="padding:0 0 16px;text-align:${alignFor(b.align, lang)};font-family:${font};font-size:${b.size ?? theme.fontSize}px;line-height:1.65;font-weight:${b.weight ?? 400};color:${b.color ?? theme.textColor}">${inner}</td></tr>`;
    }
    case "button": {
      const label = fillText(b.label[lang].trim(), values);
      const href = resolveLink(b.url, values);
      if (!label || !href) return "";
      const a = alignFor(b.align, lang);
      return `<tr><td dir="${dir}" align="${a}" style="padding:4px 0 20px;text-align:${a}"><table role="presentation" cellspacing="0" cellpadding="0" border="0" style="display:inline-table;border-collapse:separate"><tr><td style="border-radius:${b.radius ?? 6}px;background:${b.background ?? "#1d4ed8"}"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;font-family:${font};font-size:15px;font-weight:600;line-height:1.2;color:${b.color ?? "#ffffff"};text-decoration:none;border-radius:${b.radius ?? 6}px">${escapeHtml(label)}</a></td></tr></table></td></tr>`;
    }
    case "image": {
      const src = imageUrl(b.src, o.assetOrigin);
      if (src === null) return "";
      const a = alignFor(b.align, lang);
      const width = Math.round((552 * (b.width ?? 40)) / 100);
      const img = `<img src="${escapeHtml(src)}" width="${width}" alt="${escapeHtml(fillText(b.alt[lang], values))}" style="display:inline-block;width:${width}px;max-width:100%;height:auto;border:0">`;
      const href = b.url ? resolveLink(b.url, values) : null;
      return `<tr><td align="${a}" style="padding:0 0 16px;text-align:${a}">${href ? `<a href="${escapeHtml(href)}">${img}</a>` : img}</td></tr>`;
    }
    case "divider":
      return `<tr><td style="padding:${b.spacing ?? 16}px 0"><div style="border-top:${b.thickness ?? 1}px solid ${b.color ?? "#e2e8f0"};font-size:0;line-height:0">&nbsp;</div></td></tr>`;
    case "spacer":
      return `<tr><td style="height:${b.height}px;font-size:0;line-height:0">&nbsp;</td></tr>`;
  }
}

function blockText(b: Block, lang: Language, values: FieldValues): string {
  switch (b.type) {
    case "heading":
      return inlineText(b.text[lang].trim(), values).toUpperCase();
    case "text":
      return inlineText(b.text[lang].trim(), values);
    case "button": {
      const label = fillText(b.label[lang].trim(), values);
      const href = resolveLink(b.url, values);
      return label && href ? `${label}: ${href.replace(/^mailto:/i, "")}` : "";
    }
    case "divider":
      return "---";
    default:
      return "";
  }
}

export type Expanded = {
  role: "header" | "body" | "footer";
  background?: string;
  padding: number;
  blocks: Block[];
};

/** Sections with shared headers and footers resolved (one level; unknown references dropped). */
function expand(design: Design, shared: Record<string, Section[]> = {}) {
  const out: Expanded[] = [];
  for (const s of design.sections) {
    if ("shared" in s) {
      for (const inner of shared[s.shared] ?? [])
        if ("blocks" in inner)
          out.push({
            role: s.role,
            background: inner.background,
            padding: inner.padding ?? 24,
            blocks: inner.blocks,
          });
    } else
      out.push({
        role: s.role,
        background: s.background,
        padding: s.padding ?? 24,
        blocks: s.blocks,
      });
  }
  return out;
}

const FOOTER = {
  en: "You receive this email from the Engineering Society, Sultan Qaboos University.",
  ar: "تصلك هذه الرسالة من الجماعة الهندسية بجامعة السلطان قابوس.",
};

/**
 * One recipient's email. With both languages, headers and footers appear once (their text in both
 * languages) and the body appears in English, then in Arabic.
 */
export function renderDesign(
  design: Design,
  o: RenderOptions
): { subject: string; html: string; text: string } {
  const langs: Language[] = o.language === "both" ? ["en", "ar"] : [o.language];
  const theme = design.theme;
  const sections = expand(design, o.shared);
  const rows: string[] = [];
  const texts: string[] = [];
  const valuesOf = (lang: Language) =>
    lang === "ar" && o.valuesAr ? o.valuesAr : o.values;
  // A shared header or footer in both languages (ADR 0043) appears once: its images, dividers and
  // spacers once, and each text, heading and button in English then Arabic, each in its
  // direction. A body section is rendered for one language at a time.
  const sectionRows = (s: Expanded, list: Language[]) => {
    const inner = s.blocks
      .map((b) =>
        NEUTRAL.has(b.type)
          ? blockHtml(b, list[0], theme, o)
          : list.map((lang) => blockHtml(b, lang, theme, o)).join("")
      )
      .join("");
    if (!inner) return;
    rows.push(
      `<tr><td style="padding:${s.padding}px;background:${s.background ?? theme.contentBackground}"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${inner}</table></td></tr>`
    );
    texts.push(
      s.blocks
        .flatMap((b) =>
          NEUTRAL.has(b.type)
            ? [blockText(b, list[0], valuesOf(list[0]))]
            : list.map((lang) => blockText(b, lang, valuesOf(lang)))
        )
        .filter(Boolean)
        .join("\n\n")
    );
  };
  for (const s of sections.filter((x) => x.role === "header"))
    sectionRows(s, langs);
  for (const lang of langs) {
    const body = sections.filter((x) => x.role === "body");
    if (lang === "ar" && langs.length > 1 && body.length)
      rows.push(
        `<tr><td style="padding:0 24px;background:${theme.contentBackground}"><div style="border-top:1px solid #e2e8f0;font-size:0;line-height:0">&nbsp;</div></td></tr>`
      );
    for (const s of body) sectionRows(s, [lang]);
  }
  for (const s of sections.filter((x) => x.role === "footer"))
    sectionRows(s, langs);

  const unsubscribe = o.unsubscribeUrl
    ? `<br><a href="${escapeHtml(o.unsubscribeUrl)}" style="color:#64748b">Unsubscribe · إلغاء الاشتراك</a>`
    : "";
  const note =
    o.footerNote === false
      ? ""
      : `<tr><td style="padding:16px 24px 24px;font-family:${FONTS.system};font-size:12px;line-height:1.6;color:#64748b;text-align:center">${langs.map((l) => `<span dir="${l === "ar" ? "rtl" : "ltr"}">${escapeHtml(FOOTER[l])}</span>`).join("<br>")}${unsubscribe}</td></tr>`;
  const subject = fillText(o.subject, o.values)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  const lang = langs.length === 1 ? langs[0] : "en";
  const html = `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head><body style="margin:0;padding:0;background:${theme.background}"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${theme.background}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background:${theme.contentBackground};border-radius:8px;overflow:hidden">${rows.join("")}${note}</table></td></tr></table></body></html>`;
  const footerText = langs.map((l) => FOOTER[l]).join("\n");
  const text = [
    ...texts.filter(Boolean),
    footerText +
      (o.unsubscribeUrl
        ? `\nUnsubscribe · إلغاء الاشتراك: ${o.unsubscribeUrl}`
        : ""),
  ].join("\n\n---\n\n");
  return { subject, html, text };
}

let counter = 0;
/** A short id for a new section or block (unique within a design). */
export const newId = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

/** A blank design: a logo header, a heading and a paragraph, and a footer. */
export function blankDesign(): Design {
  return {
    version: 1,
    theme: { ...DEFAULT_THEME },
    sections: [
      {
        id: "header",
        role: "header",
        padding: 24,
        blocks: [
          {
            id: "logo",
            type: "image",
            src: { kind: "logo", logo: "engineering-society" },
            alt: { en: "Engineering Society", ar: "الجماعة الهندسية" },
            width: 30,
            align: "center",
          },
        ],
      },
      {
        id: "body",
        role: "body",
        padding: 32,
        blocks: [
          {
            id: "title",
            type: "heading",
            level: 1,
            text: {
              en: "Hello {{recipientName}},",
              ar: "مرحبًا {{recipientName}}،",
            },
          },
          {
            id: "intro",
            type: "text",
            text: { en: "Write your message here.", ar: "اكتب رسالتك هنا." },
          },
        ],
      },
    ],
  };
}

/**
 * The default certificate-delivery design (ADR 0041). Migration 0051 seeds the same document as
 * the published Society template "Certificate delivery"; tests keep the two identical.
 */
export const CERTIFICATE_DESIGN: Design = {
  version: 1,
  theme: {
    font: "system",
    fontSize: 16,
    textColor: "#1f2937",
    linkColor: "#1d4ed8",
    background: "#f1f5f9",
    contentBackground: "#ffffff",
  },
  sections: [
    {
      id: "header",
      role: "header",
      background: "#0f2a4a",
      padding: 24,
      blocks: [
        {
          id: "logo",
          type: "image",
          src: { kind: "logo", logo: "squ-college-of-engineering-white" },
          alt: {
            en: "Sultan Qaboos University, College of Engineering",
            ar: "جامعة السلطان قابوس، كلية الهندسة",
          },
          width: 60,
          align: "center",
        },
      ],
    },
    {
      id: "body",
      role: "body",
      padding: 32,
      blocks: [
        {
          id: "title",
          type: "heading",
          level: 1,
          text: { en: "Your certificate is ready", ar: "شهادتك جاهزة" },
        },
        {
          id: "greeting",
          type: "text",
          text: {
            en: "Dear {{recipientName}},\n\nThe {{committeeName}} has issued you the **{{certificateTitle}}**. Congratulations, and thank you for being part of the Engineering Society.",
            ar: "عزيزنا {{recipientName}}،\n\nأصدرت لك {{committeeName}} **{{certificateTitle}}**. نهنئك ونشكرك على مشاركتك مع الجماعة الهندسية.",
          },
        },
        {
          id: "button",
          type: "button",
          label: { en: "View your certificate", ar: "اعرض شهادتك" },
          url: "{{certificateLink}}",
          background: "#1d4ed8",
          color: "#ffffff",
          align: "start",
          radius: 6,
        },
        {
          id: "details",
          type: "text",
          size: 14,
          color: "#475569",
          text: {
            en: "Certificate number: {{certificateNumber}}\nIssued on {{issueDate}}. Anyone can check it at {{verificationLink}}",
            ar: "رقم الشهادة: {{certificateNumber}}\nتاريخ الإصدار: {{issueDate}}. يمكن لأي شخص التحقق منها عبر {{verificationLink}}",
          },
        },
      ],
    },
  ],
};
