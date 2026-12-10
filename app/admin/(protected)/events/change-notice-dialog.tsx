"use client";

import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  ComposerFields,
  PreviewPane,
  selectClass,
  specOf,
  type ComposerValue,
} from "@/components/admin/event-comms/composer";
import { KIND_INFO, type DefaultGroup } from "@/lib/event-comms/kinds";
import type {
  CommSetting,
  CommTemplate,
  Person,
} from "@/lib/event-comms/server";
import type { SendingStatus } from "@/components/admin/event-comms/panel";

/** What the event page passes to the form for the change notice (ADR 0042). */
export type NotifyContext = {
  canSend: boolean;
  templates: CommTemplate[];
  people: Person[];
  groups: Partial<Record<DefaultGroup, number>>;
  /** The date_changed and location_changed settings. */
  settings: CommSetting[];
  sending: SendingStatus;
};

export type PendingChange = {
  dateChanged: boolean;
  locationChanged: boolean;
  oldDate: string;
  newDate: string;
  oldLocation: string | null;
  newLocation: string | null;
};

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(iso));

function valueFor(
  kind: "date_changed" | "location_changed",
  notify: NotifyContext
): ComposerValue {
  const s = notify.settings.find((x) => x.kind === kind);
  return {
    kind,
    templateId: s?.templateId ?? notify.templates[0]?.id ?? "",
    language: s?.language ?? "both",
    recipients: s?.recipients ?? KIND_INFO[kind].recipients,
    registrations: [],
    subjectEn: s?.subjectEn ?? "",
    subjectAr: s?.subjectAr ?? "",
    customTextEn: s?.customTextEn ?? "",
    customTextAr: s?.customTextAr ?? "",
    resend: false,
  };
}

/**
 * Shown before a new date, time or location is saved for an event with participants: the old and
 * new values, whether to email participants (and whom, with which template and message), and a
 * preview with the real recipients. Saving keeps every registration, the waitlist and attendance;
 * the notice is queued only after the save succeeds, and only when chosen.
 */
export function ChangeNoticeDialog({
  eventId,
  change,
  participants,
  notify,
  onCancel,
  onConfirm,
}: {
  eventId: string;
  change: PendingChange;
  participants: number;
  notify: NotifyContext | null;
  onCancel: () => void;
  /** null: save without emailing; otherwise the notice to queue after saving. */
  onConfirm: (notice: Record<string, unknown> | null) => void;
}) {
  const initialKind = change.dateChanged ? "date_changed" : "location_changed";
  const canNotify = Boolean(notify?.canSend && notify.templates.length);
  const [on, setOn] = useState(
    canNotify &&
      (notify?.settings.find((s) => s.kind === initialKind)?.enabled ?? true)
  );
  const [value, setValue] = useState<ComposerValue | null>(() =>
    notify ? valueFor(initialKind, notify) : null
  );
  const [previewed, setPreviewed] = useState<string | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [requestKey] = useState(() => crypto.randomUUID());
  const key = value ? JSON.stringify(specOf(value)) : "";
  const ready = on && value && previewed === key && (count ?? 0) > 0;
  const title =
    change.dateChanged && change.locationChanged
      ? "Save the new date and location?"
      : change.dateChanged
        ? "Save the new date?"
        : "Save the new location?";
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onCancel())}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Every registration, the waitlist and attendance records are kept.
            Capacity is checked again when you save.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 rounded-md border p-3 text-sm">
          {change.dateChanged ? (
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">
                Date and time (Muscat)
              </dt>
              <dd className="flex flex-wrap items-center gap-2">
                <span className="line-through decoration-muted-foreground">
                  {when(change.oldDate)}
                </span>
                <ArrowRight aria-label="changes to" className="size-4" />
                <span className="font-medium">{when(change.newDate)}</span>
              </dd>
            </div>
          ) : null}
          {change.locationChanged ? (
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">Location</dt>
              <dd className="flex flex-wrap items-center gap-2">
                <span className="line-through decoration-muted-foreground">
                  {change.oldLocation || "Not set"}
                </span>
                <ArrowRight aria-label="changes to" className="size-4" />
                <span className="font-medium">
                  {change.newLocation || "Not set"}
                </span>
              </dd>
            </div>
          ) : null}
          <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">Participants</dt>
            <dd>
              {participants} confirmed and waitlisted registration
              {participants === 1 ? "" : "s"}
            </dd>
          </div>
        </dl>

        {!canNotify || !value || !notify ? (
          <Alert>
            <AlertTitle>Participants will not be emailed from here</AlertTitle>
            <AlertDescription>
              {notify && !notify.templates.length
                ? "No published event template is available."
                : "You do not have the “Send event emails” permission for this committee."}{" "}
              Someone who has it can send a notice from the event&apos;s
              Communications tab after you save.
            </AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-4 rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">
                  Email participants about this change
                </p>
                <p className="text-xs text-muted-foreground">
                  The notice is queued after the event is saved, then sent
                  through the Email Centre&apos;s delivery.
                </p>
              </div>
              <Switch
                checked={on}
                onCheckedChange={setOn}
                aria-label="Email participants about this change"
              />
            </div>
            {on ? (
              <>
                {change.dateChanged && change.locationChanged ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="notice-kind">Notice</Label>
                    <select
                      id="notice-kind"
                      className={selectClass}
                      value={value.kind}
                      onChange={(e) =>
                        setValue(
                          valueFor(
                            e.target.value as
                              "date_changed" | "location_changed",
                            notify
                          )
                        )
                      }
                    >
                      <option value="date_changed">
                        {KIND_INFO.date_changed.label}
                      </option>
                      <option value="location_changed">
                        {KIND_INFO.location_changed.label}
                      </option>
                    </select>
                  </div>
                ) : null}
                <ComposerFields
                  value={value}
                  onChange={setValue}
                  templates={notify.templates}
                  people={notify.people}
                  groups={notify.groups}
                  allowResend={false}
                />
                {!notify.sending.on ? (
                  <Alert variant="destructive">
                    <AlertDescription>
                      Email sending is turned off here: the notice will be
                      queued and shown as waiting, not delivered, until sending
                      is configured.
                    </AlertDescription>
                  </Alert>
                ) : notify.sending.allowlist ? (
                  <Alert>
                    <AlertDescription>
                      Test environment: only allow-listed addresses receive
                      email; anyone else is recorded as failed, never sent.
                    </AlertDescription>
                  </Alert>
                ) : null}
                <PreviewPane
                  scope={eventId}
                  value={value}
                  pending={{
                    eventDate: change.newDate,
                    location: change.newLocation,
                  }}
                  onResult={(r) => {
                    setPreviewed(r?.code === "SUCCESS" ? key : null);
                    setCount(
                      r?.total !== undefined
                        ? r.total - (r.excluded ?? 0)
                        : null
                    );
                  }}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Nobody will be emailed. You can send a notice later from the
                Communications tab.
              </p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Back to editing
          </Button>
          {on && canNotify ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => onConfirm(null)}
              >
                Save without emailing
              </Button>
              <Button
                type="button"
                disabled={!ready}
                title={ready ? undefined : "Preview first"}
                onClick={() =>
                  value && onConfirm({ ...specOf(value), requestKey })
                }
              >
                {ready && count !== null
                  ? `Save and email ${count} ${count === 1 ? "person" : "people"}`
                  : "Save and email"}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => onConfirm(null)}>
              Save without emailing
            </Button>
          )}
        </DialogFooter>
        {on && canNotify && !ready ? (
          <p className="text-right text-xs text-muted-foreground">
            Preview the notice to save and email.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
