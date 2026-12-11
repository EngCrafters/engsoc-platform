export const ADMIN_EVENT_FILTERS = [
  "all",
  "draft",
  "published",
  "full",
  "past",
  "archived",
] as const;

export type AdminEventFilter = (typeof ADMIN_EVENT_FILTERS)[number];

export type AdminEventCursor = { eventDate: string; id: string };

export type AdminEvent = {
  id: string;
  title: string;
  description: string | null;
  eventDate: string;
  location: string | null;
  committeeId: string;
  committeeName: string;
  status: "draft" | "published" | "full";
  capacity: number | null;
  revision: number;
  archivedAt: string | null;
  reviewRequired: boolean;
  flaggedBy: string | null;
  approvedBy: string | null;
  confirmedCount: number;
  waitlistedCount: number;
  coverImageKey?: string | null;
  phoneRequired?: boolean;
  /** ADR 0050: each language, null where the event has none. Present on a single event (its options). */
  titleEn?: string | null;
  titleAr?: string | null;
  descriptionEn?: string | null;
  descriptionAr?: string | null;
  /** ADR 0051, on a single event: the optional end, what a schedule change keeps, the form's state. */
  endsAt?: string | null;
  attendedCount?: number;
  certificateCount?: number;
  formId?: string | null;
  registration?: {
    open: boolean;
    reason: string | null;
    closesAt: string | null;
  } | null;
};

export const ADMIN_EVENT_PAGE_SIZE = 20;

export function parseAdminEventFilter(
  value: string | undefined
): AdminEventFilter {
  return ADMIN_EVENT_FILTERS.includes(value as AdminEventFilter)
    ? (value as AdminEventFilter)
    : "all";
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value
  );
}
