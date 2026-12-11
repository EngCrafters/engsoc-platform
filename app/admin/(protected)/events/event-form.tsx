"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { describeOptimization } from "@/lib/images/profiles";
import { AnimatePresence, motion } from "motion/react";
import { History, Save } from "lucide-react";
import { saveEventAction, type ChangeNotification } from "./actions";
import {
  ChangeNoticeDialog,
  type NotifyContext,
  type PendingChange,
} from "./change-notice-dialog";
import { EventFormSection } from "@/components/admin/event-form-section";
import { EventStatusBadge } from "@/components/admin/event-status-badge";
import { ConflictAlert } from "@/components/admin/conflict-alert";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { FormField, FormMessage } from "@/components/ui/form-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DURATION, EASE_OUT } from "@/lib/motion/variants";
import type { EventLifecycleStatus } from "@/lib/admin-events/status";
import { adminErrorMessage } from "@/lib/admin-errors";
import {
  EVENT_DATE_RANGE,
  EVENT_FIELD_LABELS,
  EVENT_FIELD_ORDER,
  EVENT_FIELD_MESSAGES,
  isEventDateValue,
  validateEventDetails,
  type EventField,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import { CoverInput } from "./cover-input";

type EventValues = {
  id: string;
  title: string;
  description: string | null;
  eventDate: string;
  location: string | null;
  capacity: number | null;
  revision: number;
  committeeId: string;
  status: "draft" | "published" | "full";
  reviewRequired: boolean;
  approvedBy: string | null;
  confirmedCount: number;
  waitlistedCount: number;
  coverImageKey?: string | null;
  phoneRequired?: boolean;
  titleEn?: string | null;
  titleAr?: string | null;
  descriptionEn?: string | null;
  descriptionAr?: string | null;
  endsAt?: string | null;
  attendedCount?: number;
  certificateCount?: number;
  formId?: string | null;
  registration?: {
    open: boolean;
    reason: string | null;
    closesAt: string | null;
  } | null;
};

/** The control each field's message belongs to, for focus and the error summary's links. */
const FIELD_CONTROL: Record<EventField, string> = {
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
  phoneRequired: "event-phone-required",
  capacity: "event-capacity",
};

function muscatDateTimeValue(value: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Muscat",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** The end moved with the start, keeping the duration (ADR 0051); unchanged while either is incomplete. */
function shiftedEnd(previousStart: string, nextStart: string, end: string) {
  if (
    !end ||
    !isEventDateValue(previousStart) ||
    !isEventDateValue(nextStart) ||
    !isEventDateValue(end)
  )
    return end;
  const at = (value: string) => Date.parse(`${value}:00+04:00`);
  return muscatDateTimeValue(
    new Date(at(end) + at(nextStart) - at(previousStart)).toISOString()
  );
}

/** A complete date input value that is at or before now (Asia/Muscat wall-clock time). */
function isPastValue(value: string) {
  return (
    isEventDateValue(value) && Date.parse(`${value}:00+04:00`) <= Date.now()
  );
}

/** What happened to the change notice after a save (ADR 0042): only what really happened. */
function NotificationResult({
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

/** The error summary: each field with a problem, linked to its control. */
function FieldErrorSummary({ errors }: { errors: EventFieldErrors }) {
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
                  document.getElementById(FIELD_CONTROL[field])?.focus();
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

/** aria wiring for a control whose message is shown below it. */
function describedBy(
  errors: EventFieldErrors,
  field: EventField,
  hint?: string
) {
  const id = FIELD_CONTROL[field];
  return {
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby":
      [errors[field] ? `${id}-error` : null, hint ?? null]
        .filter(Boolean)
        .join(" ") || undefined,
  } as const;
}

/** One language's title and description: Arabic is typed right to left, English left to right. */
function LanguagePanel({
  language,
  heading,
  titleLabel,
  descriptionLabel,
  title,
  description,
  errors,
  archived,
}: {
  language: "en" | "ar";
  heading: string;
  titleLabel: string;
  descriptionLabel: string;
  title: string;
  description: string;
  errors: EventFieldErrors;
  archived: boolean;
}) {
  const suffix = language === "en" ? "En" : "Ar";
  const titleField = `title${suffix}` as EventField;
  const descriptionField = `description${suffix}` as EventField;
  const dir = language === "ar" ? "rtl" : "ltr";
  // The "at least one" messages belong to both languages' fields.
  const titleAria = describedBy(
    errors,
    titleField,
    errors.title ? "event-title-error" : undefined
  );
  const descriptionAria = describedBy(
    errors,
    descriptionField,
    [
      errors.description ? "event-description-error" : null,
      "event-description-hint",
    ]
      .filter(Boolean)
      .join(" ")
  );
  return (
    <section
      aria-labelledby={`event-content-${language}`}
      className="flex min-w-0 flex-col gap-4 rounded-lg border p-4"
    >
      <h3
        id={`event-content-${language}`}
        lang={language}
        dir={dir}
        className="text-sm font-semibold"
      >
        {heading}
      </h3>
      <FormField
        htmlFor={FIELD_CONTROL[titleField]}
        label={titleLabel}
        error={errors[titleField]}
      >
        <Input
          id={FIELD_CONTROL[titleField]}
          name={titleField}
          lang={language}
          dir={dir}
          disabled={archived}
          maxLength={200}
          className="h-10"
          defaultValue={title}
          {...titleAria}
          aria-invalid={errors[titleField] || errors.title ? true : undefined}
        />
      </FormField>
      <div className="grid gap-1.5">
        <Label htmlFor={FIELD_CONTROL[descriptionField]}>
          {descriptionLabel}
        </Label>
        <Textarea
          id={FIELD_CONTROL[descriptionField]}
          name={descriptionField}
          lang={language}
          dir={dir}
          disabled={archived}
          defaultValue={description}
          className="min-h-32"
          maxLength={10000}
          {...descriptionAria}
          aria-invalid={
            errors[descriptionField] || errors.description ? true : undefined
          }
        />
        {errors[descriptionField] ? (
          <FormMessage id={`${FIELD_CONTROL[descriptionField]}-error`}>
            {errors[descriptionField]}
          </FormMessage>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The event's title and description in English and Arabic (ADR 0050). Either language may be left
 * empty, but not both titles; the website shows the other language where one is missing.
 */
function BilingualContent({
  event,
  errors,
  archived,
}: {
  event?: EventValues;
  errors: EventFieldErrors;
  archived: boolean;
}) {
  // An event saved before both languages existed shows its text as English.
  const legacy = event && event.titleEn === undefined;
  const value = (text: string | null | undefined) => text ?? "";
  return (
    <fieldset className="@container flex min-w-0 flex-col gap-3">
      <legend className="sr-only">Title and description</legend>
      {errors.title ? (
        <FormMessage id="event-title-error">{errors.title}</FormMessage>
      ) : null}
      {errors.description ? (
        <FormMessage id="event-description-error">
          {errors.description}
        </FormMessage>
      ) : null}
      {/* Side by side only where both fit; stacked in the form's narrow column. */}
      <div className="grid gap-4 @xl:grid-cols-2">
        <LanguagePanel
          language="en"
          heading="English"
          titleLabel="English Title"
          descriptionLabel="English Description"
          title={legacy ? event.title : value(event?.titleEn)}
          description={
            legacy ? value(event.description) : value(event?.descriptionEn)
          }
          errors={errors}
          archived={archived}
        />
        <LanguagePanel
          language="ar"
          heading="العربية"
          titleLabel="Arabic Title — عنوان الفعالية"
          descriptionLabel="Arabic Description — وصف الفعالية"
          title={legacy ? "" : value(event?.titleAr)}
          description={legacy ? "" : value(event?.descriptionAr)}
          errors={errors}
          archived={archived}
        />
      </div>
      <p id="event-description-hint" className="text-xs text-muted-foreground">
        At least one title is required, and a published event needs a
        description in at least one language. Where a language is left empty,
        the website shows the other one. Paste https:// links or use [Workshop
        details](https://example.com); paragraphs and line breaks are kept and
        HTML is shown as text.
      </p>
    </fieldset>
  );
}

export function EventForm({
  committees,
  event,
  eventStatus,
  notify = null,
}: {
  committees: readonly { id: string; name: string }[];
  event?: EventValues;
  eventStatus?: EventLifecycleStatus;
  /** For the change notice; null when the viewer cannot see event communications. */
  notify?: NotifyContext | null;
}) {
  const router = useRouter();
  const failedSubmission = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const notifyRef = useRef<HTMLInputElement>(null);
  const confirmedSubmit = useRef(false);
  const [change, setChange] = useState<PendingChange | null>(null);
  const participants = event ? event.confirmedCount + event.waitlistedCount : 0;
  const [state, action, pending] = useActionState(
    async (_: unknown, form: FormData) => {
      failedSubmission.current = false;
      const result = await saveEventAction(form);
      failedSubmission.current = result.code !== "SUCCESS";
      return result;
    },
    null
  );
  const [committeeId, setCommitteeId] = useState(committees[0]?.id ?? "");
  const [hasCapacityLimit, setHasCapacityLimit] = useState(
    event ? event.capacity !== null : false
  );
  const [dateValue, setDateValue] = useState(
    event ? muscatDateTimeValue(event.eventDate) : ""
  );
  const [endValue, setEndValue] = useState(
    event?.endsAt ? muscatDateTimeValue(event.endsAt) : ""
  );
  // Problems found in the browser before sending; the server's own come with its result.
  const [clientErrors, setClientErrors] = useState<EventFieldErrors>({});
  const [cleared, setCleared] = useState<ReadonlySet<EventField>>(new Set());
  const serverErrors: EventFieldErrors =
    state && "fields" in state && state.fields ? state.fields : {};
  const errors: EventFieldErrors = Object.fromEntries(
    Object.entries({ ...serverErrors, ...clientErrors }).filter(
      ([field]) => !cleared.has(field as EventField)
    )
  );
  const hasFieldErrors = Object.keys(errors).length > 0;
  const errorRef = useRef<HTMLDivElement>(null);
  const archived = eventStatus === "archived";
  const datePassed = isPastValue(dateValue);

  function focusFirst(found: EventFieldErrors) {
    const first = EVENT_FIELD_ORDER.find((field) => found[field]);
    if (first) document.getElementById(FIELD_CONTROL[first])?.focus();
  }

  function clearField(name: string) {
    if (!(EVENT_FIELD_ORDER as readonly string[]).includes(name)) return;
    const field = name as EventField;
    // Typing either language's title or description answers the "at least one" message too.
    const group: EventField | null = field.startsWith("title")
      ? "title"
      : field.startsWith("description")
        ? "description"
        : null;
    const answered = [field, ...(group ? [group] : [])].filter(
      (f) => errors[f]
    );
    if (!answered.length) return;
    setCleared((previous) => new Set([...previous, ...answered]));
  }

  useEffect(() => {
    if (state && "fields" in state && state.fields) {
      focusFirst(state.fields);
      return;
    }
    if (state?.code && state.code !== "SUCCESS") errorRef.current?.focus();
    if (state?.code === "SUCCESS") {
      toast.success("Event changes saved", {
        // ADR 0044: a new cover reports what the image pipeline made of it.
        description:
          "image" in state && state.image
            ? `Cover image optimized: ${describeOptimization(state.image)}`
            : "The latest event details are shown.",
        id: `event-save-${event?.id ?? "new"}`,
      });
      router.refresh();
    }
  }, [router, state, event?.id]);

  return (
    <form
      id="event-form"
      ref={formRef}
      action={action}
      onChange={(change) => {
        const target = change.target as unknown as { name?: unknown };
        if (typeof target.name === "string") clearField(target.name);
      }}
      onSubmit={(submit) => {
        // A new date or location of an event with participants is confirmed first (ADR 0042).
        if (notifyRef.current && !confirmedSubmit.current)
          notifyRef.current.value = "";
        if (confirmedSubmit.current) {
          confirmedSubmit.current = false;
          return;
        }
        const data = new FormData(submit.currentTarget);
        // Every field is checked before anything is sent (ADR 0049); the server checks again.
        const found = validateEventDetails({
          titleEn: String(data.get("titleEn") ?? ""),
          titleAr: String(data.get("titleAr") ?? ""),
          descriptionEn: String(data.get("descriptionEn") ?? ""),
          descriptionAr: String(data.get("descriptionAr") ?? ""),
          eventDate: String(data.get("eventDate") ?? ""),
          endsAt: String(data.get("endsAt") ?? ""),
          location: String(data.get("location") ?? ""),
          capacity: data.has("capacity")
            ? String(data.get("capacity") ?? "")
            : null,
          needsDescription: Boolean(event && event.status !== "draft"),
          confirmed: event?.confirmedCount ?? 0,
        });
        if (!event && !committeeId)
          found.committeeId = EVENT_FIELD_MESSAGES.committeeRequired;
        setCleared(new Set());
        setClientErrors(found);
        if (Object.keys(found).length) {
          submit.preventDefault();
          focusFirst(found);
          return;
        }
        // ADR 0051: a changed schedule or location of an event with registrations or attendance
        // asks for confirmation first (and, when allowed, whether to email participants).
        const attended = event?.attendedCount ?? 0;
        if (!event || (participants === 0 && attended === 0)) return;
        const local = String(data.get("eventDate") ?? "");
        const newDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)
          ? `${local}:00+04:00`
          : null;
        const localEnd = String(data.get("endsAt") ?? "").trim();
        const newEnd = localEnd ? `${localEnd}:00+04:00` : null;
        const newLocation = String(data.get("location") ?? "").trim() || null;
        const dateChanged =
          newDate !== null &&
          Date.parse(newDate) !== Date.parse(event.eventDate);
        const endChanged =
          (newEnd ? Date.parse(newEnd) : null) !==
          (event.endsAt ? Date.parse(event.endsAt) : null);
        const locationChanged = newLocation !== (event.location ?? null);
        if (!dateChanged && !endChanged && !locationChanged) return;
        submit.preventDefault();
        setChange({
          dateChanged,
          endChanged,
          locationChanged,
          oldDate: event.eventDate,
          newDate: newDate ?? event.eventDate,
          oldEnd: event.endsAt ?? null,
          newEnd,
          oldLocation: event.location,
          newLocation,
          // A started, published event moved to a future start keeps registration closed.
          keepsRegistrationClosed:
            event.status !== "draft" &&
            Date.parse(event.eventDate) <= Date.now() &&
            newDate !== null &&
            Date.parse(newDate) > Date.now(),
        });
      }}
      onResetCapture={(event) => {
        // Capture before form-control reset listeners so a failed image save
        // also preserves controlled switches and their dependent inputs.
        if (failedSubmission.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]"
      noValidate
    >
      {event ? (
        <>
          <input type="hidden" name="eventId" value={event.id} />
          <input type="hidden" name="revision" value={event.revision} />
          <input type="hidden" name="notify" ref={notifyRef} defaultValue="" />
        </>
      ) : (
        <input type="hidden" name="committeeId" value={committeeId} />
      )}

      <div className="flex min-w-0 flex-col gap-6">
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <AnimatePresence>
            {hasFieldErrors ? (
              <motion.div
                key="fields"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: DURATION.normal, ease: EASE_OUT }}
              >
                <FieldErrorSummary errors={errors} />
              </motion.div>
            ) : state?.code === "CONFLICT" ? (
              <ConflictAlert onReload={() => window.location.reload()} />
            ) : state?.code &&
              state.code !== "SUCCESS" &&
              !("fields" in state && state.fields) ? (
              <motion.div
                key="error"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: DURATION.normal, ease: EASE_OUT }}
              >
                <Alert variant="destructive">
                  <AlertTitle>Couldn&apos;t save this event</AlertTitle>
                  <AlertDescription>
                    {adminErrorMessage(state.code)}
                  </AlertDescription>
                </Alert>
              </motion.div>
            ) : null}
          </AnimatePresence>
          {state?.code === "SUCCESS" &&
          "notification" in state &&
          state.notification ? (
            <NotificationResult
              notification={state.notification as ChangeNotification}
              sendingOn={notify?.sending.on ?? false}
            />
          ) : null}
        </div>
        {change && event ? (
          <ChangeNoticeDialog
            eventId={event.id}
            change={change}
            participants={participants}
            records={{
              attended: event.attendedCount ?? 0,
              certificates: event.certificateCount ?? 0,
              keepsRegistrationClosed: change.keepsRegistrationClosed ?? false,
            }}
            notify={notify}
            onCancel={() => setChange(null)}
            onConfirm={(notice) => {
              setChange(null);
              if (notifyRef.current)
                notifyRef.current.value = notice
                  ? JSON.stringify(notice)
                  : "skip";
              confirmedSubmit.current = true;
              formRef.current?.requestSubmit();
            }}
          />
        ) : null}

        <div className="flex flex-col divide-y">
          <EventFormSection
            title="Event details"
            description="Give visitors a clear name and description."
          >
            {!event ? (
              <div className="grid gap-1.5">
                <Label htmlFor="event-committee">Committee</Label>
                <Select
                  value={committeeId}
                  onValueChange={(value) => {
                    setCommitteeId(value);
                    clearField("committeeId");
                  }}
                >
                  <SelectTrigger
                    id="event-committee"
                    className="h-10 w-full"
                    {...describedBy(errors, "committeeId")}
                  >
                    <SelectValue placeholder="Choose a committee" />
                  </SelectTrigger>
                  <SelectContent>
                    {committees.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.committeeId ? (
                  <FormMessage id="event-committee-error">
                    {errors.committeeId}
                  </FormMessage>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Only committees where you are an active manager are shown.
                  </p>
                )}
              </div>
            ) : null}
            <BilingualContent
              event={event}
              errors={errors}
              archived={archived}
            />
            <CoverInput
              eventId={event?.id}
              hasCover={Boolean(event?.coverImageKey)}
              disabled={archived}
            />
            {errors.cover ? (
              <FormMessage id="event-cover-error">{errors.cover}</FormMessage>
            ) : null}
          </EventFormSection>

          <EventFormSection
            title="Schedule"
            description="When the event starts and, optionally, ends. Past, present and future dates are all accepted, before or after the event."
          >
            <div className="grid gap-1.5">
              <Label htmlFor="event-date">
                Start date and time
                <span className="font-normal text-muted-foreground">
                  Asia/Muscat (UTC+04:00)
                </span>
              </Label>
              <Input
                id="event-date"
                name="eventDate"
                type="datetime-local"
                disabled={archived}
                required
                min={EVENT_DATE_RANGE.min}
                max={EVENT_DATE_RANGE.max}
                defaultValue={dateValue}
                onChange={(input) => {
                  // Moving the start moves the end with it (the duration is kept).
                  const next = input.target.value;
                  setEndValue((end) => shiftedEnd(dateValue, next, end));
                  setDateValue(next);
                }}
                className="h-10 w-full sm:w-72"
                {...describedBy(errors, "eventDate", "event-date-hint")}
              />
              {errors.eventDate ? (
                <FormMessage id="event-date-error">
                  {errors.eventDate}
                </FormMessage>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="event-ends">
                End date and time
                <span className="font-normal text-muted-foreground">
                  Optional
                </span>
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="event-ends"
                  name="endsAt"
                  type="datetime-local"
                  disabled={archived}
                  min={dateValue || EVENT_DATE_RANGE.min}
                  max={EVENT_DATE_RANGE.max}
                  value={endValue}
                  onChange={(input) => setEndValue(input.target.value)}
                  className="h-10 w-full sm:w-72"
                  {...describedBy(errors, "endsAt", "event-ends-hint")}
                />
                {endValue && !archived ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEndValue("");
                      clearField("endsAt");
                    }}
                  >
                    No end time
                  </Button>
                ) : null}
              </div>
              {errors.endsAt ? (
                <FormMessage id="event-ends-error">{errors.endsAt}</FormMessage>
              ) : (
                <p
                  id="event-ends-hint"
                  className="text-xs text-muted-foreground"
                >
                  After the start. Moving the start moves the end with it; the
                  website shows the time range.
                </p>
              )}
            </div>
            <div className="grid gap-1.5">
              <div id="event-date-hint" className="flex flex-col gap-2">
                {archived ? (
                  <p className="text-xs text-muted-foreground">
                    Archived events are read-only. Restore the event from the
                    Lifecycle tab before editing its details.
                  </p>
                ) : datePassed ? (
                  <Alert>
                    <History aria-hidden="true" />
                    <AlertTitle>This date has passed</AlertTitle>
                    <AlertDescription>
                      The event is recorded as one that already took place:
                      public registration stays closed.{" "}
                      {event?.status === "draft" || !event
                        ? "Once you publish it, it appears under Past Events on the website."
                        : "It is listed under Past Events on the website."}{" "}
                      You can add participants, record attendance and issue
                      certificates from its Registrations and Attendance pages.
                      {participants > 0
                        ? ` Its ${participants} registration${participants === 1 ? "" : "s"}, attendance and certificates are kept.`
                        : ""}
                    </AlertDescription>
                  </Alert>
                ) : event && event.status !== "draft" ? (
                  <p className="text-xs text-muted-foreground">
                    {participants > 0
                      ? `Changing the schedule or the location keeps every registration, attendance record and certificate. Before saving you confirm the change and choose whether to email the ${participants} confirmed and waitlisted participant${participants === 1 ? "" : "s"}. `
                      : ""}
                    Capacity cannot be reduced below confirmed registrations.
                  </p>
                ) : null}
                {event &&
                !archived &&
                !datePassed &&
                event.status !== "draft" &&
                event.registration &&
                !event.registration.open &&
                (event.registration.reason === "ended" ||
                  event.registration.reason === "closed") ? (
                  <Alert>
                    <AlertTitle>Registration is closed</AlertTitle>
                    <AlertDescription>
                      {event.registration.closesAt
                        ? `It closed on ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Muscat" }).format(new Date(event.registration.closesAt))}. `
                        : ""}
                      Registration does not reopen by itself when the date
                      moves. To reopen it, change or clear the closing date in
                      the registration form&apos;s settings
                      {event.formId ? (
                        <>
                          {" "}
                          (
                          <a
                            href={`/admin/forms/${event.formId}/settings`}
                            className="font-medium underline underline-offset-2"
                          >
                            open the settings
                          </a>
                          )
                        </>
                      ) : null}
                      .
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            </div>
          </EventFormSection>

          <EventFormSection
            title="Location"
            description="Where the event takes place."
          >
            <FormField
              htmlFor="event-location"
              label="Location"
              error={errors.location}
            >
              <Input
                id="event-location"
                name="location"
                disabled={archived}
                defaultValue={event?.location ?? ""}
                className="h-10"
                placeholder="e.g. Block 6, Lecture Hall 3"
                {...describedBy(errors, "location")}
              />
            </FormField>
          </EventFormSection>

          <EventFormSection
            title="Registration settings"
            description="Decide whether this event has a capacity limit."
          >
            <div className="grid gap-1.5">
              <Label htmlFor="event-phone-required">
                Phone Number for Registration
              </Label>
              <select
                id="event-phone-required"
                name="phoneRequired"
                defaultValue={event?.phoneRequired ? "required" : "optional"}
                disabled={archived}
                className="h-10 rounded-md border bg-background px-3 text-sm"
                {...describedBy(errors, "phoneRequired")}
              >
                <option value="optional">Optional</option>
                <option value="required">Required</option>
              </select>
              {errors.phoneRequired ? (
                <FormMessage id="event-phone-required-error">
                  {errors.phoneRequired}
                </FormMessage>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Members reuse their private profile phone. Missing required
                  numbers are saved before registration.
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Limit capacity</p>
                <p className="text-sm text-muted-foreground">
                  Confirmed registrations alone consume seats.
                </p>
              </div>
              <Switch
                checked={hasCapacityLimit}
                onCheckedChange={(on) => {
                  setHasCapacityLimit(on);
                  clearField("capacity");
                }}
                aria-label="Limit capacity"
                disabled={archived}
              />
            </div>
            {hasCapacityLimit ? (
              <div className="grid gap-1.5">
                <Label htmlFor="event-capacity">Capacity</Label>
                <Input
                  id="event-capacity"
                  name="capacity"
                  type="number"
                  disabled={archived}
                  min={Math.max(1, event?.confirmedCount ?? 0)}
                  step={1}
                  required
                  defaultValue={event?.capacity ?? ""}
                  className="h-10 w-full sm:w-40"
                  {...describedBy(errors, "capacity", "event-capacity-hint")}
                />
                {errors.capacity ? (
                  <FormMessage id="event-capacity-error">
                    {errors.capacity}
                  </FormMessage>
                ) : null}
                {event && event.confirmedCount > 0 ? (
                  <p
                    id="event-capacity-hint"
                    className="text-xs text-muted-foreground"
                  >
                    At least {event.confirmedCount}: the confirmed registrations
                    keep their seats.
                  </p>
                ) : null}
              </div>
            ) : null}
          </EventFormSection>
        </div>
      </div>

      <aside className="xl:sticky xl:top-6 xl:self-start">
        <div className="flex flex-col gap-4 rounded-lg border p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Status</h2>
            <EventStatusBadge status={eventStatus ?? "draft"} />
          </div>
          <p className="text-sm text-muted-foreground">
            {event
              ? "Save the details before changing publication or review state. Lifecycle actions use the current saved revision."
              : "New events begin as private committee drafts, whatever their date. You can request second-manager review after creating the draft."}
          </p>
          {event ? (
            <dl className="flex flex-col gap-2 border-t pt-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Revision</dt>
                <dd className="font-medium tabular-nums">{event.revision}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">Capacity</dt>
                <dd className="font-medium tabular-nums">
                  {event.capacity ?? "Unlimited"}
                </dd>
              </div>
            </dl>
          ) : null}
          {event?.reviewRequired && event.approvedBy ? (
            <Alert>
              <AlertTitle>Approval will be cleared</AlertTitle>
              <AlertDescription>
                Changing event details creates a new revision. Another active
                Board Administration or Technical Team user must approve it
                before a later publish or reopen action. Published changes
                appear publicly immediately. Saving unchanged details keeps the
                approval.
              </AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" disabled={pending || archived}>
            {pending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Save aria-hidden="true" data-icon="inline-start" />
            )}
            {pending
              ? "Saving…"
              : archived
                ? "Restore to edit"
                : event
                  ? "Save changes"
                  : "Create draft"}
          </Button>
          <p aria-live="polite" className="sr-only">
            {pending ? "Saving event" : ""}
          </p>
        </div>
      </aside>
    </form>
  );
}
