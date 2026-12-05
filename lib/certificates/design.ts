// The certificate design document (ADR 0033): what the React Konva studio edits, what a template
// version freezes, and what the PDF renderer draws. Pure and shared by the browser and the server,
// so the editor and the PDF read every element the same way. Units are PDF points on an A4 page;
// every element has a top-left origin (x, y) and rotates clockwise about it, like Konva nodes.

import { MEDIA_FILE_URL } from "@/lib/media/types";

export const PAGE = {
  landscape: { width: 842, height: 595 },
  portrait: { width: 595, height: 842 },
} as const;
export type Orientation = keyof typeof PAGE;

export const CATEGORIES = [
  ["participation", "Participation"],
  ["attendance", "Attendance"],
  ["completion", "Completion"],
  ["appreciation", "Appreciation"],
  ["achievement", "Achievement"],
  ["recognition", "Recognition"],
  ["other", "Other"],
] as const;
export type Category = (typeof CATEGORIES)[number][0];
/** The printed certificate type, as the database writes it (private.cert_category_label). */
export const CATEGORY_TITLES: Record<string, { en: string; ar: string }> = {
  participation: { en: "Certificate of Participation", ar: "شهادة مشاركة" },
  attendance: { en: "Certificate of Attendance", ar: "شهادة حضور" },
  completion: { en: "Certificate of Completion", ar: "شهادة إتمام" },
  appreciation: { en: "Certificate of Appreciation", ar: "شهادة تقدير" },
  achievement: { en: "Certificate of Achievement", ar: "شهادة إنجاز" },
  recognition: { en: "Certificate of Recognition", ar: "شهادة تكريم" },
  other: { en: "Certificate", ar: "شهادة" },
};

/** Bundled fonts (SIL Open Font License, public/certificates/fonts). */
export const FONTS = {
  Inter: {
    label: "Inter (sans)",
    files: { regular: "inter-regular.ttf", bold: "inter-bold.ttf" },
    arabic: false,
  },
  "Playfair Display": {
    label: "Playfair Display (serif)",
    files: { regular: "playfair-regular.ttf", bold: "playfair-bold.ttf" },
    arabic: false,
  },
  "Great Vibes": {
    label: "Great Vibes (script)",
    files: {
      regular: "great-vibes-regular.ttf",
      bold: "great-vibes-regular.ttf",
    },
    arabic: false,
  },
  Cairo: {
    label: "Cairo (Arabic and Latin)",
    files: { regular: "cairo-regular.ttf", bold: "cairo-bold.ttf" },
    arabic: true,
  },
  "Noto Naskh Arabic": {
    label: "Noto Naskh Arabic",
    files: {
      regular: "noto-naskh-arabic-regular.ttf",
      bold: "noto-naskh-arabic-bold.ttf",
    },
    arabic: true,
  },
  Amiri: {
    label: "Amiri (classic Arabic)",
    files: { regular: "amiri-regular.ttf", bold: "amiri-bold.ttf" },
    arabic: true,
  },
} as const;
export type FontFamily = keyof typeof FONTS;
export const FONT_FAMILIES = Object.keys(FONTS) as FontFamily[];
/** Arabic text in a Latin-only family falls back to this, in the editor and in the PDF alike. */
export const ARABIC_FALLBACK: FontFamily = "Noto Naskh Arabic";
/** The CSS family list the editor gives the canvas: the family, then the Arabic fallback. */
export const cssFontFamily = (family: FontFamily) =>
  FONTS[family].arabic ? `"${family}"` : `"${family}", "${ARABIC_FALLBACK}"`;

/** Bundled logos (public/certificates/logos), the only images besides a template's background. */
export const LOGOS = {
  "engineering-society": {
    label: "Engineering Society",
    file: "engineering-society.png",
    ratio: 900 / 866,
  },
  "squ-horizontal": {
    label: "SQU (horizontal)",
    file: "squ-horizontal.png",
    ratio: 1600 / 558,
  },
  "squ-horizontal-white": {
    label: "SQU (horizontal, white)",
    file: "squ-horizontal-white.png",
    ratio: 1600 / 558,
  },
  "squ-vertical": {
    label: "SQU (vertical)",
    file: "squ-vertical.png",
    ratio: 1100 / 719,
  },
  "squ-vertical-white": {
    label: "SQU (vertical, white)",
    file: "squ-vertical-white.png",
    ratio: 1100 / 719,
  },
  "squ-college-of-engineering": {
    label: "SQU · College of Engineering",
    file: "squ-college-of-engineering.png",
    ratio: 1800 / 603,
  },
  "squ-college-of-engineering-white": {
    label: "SQU · College of Engineering (white)",
    file: "squ-college-of-engineering-white.png",
    ratio: 1800 / 603,
  },
  "college-of-engineering-emblem": {
    label: "College of Engineering emblem (small)",
    file: "college-of-engineering-emblem.png",
    ratio: 200 / 220,
  },
} as const;
export type LogoId = keyof typeof LOGOS;
export const LOGO_IDS = Object.keys(LOGOS) as LogoId[];

/** Dynamic fields, written {{key}} inside any text element. */
export const FIELDS = [
  ["recipientName", "Recipient name", "Amal Al-Harthy"],
  ["certificateTitle", "Certificate title", "Certificate of Attendance"],
  ["certificateType", "Certificate type", "Certificate of Attendance"],
  ["certificateTypeAr", "Certificate type (Arabic)", "شهادة حضور"],
  ["activityName", "Event or project name", "Renewable Energy Workshop"],
  ["activityDate", "Event or project date", "24 November 2026"],
  ["activityDateAr", "Event or project date (Arabic)", "٢٤ نوفمبر ٢٠٢٦"],
  ["committeeName", "Organizing committee", "Technical Committee"],
  ["issueDate", "Issue date", "25 November 2026"],
  ["issueDateAr", "Issue date (Arabic)", "٢٥ نوفمبر ٢٠٢٦"],
  ["certificateNumber", "Certificate number", "ES-26-0142-K7QDX"],
  ["signatoryName", "Authorized signatory", "Dr. Salim Al-Busaidi"],
  ["signatoryTitle", "Signatory title", "President, Engineering Society"],
  ["customText", "Custom text", "for outstanding contribution"],
  ["role", "Recipient role", "Attendee"],
] as const;
export type FieldKey = (typeof FIELDS)[number][0];
export const FIELD_KEYS = FIELDS.map((f) => f[0]) as FieldKey[];
export const SAMPLE_VALUES = Object.fromEntries(
  FIELDS.map((f) => [f[0], f[2]])
) as Record<FieldKey, string>;
const TOKEN = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

type Base = {
  id: string;
  name?: string;
  x: number;
  y: number;
  rotation: number;
  opacity: number;
  locked?: boolean;
  hidden?: boolean;
};
export type RectElement = Base & {
  type: "rect";
  width: number;
  height: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  cornerRadius: number;
  dash: boolean;
};
export type EllipseElement = Base & {
  type: "ellipse";
  width: number;
  height: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
};
/** Any polygon, star, ribbon or open polyline: points are 0..1 fractions of the element's box. */
export type PolygonElement = Base & {
  type: "polygon";
  width: number;
  height: number;
  points: number[];
  closed: boolean;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
};
export type LineElement = Base & {
  type: "line";
  width: number;
  stroke: string;
  strokeWidth: number;
  dash: boolean;
};
export type TextElement = Base & {
  type: "text";
  width: number;
  text: string;
  fontFamily: FontFamily;
  fontSize: number;
  bold: boolean;
  underline: boolean;
  fill: string;
  align: "left" | "center" | "right";
  lineHeight: number;
  letterSpacing: number;
  direction: "ltr" | "rtl";
};
export type ImageElement = Base & {
  type: "image";
  width: number;
  height: number;
  src: LogoId;
};
/**
 * An image from the shared media library (ADR 0043): a logo, photo, frame, signature or graphic.
 * The URL is the library's original file, which Core sets from the library when saving.
 */
export type MediaRef = { id: string; url: string };
export type MediaElement = Base & {
  type: "media";
  width: number;
  height: number;
  asset: MediaRef;
};
export type QrElement = Base & {
  type: "qr";
  size: number;
  fill: string;
  background: string | null;
};
export type DesignElement =
  | RectElement
  | EllipseElement
  | PolygonElement
  | LineElement
  | TextElement
  | ImageElement
  | MediaElement
  | QrElement;

export type Background = {
  color: string;
  gradient: { from: string; to: string; angle: number } | null;
  /** A key in the event-image bucket (certificate-backgrounds/…), stored with the template. */
  imageKey: string | null;
  /** Or a media library image (ADR 0043); a design has one or the other. */
  imageAsset?: MediaRef | null;
  imageFit: "cover" | "contain" | "stretch";
};
export type Design = {
  version: 1;
  page: { size: "A4"; orientation: Orientation };
  background: Background;
  elements: DesignElement[];
};

// ------------------------------------------------------------------------------------------------
// Validation: everything saved or rendered passes through here.
// ------------------------------------------------------------------------------------------------
const COLOR = /^#[0-9a-fA-F]{6}$/;
const BACKGROUND_KEY = /^certificate-backgrounds\/[0-9a-f-]{36}\.(png|jpg)$/;
const num = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(max, Math.max(min, v))
    : fallback;
const color = (v: unknown, fallback: string | null) =>
  typeof v === "string" && COLOR.test(v) ? v.toLowerCase() : fallback;
const bool = (v: unknown) => v === true;
const MAX = 3000;

function base(v: Record<string, unknown>, index: number): Base | null {
  const id =
    typeof v.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v.id)
      ? v.id
      : `el-${index}`;
  return {
    id,
    ...(typeof v.name === "string" && v.name.length <= 60
      ? { name: v.name }
      : {}),
    x: num(v.x, -MAX, MAX, 0),
    y: num(v.y, -MAX, MAX, 0),
    rotation: num(v.rotation, -360, 360, 0),
    opacity: num(v.opacity, 0, 1, 1),
    ...(v.locked === true ? { locked: true } : {}),
    ...(v.hidden === true ? { hidden: true } : {}),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function mediaRef(value: unknown): MediaRef | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" &&
    UUID.test(v.id) &&
    typeof v.url === "string" &&
    MEDIA_FILE_URL.test(v.url)
    ? { id: v.id.toLowerCase(), url: v.url }
    : null;
}

function element(raw: unknown, index: number): DesignElement | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  const b = base(v, index);
  if (!b) return null;
  switch (v.type) {
    case "rect":
      return {
        ...b,
        type: "rect",
        width: num(v.width, 1, MAX, 100),
        height: num(v.height, 1, MAX, 60),
        fill: color(v.fill, null),
        stroke: color(v.stroke, null),
        strokeWidth: num(v.strokeWidth, 0, 60, 0),
        cornerRadius: num(v.cornerRadius, 0, 500, 0),
        dash: bool(v.dash),
      };
    case "ellipse":
      return {
        ...b,
        type: "ellipse",
        width: num(v.width, 1, MAX, 80),
        height: num(v.height, 1, MAX, 80),
        fill: color(v.fill, null),
        stroke: color(v.stroke, null),
        strokeWidth: num(v.strokeWidth, 0, 60, 0),
      };
    case "polygon": {
      const points = Array.isArray(v.points)
        ? v.points
            .filter((p) => typeof p === "number" && Number.isFinite(p))
            .map((p) => Math.min(1, Math.max(0, p)))
        : [];
      if (points.length < 4 || points.length % 2 || points.length > 400)
        return null;
      return {
        ...b,
        type: "polygon",
        width: num(v.width, 1, MAX, 80),
        height: num(v.height, 1, MAX, 80),
        points,
        closed: v.closed !== false,
        fill: color(v.fill, null),
        stroke: color(v.stroke, null),
        strokeWidth: num(v.strokeWidth, 0, 60, 0),
      };
    }
    case "line":
      return {
        ...b,
        type: "line",
        width: num(v.width, 1, MAX, 200),
        stroke: color(v.stroke, "#1f2937")!,
        strokeWidth: num(v.strokeWidth, 0.25, 60, 1),
        dash: bool(v.dash),
      };
    case "text": {
      if (typeof v.text !== "string" || v.text.length > 2000) return null;
      const family =
        typeof v.fontFamily === "string" && v.fontFamily in FONTS
          ? (v.fontFamily as FontFamily)
          : "Inter";
      return {
        ...b,
        type: "text",
        width: num(v.width, 10, MAX, 300),
        text: v.text.replace(
          /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,
          ""
        ),
        fontFamily: family,
        fontSize: num(v.fontSize, 4, 300, 18),
        bold: bool(v.bold),
        underline: bool(v.underline),
        fill: color(v.fill, "#111827")!,
        align: v.align === "center" || v.align === "right" ? v.align : "left",
        lineHeight: num(v.lineHeight, 0.8, 3, 1.2),
        letterSpacing: num(v.letterSpacing, -5, 40, 0),
        direction: v.direction === "rtl" ? "rtl" : "ltr",
      };
    }
    case "image":
      if (typeof v.src !== "string" || !(v.src in LOGOS)) return null;
      return {
        ...b,
        type: "image",
        width: num(v.width, 4, MAX, 120),
        height: num(v.height, 4, MAX, 120),
        src: v.src as LogoId,
      };
    case "media": {
      const asset = mediaRef(v.asset);
      if (!asset) return null;
      return {
        ...b,
        type: "media",
        width: num(v.width, 4, MAX, 160),
        height: num(v.height, 4, MAX, 120),
        asset,
      };
    }
    case "qr":
      return {
        ...b,
        type: "qr",
        size: num(v.size, 24, 600, 90),
        fill: color(v.fill, "#111827")!,
        background: color(v.background, "#ffffff"),
      };
    default:
      return null;
  }
}

/** A clean design, or null when the value is not one (unknown types and bad values are dropped). */
export function parseDesign(value: unknown): Design | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return null;
  const page = v.page as Record<string, unknown> | undefined;
  const orientation: Orientation =
    page?.orientation === "portrait" ? "portrait" : "landscape";
  const bg = (v.background ?? {}) as Record<string, unknown>;
  const gradient = bg.gradient as Record<string, unknown> | null | undefined;
  const elements = Array.isArray(v.elements)
    ? v.elements
        .slice(0, 400)
        .map(element)
        .filter((e): e is DesignElement => e !== null)
    : [];
  // Ids must be unique within a design.
  const seen = new Set<string>();
  for (const [i, e] of elements.entries()) {
    if (seen.has(e.id)) e.id = `${e.id}-${i}`;
    seen.add(e.id);
  }
  return {
    version: 1,
    page: { size: "A4", orientation },
    background: {
      color: color(bg.color, "#ffffff")!,
      gradient:
        gradient &&
        typeof gradient === "object" &&
        color(gradient.from, null) &&
        color(gradient.to, null)
          ? {
              from: color(gradient.from, "#ffffff")!,
              to: color(gradient.to, "#ffffff")!,
              angle: num(gradient.angle, 0, 360, 90),
            }
          : null,
      imageKey:
        !mediaRef(bg.imageAsset) &&
        typeof bg.imageKey === "string" &&
        BACKGROUND_KEY.test(bg.imageKey)
          ? bg.imageKey
          : null,
      // Present only for a library background, so earlier designs stay as they were.
      ...(mediaRef(bg.imageAsset)
        ? { imageAsset: mediaRef(bg.imageAsset) }
        : {}),
      imageFit:
        bg.imageFit === "contain" || bg.imageFit === "stretch"
          ? bg.imageFit
          : "cover",
    },
    elements,
  };
}

// ------------------------------------------------------------------------------------------------
// Fields
// ------------------------------------------------------------------------------------------------
/** Every field a design uses, in order of first use. */
export function usedFields(design: Design): FieldKey[] {
  const out: FieldKey[] = [];
  for (const e of design.elements)
    if (e.type === "text" && !e.hidden)
      for (const m of e.text.matchAll(TOKEN))
        if (
          (FIELD_KEYS as string[]).includes(m[1]) &&
          !out.includes(m[1] as FieldKey)
        )
          out.push(m[1] as FieldKey);
  return out;
}

/** Unknown {{tokens}}: probably typos, shown in the studio before publishing. */
export function unknownTokens(design: Design): string[] {
  const out = new Set<string>();
  for (const e of design.elements)
    if (e.type === "text")
      for (const m of e.text.matchAll(TOKEN))
        if (!(FIELD_KEYS as string[]).includes(m[1])) out.add(m[1]);
  return [...out];
}

export function fillTokens(
  text: string,
  values: Partial<Record<FieldKey, string>>
) {
  return text.replace(TOKEN, (whole, key: string) =>
    (FIELD_KEYS as string[]).includes(key)
      ? (values[key as FieldKey] ?? "")
      : whole
  );
}

/** Fields a design uses that would print empty with these values. */
export function missingFields(
  design: Design,
  values: Partial<Record<FieldKey, string>>
): FieldKey[] {
  return usedFields(design).filter((k) => !values[k]?.trim());
}

const ROLE_LABELS: Record<string, string> = {
  attendee: "Attendee",
  participant: "Participant",
  organizer: "Organizer",
  volunteer: "Volunteer",
  speaker: "Speaker",
  leader: "Project leader",
  member: "Project member",
  contributor: "Contributor",
  recipient: "Recipient",
};

function formatDate(iso: string | undefined, locale: "en" | "ar") {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const date = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(
    locale === "ar" ? "ar-OM-u-nu-arab" : "en-GB",
    { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
  ).format(date);
}

/** The printed values of a certificate's frozen fields (dates formatted in English and Arabic). */
export function fieldValues(
  fields: Record<string, unknown>,
  number: string
): Record<FieldKey, string> {
  const s = (k: string) =>
    typeof fields[k] === "string" ? (fields[k] as string) : "";
  return {
    recipientName: s("recipientName"),
    certificateTitle: s("certificateTitle"),
    certificateType: s("certificateType"),
    certificateTypeAr: s("certificateTypeAr"),
    activityName: s("activityName"),
    activityDate: formatDate(s("activityDate"), "en"),
    activityDateAr: formatDate(s("activityDate"), "ar"),
    committeeName: s("committeeName"),
    issueDate: formatDate(s("issueDate"), "en"),
    issueDateAr: formatDate(s("issueDate"), "ar"),
    certificateNumber: number,
    signatoryName: s("signatoryName"),
    signatoryTitle: s("signatoryTitle"),
    customText: s("customText"),
    role: ROLE_LABELS[s("role")] ?? "",
  };
}

export const ROLES = ROLE_LABELS;

/** The public verification address a certificate's QR encodes. */
export function verificationUrl(origin: string, number: string) {
  return `${origin.replace(/\/+$/, "")}/certificates/verify/${encodeURIComponent(number)}`;
}

// ------------------------------------------------------------------------------------------------
// Geometry shared by the editor and the PDF
// ------------------------------------------------------------------------------------------------
/** A linear gradient across a w×h box at an angle (0: left→right, 90: top→bottom). */
export function gradientLine(angle: number, w: number, h: number) {
  const r = (angle * Math.PI) / 180;
  const dx = Math.cos(r);
  const dy = Math.sin(r);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  return {
    x1: w / 2 - dx * half,
    y1: h / 2 - dy * half,
    x2: w / 2 + dx * half,
    y2: h / 2 + dy * half,
  };
}

/** Where a background image goes on the page for its fit. */
export function fitBox(
  fit: Background["imageFit"],
  iw: number,
  ih: number,
  pw: number,
  ph: number
) {
  if (fit === "stretch") return { x: 0, y: 0, width: pw, height: ph };
  const scale =
    fit === "cover" ? Math.max(pw / iw, ph / ih) : Math.min(pw / iw, ph / ih);
  const width = iw * scale;
  const height = ih * scale;
  return { x: (pw - width) / 2, y: (ph - height) / 2, width, height };
}

function regular(sides: number, rotate = -90) {
  const out: number[] = [];
  for (let i = 0; i < sides; i++) {
    const a = ((rotate + (360 / sides) * i) * Math.PI) / 180;
    out.push(0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a));
  }
  return out;
}
function star(points: number, inner: number) {
  const out: number[] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((-90 + (180 / points) * i) * Math.PI) / 180;
    const r = i % 2 ? inner / 2 : 0.5;
    out.push(0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a));
  }
  return out;
}
const round = (p: number[]) => p.map((n) => Math.round(n * 10000) / 10000);

/** Built-in shapes as normalized polygons. */
export const POLYGONS = {
  triangle: { label: "Triangle", points: [0.5, 0, 1, 1, 0, 1], closed: true },
  diamond: {
    label: "Diamond",
    points: [0.5, 0, 1, 0.5, 0.5, 1, 0, 0.5],
    closed: true,
  },
  pentagon: { label: "Pentagon", points: round(regular(5)), closed: true },
  hexagon: { label: "Hexagon", points: round(regular(6, 0)), closed: true },
  octagon: { label: "Octagon", points: round(regular(8, 22.5)), closed: true },
  star: { label: "Star", points: round(star(5, 0.45)), closed: true },
  sparkle: { label: "Sparkle", points: round(star(4, 0.3)), closed: true },
  seal: { label: "Seal", points: round(star(24, 0.86)), closed: true },
  ribbon: {
    label: "Ribbon",
    points: [0, 0, 1, 0, 0.88, 0.5, 1, 1, 0, 1, 0.12, 0.5],
    closed: true,
  },
  banner: {
    label: "Banner tail",
    points: [0, 0, 1, 0, 1, 1, 0.5, 0.78, 0, 1],
    closed: true,
  },
  chevron: {
    label: "Chevron",
    points: [0, 0, 0.6, 0, 1, 0.5, 0.6, 1, 0, 1, 0.4, 0.5],
    closed: true,
  },
  arrow: {
    label: "Arrow",
    points: [0, 0.3, 0.65, 0.3, 0.65, 0, 1, 0.5, 0.65, 1, 0.65, 0.7, 0, 0.7],
    closed: true,
  },
  zigzag: {
    label: "Zigzag line",
    points: [
      0, 1, 0.125, 0, 0.25, 1, 0.375, 0, 0.5, 1, 0.625, 0, 0.75, 1, 0.875, 0, 1,
      1,
    ],
    closed: false,
  },
  wave: {
    label: "Wave line",
    points: round(
      Array.from({ length: 33 }, (_, i) => [
        i / 32,
        0.5 + 0.5 * Math.sin((i / 32) * Math.PI * 4),
      ]).flat()
    ),
    closed: false,
  },
} as const;
export type PolygonPreset = keyof typeof POLYGONS;

// ------------------------------------------------------------------------------------------------
// Starting points
// ------------------------------------------------------------------------------------------------
let seq = 0;
export const newId = () =>
  `el-${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const t = (
  o: Partial<TextElement> & Pick<TextElement, "x" | "y" | "width" | "text">
): TextElement => ({
  id: newId(),
  type: "text",
  rotation: 0,
  opacity: 1,
  fontFamily: "Inter",
  fontSize: 16,
  bold: false,
  underline: false,
  fill: "#1f2937",
  align: "center",
  lineHeight: 1.25,
  letterSpacing: 0,
  direction: "ltr",
  ...o,
});

/** A blank page, or one of the starter layouts a non-technical designer can adapt. */
export function starterDesign(
  kind: "blank" | "classic" | "modern" | "bilingual",
  orientation: Orientation = "landscape"
): Design {
  const { width: W, height: H } = PAGE[orientation];
  const base: Design = {
    version: 1,
    page: { size: "A4", orientation },
    background: {
      color: "#ffffff",
      gradient: null,
      imageKey: null,
      imageFit: "cover",
    },
    elements: [],
  };
  if (kind === "blank") return base;
  const logo = (
    src: LogoId,
    x: number,
    y: number,
    h: number
  ): ImageElement => ({
    id: newId(),
    type: "image",
    src,
    x,
    y,
    width: h * LOGOS[src].ratio,
    height: h,
    rotation: 0,
    opacity: 1,
  });
  const border = (
    inset: number,
    stroke: string,
    strokeWidth: number,
    name: string
  ): RectElement => ({
    id: newId(),
    name,
    type: "rect",
    x: inset,
    y: inset,
    width: W - inset * 2,
    height: H - inset * 2,
    rotation: 0,
    opacity: 1,
    fill: null,
    stroke,
    strokeWidth,
    cornerRadius: 0,
    dash: false,
  });
  const line = (
    x: number,
    y: number,
    width: number,
    stroke: string
  ): LineElement => ({
    id: newId(),
    type: "line",
    x,
    y,
    width,
    rotation: 0,
    opacity: 1,
    stroke,
    strokeWidth: 0.75,
    dash: false,
  });
  const qr: QrElement = {
    id: newId(),
    type: "qr",
    x: W - 118,
    y: H - 118,
    size: 70,
    rotation: 0,
    opacity: 1,
    fill: "#1f2937",
    background: "#ffffff",
  };
  const number = t({
    x: W - 260,
    y: H - 42,
    width: 210,
    text: "{{certificateNumber}}",
    fontSize: 8,
    align: "right",
    fill: "#6b7280",
  });
  if (kind === "classic")
    return {
      ...base,
      background: { ...base.background, color: "#fffdf7" },
      elements: [
        border(18, "#b8860b", 3, "Outer frame"),
        border(28, "#b8860b", 0.75, "Inner frame"),
        logo("squ-college-of-engineering", W / 2 - 150, 44, 100),
        t({
          x: 60,
          y: 158,
          width: W - 120,
          text: "{{certificateTitle}}",
          fontFamily: "Playfair Display",
          fontSize: 34,
          bold: true,
          fill: "#1f2937",
        }),
        t({
          x: 60,
          y: 212,
          width: W - 120,
          text: "This certificate is proudly presented to",
          fontSize: 13,
          fill: "#4b5563",
        }),
        t({
          x: 60,
          y: 238,
          width: W - 120,
          text: "{{recipientName}}",
          fontFamily: "Great Vibes",
          fontSize: 44,
          fill: "#8b6508",
        }),
        line(W / 2 - 170, 300, 340, "#b8860b"),
        t({
          x: 90,
          y: 316,
          width: W - 180,
          text: "for taking part in {{activityName}}, organized by the {{committeeName}} on {{activityDate}}.",
          fontSize: 13,
          lineHeight: 1.5,
          fill: "#374151",
        }),
        line(110, H - 108, 190, "#374151"),
        t({
          x: 90,
          y: H - 100,
          width: 230,
          text: "{{signatoryName}}",
          fontSize: 11,
          bold: true,
        }),
        t({
          x: 90,
          y: H - 84,
          width: 230,
          text: "{{signatoryTitle}}",
          fontSize: 9,
          fill: "#6b7280",
        }),
        logo("engineering-society", W / 2 - 30, H - 122, 60),
        t({
          x: W / 2 + 60,
          y: H - 100,
          width: 200,
          text: "Issued {{issueDate}}",
          fontSize: 10,
          fill: "#6b7280",
          align: "left",
        }),
        qr,
        number,
      ],
    };
  if (kind === "modern")
    return {
      ...base,
      background: { ...base.background, color: "#ffffff" },
      elements: [
        {
          id: newId(),
          name: "Side band",
          type: "rect",
          x: 0,
          y: 0,
          width: 150,
          height: H,
          rotation: 0,
          opacity: 1,
          fill: "#1f4ac2",
          stroke: null,
          strokeWidth: 0,
          cornerRadius: 0,
          dash: false,
        },
        {
          id: newId(),
          name: "Accent",
          type: "polygon",
          x: 110,
          y: 0,
          width: 80,
          height: H,
          rotation: 0,
          opacity: 1,
          points: [0, 0, 0.5, 0, 0, 1],
          closed: true,
          fill: "#d4a017",
          stroke: null,
          strokeWidth: 0,
        },
        logo("engineering-society", 35, 40, 80),
        logo("squ-horizontal", W - 230, 36, 64),
        t({
          x: 210,
          y: 130,
          width: W - 260,
          text: "{{certificateTitle}}",
          fontSize: 30,
          bold: true,
          fill: "#1f4ac2",
          align: "left",
        }),
        t({
          x: 210,
          y: 190,
          width: W - 260,
          text: "Presented to",
          fontSize: 12,
          fill: "#6b7280",
          align: "left",
        }),
        t({
          x: 210,
          y: 210,
          width: W - 260,
          text: "{{recipientName}}",
          fontFamily: "Playfair Display",
          fontSize: 38,
          bold: true,
          fill: "#111827",
          align: "left",
        }),
        t({
          x: 210,
          y: 276,
          width: W - 280,
          text: "{{activityName}} · {{activityDate}}",
          fontSize: 14,
          fill: "#374151",
          align: "left",
        }),
        t({
          x: 210,
          y: 300,
          width: W - 280,
          text: "{{committeeName}}",
          fontSize: 12,
          fill: "#6b7280",
          align: "left",
        }),
        line(210, H - 110, 200, "#1f4ac2"),
        t({
          x: 210,
          y: H - 102,
          width: 260,
          text: "{{signatoryName}}",
          fontSize: 11,
          bold: true,
          align: "left",
        }),
        t({
          x: 210,
          y: H - 86,
          width: 260,
          text: "{{signatoryTitle}}",
          fontSize: 9,
          fill: "#6b7280",
          align: "left",
        }),
        qr,
        number,
      ],
    };
  return {
    ...base,
    background: {
      color: "#ffffff",
      gradient: { from: "#ffffff", to: "#eef2ff", angle: 90 },
      imageKey: null,
      imageFit: "cover",
    },
    elements: [
      border(16, "#1f4ac2", 2, "Frame"),
      logo("squ-college-of-engineering", 40, 34, 70),
      logo("engineering-society", W - 110, 30, 72),
      t({
        x: 60,
        y: 130,
        width: W - 120,
        text: "{{certificateTypeAr}}",
        fontFamily: "Amiri",
        fontSize: 32,
        bold: true,
        fill: "#1f4ac2",
        direction: "rtl",
      }),
      t({
        x: 60,
        y: 176,
        width: W - 120,
        text: "{{certificateTitle}}",
        fontFamily: "Playfair Display",
        fontSize: 22,
        fill: "#1f2937",
      }),
      t({
        x: 60,
        y: 222,
        width: W - 120,
        text: "{{recipientName}}",
        fontFamily: "Cairo",
        fontSize: 34,
        bold: true,
        fill: "#111827",
      }),
      t({
        x: 80,
        y: 284,
        width: W - 160,
        text: "تقديرًا لمشاركته في {{activityName}} بتاريخ {{activityDateAr}}",
        fontFamily: "Cairo",
        fontSize: 15,
        fill: "#374151",
        direction: "rtl",
      }),
      t({
        x: 80,
        y: 316,
        width: W - 160,
        text: "In recognition of taking part in {{activityName}} on {{activityDate}}",
        fontSize: 13,
        fill: "#374151",
      }),
      line(W / 2 - 110, H - 112, 220, "#1f4ac2"),
      t({
        x: W / 2 - 160,
        y: H - 104,
        width: 320,
        text: "{{signatoryName}}",
        fontSize: 11,
        bold: true,
      }),
      t({
        x: W / 2 - 160,
        y: H - 88,
        width: 320,
        text: "{{signatoryTitle}}",
        fontSize: 9,
        fill: "#6b7280",
      }),
      qr,
      number,
    ],
  };
}
