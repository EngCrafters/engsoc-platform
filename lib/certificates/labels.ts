// Plain words for certificate statuses and history (ADR 0033). Pure; shared by dashboard pages.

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
  automatic: "Automatic (attendance)",
};
export const DELIVERY_LABELS: Record<string, string> = {
  profile: "Profile only",
  profile_email: "Profile and email",
};
export const EMAIL_LABELS: Record<string, string> = {
  none: "No email",
  queued: "Email waiting",
  sent: "Email sent",
  failed: "Email failed",
  skipped: "Email cancelled",
};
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
    case "certificate.reissued":
      return `Reissued ${s(d.number)} as ${s(d.newNumber)}: ${s(d.reason)}`;
    case "certificate.resent":
      return `Queued the email for ${s(d.number)} again`;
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
