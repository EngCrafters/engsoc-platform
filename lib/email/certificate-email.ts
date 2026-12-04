import "server-only";

import { verificationUrl } from "@/lib/certificates/design";
import { publicWebsiteOrigin } from "@/lib/event-management/qr";
import {
  fillText,
  renderDesign,
  type Design,
  type FieldValues,
  type Section,
} from "./design";
import { assetOrigin, formatDate, loadVersion } from "./render";
import { DEFAULT_CERTIFICATE_VERSION } from "./templates";

/**
 * Certificate emails from the Template Studio (ADR 0041): the batch's chosen template version, or
 * the default "Certificate delivery" template, filled with the certificate's own fields. Both
 * languages, like the fixed email it replaces.
 */

export type CertificateRecipient = {
  name: string;
  email: string;
  number: string;
  title: string;
  activityName: string | null;
  committee: string;
  fields?: Record<string, unknown> | null;
  issuedAt?: string | null;
  batchKind?: string | null;
};

const str = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The certificate's field values, per language. `link` is the profile or download link. */
export function certificateValues(
  d: CertificateRecipient,
  link: string
): { en: FieldValues; ar: FieldValues } {
  const f = d.fields ?? {};
  const event = d.batchKind === "event" || d.batchKind === "automatic";
  const project = d.batchKind === "project";
  const activity = str(f.activityName) ?? d.activityName;
  const activityDate = str(f.activityDate);
  const base: FieldValues = {
    recipientName: d.name,
    recipientEmail: d.email,
    certificateTitle: str(f.certificateTitle) ?? d.title,
    certificateNumber: d.number,
    certificateLink: link,
    verificationLink: verificationUrl(publicWebsiteOrigin(), d.number),
    committeeName: str(f.committeeName) ?? d.committee,
    customText: str(f.customText),
    eventName: event ? activity : null,
    eventDate: event ? activityDate : null,
    projectName: project ? activity : null,
    projectDate: project ? activityDate : null,
  };
  return {
    en: {
      ...base,
      certificateType: str(f.certificateType),
      issueDate: formatDate(d.issuedAt, "en") ?? str(f.issueDate),
    },
    ar: {
      ...base,
      certificateType: str(f.certificateTypeAr) ?? str(f.certificateType),
      issueDate: formatDate(d.issuedAt, "ar") ?? str(f.issueDate),
    },
  };
}

/** Fields a certificate email can always supply, and the ones that depend on its batch. */
export function certificateFieldsAvailable(batchKind: string | null): string[] {
  const always = [
    "recipientName",
    "recipientEmail",
    "certificateTitle",
    "certificateNumber",
    "certificateType",
    "certificateLink",
    "verificationLink",
    "committeeName",
    "issueDate",
    "customText",
  ];
  if (batchKind === "event" || batchKind === "automatic")
    return [...always, "eventName", "eventDate"];
  if (batchKind === "project") return [...always, "projectName", "projectDate"];
  return always;
}

/** Renders a certificate email from a loaded design. */
export function renderCertificateEmail(
  design: Design,
  subjects: { en: string | null; ar: string | null },
  values: { en: FieldValues; ar: FieldValues },
  shared: Record<string, Section[]>,
  origin: string | null
) {
  const subject = [
    subjects.en ? fillText(subjects.en, values.en) : null,
    subjects.ar ? fillText(subjects.ar, values.ar) : null,
  ]
    .filter(Boolean)
    .join(" | ")
    .slice(0, 300);
  return renderDesign(design, {
    language: "both",
    subject: subject || values.en.certificateTitle || "Certificate",
    values: values.en,
    valuesAr: values.ar,
    assetOrigin: origin,
    unsubscribeUrl: null,
    shared,
  });
}

/**
 * A certificate email from the batch's template (or the default one). Null when the template
 * cannot be loaded: the caller falls back to the fixed email, so a certificate email is never
 * blocked by a template.
 */
export async function certificateEmailFromTemplate(
  d: CertificateRecipient & { templateVersionId?: string | null },
  link: string
) {
  const loaded = await loadVersion(
    d.templateVersionId || DEFAULT_CERTIFICATE_VERSION
  );
  if (!loaded?.design) return null;
  return renderCertificateEmail(
    loaded.design,
    { en: loaded.version.subjectEn, ar: loaded.version.subjectAr },
    certificateValues(d, link),
    loaded.shared,
    assetOrigin()
  );
}
