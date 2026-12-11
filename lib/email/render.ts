import "server-only";

import { publicWebsiteOrigin } from "@/lib/event-management/qr";
import {
  parseDesign,
  renderDesign,
  fillText,
  withoutEmptyDetails,
  type Design,
  type FieldValues,
  type Section,
} from "./design";
import { renderMessage, type RenderedMessage } from "./format";
import {
  sharedSections,
  versionForSend,
  type TemplateVersion,
} from "./templates";

/**
 * Send-time rendering (ADR 0041): a designed campaign or certificate email from its template
 * version, or a plain campaign as before. Versions never change, so they are cached per process.
 */

type Loaded = {
  version: TemplateVersion;
  design: Design | null;
  shared: Record<string, Section[]>;
};

const cache = new Map<string, Promise<Loaded | null>>();

/** A version with its design parsed and its shared headers and footers resolved. */
export function loadVersion(id: string): Promise<Loaded | null> {
  let pending = cache.get(id);
  if (!pending) {
    pending = (async () => {
      const result = await versionForSend(id);
      if (result.code !== "SUCCESS" || !result.version) return null;
      const design = parseDesign(result.version.design);
      return {
        version: result.version,
        design,
        shared: design ? await loadShared(design) : {},
      };
    })().catch(() => null);
    cache.set(id, pending);
    while (cache.size > 50) cache.delete(cache.keys().next().value!);
    void pending.then((v) => {
      if (!v) cache.delete(id);
    });
  }
  return pending;
}

/** Published header and footer sections a design refers to. */
export async function loadShared(
  design: Design
): Promise<Record<string, Section[]>> {
  const ids = design.sections.flatMap((s) => ("shared" in s ? [s.shared] : []));
  if (!ids.length) return {};
  const result = await sharedSections([...new Set(ids)]);
  if (result.code !== "SUCCESS" || !result.sections) return {};
  const out: Record<string, Section[]> = {};
  for (const [id, raw] of Object.entries(result.sections)) {
    const parsed = parseDesign({ version: 1, sections: raw });
    if (parsed) out[id] = parsed.sections.filter((s) => "blocks" in s);
  }
  return out;
}

/** Core's own origin, where logos and uploaded images are served; null when unknown. */
export function assetOrigin(): string | null {
  const raw = process.env.APP_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ||
      url.hostname === "localhost" ||
      url.hostname === "127.0.0.1"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export const formatDate = (
  iso: string | null | undefined,
  lang: "en" | "ar"
) => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-OM" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Muscat",
  }).format(date);
};

/** The time of day in Muscat, e.g. "6:00 pm" or its Arabic form. */
export const formatTime = (
  iso: string | null | undefined,
  lang: "en" | "ar"
) => {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-OM" : "en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Muscat",
  }).format(date);
};

const REGISTRATION_STATUS = {
  confirmed: { en: "Confirmed", ar: "مؤكد" },
  waitlisted: { en: "On the waitlist", ar: "في قائمة الانتظار" },
  // ADR 0047: forms that review registrations.
  pending: { en: "Awaiting review", ar: "قيد المراجعة" },
  rejected: { en: "Not accepted", ar: "غير مقبول" },
} as const;

/** A registration's status in words, or null for anything else. */
export const statusLabel = (status: unknown, lang: "en" | "ar") =>
  typeof status === "string" && Object.hasOwn(REGISTRATION_STATUS, status)
    ? REGISTRATION_STATUS[status as keyof typeof REGISTRATION_STATUS][lang]
    : null;

export type CampaignDelivery = {
  email: string;
  name: string;
  language: "en" | "ar" | "both";
  subjectEn: string | null;
  subjectAr: string | null;
  bodyEn: string | null;
  bodyAr: string | null;
  templateVersionId?: string | null;
  customTextEn?: string | null;
  customTextAr?: string | null;
  context?: Record<string, unknown> | null;
};

const str = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

/**
 * The field values of one campaign recipient, per language. An event email's context (ADR 0042)
 * carries the event's current name, date, location and committee, the registration's status and,
 * for a change notice, the previous date or location. A registration form without an event
 * (ADR 0047) fills the same fields from its activity, and its link is the form's page.
 */
export function campaignValues(d: CampaignDelivery): {
  en: FieldValues;
  ar: FieldValues;
} {
  const c = d.context ?? {};
  const eventId = str(c.eventId);
  const formId = str(c.formId);
  const base: FieldValues = {
    recipientName: d.name.trim() || "member",
    recipientEmail: d.email,
    // ADR 0050: each part uses its own language's name, then the other, then the display name.
    eventName: str(c.eventName),
    eventLink: eventId
      ? `${publicWebsiteOrigin()}/events/${eventId}`
      : formId
        ? `${publicWebsiteOrigin()}/forms/${formId}`
        : null,
  };
  return {
    en: {
      ...base,
      customText: d.customTextEn ?? null,
      eventName: str(c.eventNameEn) ?? str(c.eventNameAr) ?? str(c.eventName),
      committeeName: str(c.committeeName),
      teamName: str(c.teamName),
      eventDate: formatDate(str(c.eventDate), "en"),
      ...eventValues(c, "en"),
    },
    ar: {
      ...base,
      recipientName: d.name.trim() || "عضو",
      customText: d.customTextAr ?? d.customTextEn ?? null,
      eventName: str(c.eventNameAr) ?? str(c.eventNameEn) ?? str(c.eventName),
      committeeName: str(c.committeeNameAr) ?? str(c.committeeName),
      teamName: str(c.teamNameAr) ?? str(c.teamName),
      eventDate: formatDate(str(c.eventDate), "ar"),
      ...eventValues(c, "ar"),
    },
  };
}

function eventValues(
  c: Record<string, unknown>,
  lang: "en" | "ar"
): FieldValues {
  return {
    eventTime: formatTime(str(c.eventDate), lang),
    eventLocation: str(c.eventLocation),
    registrationStatus: statusLabel(c.registrationStatus, lang),
    previousEventDate: formatDate(str(c.previousEventDate), lang),
    previousEventTime: formatTime(str(c.previousEventDate), lang),
    previousEventLocation: str(c.previousEventLocation),
  };
}

/** The subject in the campaign's languages, fields filled. */
export function subjectFor(
  language: "en" | "ar" | "both",
  subjectEn: string | null,
  subjectAr: string | null,
  values: { en: FieldValues; ar: FieldValues }
) {
  return [
    language !== "ar" && subjectEn ? fillText(subjectEn, values.en) : null,
    language !== "en" && subjectAr ? fillText(subjectAr, values.ar) : null,
  ]
    .filter(Boolean)
    .join(" | ")
    .slice(0, 400);
}

/**
 * One recipient's campaign email: from the template version when the campaign has one, otherwise
 * the plain Markdown message (ADR 0028). Null when the version cannot be loaded (retry later).
 */
export async function renderCampaignEmail(
  d: CampaignDelivery,
  unsubscribeUrl: string | null
): Promise<RenderedMessage | null> {
  if (!d.templateVersionId)
    return renderMessage(d, { name: d.name, unsubscribeUrl });
  const loaded = await loadVersion(d.templateVersionId);
  if (!loaded?.design) return null;
  const values = campaignValues(d);
  // A form without an event may have no date or place: those lines are left out (ADR 0047).
  const design =
    str(d.context?.formId) && !str(d.context?.eventId)
      ? withoutEmptyDetails(loaded.design, values)
      : loaded.design;
  return renderDesign(design, {
    language: d.language,
    subject: subjectFor(d.language, d.subjectEn, d.subjectAr, values),
    values: values.en,
    valuesAr: values.ar,
    assetOrigin: assetOrigin(),
    unsubscribeUrl,
    shared: loaded.shared,
  });
}
