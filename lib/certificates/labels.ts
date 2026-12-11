// Plain words for certificate statuses and history (ADR 0033). Pure; shared by dashboard pages.
import { adminErrorMessage } from "@/lib/admin-errors";

/**
 * Certificate wording for the codes whose shared wording is about another screen: the dashboard's
 * VALIDATION_ERROR text is the event form's ("use a future date, a valid capacity"), and its
 * FORBIDDEN text is about managing a committee. Every other code keeps the shared message.
 */
const CERTIFICATE_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR:
    "Some certificate details are missing or not valid. Check the details and try again.",
  FORBIDDEN:
    "Your account does not have the certificate permission this needs. Refresh the page; if it continues, ask an administrator.",
  NOT_FOUND:
    "This certificate record is no longer available. Refresh the page and try again.",
  MEDIA_MISSING:
    "An image in this design is no longer in the media library (or cannot be printed). Replace it and save again.",
  MEDIA_UNAVAILABLE: "The media library could not be read. Try again.",
  // ADR 0047: registration forms.
  CERTIFICATES_DISABLED:
    "Certificates are turned off for this form. Choose a rule other than Disabled first.",
  NOTHING_TO_ISSUE:
    "Nobody was issued a certificate: everyone selected already has one, or is not confirmed.",
  TEMPLATE_UNAVAILABLE:
    "This template can no longer be used. Choose a published template.",
  // ADR 0048: permanent deletion.
  COUNT_CHANGED:
    "The certificates matching these filters changed. Review the list and confirm again.",
  TOO_MANY:
    "More than 1,000 certificates match. Narrow the filters and delete them in parts.",
};

export function certificateErrorMessage(code: string | undefined): string {
  return (code && CERTIFICATE_MESSAGES[code]) || adminErrorMessage(code);
}

/**
 * Why the Members method could not list members, in words for that list. Filters that no longer
 * exist (a committee archived since the options loaded) are the one invalid request the finder
 * can send; everything else is a session, permission or server problem.
 */
const MEMBER_LIST_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR:
    "A filter is no longer available (for example, a committee was archived). Clear the filters and try again.",
  FORBIDDEN:
    "Choosing members needs the Issue certificates permission. Ask an administrator to grant it.",
  AUTH_REQUIRED:
    "Your administrator session has expired. Sign in again to continue.",
};

export function memberListErrorMessage(code: string | undefined): string {
  return (code && MEMBER_LIST_MESSAGES[code]) || adminErrorMessage(code);
}

export const STATUS_LABELS: Record<string, string> = {
  processing: "Processing",
  issued: "Issued",
  failed: "Failed",
  revoked: "Revoked",
};
export const KIND_LABELS: Record<string, string> = {
  event: "Event",
  project: "Project",
  individual: "Members",
  bulk: "Bulk list",
  automatic: "Automatic",
  form: "Registration form",
};
export const DELIVERY_LABELS: Record<string, string> = {
  profile: "Profile only",
  profile_email: "Profile and email",
};
export const EMAIL_LABELS: Record<string, string> = {
  none: "No email",
  queued: "Email pending",
  sent: "Email sent (provider accepted)",
  failed: "Email failed",
  skipped: "Email cancelled",
};

/** A certificate email's state in words: delivered once the provider confirms it (ADR 0043). */
export const emailLabel = (status: string, deliveredAt?: string | null) =>
  status === "sent" && deliveredAt
    ? "Email delivered"
    : (EMAIL_LABELS[status] ?? status);
export const STATUS_TONE: Record<string, string> = {
  processing: "border-sky-600 text-sky-700 dark:text-sky-400",
  issued: "border-emerald-600 text-emerald-700 dark:text-emerald-400",
  failed: "border-destructive text-destructive",
  revoked: "border-amber-600 text-amber-700 dark:text-amber-400",
  draft: "border-muted-foreground text-muted-foreground",
  published: "border-emerald-600 text-emerald-700 dark:text-emerald-400",
  archived: "border-amber-600 text-amber-700 dark:text-amber-400",
};

const s = (v: unknown) =>
  typeof v === "string" ? v : v == null ? "" : String(v);

/** One certificate history row in words, from its audit action and structured details. */
export function describeCertificateAction(
  action: string,
  d: Record<string, unknown>
): string {
  switch (action) {
    case "certificate.template_created":
      return `Created the template “${s(d.name)}”`;
    case "certificate.template_saved":
      return `Saved the draft of “${s(d.name)}”`;
    case "certificate.template_published":
      return `Published “${s(d.name)}” as version ${s(d.version)}`;
    case "certificate.template_archived":
      return `Archived the template “${s(d.name)}”`;
    case "certificate.template_restored":
      return `Restored the template “${s(d.name)}”`;
    case "certificate.template_duplicated":
      return `Duplicated a template as “${s(d.name)}”`;
    case "certificate.template_version_loaded":
      return `Loaded version ${s(d.version)} into a template draft`;
    case "certificate.batch_created":
      return `Issued ${s(d.created)} certificate${d.created === 1 ? "" : "s"} “${s(d.title)}” (${KIND_LABELS[s(d.kind)] ?? s(d.kind)})${Number(d.skipped) ? ` · ${s(d.skipped)} skipped` : ""}`;
    case "certificate.issued":
      return `Certificate ${s(d.number)} issued to ${s(d.recipient)}${d.source === "automatic" ? " after attendance" : ""}`;
    case "certificate.failed":
      return d.number
        ? `Certificate ${s(d.number)} could not be produced: ${s(d.error)}`
        : `An automatic certificate could not be created: ${s(d.error)}`;
    case "certificate.retried":
      return `Retried certificate ${s(d.number)}`;
    case "certificate.revoked":
      return `Revoked certificate ${s(d.number)}: ${s(d.reason)}`;
    case "certificate.deleted":
      return `Deleted certificate ${s(d.number)} permanently`;
    case "certificate.reissued":
      return `Reissued ${s(d.number)} as ${s(d.newNumber)}: ${s(d.reason)}`;
    case "certificate.resent":
      return `Queued the email for ${s(d.number)} again`;
    case "certificate.email_retried":
      return `Retried the failed email for ${s(d.number)}`;
    case "certificate.automation_changed":
      return `${d.enabled ? "Turned on" : "Turned off"} automatic attendance certificates (${DELIVERY_LABELS[s(d.delivery)] ?? ""})`;
    case "certificate.settings_changed":
      return `Changed certificate settings (numbering ${s(d.numberPrefix)}, ${DELIVERY_LABELS[s(d.defaultDelivery)]?.toLowerCase() ?? ""})`;
    case "certificate.member_linked":
      return `Linked certificate ${s(d.number)} to the member who signed in with its email`;
    default:
      return action;
  }
}
