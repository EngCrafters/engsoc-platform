// Shared types for the events domain. Re-exported from index.ts.
import type { EventRegistration } from "./registration";

/**
 * The public-facing shape of an event — what a visitor is allowed to see.
 * Deliberately narrower than the raw `events` row in db/schema.ts: it drops
 * `committeeId` (internal) and `status` (a visitor never sees a draft or
 * full event distinctly here, `getPublishedEvents` already filters for
 * "published" before this shape is built).
 */
export type PublicEventAvailability = "open" | "waitlist" | "closed";

export type PublicEvent = {
  id: string;
  title: string;
  description: string;
  eventDate: Date;
  location: string | null;
  committeeName: string;
  /** ADR 0054: the committee's Arabic name from the database, null when it has none. */
  committeeNameAr?: string | null;
  availability: PublicEventAvailability;
  coverImageUrl?: string | null;
  phoneRequired?: boolean;
  /**
   * ADR 0050: each language, null where the event has none. `title` and `description` stay the
   * display text (English when there is English, otherwise Arabic).
   */
  titleEn?: string | null;
  titleAr?: string | null;
  descriptionEn?: string | null;
  descriptionAr?: string | null;
  /** ADR 0051: the optional end time, after `eventDate`. */
  endsAt?: Date | null;
  /**
   * ADR 0053: how people register, its state and dates, and (while open) where. `availability` is
   * registration through ESSQU only, and `closed` for the other methods.
   */
  registration?: EventRegistration;
};

export type PublicEventPage = {
  events: PublicEvent[];
  nextCursor: string | null;
};
