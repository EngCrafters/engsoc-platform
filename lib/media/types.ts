// The media library's shapes and labels (ADR 0043). Client-safe: the pickers and the storage page
// use them.

export const MEDIA_CATEGORIES = [
  "logo",
  "photo",
  "background",
  "frame",
  "signature",
  "graphic",
  "header",
  "other",
] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<MediaCategory, string> = {
  logo: "Logos",
  photo: "Photos",
  background: "Backgrounds",
  frame: "Frames",
  signature: "Signatures",
  graphic: "Decorative graphics",
  header: "Email headers",
  other: "Other",
};

export const FORMAT_LABELS = {
  png: "PNG",
  jpeg: "JPEG",
  webp: "WebP",
  svg: "SVG (converted to PNG)",
} as const;
export type MediaFormat = keyof typeof FORMAT_LABELS;

export type MediaAsset = {
  id: string;
  name: string;
  category: MediaCategory;
  storage: "blob" | "test" | "supabase";
  mime: "image/png" | "image/jpeg";
  sourceFormat: MediaFormat;
  width: number;
  height: number;
  bytes: number;
  altEn: string | null;
  altAr: string | null;
  /** The original (certificates); webUrl is at most 1200 px wide (emails); thumbUrl for grids. */
  url: string;
  webUrl: string;
  thumbUrl: string;
  committeeId: string | null;
  committee: string | null;
  uploadedByEmail: string | null;
  createdAt: string;
  updatedAt: string | null;
  abilities: { edit: boolean; delete: boolean };
  usageCount?: number;
};

export type MediaUse = {
  kind:
    | "email_template"
    | "certificate_template"
    | "issued_certificates"
    | "waiting_email";
  id: string;
  name: string;
  status?: string;
  version?: number;
  count?: number;
};

export type MediaOverview = {
  settings: {
    storageLimitBytes: number;
    maxUploadBytes: number;
    warningPercent: number;
    allowedFormats: MediaFormat[];
    uploadsEnabled: boolean;
    updatedAt: string | null;
    updatedByEmail: string | null;
  };
  usage: {
    usedBytes: number;
    files: number;
    uploading: number;
    percent: number;
    warning: boolean;
    full: boolean;
  };
  categories: { category: MediaCategory; files: number; bytes: number }[];
  largest: MediaAsset[];
  recent: MediaAsset[];
  abilities: {
    settings: boolean;
    uploadSociety: boolean;
    uploadCommittees: { id: string; name: string }[];
  };
};

export const USE_LABELS: Record<MediaUse["kind"], string> = {
  email_template: "Email template",
  certificate_template: "Certificate template",
  issued_certificates: "Issued certificates",
  waiting_email: "Email waiting to be sent",
};

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * The built-in logos (public/certificates/logos), offered beside uploaded images in both studios.
 * Their ids are the email studio's and the certificate studio's logo ids.
 */
export const BUILT_IN_LOGOS = [
  { id: "engineering-society", name: "Engineering Society" },
  { id: "squ-horizontal", name: "SQU (horizontal)" },
  { id: "squ-horizontal-white", name: "SQU (horizontal, white)" },
  { id: "squ-vertical", name: "SQU (vertical)" },
  { id: "squ-vertical-white", name: "SQU (vertical, white)" },
  { id: "squ-college-of-engineering", name: "SQU · College of Engineering" },
  {
    id: "squ-college-of-engineering-white",
    name: "SQU · College of Engineering (white)",
  },
  {
    id: "college-of-engineering-emblem",
    name: "College of Engineering emblem",
  },
] as const;
export type BuiltInLogo = (typeof BUILT_IN_LOGOS)[number]["id"];

/** What a picker hands to a studio: a built-in logo or a library asset. */
export type PickedImage =
  | { kind: "logo"; id: BuiltInLogo; name: string }
  | { kind: "asset"; asset: MediaAsset };

/**
 * A media library file as designs carry it: Core's delivery paths (0054, ADR 0045), the public
 * web copy `/v1/media/<id>/web` or the dashboard's `/admin/media/<id>/<file>`. Addresses saved
 * before 0054 (a public Blob URL, or the test storage's path) still parse; every renderer reads
 * library images by the asset id beside the URL, never from the URL itself.
 */
export const MEDIA_FILE_URL =
  /^(?:\/v1\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/web|\/admin\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:original|web|thumb)|(?:https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com|\/v1\/media\/test)\/media\/[A-Za-z0-9/_.-]{1,250})$/;

/** The public address of a library image's web copy, as emails link it. */
export const mediaWebPath = (id: string) => `/v1/media/${id}/web`;

/** The drag-and-drop payload type between the pickers and the studios' canvases. */
export const MEDIA_DRAG_TYPE = "application/x-essqu-media";
