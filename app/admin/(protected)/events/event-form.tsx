"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AnimatePresence, motion } from "motion/react";
import { History } from "lucide-react";
import { EditorSection } from "@/components/admin/editor-section";
import { ConflictAlert } from "@/components/admin/conflict-alert";
import {
  SaveBar,
  useSaveShortcut,
  useUnsavedWarning,
} from "@/components/admin/save-bar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormField, FormMessage } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { adminErrorMessage } from "@/lib/admin-errors";
import {
  changedFields,
  draftOf,
  effectiveDraft,
  instantFor,
  isPastValue,
  shiftedEnd,
  type EventDraft,
} from "@/lib/admin-events/draft";
import {
  EVENT_STATUS_META,
  type EventLifecycleStatus,
} from "@/lib/admin-events/status";
import type { AdminEvent } from "@/lib/admin-events/types";
import {
  EVENT_DATE_RANGE,
  EVENT_FIELD_ORDER,
  EVENT_FIELD_MESSAGES,
  EVENT_LIMITS,
  isEventDateValue,
  validateEventDetails,
  type EventField,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import { mergeEdits } from "@/lib/edits";
import { describeOptimization } from "@/lib/images/profiles";
import { DURATION, EASE_OUT } from "@/lib/motion/variants";
import { saveEventAction, type SaveEventResult } from "./actions";
import {
  ChangeNoticeDialog,
  type NotifyContext,
  type PendingChange,
} from "./change-notice-dialog";
import { ContentEditor, type ContentView } from "./content-editor";
import { CoverInput } from "./cover-input";
import {
  FIELD_CONTROL,
  FieldErrorSummary,
  NotificationResult,
} from "./form-feedback";
import { MethodChangeDialog, type MethodChange } from "./method-change-dialog";
import { RegistrationFields, type FormAccess } from "./registration-fields";

/** The fields whose message goes away when this part of the draft is edited. */
const ANSWERS: Partial<Record<keyof EventDraft, EventField[]>> = {
  titleEn: ["titleEn", "title"],
  titleAr: ["titleAr", "title"],
  descriptionEn: ["descriptionEn", "description"],
  descriptionAr: ["descriptionAr", "description"],
  eventDate: ["eventDate", "endsAt"],
  endsAt: ["endsAt"],
  location: ["location"],
  phoneRequired: ["phoneRequired"],
  limited: ["capacity"],
  capacity: ["capacity"],
  method: ["registrationMethod", "registrationUrl", "registrationEmail"],
  url: ["registrationUrl"],
  email: ["registrationEmail"],
  opensAt: ["registrationOpensAt", "registrationClosesAt"],
  closesAt: ["registrationOpensAt", "registrationClosesAt"],
};

/** The text of the toast after a save. */
function savedText(result: SaveEventResult) {
  // ADR 0044: a new cover reports what the image pipeline made of it.
  if (result.image)
    return `Cover image optimized: ${describeOptimization(result.image)}`;
  // What happened to a change notice is said once, in the alert above the form.
  if (result.notification) return "What happened to the notice is shown above.";
  return result.registrationMethodChanged
    ? "The event page shows the new way to register."
    : "The latest event details are shown.";
}

/** Asia/Muscat wall-clock time as an instant, or null while it is incomplete. */
const instantOf = (value: string, saved: string | null | undefined) =>
  isEventDateValue(value) ? instantFor(value, saved) : null;

/** Something to confirm before the event is saved. */
type Question =
  | {
      kind: "method";
      change: MethodChange;
      /** Asked by the server, after everything else was confirmed. */
      again: boolean;
    }
  | { kind: "schedule"; change: PendingChange };

/**
 * Creates or edits an event: its content in both languages, schedule and place, cover, and how
 * people register (ADRs 0049 to 0053). Everything typed is one draft, so nothing is lost between
 * languages, tabs, methods or a refused save; when the event is read again, its new values replace
 * only what was not edited.
 */
export function EventForm({
  committees,
  event,
  eventStatus,
  notify = null,
  formAccess,
}: {
  committees: readonly { id: string; name: string }[];
  event?: AdminEvent;
  eventStatus?: EventLifecycleStatus;
  /** For the change notice; null when the viewer cannot see event communications. */
  notify?: NotifyContext | null;
  /** The committees whose registration forms the viewer may see, edit, and open or close. */
  formAccess: Record<keyof FormAccess, readonly string[]>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const notifyRef = useRef<HTMLInputElement>(null);
  const acknowledgedRef = useRef<HTMLInputElement>(null);
  /** Every question was answered: the next submission goes out as it is. */
  const answered = useRef(false);

  const [saved, setSaved] = useState(() => ({ event, draft: draftOf(event) }));
  const [draft, setDraft] = useState(saved.draft);
  if (saved.event !== event) {
    const next = draftOf(event);
    setSaved({ event, draft: next });
    setDraft(mergeEdits(draft, saved.draft, next));
  }
  const [coverChanged, setCoverChanged] = useState(false);
  const [saves, setSaves] = useState(0);
  const [committeeId, setCommitteeId] = useState(committees[0]?.id ?? "");
  const [view, setView] = useState<ContentView>(() => ({
    language: !draft.titleEn && draft.titleAr ? "ar" : "en",
    pane: "write",
  }));
  const [question, setQuestion] = useState<Question | null>(null);

  // Problems found in the browser before sending; the server's own come with its result.
  const [clientErrors, setClientErrors] = useState<EventFieldErrors>({});
  const [cleared, setCleared] = useState<ReadonlySet<EventField>>(new Set());
  const [focus, setFocus] = useState<{ id: string } | null>(null);

  /** Brings a field into view, whatever language or pane hides it, and focuses it. */
  function goTo(field: EventField) {
    const content = /^(title|description)(En|Ar)?$/.exec(field);
    if (!content) return setFocus({ id: FIELD_CONTROL[field] });
    const language = content[2]
      ? content[2] === "Ar"
        ? "ar"
        : "en"
      : view.language === "ar"
        ? "ar"
        : "en";
    setView({
      language: view.language === "both" ? "both" : language,
      pane: "write",
    });
    setFocus({ id: `event-${content[1]}-${language}` });
  }
  function goToFirst(found: EventFieldErrors) {
    const first = EVENT_FIELD_ORDER.find((field) => found[field]);
    if (first) goTo(first);
  }

  const [state, action, pending] = useActionState(
    async (_: SaveEventResult | null, form: FormData) => {
      const result = await saveEventAction(form);
      // Shown together with the result.
      startTransition(() => {
        setCleared(new Set());
        if (result.code === "SUCCESS") {
          // What was sent is what is saved now; anything typed since then is still an edit.
          setSaved((previous) => ({ ...previous, draft }));
          setSaves((count) => count + 1);
          setCoverChanged(false);
        }
        // Someone registered after this page was loaded: ask, with the server's counts.
        if (result.code === "METHOD_CHANGE_UNCONFIRMED")
          setQuestion({
            kind: "method",
            again: true,
            change: {
              from: result.from ?? saved.draft.method,
              to: result.to ?? draft.method,
              confirmed: result.confirmed ?? 0,
              waitlisted: result.waitlisted ?? 0,
              pending: result.pending ?? 0,
            },
          });
        if (result.fields) goToFirst(result.fields);
      });
      return result;
    },
    null
  );

  const archived = eventStatus === "archived";
  const participants = event ? event.confirmedCount + event.waitlistedCount : 0;
  const datePassed = isPastValue(draft.eventDate);
  const committee = event?.committeeId ?? committeeId;
  const access: FormAccess = {
    view: formAccess.view.includes(committee),
    edit: formAccess.edit.includes(committee),
    publish: formAccess.publish.includes(committee),
  };
  const dirty =
    !archived && (coverChanged || changedFields(draft, saved.draft).length > 0);

  const errors: EventFieldErrors = Object.fromEntries(
    Object.entries({ ...state?.fields, ...clientErrors }).filter(
      ([field]) => !cleared.has(field as EventField)
    )
  );
  const hasFieldErrors = Object.keys(errors).length > 0;
  const refused =
    state !== null &&
    !state.fields &&
    !["SUCCESS", "CONFLICT", "METHOD_CHANGE_UNCONFIRMED"].includes(state.code);

  function clear(fields: EventField[]) {
    const shown = fields.filter((field) => errors[field]);
    if (shown.length)
      setCleared((previous) => new Set([...previous, ...shown]));
  }

  function edit(change: Partial<EventDraft>) {
    setDraft((previous) => ({ ...previous, ...change }));
    clear(
      (Object.keys(change) as (keyof EventDraft)[]).flatMap(
        (key) => ANSWERS[key] ?? []
      )
    );
  }

  // After the render that shows the field.
  useEffect(() => {
    if (focus) document.getElementById(focus.id)?.focus();
  }, [focus]);

  const onResult = useEffectEvent((result: SaveEventResult) => {
    if (result.fields || result.code === "METHOD_CHANGE_UNCONFIRMED") return;
    if (result.code !== "SUCCESS") return feedbackRef.current?.focus();
    toast.success("Event changes saved", {
      description: savedText(result),
      id: `event-save-${event?.id ?? "new"}`,
    });
    router.refresh();
  });
  useEffect(() => {
    if (state) onResult(state);
  }, [state]);

  const allowLeaving = useUnsavedWarning(dirty);
  useSaveShortcut(formRef, {
    off: archived,
    busy: pending || question !== null,
  });

  /** Every problem, before anything is sent (ADR 0049); the server and the database check again. */
  function problems(): EventFieldErrors {
    const sent = effectiveDraft(draft, saved.draft);
    const datesChanged =
      sent.opensAt !== saved.draft.opensAt ||
      sent.closesAt !== saved.draft.closesAt;
    // A photo still being made small enough to send (see CoverInput).
    const cover = document.getElementById("event-cover");
    const waiting =
      cover instanceof HTMLInputElement ? cover.validationMessage : "";
    return {
      ...(!event && !committeeId
        ? { committeeId: EVENT_FIELD_MESSAGES.committeeRequired }
        : {}),
      ...(waiting ? { cover: waiting } : {}),
      ...validateEventDetails({
        ...sent,
        capacity: sent.limited ? sent.capacity : null,
        needsDescription: Boolean(event && event.status !== "draft"),
        confirmed: event?.confirmedCount ?? 0,
        registration: {
          method: sent.method,
          url: sent.url,
          email: sent.email,
          opensAt: datesChanged ? sent.opensAt : null,
          closesAt: datesChanged ? sent.closesAt : null,
        },
      }),
    };
  }

  /** ADR 0053: a new method for an event people have registered for here. */
  function methodChange(): MethodChange | null {
    const now = event?.registration;
    if (!now || draft.method === now.method) return null;
    const { method: from, confirmed, waitlisted, pending: waiting } = now;
    return confirmed + waitlisted + waiting > 0
      ? { from, to: draft.method, confirmed, waitlisted, pending: waiting }
      : null;
  }

  /** ADR 0042, 0051: a new schedule or place for an event with registrations or attendance. */
  function scheduleChange(): PendingChange | null {
    if (!event || (participants === 0 && !event.attendedCount)) return null;
    const newDate = instantOf(draft.eventDate, event.eventDate);
    const newEnd = instantOf(draft.endsAt, event.endsAt);
    const newLocation = draft.location.trim() || null;
    const dateChanged =
      newDate !== null && Date.parse(newDate) !== Date.parse(event.eventDate);
    const endChanged =
      (newEnd ? Date.parse(newEnd) : null) !==
      (event.endsAt ? Date.parse(event.endsAt) : null);
    const locationChanged = newLocation !== (event.location ?? null);
    if (!dateChanged && !endChanged && !locationChanged) return null;
    return {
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
        draft.method !== "none" &&
        event.status !== "draft" &&
        Date.parse(event.eventDate) <= Date.now() &&
        newDate !== null &&
        Date.parse(newDate) > Date.now(),
    };
  }

  function send() {
    setQuestion(null);
    answered.current = true;
    formRef.current?.requestSubmit();
  }

  return (
    <form
      id="event-form"
      ref={formRef}
      action={action}
      onSubmit={(submit) => {
        if (answered.current) {
          answered.current = false;
          return;
        }
        if (notifyRef.current) notifyRef.current.value = "";
        if (acknowledgedRef.current) acknowledgedRef.current.value = "";
        const found = problems();
        setClientErrors(found);
        // The answer to an earlier save goes; its fields were checked again just now.
        setCleared(new Set(EVENT_FIELD_ORDER.filter((field) => !found[field])));
        if (Object.keys(found).length) {
          submit.preventDefault();
          goToFirst(found);
          return;
        }
        const method = methodChange();
        const schedule = method ? null : scheduleChange();
        if (method)
          setQuestion({ kind: "method", change: method, again: false });
        else if (schedule) setQuestion({ kind: "schedule", change: schedule });
        else return;
        submit.preventDefault();
      }}
      // React resets a form after its action. The draft holds every field, and the reset listeners of
      // the switch and the cover must not clear what a refused save still needs.
      onResetCapture={(reset) => {
        reset.preventDefault();
        reset.stopPropagation();
      }}
      className="flex min-w-0 flex-col gap-8 [&_:is(input,select,textarea,button)]:scroll-mt-28"
      noValidate
    >
      {event ? (
        <>
          <input type="hidden" name="eventId" value={event.id} />
          <input type="hidden" name="revision" value={event.revision} />
          <input type="hidden" name="notify" ref={notifyRef} defaultValue="" />
          <input
            type="hidden"
            name="registrationAcknowledged"
            ref={acknowledgedRef}
            defaultValue=""
          />
        </>
      ) : (
        <input type="hidden" name="committeeId" value={committeeId} />
      )}

      <SaveBar
        label={eventStatus ? EVENT_STATUS_META[eventStatus].label : "New draft"}
        status={
          archived
            ? "Read-only until it is restored on the Lifecycle tab"
            : event
              ? undefined
              : "Not saved yet"
        }
        dirty={dirty}
        saving={pending}
        disabled={archived}
        note={event ? `Revision ${event.revision}` : undefined}
        action={event ? "Save changes" : "Create draft"}
      />

      <div
        ref={feedbackRef}
        tabIndex={-1}
        className="flex scroll-mt-28 flex-col gap-4 outline-none empty:hidden"
      >
        <AnimatePresence>
          {hasFieldErrors ? (
            <motion.div
              key="fields"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: DURATION.normal, ease: EASE_OUT }}
            >
              <FieldErrorSummary errors={errors} onGo={goTo} />
            </motion.div>
          ) : state?.code === "CONFLICT" ? (
            <ConflictAlert
              onReload={() => {
                allowLeaving();
                window.location.reload();
              }}
            />
          ) : refused ? (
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
        {state?.code === "SUCCESS" && state.notification ? (
          <NotificationResult
            notification={state.notification}
            sendingOn={notify?.sending.on ?? false}
          />
        ) : null}
        {event?.reviewRequired && event.approvedBy && dirty ? (
          <Alert>
            <AlertTitle>Saving clears the approval</AlertTitle>
            <AlertDescription>
              Another active Board Administration or Technical Team user must
              approve the new revision before a later publish or reopen action.
              Changes to a published event appear at once.
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      {question?.kind === "method" ? (
        <MethodChangeDialog
          change={question.change}
          onCancel={() => setQuestion(null)}
          onConfirm={() => {
            if (acknowledgedRef.current) acknowledgedRef.current.value = "yes";
            const schedule = question.again ? null : scheduleChange();
            if (schedule) setQuestion({ kind: "schedule", change: schedule });
            else send();
          }}
        />
      ) : null}
      {question?.kind === "schedule" && event ? (
        <ChangeNoticeDialog
          eventId={event.id}
          change={question.change}
          participants={participants}
          records={{
            attended: event.attendedCount ?? 0,
            certificates: event.certificateCount ?? 0,
            keepsRegistrationClosed:
              question.change.keepsRegistrationClosed ?? false,
          }}
          notify={notify}
          onCancel={() => setQuestion(null)}
          onConfirm={(notice) => {
            if (notifyRef.current)
              notifyRef.current.value = notice
                ? JSON.stringify(notice)
                : "skip";
            send();
          }}
        />
      ) : null}

      <div className="flex flex-col divide-y *:py-8 *:first:pt-0 *:last:pb-0">
        {!event ? (
          <EditorSection
            title="Committee"
            description="The committee that organizes the event and manages it here."
          >
            <div className="grid gap-1.5">
              <Label htmlFor="event-committee" className="sr-only">
                Committee
              </Label>
              <Select
                value={committeeId}
                onValueChange={(value) => {
                  setCommitteeId(value);
                  clear(["committeeId"]);
                }}
              >
                <SelectTrigger
                  id="event-committee"
                  className="h-10 w-full max-w-md"
                  aria-invalid={errors.committeeId ? true : undefined}
                  aria-describedby={
                    errors.committeeId
                      ? "event-committee-error"
                      : "event-committee-hint"
                  }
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
                <p
                  id="event-committee-hint"
                  className="text-xs text-muted-foreground"
                >
                  Only committees where you may create events are shown.
                </p>
              )}
            </div>
          </EditorSection>
        ) : null}

        <ContentEditor
          content={draft}
          onChange={edit}
          errors={errors}
          disabled={archived}
          view={view}
          onView={setView}
        />

        <div className="grid gap-x-12 gap-y-10 @4xl/main:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
          <EditorSection
            title="Schedule and place"
            description="Asia/Muscat time (UTC+04:00). Past, present and future dates are all accepted, before or after the event."
          >
            <div className="grid gap-5 @xl/main:grid-cols-2">
              <FormField
                htmlFor="event-date"
                label="Start date and time"
                error={errors.eventDate}
                className="content-start"
              >
                <Input
                  id="event-date"
                  name="eventDate"
                  type="datetime-local"
                  disabled={archived}
                  required
                  min={EVENT_DATE_RANGE.min}
                  max={EVENT_DATE_RANGE.max}
                  value={draft.eventDate}
                  onChange={(input) => {
                    // Moving the start moves the end with it (the duration is kept).
                    const next = input.target.value;
                    edit({
                      eventDate: next,
                      endsAt: shiftedEnd(draft.eventDate, next, draft.endsAt),
                    });
                  }}
                  className="h-10"
                  aria-invalid={errors.eventDate ? true : undefined}
                  aria-describedby={
                    errors.eventDate ? "event-date-error" : undefined
                  }
                />
              </FormField>
              <div className="grid content-start gap-1.5">
                <Label htmlFor="event-ends">
                  End date and time
                  <span className="font-normal text-muted-foreground">
                    Optional
                  </span>
                </Label>
                <Input
                  id="event-ends"
                  name="endsAt"
                  type="datetime-local"
                  disabled={archived}
                  min={draft.eventDate || EVENT_DATE_RANGE.min}
                  max={EVENT_DATE_RANGE.max}
                  value={draft.endsAt}
                  onChange={(input) => edit({ endsAt: input.target.value })}
                  className="h-10"
                  aria-invalid={errors.endsAt ? true : undefined}
                  aria-describedby={
                    errors.endsAt ? "event-ends-error" : "event-ends-hint"
                  }
                />
                {errors.endsAt ? (
                  <FormMessage id="event-ends-error">
                    {errors.endsAt}
                  </FormMessage>
                ) : (
                  <p
                    id="event-ends-hint"
                    className="text-xs text-muted-foreground"
                  >
                    Moving the start moves the end with it.
                  </p>
                )}
                {draft.endsAt && !archived ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-fit"
                    onClick={() => edit({ endsAt: "" })}
                  >
                    No end time
                  </Button>
                ) : null}
              </div>
            </div>
            <FormField
              htmlFor="event-location"
              label="Location"
              error={errors.location}
            >
              <Input
                id="event-location"
                name="location"
                disabled={archived}
                maxLength={EVENT_LIMITS.location}
                value={draft.location}
                onChange={(input) => edit({ location: input.target.value })}
                className="h-10"
                placeholder="e.g. Block 6, Lecture Hall 3"
                aria-invalid={errors.location ? true : undefined}
                aria-describedby={
                  errors.location ? "event-location-error" : undefined
                }
              />
            </FormField>
            {archived ? null : datePassed ? (
              <Alert>
                <History aria-hidden="true" />
                <AlertTitle>This date has passed</AlertTitle>
                <AlertDescription>
                  The event is recorded as one that already took place: public
                  registration stays closed.{" "}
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
            ) : event && participants > 0 ? (
              <p className="max-w-prose text-xs text-muted-foreground">
                A new schedule or location keeps every registration, attendance
                record and certificate. Before saving you confirm it and choose
                whether to email the {participants} confirmed and waitlisted
                participant{participants === 1 ? "" : "s"}.
              </p>
            ) : null}
          </EditorSection>

          <EditorSection
            title="Cover"
            description="Shown on event lists and at the top of the event page."
          >
            <CoverInput
              key={saves}
              eventId={event?.id}
              coverKey={event?.coverImageKey ?? null}
              disabled={archived}
              invalid={Boolean(errors.cover)}
              onChange={(changed) => {
                setCoverChanged(changed);
                clear(["cover"]);
              }}
            />
            {errors.cover ? (
              <FormMessage id="event-cover-error">{errors.cover}</FormMessage>
            ) : null}
          </EditorSection>
        </div>

        <RegistrationFields
          draft={draft}
          saved={saved.draft}
          event={event}
          onChange={edit}
          errors={errors}
          disabled={archived}
          access={access}
        />
      </div>
    </form>
  );
}
