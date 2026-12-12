// What the event editor holds while someone edits (ADR 0049-0053): every field as typed. Pure and
// client-safe, so what counts as a change and what a refresh may replace are unit tested.
import { changedKeys } from "@/lib/edits";
import type { RegistrationMethod } from "@/lib/events/registration";
import type { AdminEvent } from "./types";
import { isEventDateValue } from "./validation";

export type EventDraft = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  /** Date inputs hold Asia/Muscat wall-clock time, `YYYY-MM-DDTHH:mm`; empty for none. */
  eventDate: string;
  endsAt: string;
  location: string;
  phoneRequired: boolean;
  limited: boolean;
  capacity: string;
  method: RegistrationMethod;
  url: string;
  email: string;
  opensAt: string;
  closesAt: string;
};

/** An instant as a date input writes it, in Oman time (no daylight saving). */
export function muscatValue(value: string | null | undefined) {
  if (!value) return "";
  const at = new Date(value).getTime();
  return Number.isNaN(at)
    ? ""
    : new Date(at + 4 * 3600_000).toISOString().slice(0, 16);
}

const instantOf = (value: string) => Date.parse(`${value}:00+04:00`);

/**
 * The instant a date input stands for. A date input holds whole minutes: a saved time with seconds
 * that still shows as it was read is unchanged, not a new time a few seconds earlier.
 */
export function instantFor(value: string, saved?: string | null) {
  const typed = `${value}:00+04:00`;
  return saved &&
    muscatValue(saved) === value &&
    Date.parse(saved) !== Date.parse(typed)
    ? saved
    : typed;
}

/** The end moved with the start, keeping the duration (ADR 0051); unchanged while either is incomplete. */
export function shiftedEnd(
  previousStart: string,
  nextStart: string,
  end: string
) {
  if (![previousStart, nextStart, end].every(isEventDateValue)) return end;
  return muscatValue(
    new Date(
      instantOf(end) + instantOf(nextStart) - instantOf(previousStart)
    ).toISOString()
  );
}

/** A complete date input value that is at or before now. */
export const isPastValue = (value: string) =>
  isEventDateValue(value) && instantOf(value) <= Date.now();

/** The editor's fields for a saved event, or for a new one. */
export function draftOf(event?: AdminEvent): EventDraft {
  // An event saved before both languages existed shows its text as English.
  const legacy = event && event.titleEn === undefined;
  return {
    titleEn: (legacy ? event.title : event?.titleEn) ?? "",
    titleAr: event?.titleAr ?? "",
    descriptionEn: (legacy ? event.description : event?.descriptionEn) ?? "",
    descriptionAr: event?.descriptionAr ?? "",
    eventDate: muscatValue(event?.eventDate),
    endsAt: muscatValue(event?.endsAt),
    location: event?.location ?? "",
    phoneRequired: event?.phoneRequired ?? false,
    limited: event ? event.capacity !== null : false,
    capacity: event?.capacity?.toString() ?? "",
    method: event?.registration?.method ?? "internal",
    url: event?.registration?.url ?? "",
    email: event?.registration?.email ?? "",
    opensAt: muscatValue(event?.registration?.formOpensAt),
    closesAt: muscatValue(event?.registration?.formClosesAt),
  };
}

/**
 * What a save would send: the method's own settings only. The phone rule and the capacity belong to
 * the ESSQU form, so another method leaves them as saved, whatever was typed before it was chosen.
 */
export function effectiveDraft(
  draft: EventDraft,
  saved: EventDraft
): EventDraft {
  const { method } = draft;
  return {
    ...draft,
    ...(method === "internal"
      ? {}
      : {
          phoneRequired: saved.phoneRequired,
          limited: saved.limited,
          capacity: saved.capacity,
        }),
    capacity:
      method === "internal"
        ? draft.limited
          ? draft.capacity
          : ""
        : saved.capacity,
    url: method === "external" ? draft.url : saved.url,
    email: method === "email" ? draft.email : saved.email,
    opensAt: method === "none" ? saved.opensAt : draft.opensAt,
    closesAt: method === "none" ? saved.closesAt : draft.closesAt,
  };
}

/** The fields a save would change. */
export const changedFields = (draft: EventDraft, saved: EventDraft) =>
  changedKeys(effectiveDraft(draft, saved), saved);
