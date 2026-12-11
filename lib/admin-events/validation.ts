/**
 * The event form's field rules and messages, shared by the form (checked before it is sent) and the
 * server action (checked again, then by the database). Any date from 1980 to 2100 is accepted: a
 * past date records an event that already took place (ADR 0049). Titles and descriptions are in
 * English, Arabic or both, with at least one title (ADR 0050). Each message says what to correct.
 */

/** Asia/Muscat wall-clock bounds, as the date input's min and max. They only catch mistyped years. */
export const EVENT_DATE_RANGE = {
  min: "1980-01-01T00:00",
  max: "2100-12-31T23:59",
} as const;

export const EVENT_LIMITS = {
  title: 200,
  description: 10_000,
  location: 500,
} as const;

export type EventField =
  | "committeeId"
  | "title"
  | "titleEn"
  | "titleAr"
  | "description"
  | "descriptionEn"
  | "descriptionAr"
  | "cover"
  | "eventDate"
  | "endsAt"
  | "location"
  | "phoneRequired"
  | "capacity";

export type EventFieldErrors = Partial<Record<EventField, string>>;

/** Form order: the first field with a problem receives focus. */
export const EVENT_FIELD_ORDER: readonly EventField[] = [
  "committeeId",
  "title",
  "titleEn",
  "titleAr",
  "description",
  "descriptionEn",
  "descriptionAr",
  "cover",
  "eventDate",
  "endsAt",
  "location",
  "phoneRequired",
  "capacity",
];

export const EVENT_FIELD_LABELS: Record<EventField, string> = {
  committeeId: "Committee",
  title: "Title",
  titleEn: "English Title",
  titleAr: "Arabic Title",
  description: "Description",
  descriptionEn: "English Description",
  descriptionAr: "Arabic Description",
  cover: "Cover image",
  eventDate: "Start date and time",
  endsAt: "End date and time",
  location: "Location",
  phoneRequired: "Phone Number for Registration",
  capacity: "Capacity",
};

const count = (n: number) => n.toLocaleString("en-US");

const MESSAGES = {
  titleRequired:
    "Enter the title in English, Arabic or both. When one is empty, the website shows the other.",
  titleTooLong: (language: "English" | "Arabic", length?: number) =>
    `Shorten the ${language} title to ${EVENT_LIMITS.title} characters or fewer${length ? ` (it has ${count(length)})` : ""}.`,
  descriptionRequired:
    "Add a description in English, Arabic or both: a published event must have one. Visitors read it on the event page.",
  descriptionTooLong: (language: "English" | "Arabic", length?: number) =>
    `Shorten the ${language} description to ${count(EVENT_LIMITS.description)} characters or fewer${length ? ` (it has ${count(length)})` : ""}.`,
  dateRequired: "Choose the date and time the event starts.",
  dateInvalid:
    "Enter a complete, real date and time (day, month, year, hour and minute).",
  dateOutOfRange:
    "Choose a date between 1 January 1980 and 31 December 2100. Past dates are allowed; check the year for a typing mistake.",
  endInvalid:
    "Enter a complete, real end date and time, or leave the end empty.",
  endBeforeStart:
    "The end must be after the start. Choose a later end, or leave it empty.",
  endOutOfRange: "Choose an end on or before 31 December 2100.",
  locationTooLong: (length?: number) =>
    `Shorten the location to ${EVENT_LIMITS.location} characters or fewer${length ? ` (it has ${count(length)})` : ""}.`,
  capacityRequired:
    "Enter the number of seats, or turn off Limit capacity for an unlimited event.",
  capacityWhole: "Enter the capacity as a whole number of 1 or more.",
  capacityBelowConfirmed: (confirmed: number) =>
    `Capacity can't be lower than the ${count(confirmed)} confirmed registration${confirmed === 1 ? "" : "s"}. Enter ${count(confirmed)} or more, or turn off Limit capacity.`,
  phoneRequired: "Choose whether a phone number is optional or required.",
  coverInvalid:
    "The cover image could not be used. Choose the image again, or remove the cover.",
  committeeRequired: "Choose the committee that organizes this event.",
  malformed:
    "The form was not complete. Reload the page and enter the details again.",
} as const;

/** True for a real Asia/Muscat wall-clock time written as the date input writes it. */
export function isEventDateValue(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour < 24 &&
    minute < 60
  );
}

export type EventDetailsInput = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  /** The date input's value, `YYYY-MM-DDTHH:mm` in Asia/Muscat. */
  eventDate: string;
  /** The optional end, written the same way; empty for none (ADR 0051). */
  endsAt?: string;
  location: string;
  /** The capacity text, or null when the event has no capacity limit. */
  capacity: string | null;
  /** Published and full events must keep a description. */
  needsDescription: boolean;
  /** Confirmed registrations: capacity may not go below them. */
  confirmed: number;
};

/** Every problem with the details, one message per field; empty when they can be saved. */
export function validateEventDetails(input: EventDetailsInput) {
  const errors: EventFieldErrors = {};
  const titleEn = input.titleEn.trim();
  const titleAr = input.titleAr.trim();
  if (!titleEn && !titleAr) errors.title = MESSAGES.titleRequired;
  if (titleEn.length > EVENT_LIMITS.title)
    errors.titleEn = MESSAGES.titleTooLong("English", titleEn.length);
  if (titleAr.length > EVENT_LIMITS.title)
    errors.titleAr = MESSAGES.titleTooLong("Arabic", titleAr.length);
  if (input.descriptionEn.length > EVENT_LIMITS.description)
    errors.descriptionEn = MESSAGES.descriptionTooLong(
      "English",
      input.descriptionEn.length
    );
  if (input.descriptionAr.length > EVENT_LIMITS.description)
    errors.descriptionAr = MESSAGES.descriptionTooLong(
      "Arabic",
      input.descriptionAr.length
    );
  if (
    input.needsDescription &&
    !input.descriptionEn.trim() &&
    !input.descriptionAr.trim()
  )
    errors.description = MESSAGES.descriptionRequired;
  if (!input.eventDate) errors.eventDate = MESSAGES.dateRequired;
  else if (!isEventDateValue(input.eventDate))
    errors.eventDate = MESSAGES.dateInvalid;
  else if (
    input.eventDate < EVENT_DATE_RANGE.min ||
    input.eventDate > EVENT_DATE_RANGE.max
  )
    errors.eventDate = MESSAGES.dateOutOfRange;
  const end = input.endsAt?.trim() ?? "";
  if (end) {
    if (!isEventDateValue(end)) errors.endsAt = MESSAGES.endInvalid;
    else if (end > EVENT_DATE_RANGE.max) errors.endsAt = MESSAGES.endOutOfRange;
    else if (!errors.eventDate && input.eventDate && end <= input.eventDate)
      errors.endsAt = MESSAGES.endBeforeStart;
  }
  if (input.location.length > EVENT_LIMITS.location)
    errors.location = MESSAGES.locationTooLong(input.location.length);
  if (input.capacity !== null) {
    const text = input.capacity.trim();
    const value = Number(text);
    if (!text) errors.capacity = MESSAGES.capacityRequired;
    else if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1)
      errors.capacity = MESSAGES.capacityWhole;
    else if (value < input.confirmed)
      errors.capacity = MESSAGES.capacityBelowConfirmed(input.confirmed);
  }
  return errors;
}

/**
 * The message for a refusal the database explains with a field and a reason (migrations 0060 and
 * 0061), or null when it names no field this form shows.
 */
export function eventProblemMessage(problem: {
  code?: string;
  field?: string;
  reason?: string;
  confirmed?: number;
}): { field: EventField; message: string } | null {
  if (problem.code === "CAPACITY_BELOW_COUNT")
    return {
      field: "capacity",
      message: MESSAGES.capacityBelowConfirmed(problem.confirmed ?? 0),
    };
  if (problem.code !== "VALIDATION_ERROR") return null;
  switch (problem.field) {
    case "title":
      return { field: "title", message: MESSAGES.titleRequired };
    case "titleEn":
      return { field: "titleEn", message: MESSAGES.titleTooLong("English") };
    case "titleAr":
      return { field: "titleAr", message: MESSAGES.titleTooLong("Arabic") };
    case "description":
      return problem.reason === "too_long"
        ? {
            field: "descriptionEn",
            message: MESSAGES.descriptionTooLong("English"),
          }
        : { field: "description", message: MESSAGES.descriptionRequired };
    case "descriptionEn":
      return {
        field: "descriptionEn",
        message: MESSAGES.descriptionTooLong("English"),
      };
    case "descriptionAr":
      return {
        field: "descriptionAr",
        message: MESSAGES.descriptionTooLong("Arabic"),
      };
    case "eventDate":
      return {
        field: "eventDate",
        message:
          problem.reason === "out_of_range"
            ? MESSAGES.dateOutOfRange
            : problem.reason === "required"
              ? MESSAGES.dateRequired
              : MESSAGES.dateInvalid,
      };
    case "endsAt":
      return {
        field: "endsAt",
        message:
          problem.reason === "before_start"
            ? MESSAGES.endBeforeStart
            : problem.reason === "out_of_range"
              ? MESSAGES.endOutOfRange
              : MESSAGES.endInvalid,
      };
    case "location":
      return { field: "location", message: MESSAGES.locationTooLong() };
    case "capacity":
      return { field: "capacity", message: MESSAGES.capacityWhole };
    case "phoneRequired":
      return { field: "phoneRequired", message: MESSAGES.phoneRequired };
    case "cover":
      return { field: "cover", message: MESSAGES.coverInvalid };
    case "content":
      return { field: "title", message: MESSAGES.malformed };
    default:
      return null;
  }
}

export const EVENT_FIELD_MESSAGES = MESSAGES;
