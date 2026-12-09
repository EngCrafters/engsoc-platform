"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { describeOptimization } from "@/lib/images/profiles";
import { AnimatePresence, motion } from "motion/react";
import { Save } from "lucide-react";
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
import { FormField } from "@/components/ui/form-field";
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
  reviewRequired: boolean;
  approvedBy: string | null;
  confirmedCount: number;
  waitlistedCount: number;
  coverImageKey?: string | null;
  phoneRequired?: boolean;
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
  const errorRef = useRef<HTMLDivElement>(null);
  const archived = eventStatus === "archived";
  const past = eventStatus === "past";

  useEffect(() => {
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
      onSubmit={(submit) => {
        // A new date or location of an event with participants is confirmed first (ADR 0042).
        if (notifyRef.current && !confirmedSubmit.current)
          notifyRef.current.value = "";
        if (confirmedSubmit.current) {
          confirmedSubmit.current = false;
          return;
        }
        if (
          !event ||
          participants === 0 ||
          (eventStatus !== "published" && eventStatus !== "full")
        )
          return;
        const data = new FormData(submit.currentTarget);
        const local = String(data.get("eventDate") ?? "");
        const newDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)
          ? `${local}:00+04:00`
          : null;
        const newLocation = String(data.get("location") ?? "").trim() || null;
        const dateChanged =
          newDate !== null &&
          Date.parse(newDate) !== Date.parse(event.eventDate);
        const locationChanged = newLocation !== (event.location ?? null);
        if (!dateChanged && !locationChanged) return;
        submit.preventDefault();
        setChange({
          dateChanged,
          locationChanged,
          oldDate: event.eventDate,
          newDate: newDate ?? event.eventDate,
          oldLocation: event.location,
          newLocation,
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
            {state?.code === "CONFLICT" ? (
              <ConflictAlert onReload={() => window.location.reload()} />
            ) : state?.code && state.code !== "SUCCESS" ? (
              <motion.div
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
                <Select value={committeeId} onValueChange={setCommitteeId}>
                  <SelectTrigger id="event-committee" className="h-10 w-full">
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
                <p className="text-xs text-muted-foreground">
                  Only committees where you are an active manager are shown.
                </p>
              </div>
            ) : null}
            <FormField htmlFor="event-title" label="Title" required>
              <Input
                id="event-title"
                name="title"
                disabled={archived}
                required
                maxLength={200}
                className="h-10"
                defaultValue={event?.title}
              />
            </FormField>
            <div className="grid gap-1.5">
              <Label htmlFor="event-description">
                Description
                <span className="font-normal text-muted-foreground">
                  Required before publication
                </span>
              </Label>
              <Textarea
                id="event-description"
                name="description"
                disabled={archived}
                defaultValue={event?.description ?? ""}
                className="min-h-32"
                maxLength={10000}
                dir="auto"
              />
              <p className="text-xs text-muted-foreground">
                Paste https:// links or use [Workshop
                details](https://example.com). Paragraphs and line breaks are
                preserved; HTML is displayed as text.
              </p>
            </div>
            <CoverInput
              eventId={event?.id}
              hasCover={Boolean(event?.coverImageKey)}
              disabled={archived}
            />
          </EventFormSection>

          <EventFormSection
            title="Schedule"
            description="Choose when attendees should arrive."
          >
            <div className="grid gap-1.5">
              <Label htmlFor="event-date">
                Date and time
                <span className="font-normal text-muted-foreground">
                  Asia/Muscat (UTC+04:00)
                </span>
              </Label>
              <Input
                id="event-date"
                name="eventDate"
                type="datetime-local"
                disabled={archived}
                readOnly={past}
                required
                defaultValue={event ? muscatDateTimeValue(event.eventDate) : ""}
                className="h-10 w-full sm:w-72"
              />
              {eventStatus === "archived" ? (
                <p className="text-xs text-muted-foreground">
                  Archived events are read-only. Restore the event from the
                  Lifecycle tab before editing its details.
                </p>
              ) : eventStatus === "published" || eventStatus === "full" ? (
                <p className="text-xs text-muted-foreground">
                  {participants > 0
                    ? `Moving the date or the location keeps every registration and attendance record. When you save, you choose whether to email the ${participants} confirmed and waitlisted participant${participants === 1 ? "" : "s"}, and see who would receive it first. `
                    : ""}
                  Capacity cannot be reduced below confirmed registrations.
                </p>
              ) : eventStatus === "past" ? (
                <p className="text-xs text-muted-foreground">
                  This event has started. Its date and capacity are locked;
                  update descriptive details only when the lifecycle rules allow
                  it.
                </p>
              ) : null}
            </div>
          </EventFormSection>

          <EventFormSection
            title="Location"
            description="Where the event takes place."
          >
            <FormField htmlFor="event-location" label="Location">
              <Input
                id="event-location"
                name="location"
                disabled={archived}
                defaultValue={event?.location ?? ""}
                className="h-10"
                placeholder="e.g. Block 6, Lecture Hall 3"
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
              >
                <option value="optional">Optional</option>
                <option value="required">Required</option>
              </select>
              <p className="text-xs text-muted-foreground">
                Members reuse their private profile phone. Missing required
                numbers are saved before registration.
              </p>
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
                onCheckedChange={setHasCapacityLimit}
                aria-label="Limit capacity"
                disabled={archived || past}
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
                  readOnly={past}
                  min="1"
                  required
                  defaultValue={event?.capacity ?? ""}
                  className="h-10 w-full sm:w-40"
                />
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
              : "New events begin as private committee drafts. You can request second-manager review after creating the draft."}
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
