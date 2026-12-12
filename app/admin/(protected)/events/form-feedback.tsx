import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  EVENT_FIELD_LABELS,
  EVENT_FIELD_ORDER,
  type EventField,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import type { ChangeNotification } from "./actions";

/** The control each field's message belongs to, for focus and the error summary's links. */
export const FIELD_CONTROL: Record<EventField, string> = {
  committeeId: "event-committee",
  title: "event-title-en",
  titleEn: "event-title-en",
  titleAr: "event-title-ar",
  description: "event-description-en",
  descriptionEn: "event-description-en",
  descriptionAr: "event-description-ar",
  cover: "event-cover",
  eventDate: "event-date",
  endsAt: "event-ends",
  location: "event-location",
  registrationMethod: "event-method-internal",
  registrationUrl: "event-registration-url",
  registrationEmail: "event-registration-email",
  registrationOpensAt: "event-registration-opens",
  registrationClosesAt: "event-registration-closes",
  phoneRequired: "event-phone-required",
  capacity: "event-capacity",
};

/** The error summary: each field with a problem, linked to its control. */
export function FieldErrorSummary({
  errors,
  onGo,
}: {
  errors: EventFieldErrors;
  onGo: (field: EventField) => void;
}) {
  const fields = EVENT_FIELD_ORDER.filter((field) => errors[field]);
  return (
    <Alert variant="destructive">
      <AlertTitle>Couldn&apos;t save this event</AlertTitle>
      <AlertDescription>
        <p>
          {fields.length === 1
            ? "Correct this field, then save again:"
            : `Correct these ${fields.length} fields, then save again:`}
        </p>
        <ul className="mt-1 list-disc pl-5">
          {fields.map((field) => (
            <li key={field}>
              <a
                href={`#${FIELD_CONTROL[field]}`}
                className="font-medium underline underline-offset-2"
                onClick={(click) => {
                  click.preventDefault();
                  onGo(field);
                }}
              >
                {EVENT_FIELD_LABELS[field]}
              </a>
              : {errors[field]}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** What happened to the change notice after a save (ADR 0042): only what really happened. */
export function NotificationResult({
  notification,
  sendingOn,
}: {
  notification: ChangeNotification;
  sendingOn: boolean;
}) {
  if (notification.code === "SUCCESS")
    return (
      <Alert>
        <AlertTitle>Participants are being notified</AlertTitle>
        <AlertDescription>
          The notice is queued for {notification.recipients ?? 0}{" "}
          {notification.recipients === 1 ? "person" : "people"}
          {notification.excluded
            ? ` (${notification.excluded} already had it)`
            : ""}
          .{" "}
          {sendingOn
            ? "Its delivery, recipient by recipient, is on the Communications tab."
            : "Email sending is turned off here, so it stays queued until sending is configured; the Communications tab shows it as waiting."}
        </AlertDescription>
      </Alert>
    );
  if (notification.code === "SKIPPED")
    return (
      <Alert>
        <AlertTitle>Participants were not emailed</AlertTitle>
        <AlertDescription>
          You saved without a notice. You can send one later from the
          Communications tab.
        </AlertDescription>
      </Alert>
    );
  return (
    <Alert variant="destructive">
      <AlertTitle>The event was saved, but nobody was emailed</AlertTitle>
      <AlertDescription>
        {notification.message ?? "The notice could not be queued."} Send it from
        the Communications tab.
      </AlertDescription>
    </Alert>
  );
}
