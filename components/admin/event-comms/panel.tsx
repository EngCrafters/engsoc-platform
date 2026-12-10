"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CalendarClock,
  History,
  Mail,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Trash2,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  ComposerFields,
  LANGUAGE_LABELS,
  PreviewPane,
  selectClass,
  specOf,
  type ComposerValue,
} from "@/components/admin/event-comms/composer";
import {
  AUTOMATIC_KINDS,
  CHANGE_KINDS,
  GROUP_LABELS,
  KIND_INFO,
  OFFSET_PRESETS,
  RULE_KINDS,
  kindWords,
  offsetLabel,
  overviewScope,
  type CommScope,
  type DefaultGroup,
  type EventCommKind,
} from "@/lib/event-comms/kinds";
import type {
  AutomaticSummary,
  CommOverview,
  CommRecord,
  CommSetting,
  DeliveryCounts,
  DeliveryRow,
  ReminderRule,
} from "@/lib/event-comms/server";
import {
  cancelCommAction,
  deleteReminderAction,
  deliveriesAction,
  retryCommAction,
  saveReminderAction,
  saveSettingsAction,
  sendCommAction,
  sendWaitingAction,
} from "./actions";

/** A kind in the words of what the overview describes: an event or a form. */
const words = (overview: CommOverview, kind: EventCommKind) =>
  kindWords(kind, overviewScope(overview.event).kind);

export type SendingStatus = {
  on: boolean;
  reason: string | null;
  /** Only allow-listed addresses receive email here (not the live production deployment). */
  allowlist: boolean;
};

const when = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "";

const GROUPS = [
  {
    title: "Sent automatically",
    description:
      "Off until you turn them on. They go to each person once, as they register or get a seat.",
    kinds: AUTOMATIC_KINDS,
  },
  {
    title: "When the date or place changes",
    description:
      "Offered when you save a new date, time or location; you can also send them from here.",
    kinds: CHANGE_KINDS,
  },
  {
    title: "Reminders and follow-ups",
    description: "Send now, schedule, or add a reminder rule below.",
    kinds: RULE_KINDS,
  },
  {
    title: "Announcements",
    description: "Tell participants about a change of plan or anything else.",
    kinds: [
      "cancellation",
      "postponed",
      "reopened",
      "announcement",
    ] as EventCommKind[],
  },
];

const HALT_LABELS: Record<NonNullable<CommRecord["haltReason"]>, string> = {
  SENDER_NOT_AUTHORIZED:
    "Stopped: its sender can no longer send event emails. Retry to send as you.",
  MISSED:
    "Missed: no email dispatch ran between its time and the start of the event.",
  EVENT_UNAVAILABLE: "Not sent: the event was archived or unpublished.",
  TEMPLATE_UNAVAILABLE: "Not sent: its template can no longer be used.",
};

const SKIP_LABELS: Record<string, string> = {
  suppressed: "Address suppressed (bounced or complained)",
  registration_ended: "Registration ended",
  cancelled: "Cancelled before sending",
  not_eligible: "Event archived or unpublished",
  sender_not_authorized: "Sender lost permission",
  unsubscribed: "Unsubscribed",
};

function countsText(c: DeliveryCounts | null) {
  if (!c) return "";
  const parts = [
    c.accepted + c.delivered
      ? `${c.accepted + c.delivered} sent${c.delivered ? ` (${c.delivered} delivered)` : ""}`
      : null,
    c.pending + c.sending ? `${c.pending + c.sending} waiting` : null,
    c.failed ? `${c.failed} failed` : null,
    c.skipped ? `${c.skipped} not sent` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No recipients";
}

function statusOf(r: CommRecord): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  const c = r.counts;
  switch (r.status) {
    case "draft":
      return { label: "Draft", variant: "outline" };
    case "scheduled":
      return { label: "Scheduled", variant: "secondary" };
    case "queued":
      return { label: "Queued", variant: "secondary" };
    case "sending":
      return { label: "Sending", variant: "secondary" };
    case "cancelled":
      return { label: "Cancelled", variant: "outline" };
    case "halted":
      return { label: "Not sent", variant: "destructive" };
    default:
      if (c && c.failed && !(c.accepted + c.delivered))
        return { label: "Failed", variant: "destructive" };
      if (c && c.failed)
        return { label: "Sent, some failed", variant: "destructive" };
      return { label: "Sent (provider accepted)", variant: "default" };
  }
}

/** A Muscat datetime-local value as an ISO time. */
const muscatIso = (local: string) =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00+04:00` : null;

function initialValue(
  setting: CommSetting | undefined,
  kind: EventCommKind,
  templates: CommOverview["templates"]
): ComposerValue {
  return {
    kind,
    templateId: setting?.templateId ?? templates[0]?.id ?? "",
    language: setting?.language ?? "both",
    recipients: setting?.recipients ?? KIND_INFO[kind].recipients,
    registrations: [],
    subjectEn: setting?.subjectEn ?? "",
    subjectAr: setting?.subjectAr ?? "",
    customTextEn: setting?.customTextEn ?? "",
    customTextAr: setting?.customTextAr ?? "",
    resend: false,
  };
}

export function CommunicationsPanel({
  overview,
  sending,
}: {
  overview: CommOverview;
  sending: SendingStatus;
}) {
  const router = useRouter();
  const { abilities, event } = overview;
  // An event's communications, or a registration form's without an event (ADR 0047).
  const scope = overviewScope(event);
  const noun = scope.kind === "form" ? "form" : "event";
  const settings = useMemo(
    () => new Map(overview.settings.map((s) => [s.kind, s])),
    [overview.settings]
  );
  const templateName = (id: string) =>
    overview.templates.find((t) => t.id === id)?.name ?? "Unavailable template";
  const [compose, setCompose] = useState<{
    value: ComposerValue;
    draftId: string | null;
  } | null>(null);
  const [editing, setEditing] = useState<CommSetting | null>(null);
  const [rule, setRule] = useState<ReminderRule | "new" | null>(null);
  const [deliveries, setDeliveries] = useState<{
    title: string;
    target: { campaignId: string } | { automaticKind: string };
  } | null>(null);
  const closed =
    scope.kind === "form"
      ? event.available === false
      : event.archived || event.status === "draft";

  // While anything is waiting, show its real progress as the worker sends it.
  const waiting =
    overview.history.some(
      (r) => r.status === "queued" || r.status === "sending"
    ) ||
    overview.automatic.some((a) => a.counts.pending + a.counts.sending > 0);
  useEffect(() => {
    if (!waiting || !sending.on) return;
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      router.refresh();
      if (ticks >= 24) window.clearInterval(timer);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [waiting, sending.on, router]);

  return (
    <div className="flex flex-col gap-8">
      {!sending.on ? (
        <Alert variant="destructive">
          <Mail aria-hidden="true" />
          <AlertTitle>Email sending is turned off here</AlertTitle>
          <AlertDescription>
            {sending.reason ?? "No email provider is configured."} Emails you
            send are queued and shown as waiting; none is delivered until
            sending is configured.
          </AlertDescription>
        </Alert>
      ) : sending.allowlist ? (
        <Alert>
          <Mail aria-hidden="true" />
          <AlertTitle>Test environment</AlertTitle>
          <AlertDescription>
            Only allow-listed test addresses receive email here. Anyone else is
            recorded as failed (&quot;not allowed&quot;), never sent.
          </AlertDescription>
        </Alert>
      ) : null}
      {closed ? (
        <Alert>
          <AlertTitle>This {noun} cannot send emails now</AlertTitle>
          <AlertDescription>
            {scope.kind === "form"
              ? "Only published or closed forms send emails."
              : "Archived events and unpublished drafts send nothing."}{" "}
            History stays visible.
          </AlertDescription>
        </Alert>
      ) : null}

      <section aria-labelledby="comm-kinds" className="flex flex-col gap-4">
        <div>
          <h2 id="comm-kinds" className="text-base font-semibold">
            Emails for this {noun}
          </h2>
          <p className="text-sm text-muted-foreground">
            Each kind has its own template, recipients and message. Emails go
            through the Email Centre&apos;s delivery, within the daily sending
            limit.
          </p>
        </div>
        {GROUPS.map((group) => ({
          ...group,
          // A form without an event offers no event-only kinds (ADR 0047).
          kinds: group.kinds.filter((kind) => settings.has(kind)),
        }))
          .filter((group) => group.kinds.length > 0)
          .map((group) => (
            <div key={group.title} className="flex flex-col gap-2">
              <div>
                <h3 className="text-sm font-medium">{group.title}</h3>
                <p className="text-xs text-muted-foreground">
                  {group.description}
                </p>
              </div>
              <ul className="divide-y rounded-lg border">
                {group.kinds.map((kind) => {
                  const s = settings.get(kind);
                  const automatic = AUTOMATIC_KINDS.includes(kind);
                  const change = CHANGE_KINDS.includes(kind);
                  return (
                    <li
                      key={kind}
                      className="flex flex-wrap items-start justify-between gap-3 p-3"
                    >
                      <div className="flex min-w-0 max-w-xl flex-col gap-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          {words(overview, kind).label}
                          {automatic ? (
                            <Badge variant={s?.enabled ? "default" : "outline"}>
                              {s?.enabled ? "On" : "Off"}
                            </Badge>
                          ) : null}
                          {change ? (
                            <Badge variant="outline">
                              {s?.enabled
                                ? "Notify by default"
                                : "Do not notify by default"}
                            </Badge>
                          ) : null}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {words(overview, kind).description}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {s ? templateName(s.templateId) : ""} ·{" "}
                          {
                            GROUP_LABELS[
                              s?.recipients ?? KIND_INFO[kind].recipients
                            ]
                          }{" "}
                          · {LANGUAGE_LABELS[s?.language ?? "both"]}
                        </p>
                        {automatic && s?.enabled && !s.senderAuthorized ? (
                          <p className="text-xs text-destructive">
                            Paused:{" "}
                            {s.updatedByEmail ?? "the person who turned it on"}{" "}
                            can no longer send event emails, so registrations
                            are not emailed. Save the settings again to send as
                            you.
                          </p>
                        ) : automatic && s?.enabled ? (
                          <p className="text-xs text-muted-foreground">
                            Sent as {s.updatedByEmail ?? "a removed account"}.
                          </p>
                        ) : null}
                        {s?.problem ? (
                          <p className="text-xs text-destructive">
                            {s.problem.code === "FIELDS_UNAVAILABLE"
                              ? "Its template uses fields this email cannot fill; choose another."
                              : s.problem.field === "subject"
                                ? "Add a subject for each chosen language."
                                : "Its template can no longer be used; choose another."}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {abilities.templates ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => s && setEditing(s)}
                          >
                            <Settings2
                              aria-hidden="true"
                              data-icon="inline-start"
                            />
                            Settings
                          </Button>
                        ) : null}
                        {abilities.send && !automatic ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={closed}
                            onClick={() =>
                              setCompose({
                                value: initialValue(
                                  s,
                                  kind,
                                  overview.templates
                                ),
                                draftId: null,
                              })
                            }
                          >
                            <Send aria-hidden="true" data-icon="inline-start" />
                            Write email
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
      </section>

      <RemindersSection
        overview={overview}
        templateName={templateName}
        onEdit={setRule}
      />

      <HistorySection
        overview={overview}
        sending={sending}
        onDeliveries={setDeliveries}
        onContinue={(r) =>
          setCompose({
            draftId: r.id,
            value: {
              kind: r.kind,
              templateId: r.template?.id ?? overview.templates[0]?.id ?? "",
              language: r.language,
              recipients: r.recipients,
              registrations: r.registrations,
              subjectEn: r.subjectEn ?? "",
              subjectAr: r.subjectAr ?? "",
              customTextEn: r.customTextEn ?? "",
              customTextAr: r.customTextAr ?? "",
              resend: r.resend,
            },
          })
        }
      />

      {compose ? (
        <ComposeDialog
          key={compose.draftId ?? compose.value.kind}
          overview={overview}
          initial={compose.value}
          draftId={compose.draftId}
          onClose={() => setCompose(null)}
        />
      ) : null}
      {editing ? (
        <SettingsDialog
          key={editing.kind}
          overview={overview}
          setting={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {rule ? (
        <ReminderDialog
          key={rule === "new" ? "new" : rule.id}
          overview={overview}
          rule={rule === "new" ? null : rule}
          onClose={() => setRule(null)}
        />
      ) : null}
      {deliveries ? (
        <DeliveriesDialog
          scope={scope}
          title={deliveries.title}
          target={deliveries.target}
          onClose={() => setDeliveries(null)}
        />
      ) : null}
    </div>
  );
}

function ComposeDialog({
  overview,
  initial,
  draftId,
  onClose,
}: {
  overview: CommOverview;
  initial: ComposerValue;
  draftId: string | null;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [timing, setTiming] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  const [requestKey] = useState(() => crypto.randomUUID());
  const [previewed, setPreviewed] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(specOf(value));
  const sendAfter = timing === "later" ? muscatIso(at) : null;
  const submit = (draft: boolean) =>
    start(async () => {
      setError(null);
      const result = await sendCommAction(overviewScope(overview.event), {
        ...specOf(value),
        sendAfter: draft
          ? timing === "later"
            ? muscatIso(at)
            : null
          : sendAfter,
        draft,
        draftId,
        requestKey,
      });
      if (result.code !== "SUCCESS") {
        setError(
          result.code === "NO_RECIPIENTS" && typeof result.total === "number"
            ? `${result.message} (${result.total} in the group already received it; tick "Send again" to resend.)`
            : result.message
        );
        return;
      }
      toast.success(
        result.status === "draft"
          ? "Draft saved"
          : result.status === "scheduled"
            ? `Scheduled for ${when(sendAfter)}`
            : `Queued for ${result.recipients} ${result.recipients === 1 ? "person" : "people"}`,
        {
          description:
            result.status === "queued"
              ? `${result.excluded ? `${result.excluded} already had it and were left out. ` : ""}Delivery is shown in the history below.`
              : result.status === "scheduled"
                ? "Recipients are chosen when it is sent."
                : undefined,
        }
      );
      onClose();
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{words(overview, value.kind).label}</DialogTitle>
          <DialogDescription>
            {[overview.event.title, when(overview.event.eventDate)]
              .filter(Boolean)
              .join(" · ")}
          </DialogDescription>
        </DialogHeader>
        <ComposerFields
          value={value}
          onChange={setValue}
          templates={overview.templates}
          people={overview.people}
          groups={overview.groups}
          disabled={pending}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">When</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="timing"
              checked={timing === "now"}
              onChange={() => setTiming("now")}
            />
            Send now
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <input
              type="radio"
              name="timing"
              checked={timing === "later"}
              onChange={() => setTiming("later")}
            />
            Schedule for
            <Input
              type="datetime-local"
              aria-label="Send at (Muscat time)"
              className="h-9 w-56"
              value={at}
              disabled={timing !== "later"}
              onChange={(e) => setAt(e.target.value)}
            />
            <span className="text-xs text-muted-foreground">Muscat time</span>
          </label>
          {timing === "later" ? (
            <p className="text-xs text-muted-foreground">
              Recipients are chosen when it is sent, from the registrations at
              that time. It goes out at the first email dispatch after this
              time.
            </p>
          ) : null}
        </fieldset>
        <PreviewPane
          scope={overviewScope(overview.event)}
          value={value}
          onResult={(r) => setPreviewed(r?.code === "SUCCESS" ? key : null)}
        />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => submit(true)}
          >
            Save draft
          </Button>
          <Button
            type="button"
            disabled={
              pending || previewed !== key || (timing === "later" && !sendAfter)
            }
            title={previewed !== key ? "Preview first" : undefined}
            onClick={() => submit(false)}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {timing === "later" ? "Schedule" : "Send now"}
          </Button>
        </DialogFooter>
        {previewed !== key ? (
          <p className="text-right text-xs text-muted-foreground">
            Preview the current choices to send.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SettingsDialog({
  overview,
  setting,
  onClose,
}: {
  overview: CommOverview;
  setting: CommSetting;
  onClose: () => void;
}) {
  const kind = setting.kind;
  const automatic = AUTOMATIC_KINDS.includes(kind);
  const change = CHANGE_KINDS.includes(kind);
  const [value, setValue] = useState(
    initialValue(setting, kind, overview.templates)
  );
  const [enabled, setEnabled] = useState(setting.enabled);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = () =>
    start(async () => {
      setError(null);
      const spec = specOf(value);
      const result = await saveSettingsAction(overviewScope(overview.event), {
        ...spec,
        recipients:
          spec.recipients === "selected"
            ? KIND_INFO[kind].recipients
            : spec.recipients,
        enabled,
      });
      if (result.code !== "SUCCESS") {
        setError(result.message);
        return;
      }
      toast.success("Settings saved");
      onClose();
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{words(overview, kind).label}: settings</DialogTitle>
          <DialogDescription>
            {words(overview, kind).description}
          </DialogDescription>
        </DialogHeader>
        {automatic || change ? (
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div>
              <p className="text-sm font-medium">
                {automatic
                  ? "Send automatically"
                  : "Notify participants by default"}
              </p>
              <p className="text-xs text-muted-foreground">
                {automatic
                  ? "Each new registration (or promotion) is emailed once, sent as you. Needs the “Send event emails” permission."
                  : "The save dialog starts with “Email participants” switched on. You still confirm each time."}
              </p>
            </div>
            <Switch
              checked={enabled}
              onCheckedChange={setEnabled}
              aria-label={
                automatic ? "Send automatically" : "Notify by default"
              }
              disabled={automatic && !overview.abilities.send}
            />
          </div>
        ) : null}
        <ComposerFields
          value={value}
          onChange={setValue}
          templates={overview.templates}
          people={[]}
          groups={overview.groups}
          allowSelected={false}
          allowResend={false}
          disabled={pending}
        />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={pending} onClick={save}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            Save settings
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemindersSection({
  overview,
  templateName,
  onEdit,
}: {
  overview: CommOverview;
  templateName: (id: string) => string;
  onEdit: (rule: ReminderRule | "new") => void;
}) {
  const [pending, start] = useTransition();
  const can = overview.abilities.reminders && overview.abilities.send;
  const remove = (id: string) =>
    start(async () => {
      const result = await deleteReminderAction(
        overviewScope(overview.event),
        id
      );
      if (result.code === "SUCCESS") toast.success("Reminder rule removed");
      else toast.error(result.message);
    });
  return (
    <section aria-labelledby="comm-rules" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="comm-rules" className="text-base font-semibold">
            Reminder rules
          </h2>
          <p className="text-sm text-muted-foreground">
            {overview.event.id
              ? "Sent once for each date the event has, at the first email dispatch after their time. A reminder not sent before the event starts is recorded as missed."
              : "Sent once for the activity\u2019s start (a follow-up after its end), at the first email dispatch after their time. A reminder not sent before the activity starts is recorded as missed."}
          </p>
          {!overview.event.id && !overview.event.eventDate ? (
            <p className="text-sm text-muted-foreground">
              Set the activity&apos;s start in the form&apos;s settings to add
              reminder rules.
            </p>
          ) : null}
        </div>
        {can ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={
              overview.event.archived ||
              !overview.event.eventDate ||
              overview.reminders.length >= 10
            }
            onClick={() => onEdit("new")}
          >
            <Plus aria-hidden="true" data-icon="inline-start" />
            Add reminder
          </Button>
        ) : null}
      </div>
      {overview.reminders.length ? (
        <ul className="divide-y rounded-lg border">
          {overview.reminders.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-start justify-between gap-3 p-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <CalendarClock aria-hidden="true" className="size-4" />
                  {words(overview, r.kind).label}:{" "}
                  {offsetLabel(r.offsetMinutes)}
                  {!r.enabled ? <Badge variant="outline">Off</Badge> : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {GROUP_LABELS[r.recipients]} · {templateName(r.templateId)} ·{" "}
                  {r.handled
                    ? "Done for the current date"
                    : `Due ${when(r.dueAt)}`}
                </p>
                {!r.senderAuthorized ? (
                  <p className="text-xs text-destructive">
                    Its sender ({r.updatedByEmail ?? "a removed account"}) can
                    no longer send event emails: it will be stopped. Save it
                    again to send as you.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Sent as {r.updatedByEmail}
                  </p>
                )}
              </div>
              {can ? (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onEdit(r)}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => remove(r.id)}
                    aria-label={`Remove the reminder ${offsetLabel(r.offsetMinutes)}`}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No reminder rules.</p>
      )}
    </section>
  );
}

function ReminderDialog({
  overview,
  rule,
  onClose,
}: {
  overview: CommOverview;
  rule: ReminderRule | null;
  onClose: () => void;
}) {
  const kind = rule?.kind ?? "reminder";
  const [value, setValue] = useState<ComposerValue>(() =>
    rule
      ? {
          kind,
          templateId: rule.templateId,
          language: rule.language,
          recipients: rule.recipients,
          registrations: [],
          subjectEn: rule.subjectEn ?? "",
          subjectAr: rule.subjectAr ?? "",
          customTextEn: rule.customTextEn ?? "",
          customTextAr: rule.customTextAr ?? "",
          resend: false,
        }
      : initialValue(
          overview.settings.find((s) => s.kind === "reminder"),
          "reminder",
          overview.templates
        )
  );
  const initialMinutes = rule?.offsetMinutes ?? 1440;
  const preset = OFFSET_PRESETS.find((p) => p.minutes === initialMinutes);
  const [choice, setChoice] = useState<string>(
    preset ? String(preset.minutes) : "custom"
  );
  const abs = Math.abs(initialMinutes);
  const [amount, setAmount] = useState(
    String(abs % 1440 === 0 ? abs / 1440 : abs % 60 === 0 ? abs / 60 : abs)
  );
  const [unit, setUnit] = useState(
    abs % 1440 === 0 ? "1440" : abs % 60 === 0 ? "60" : "1"
  );
  const [direction, setDirection] = useState(
    initialMinutes < 0 ? "after" : "before"
  );
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const minutes =
    choice === "custom"
      ? Number(amount) * Number(unit) * (direction === "after" ? -1 : 1)
      : Number(choice);
  const save = () =>
    start(async () => {
      setError(null);
      const spec = specOf(value);
      const result = await saveReminderAction(
        overviewScope(overview.event),
        rule?.id ?? null,
        {
          ...spec,
          recipients: spec.recipients as DefaultGroup,
          offsetMinutes: minutes,
          enabled,
        }
      );
      if (result.code !== "SUCCESS") {
        setError(result.message);
        return;
      }
      toast.success(
        "Reminder rule saved",
        result.passed
          ? {
              description:
                "Its time has already passed for the current date, so it sends nothing now; it applies if the date changes. Use “Write email” to send one now.",
            }
          : undefined
      );
      onClose();
    });
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {rule ? "Edit reminder rule" : "Add a reminder rule"}
          </DialogTitle>
          <DialogDescription>
            The rule sends as you, once for each date the event has.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="rule-kind">Email</Label>
            <select
              id="rule-kind"
              className={selectClass}
              value={value.kind}
              onChange={(e) => {
                const next = e.target.value as EventCommKind;
                setValue(
                  initialValue(
                    overview.settings.find((s) => s.kind === next),
                    next,
                    overview.templates
                  )
                );
              }}
            >
              {RULE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {words(overview, k).label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rule-when">When</Label>
            <select
              id="rule-when"
              className={selectClass}
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
            >
              {OFFSET_PRESETS.map((p) => (
                <option key={p.minutes} value={p.minutes}>
                  {p.label}
                </option>
              ))}
              <option value="custom">Custom</option>
            </select>
          </div>
        </div>
        {choice === "custom" ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min={1}
              aria-label="Amount"
              className="h-10 w-24"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <select
              aria-label="Unit"
              className={`${selectClass} w-32`}
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
            >
              <option value="1">minutes</option>
              <option value="60">hours</option>
              <option value="1440">days</option>
            </select>
            <select
              aria-label="Before or after the start"
              className={`${selectClass} w-48`}
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            >
              <option value="before">before the start</option>
              <option value="after">after the start</option>
            </select>
          </div>
        ) : null}
        <ComposerFields
          value={value}
          onChange={setValue}
          templates={overview.templates}
          people={[]}
          groups={overview.groups}
          allowSelected={false}
          allowResend={false}
          disabled={pending}
        />
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Rule is on
        </label>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending || !Number.isInteger(minutes) || minutes === 0}
            onClick={save}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            Save rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistorySection({
  overview,
  sending,
  onDeliveries,
  onContinue,
}: {
  overview: CommOverview;
  sending: SendingStatus;
  onDeliveries: (d: {
    title: string;
    target: { campaignId: string } | { automaticKind: string };
  }) => void;
  onContinue: (r: CommRecord) => void;
}) {
  const { abilities } = overview;
  const scope = overviewScope(overview.event);
  const [pending, start] = useTransition();
  const act = (
    fn: () => Promise<
      { code: string; message: string } & Record<string, unknown>
    >,
    done: (r: Record<string, unknown>) => string
  ) =>
    start(async () => {
      const result = await fn();
      if (result.code === "SUCCESS") toast.success(done(result));
      else toast.error(result.message);
    });
  const retry = (target: { campaignId: string } | { automaticKind: string }) =>
    act(
      () => retryCommAction(scope, target),
      (r) =>
        `${r.retried} failed email${r.retried === 1 ? "" : "s"} queued again`
    );
  const sendNow = (campaignId: string | null) =>
    act(
      () => sendWaitingAction(scope, campaignId),
      (r) =>
        `Sent a batch: ${r.accepted} accepted, ${r.failed} failed, ${r.retrying} to retry${r.limited ? " (daily limit or provider pause reached)" : ""}`
    );
  const records = overview.history;
  return (
    <section aria-labelledby="comm-history" className="flex flex-col gap-3">
      <div>
        <h2
          id="comm-history"
          className="flex items-center gap-2 text-base font-semibold"
        >
          <History aria-hidden="true" className="size-4" />
          History
        </h2>
        <p className="text-sm text-muted-foreground">
          “Sent” means the email provider accepted the message; “delivered”
          appears when it reports delivery. Failed emails can be sent again;
          people who already received one are never emailed twice by a retry.
        </p>
      </div>
      {overview.automatic.length ? (
        <ul className="divide-y rounded-lg border">
          {overview.automatic.map((a: AutomaticSummary) => (
            <li
              key={a.kind}
              className="flex flex-wrap items-start justify-between gap-3 p-3"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {words(overview, a.kind).label}
                  <Badge variant="outline">Automatic</Badge>
                </p>
                <p className="text-xs text-muted-foreground">
                  {a.messages} email{a.messages === 1 ? "" : "s"} · last{" "}
                  {when(a.lastAt)} · {countsText(a.counts)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {abilities.history ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onDeliveries({
                        title: words(overview, a.kind).label,
                        target: { automaticKind: a.kind },
                      })
                    }
                  >
                    Recipients
                  </Button>
                ) : null}
                {abilities.retry && abilities.send && a.counts.failed ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => retry({ automaticKind: a.kind })}
                  >
                    <RotateCcw aria-hidden="true" data-icon="inline-start" />
                    Retry failed
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {records.length ? (
        <ul className="divide-y rounded-lg border">
          {records.map((r) => {
            const status = statusOf(r);
            const c = r.counts;
            const retryable =
              (c?.failed ?? 0) > 0 ||
              (r.haltReason === "SENDER_NOT_AUTHORIZED" &&
                (c?.skipped ?? 0) > 0);
            return (
              <li
                key={r.id}
                className="flex flex-wrap items-start justify-between gap-3 p-3"
              >
                <div className="flex min-w-0 max-w-2xl flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {words(overview, r.kind).label}
                    <Badge variant={status.variant}>{status.label}</Badge>
                    {r.origin === "reminder_rule" ? (
                      <Badge variant="outline">
                        Rule
                        {typeof r.ruleId === "string" ? "" : " (removed)"}
                      </Badge>
                    ) : null}
                    {r.round ? (
                      <Badge variant="outline">Retried {r.round}×</Badge>
                    ) : null}
                  </p>
                  <p className="truncate text-xs" dir="auto">
                    {r.subjectEn ?? r.subjectAr}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.template
                      ? `${r.template.name} v${r.template.version}`
                      : "No template"}{" "}
                    · {GROUP_LABELS[r.recipients] ?? r.recipients}
                    {r.recipients === "selected"
                      ? ` (${r.registrations.length})`
                      : ""}{" "}
                    · by {r.queuedByEmail ?? r.createdByEmail ?? "the system"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.status === "draft"
                      ? `Saved ${when(r.createdAt)}`
                      : r.status === "scheduled"
                        ? `Scheduled for ${when(r.sendAfter)}${sending.on ? "" : " (sending is off)"}`
                        : `${r.origin === "reminder_rule" ? `Due ${when(r.sendAfter)}, queued` : "Queued"} ${when(r.queuedAt)}${r.completedAt ? ` · finished ${when(r.completedAt)}` : ""}${r.cancelledAt ? ` · cancelled ${when(r.cancelledAt)}` : ""}`}
                  </p>
                  {c ? (
                    <p className="text-xs">
                      {r.recipientCount ?? c.total} recipient
                      {(r.recipientCount ?? c.total) === 1 ? "" : "s"} ·{" "}
                      {countsText(c)}
                    </p>
                  ) : null}
                  {r.haltReason ? (
                    <p className="text-xs text-destructive">
                      {HALT_LABELS[r.haltReason]}
                    </p>
                  ) : null}
                  {(r.status === "queued" || r.status === "sending") &&
                  !sending.on ? (
                    <p className="text-xs text-destructive">
                      Waiting: email sending is turned off here.
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {r.status === "draft" && abilities.send ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onContinue(r)}
                    >
                      Continue
                    </Button>
                  ) : null}
                  {(r.status === "queued" || r.status === "sending") &&
                  abilities.send &&
                  sending.on ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => sendNow(r.id)}
                    >
                      <Send aria-hidden="true" data-icon="inline-start" />
                      Send waiting now
                    </Button>
                  ) : null}
                  {c && c.total && abilities.history ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onDeliveries({
                          title: words(overview, r.kind).label,
                          target: { campaignId: r.id },
                        })
                      }
                    >
                      Recipients
                    </Button>
                  ) : null}
                  {retryable && abilities.retry && abilities.send ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => retry({ campaignId: r.id })}
                    >
                      <RotateCcw aria-hidden="true" data-icon="inline-start" />
                      Retry failed
                    </Button>
                  ) : null}
                  {["draft", "scheduled", "queued", "sending"].includes(
                    r.status
                  ) && abilities.send ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        act(
                          () => cancelCommAction(scope, r.id),
                          (x) =>
                            x.discarded
                              ? "Draft discarded"
                              : `Cancelled; ${x.notSent} waiting email${x.notSent === 1 ? "" : "s"} will not be sent`
                        )
                      }
                    >
                      {r.status === "draft" ? "Discard" : "Cancel"}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : overview.automatic.length ? null : (
        <p className="text-sm text-muted-foreground">
          No emails have been sent for this{" "}
          {scope.kind === "form" ? "form" : "event"} yet.
        </p>
      )}
    </section>
  );
}

function DeliveriesDialog({
  scope,
  title,
  target,
  onClose,
}: {
  scope: CommScope;
  title: string;
  target: { campaignId: string } | { automaticKind: string };
  onClose: () => void;
}) {
  const [rows, setRows] = useState<DeliveryRow[] | null>(null);
  const [code, setCode] = useState<string | null>(null);
  // Keyed on the scope's values: the object is rebuilt on every render of the panel.
  const { kind, id } = scope;
  useEffect(() => {
    let live = true;
    void deliveriesAction({ kind, id }, target).then((result) => {
      if (!live) return;
      setRows(result.deliveries);
      setCode(result.code);
    });
    return () => {
      live = false;
    };
  }, [kind, id, target]);
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}: recipients</DialogTitle>
          <DialogDescription>
            Problems first. Up to 500 recipients are shown.
          </DialogDescription>
        </DialogHeader>
        {rows === null ? (
          <Spinner />
        ) : code !== "SUCCESS" ? (
          <p className="text-sm text-destructive">
            You cannot see this delivery history.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-2 font-medium">Recipient</th>
                <th className="py-1 pr-2 font-medium">Status</th>
                <th className="py-1 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="py-1.5 pr-2 align-top">
                    <span dir="auto">{d.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {d.email}
                    </span>
                  </td>
                  <td className="py-1.5 pr-2 align-top">
                    {d.status === "accepted"
                      ? "Sent"
                      : d.status === "delivered"
                        ? "Delivered"
                        : d.status === "pending" || d.status === "sending"
                          ? "Waiting"
                          : d.status === "failed"
                            ? "Failed"
                            : "Not sent"}
                    {d.round ? (
                      <span className="block text-xs text-muted-foreground">
                        retry {d.round}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1.5 align-top text-xs text-muted-foreground">
                    {d.status === "skipped"
                      ? (SKIP_LABELS[d.skipReason ?? ""] ?? d.skipReason)
                      : (d.error ??
                        (d.acceptedAt ? `Accepted ${when(d.acceptedAt)}` : ""))}
                    {d.attempts > 1 ? ` · ${d.attempts} attempts` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DialogContent>
    </Dialog>
  );
}
