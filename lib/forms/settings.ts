// A registration form's settings while someone edits them (ADRs 0046, 0047, 0053): every field as
// typed, what is wrong with it, and what a save sends. The same rules as private.form_save and the
// table's checks, which stay the authority. Pure and client-safe.
import { isEventDateValue } from "@/lib/admin-events/validation";
import { muscatValue } from "@/lib/admin-events/draft";
import {
  registrationStatus,
  type RegistrationStatusText,
} from "@/lib/admin-events/registration";
import { changedKeys } from "@/lib/edits";
import { localized, type Language } from "./structure";
import type {
  Acceptance,
  AdminForm,
  Audience,
  FormContext,
  ParticipationMode,
  PhoneMode,
  TeamMembers,
} from "./types";

export type SettingsDraft = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  projectId: string;
  /** Date inputs hold Asia/Muscat wall-clock time, `YYYY-MM-DDTHH:mm`; empty for none. */
  opensAt: string;
  closesAt: string;
  audience: Audience;
  participation: ParticipationMode;
  teamMin: string;
  teamMax: string;
  teamMembers: TeamMembers;
  phoneMode: PhoneMode;
  capacity: string;
  waitlist: boolean;
  acceptance: Acceptance;
  confirmationEn: string;
  confirmationAr: string;
  allowEdit: boolean;
  allowWithdraw: boolean;
  activityStartsAt: string;
  activityEndsAt: string;
  activityLocation: string;
  attendanceEnabled: boolean;
};
export type SettingsField = keyof SettingsDraft;
export type SettingsErrors = Partial<Record<SettingsField, string>>;

export const SETTINGS_LIMITS = {
  title: 200,
  description: 5000,
  confirmation: 2000,
  location: 200,
  teamMin: 2,
  teamMax: 50,
  capacity: 100_000,
} as const;

/** An event's form takes these from its event. */
const FROM_EVENT = new Set<SettingsField>([
  "projectId",
  "phoneMode",
  "capacity",
  "activityStartsAt",
  "activityEndsAt",
  "activityLocation",
  "attendanceEnabled",
]);

export function settingsOf(form: AdminForm): SettingsDraft {
  return {
    titleEn: form.titleEn,
    titleAr: form.titleAr,
    descriptionEn: form.descriptionEn,
    descriptionAr: form.descriptionAr,
    projectId: form.context.kind === "project" ? form.context.projectId : "",
    opensAt: muscatValue(form.opensAt),
    closesAt: muscatValue(form.closesAt),
    audience: form.audience,
    participation: form.participation,
    teamMin: String(form.teamMin ?? 2),
    teamMax: String(form.teamMax ?? 5),
    teamMembers: form.teamMembers,
    phoneMode: form.phoneMode ?? form.state.phoneMode,
    capacity: form.capacity === null ? "" : String(form.capacity),
    waitlist: form.waitlist,
    acceptance: form.acceptance,
    confirmationEn: form.confirmationEn,
    confirmationAr: form.confirmationAr,
    allowEdit: form.allowEdit,
    allowWithdraw: form.allowWithdraw,
    activityStartsAt: muscatValue(form.activityStartsAt),
    activityEndsAt: muscatValue(form.activityEndsAt),
    activityLocation: form.activityLocation ?? "",
    attendanceEnabled: form.attendanceEnabled,
  };
}

const whole = (text: string) =>
  /^\d{1,9}$/.test(text.trim()) ? Number(text.trim()) : null;
/** Team sizes mean nothing while only individuals register. */
const ignored = (draft: SettingsDraft, field: SettingsField) =>
  draft.participation === "individual" &&
  (field === "teamMin" || field === "teamMax");

/** The fields a save would change. */
export const changedSettings = (draft: SettingsDraft, saved: SettingsDraft) =>
  changedKeys(draft, saved).filter((field) => !ignored(draft, field));

/** Every problem, worded for the field it belongs to; empty when the settings can be saved. */
export function settingsProblems(
  draft: SettingsDraft,
  form: Pick<AdminForm, "status" | "context">
): SettingsErrors {
  const out: SettingsErrors = {};
  const event = form.context.kind === "event";
  const incomplete = "Enter both the date and the time, or clear it.";
  const date = (field: SettingsField & `${string}At`) => {
    const value = draft[field];
    if (value && !isEventDateValue(value)) out[field] = incomplete;
    return value && !out[field] ? Date.parse(`${value}:00+04:00`) : null;
  };

  // A draft form may wait for its title; a published one always has a heading.
  if (
    !event &&
    form.status !== "draft" &&
    !draft.titleEn.trim() &&
    !draft.titleAr.trim()
  )
    out.titleEn =
      "Write a title in English or Arabic: it is the heading of the form's page.";

  const opens = date("opensAt");
  const closes = date("closesAt");
  if (opens !== null && closes !== null && closes <= opens)
    out.closesAt = "Registration must close after it opens.";

  if (draft.participation !== "individual") {
    const sizes = `Enter a whole number from ${SETTINGS_LIMITS.teamMin} to ${SETTINGS_LIMITS.teamMax}.`;
    const size = (field: "teamMin" | "teamMax") => {
      const n = whole(draft[field]);
      if (
        n === null ||
        n < SETTINGS_LIMITS.teamMin ||
        n > SETTINGS_LIMITS.teamMax
      )
        out[field] = sizes;
      return out[field] ? null : n;
    };
    const min = size("teamMin");
    const max = size("teamMax");
    if (min !== null && max !== null && max < min)
      out.teamMax = "The largest team can't be smaller than the smallest.";
  }

  if (!event) {
    if (draft.capacity.trim()) {
      const n = whole(draft.capacity);
      if (n === null || n < 1 || n > SETTINGS_LIMITS.capacity)
        out.capacity =
          "Enter a whole number from 1 to 100,000, or leave it empty for no limit.";
    }
    const starts = date("activityStartsAt");
    const ends = date("activityEndsAt");
    if (ends !== null && starts === null && !out.activityStartsAt)
      out.activityStartsAt = "Add when it starts, or clear the end.";
    else if (ends !== null && starts !== null && ends < starts)
      out.activityEndsAt = "The activity must end after it starts.";
  }
  return out;
}

/** Text as it is stored: no tabs or other control characters from a paste. */
const clean = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();
const instant = (value: string) =>
  value ? new Date(`${value}:00+04:00`).toISOString() : null;

/** What a save sends: the changed settings only, in the database's terms. */
export function settingsSpec(
  draft: SettingsDraft,
  saved: SettingsDraft,
  event: boolean
): Record<string, unknown> {
  const fields = new Set(changedSettings(draft, saved));
  // Two sizes are one rule, and choosing teams starts both.
  if (
    draft.participation !== "individual" &&
    (fields.has("participation") ||
      fields.has("teamMin") ||
      fields.has("teamMax"))
  ) {
    fields.add("teamMin");
    fields.add("teamMax");
  }
  const spec: Record<string, unknown> = {};
  for (const field of fields) {
    if (event && FROM_EVENT.has(field)) continue;
    const value = draft[field];
    switch (field) {
      case "opensAt":
      case "closesAt":
      case "activityStartsAt":
      case "activityEndsAt":
        spec[field] = instant(value as string);
        break;
      case "teamMin":
      case "teamMax":
        spec[field] = Number(value);
        break;
      case "capacity":
        spec[field] = (value as string).trim() ? Number(value) : null;
        break;
      case "projectId":
      case "activityLocation":
        spec[field] = clean(value as string) || null;
        break;
      default:
        spec[field] = typeof value === "string" ? clean(value) : value;
    }
  }
  return spec;
}

/** Where a form's registration stands now, in the words of the event editor. */
export function formRegistrationStatus(
  form: Pick<
    AdminForm,
    "status" | "state" | "context" | "opensAt" | "closesAt"
  >,
  now = Date.now()
): RegistrationStatusText {
  const { status, state, context } = form;
  if (status === "archived")
    return {
      open: false,
      title: "Archived",
      detail: "The form is not on the website. Restore it to use it again.",
    };
  if (status === "draft")
    return {
      open: false,
      title: "Not published yet",
      detail: "Publish the form under Build form to open registration.",
    };
  const event = context.kind === "event" ? context : null;
  const method = state.method ?? "internal";
  // The dates also open and close an external link or an address (ADR 0053).
  const elsewhere = () =>
    event?.eventStatus === "full"
      ? "full"
      : form.opensAt && Date.parse(form.opensAt) > now
        ? "not_open"
        : state.closesAt && Date.parse(state.closesAt) <= now
          ? "closed"
          : "open";
  const own = () =>
    state.open
      ? state.full
        ? state.waitlistAvailable
          ? "waitlist"
          : "full"
        : "open"
      : state.reason === "not_open"
        ? "not_open"
        : "closed";
  return registrationStatus(
    {
      status:
        event?.eventStatus === "draft" || event?.eventStatus === "full"
          ? event.eventStatus
          : "published",
      archivedAt: event?.archived ? "archived" : null,
      eventDate: event?.date ?? null,
      registration: {
        method,
        state: method === "internal" ? own() : elsewhere(),
        closesAt: state.closesAt,
        formStatus: status,
        formOpensAt: form.opensAt,
        formClosesAt: form.closesAt,
      },
    },
    now
  );
}

/**
 * The change of status the viewer may make by hand now: closing or reopening registration. An event
 * that has started, is archived or takes no registrations offers none.
 */
export function manualChange(
  form: Pick<AdminForm, "status" | "state" | "context" | "abilities">,
  now = Date.now()
): "close" | "reopen" | null {
  const { status, context } = form;
  if (
    !form.abilities.publish ||
    form.state.method === "none" ||
    (context.kind === "event" &&
      (context.archived || Date.parse(context.date) <= now))
  )
    return null;
  return status === "published"
    ? "close"
    : status === "closed"
      ? "reopen"
      : null;
}

/** Two texts that read the same, whatever their spacing. */
const alike = (a: string, b: string) => {
  const flat = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  return Boolean(flat(a)) && flat(a) === flat(b);
};

/**
 * The heading above a form on the website: its own title. Empty for an event's form without one, or
 * with one that only repeats the event's: its page says "Registration" there.
 */
export function formHeading(
  own: Pick<SettingsDraft, "titleEn" | "titleAr">,
  context: FormContext,
  language: Language
): string {
  const title = localized({ en: own.titleEn, ar: own.titleAr }, language);
  return context.kind === "event" &&
    alike(title, localized(context.title, language))
    ? ""
    : title;
}

/**
 * The event's own texts repeated in its form: the page already shows them above the registration
 * section, so the form would say them twice.
 */
export function repeatsEvent(
  draft: Pick<
    SettingsDraft,
    "titleEn" | "titleAr" | "descriptionEn" | "descriptionAr"
  >,
  event: {
    titles: readonly (string | null | undefined)[];
    descriptions: readonly (string | null | undefined)[];
  }
) {
  const repeats = (
    texts: readonly string[],
    of: readonly (string | null | undefined)[]
  ) => texts.some((text) => of.some((other) => alike(text, other ?? "")));
  return {
    title: repeats([draft.titleEn, draft.titleAr], event.titles),
    description: repeats(
      [draft.descriptionEn, draft.descriptionAr],
      event.descriptions
    ),
  };
}
