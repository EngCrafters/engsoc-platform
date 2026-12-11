import "server-only";

import { renderCampaignEmail, type CampaignDelivery } from "@/lib/email/render";
import type { CommPreview, CommSpec } from "./server";

export type PendingChange = { eventDate: string; location: string | null };

/**
 * The email one recipient would receive (ADR 0042): the chosen template's published version with
 * the event's current values, the first recipient's name, address and registration status, and,
 * for a change notice, the previous date or location from the audit. Null when the template cannot
 * be used or loaded. Rendered exactly as the dispatcher renders it, without an unsubscribe link.
 * `pending`: the new date and location the organizer is about to save; the preview shows them,
 * with the saved ones as the previous date and location.
 */
export async function renderCommPreview(
  preview: CommPreview,
  spec: CommSpec,
  pending: PendingChange | null = null
) {
  const content = preview.content;
  if (
    !content ||
    content.code !== "SUCCESS" ||
    !content.versionId ||
    !preview.event
  )
    return null;
  const first = preview.recipients?.[0];
  const event = pending
    ? {
        ...preview.event,
        eventDate: pending.eventDate,
        location: pending.location,
      }
    : preview.event;
  const previous = pending
    ? {
        previousEventDate: preview.event.eventDate,
        locationChanged: true,
        previousEventLocation: preview.event.location,
      }
    : preview.previous;
  const delivery: CampaignDelivery = {
    email: first?.email ?? "participant@example.test",
    name: first?.name ?? "Participant",
    language: spec.language,
    subjectEn: content.subjectEn ?? null,
    subjectAr: content.subjectAr ?? null,
    bodyEn: null,
    bodyAr: null,
    templateVersionId: content.versionId,
    customTextEn: spec.customTextEn?.trim() || null,
    customTextAr: spec.customTextAr?.trim() || null,
    context: {
      eventId: event.id,
      formId: event.formId,
      eventName: event.title,
      eventNameEn: event.titleEn ?? null,
      eventNameAr: event.titleAr ?? null,
      eventDate: event.eventDate,
      eventLocation: event.location,
      // A Society form has no committee: the dispatcher signs it as the Society too (0058).
      committeeName: event.committee ?? "Engineering Society",
      committeeNameAr:
        event.committeeAr ?? (event.committee ? null : "الجماعة الهندسية"),
      registrationStatus: first?.status ?? "confirmed",
      ...(spec.kind === "date_changed" && previous?.previousEventDate
        ? { previousEventDate: previous.previousEventDate }
        : {}),
      ...(spec.kind === "location_changed" && previous?.locationChanged
        ? { previousEventLocation: previous.previousEventLocation }
        : {}),
    },
  };
  return renderCampaignEmail(delivery, null);
}
