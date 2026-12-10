"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  fromMuscatInput,
  toMuscatInput,
} from "@/lib/event-management/attendance";
import { TEMPLATE_CATEGORIES, type AdminForm } from "@/lib/forms/types";
import {
  deleteFormAction,
  duplicateFormAction,
  formStatusAction,
  saveAsTemplateAction,
  saveFormAction,
} from "../../actions";

const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";

type Owner = { value: string; label: string };

/** A form's settings (ADR 0046): registration, responses, visibility, and copies. */
export function SettingsClient({
  form: initial,
  projects,
  templateOwners,
}: {
  form: AdminForm;
  projects: { id: string; title: string }[];
  templateOwners: Owner[];
}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [busy, start] = useTransition();
  const event = form.context.kind === "event";
  const canEdit = form.abilities.edit && form.status !== "archived";
  const [v, setV] = useState({
    titleEn: form.titleEn,
    titleAr: form.titleAr,
    descriptionEn: form.descriptionEn,
    descriptionAr: form.descriptionAr,
    opensAt: form.opensAt ? toMuscatInput(form.opensAt) : "",
    closesAt: form.closesAt ? toMuscatInput(form.closesAt) : "",
    capacity: form.capacity === null ? "" : String(form.capacity),
    waitlist: form.waitlist,
    acceptance: form.acceptance,
    participation: form.participation,
    teamMin: String(form.teamMin ?? 2),
    teamMax: String(form.teamMax ?? 5),
    teamMembers: form.teamMembers,
    audience: form.audience,
    phoneMode: form.phoneMode ?? "optional",
    allowEdit: form.allowEdit,
    allowWithdraw: form.allowWithdraw,
    confirmationEn: form.confirmationEn,
    confirmationAr: form.confirmationAr,
    projectId: form.context.kind === "project" ? form.context.projectId : "",
    // ADR 0047: a form without an event has its own activity and attendance switch.
    activityStartsAt: form.activityStartsAt
      ? toMuscatInput(form.activityStartsAt)
      : "",
    activityEndsAt: form.activityEndsAt
      ? toMuscatInput(form.activityEndsAt)
      : "",
    activityLocation: form.activityLocation ?? "",
    attendanceEnabled: form.attendanceEnabled,
  });
  const set = <K extends keyof typeof v>(key: K, value: (typeof v)[K]) =>
    setV((x) => ({ ...x, [key]: value }));

  function save() {
    const opensAt = v.opensAt ? fromMuscatInput(v.opensAt) : null;
    const closesAt = v.closesAt ? fromMuscatInput(v.closesAt) : null;
    const startsAt = v.activityStartsAt
      ? fromMuscatInput(v.activityStartsAt)
      : null;
    const endsAt = v.activityEndsAt ? fromMuscatInput(v.activityEndsAt) : null;
    if (
      (v.opensAt && !opensAt) ||
      (v.closesAt && !closesAt) ||
      (v.activityStartsAt && !startsAt) ||
      (v.activityEndsAt && !endsAt)
    )
      return toast.error("Enter valid dates and times.");
    if (endsAt && (!startsAt || endsAt < startsAt))
      return toast.error("The activity must end after it starts.");
    const team = v.participation !== "individual";
    const spec: Record<string, unknown> = {
      titleEn: v.titleEn,
      titleAr: v.titleAr,
      descriptionEn: v.descriptionEn,
      descriptionAr: v.descriptionAr,
      opensAt,
      closesAt,
      waitlist: v.waitlist,
      acceptance: v.acceptance,
      participation: v.participation,
      teamMin: team ? Number(v.teamMin) : null,
      teamMax: team ? Number(v.teamMax) : null,
      teamMembers: v.teamMembers,
      audience: v.audience,
      allowEdit: v.allowEdit,
      allowWithdraw: v.allowWithdraw,
      confirmationEn: v.confirmationEn,
      confirmationAr: v.confirmationAr,
      ...(event
        ? {}
        : {
            capacity: v.capacity.trim() ? Number(v.capacity) : null,
            phoneMode: v.phoneMode,
            projectId: v.projectId || null,
            activityStartsAt: startsAt,
            activityEndsAt: endsAt,
            activityLocation: v.activityLocation.trim() || null,
            attendanceEnabled: v.attendanceEnabled,
          }),
    };
    start(async () => {
      const result = await saveFormAction(form.id, form.revision, spec);
      if (!result.ok) return void toast.error(result.message);
      setForm(result.form);
      toast.success("Settings saved.");
      router.refresh();
    });
  }

  function status(action: "close" | "reopen" | "archive" | "restore") {
    start(async () => {
      const result = await formStatusAction(form.id, action);
      if (!result.ok) return void toast.error(result.message);
      setForm(result.form);
      toast.success(result.message);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>Title and description</CardTitle>
          <CardDescription>
            {event
              ? "An event's form shows the event's title unless you give it one."
              : "Shown at the top of the form, in each language."}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          <Field label="Title (English)" id="s-title-en">
            <Input
              id="s-title-en"
              maxLength={200}
              disabled={!canEdit}
              value={v.titleEn}
              onChange={(e) => set("titleEn", e.target.value)}
            />
          </Field>
          <Field label="Title (Arabic)" id="s-title-ar">
            <Input
              id="s-title-ar"
              dir="rtl"
              lang="ar"
              maxLength={200}
              disabled={!canEdit}
              value={v.titleAr}
              onChange={(e) => set("titleAr", e.target.value)}
            />
          </Field>
          <Field label="Description (English)" id="s-desc-en">
            <Textarea
              id="s-desc-en"
              maxLength={5000}
              rows={4}
              disabled={!canEdit}
              value={v.descriptionEn}
              onChange={(e) => set("descriptionEn", e.target.value)}
            />
          </Field>
          <Field label="Description (Arabic)" id="s-desc-ar">
            <Textarea
              id="s-desc-ar"
              dir="rtl"
              lang="ar"
              maxLength={5000}
              rows={4}
              disabled={!canEdit}
              value={v.descriptionAr}
              onChange={(e) => set("descriptionAr", e.target.value)}
            />
          </Field>
          {!event ? (
            <Field label="Linked project (optional)" id="s-project">
              <select
                id="s-project"
                className={select}
                disabled={!canEdit}
                value={v.projectId}
                onChange={(e) => set("projectId", e.target.value)}
              >
                <option value="">None (a standalone form)</option>
                {form.context.kind === "project" &&
                !projects.some((p) => p.id === v.projectId) ? (
                  <option value={form.context.projectId}>
                    The current project
                  </option>
                ) : null}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Registration</CardTitle>
          <CardDescription>Times are in Oman time.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <Field label="Opens (optional)" id="s-opens">
            <Input
              id="s-opens"
              type="datetime-local"
              disabled={!canEdit}
              value={v.opensAt}
              onChange={(e) => set("opensAt", e.target.value)}
            />
          </Field>
          <Field
            label={
              event
                ? "Closes (optional; never after the event starts)"
                : "Closes (optional)"
            }
            id="s-closes"
          >
            <Input
              id="s-closes"
              type="datetime-local"
              disabled={!canEdit}
              value={v.closesAt}
              onChange={(e) => set("closesAt", e.target.value)}
            />
          </Field>
          {event ? (
            <p className="text-sm text-muted-foreground md:col-span-2">
              Capacity ({form.state.capacity ?? "no limit"}) and the phone
              question ({form.state.phoneMode}) come from{" "}
              {form.context.kind === "event" ? (
                <Link
                  className="underline"
                  href={`/admin/events/${form.context.eventId}`}
                >
                  the event
                </Link>
              ) : null}
              .
            </p>
          ) : (
            <>
              <Field label="Capacity (empty: no limit)" id="s-capacity">
                <Input
                  id="s-capacity"
                  type="number"
                  min={1}
                  max={100000}
                  disabled={!canEdit}
                  value={v.capacity}
                  onChange={(e) => set("capacity", e.target.value)}
                />
              </Field>
              <Field label="Phone number" id="s-phone">
                <select
                  id="s-phone"
                  className={select}
                  disabled={!canEdit}
                  value={v.phoneMode}
                  onChange={(e) =>
                    set("phoneMode", e.target.value as typeof v.phoneMode)
                  }
                >
                  <option value="hidden">Not asked</option>
                  <option value="optional">Optional</option>
                  <option value="required">Required</option>
                </select>
              </Field>
            </>
          )}
          <Field label="Acceptance" id="s-acceptance">
            <select
              id="s-acceptance"
              className={select}
              disabled={!canEdit}
              value={v.acceptance}
              onChange={(e) =>
                set("acceptance", e.target.value as typeof v.acceptance)
              }
            >
              <option value="automatic">
                Automatic: accepted while seats remain
              </option>
              <option value="manual">
                Reviewed: organizers approve each response
              </option>
            </select>
          </Field>
          <Field label="Who may register" id="s-audience">
            <select
              id="s-audience"
              className={select}
              disabled={!canEdit}
              value={v.audience}
              onChange={(e) =>
                set("audience", e.target.value as typeof v.audience)
              }
            >
              <option value="anyone">Anyone (members and guests)</option>
              <option value="members">Society members only (signed in)</option>
            </select>
          </Field>
          <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <span>
              Waitlist when full
              <span className="block text-xs text-muted-foreground">
                Organizers promote people in order.
              </span>
            </span>
            <Switch
              checked={v.waitlist}
              disabled={!canEdit}
              onCheckedChange={(c) => set("waitlist", c)}
            />
          </label>
          <Field label="Individuals or teams" id="s-participation">
            <select
              id="s-participation"
              className={select}
              disabled={!canEdit}
              value={v.participation}
              onChange={(e) =>
                set("participation", e.target.value as typeof v.participation)
              }
            >
              <option value="individual">Individuals only</option>
              <option value="team">Teams only</option>
              <option value="either">Individuals or teams</option>
            </select>
          </Field>
          {v.participation !== "individual" ? (
            <div className="grid gap-3 rounded-md border p-3 md:col-span-2 md:grid-cols-3">
              <Field label="Smallest team (with the leader)" id="s-tmin">
                <Input
                  id="s-tmin"
                  type="number"
                  min={2}
                  max={50}
                  disabled={!canEdit}
                  value={v.teamMin}
                  onChange={(e) => set("teamMin", e.target.value)}
                />
              </Field>
              <Field label="Largest team" id="s-tmax">
                <Input
                  id="s-tmax"
                  type="number"
                  min={2}
                  max={50}
                  disabled={!canEdit}
                  value={v.teamMax}
                  onChange={(e) => set("teamMax", e.target.value)}
                />
              </Field>
              <Field label="Team members" id="s-tmembers">
                <select
                  id="s-tmembers"
                  className={select}
                  disabled={!canEdit}
                  value={v.teamMembers}
                  onChange={(e) =>
                    set("teamMembers", e.target.value as typeof v.teamMembers)
                  }
                >
                  <option value="anyone">Anyone</option>
                  <option value="members">Society members only</option>
                </select>
              </Field>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card id="activity">
        <CardHeader>
          <CardTitle>Activity and attendance</CardTitle>
          <CardDescription>
            {event
              ? "An event's form takes its date and location from the event, and the event takes attendance."
              : "When and where the activity takes place, for emails, reminders, check-in and certificates. Times are in Oman time."}
          </CardDescription>
        </CardHeader>
        {event ? (
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Change them on{" "}
              {form.context.kind === "event" ? (
                <Link
                  className="underline"
                  href={`/admin/events/${form.context.eventId}`}
                >
                  the event
                </Link>
              ) : null}
              ; its attendance page runs check-in.
            </p>
          </CardContent>
        ) : (
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field label="Starts (optional)" id="s-act-start">
              <Input
                id="s-act-start"
                type="datetime-local"
                disabled={!canEdit}
                value={v.activityStartsAt}
                onChange={(e) => set("activityStartsAt", e.target.value)}
              />
            </Field>
            <Field label="Ends (optional)" id="s-act-end">
              <Input
                id="s-act-end"
                type="datetime-local"
                disabled={!canEdit}
                value={v.activityEndsAt}
                onChange={(e) => set("activityEndsAt", e.target.value)}
              />
            </Field>
            <Field label="Location (optional)" id="s-act-location">
              <Input
                id="s-act-location"
                maxLength={200}
                disabled={!canEdit}
                value={v.activityLocation}
                onChange={(e) => set("activityLocation", e.target.value)}
              />
            </Field>
            <label className="flex items-center justify-between gap-2 self-end rounded-md border p-3 text-sm">
              <span>
                Take attendance
                <span className="block text-xs text-muted-foreground">
                  Check people in with the live QR, member passes or by hand on
                  the Attendance tab.
                </span>
              </span>
              <Switch
                checked={v.attendanceEnabled}
                disabled={!canEdit}
                onCheckedChange={(c) => set("attendanceEnabled", c)}
              />
            </label>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>After registering</CardTitle>
          <CardDescription>
            Members can edit or withdraw only when you allow it; guests
            can&apos;t (they have no account).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            Members may edit their answers while registration is open
            <Switch
              checked={v.allowEdit}
              disabled={!canEdit}
              onCheckedChange={(c) => set("allowEdit", c)}
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            Members may withdraw
            <Switch
              checked={v.allowWithdraw}
              disabled={!canEdit}
              onCheckedChange={(c) => set("allowWithdraw", c)}
            />
          </label>
          <Field label="Confirmation message (English)" id="s-conf-en">
            <Textarea
              id="s-conf-en"
              maxLength={2000}
              rows={3}
              disabled={!canEdit}
              value={v.confirmationEn}
              onChange={(e) => set("confirmationEn", e.target.value)}
            />
          </Field>
          <Field label="Confirmation message (Arabic)" id="s-conf-ar">
            <Textarea
              id="s-conf-ar"
              dir="rtl"
              lang="ar"
              maxLength={2000}
              rows={3}
              disabled={!canEdit}
              value={v.confirmationAr}
              onChange={(e) => set("confirmationAr", e.target.value)}
            />
          </Field>
        </CardContent>
      </Card>

      {canEdit ? (
        <div className="flex justify-end">
          <Button type="button" disabled={busy} onClick={save}>
            Save settings
          </Button>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Visibility</CardTitle>
          <CardDescription>
            Closing stops new registrations and keeps the form&apos;s page.
            Archiving removes it from the website and the active list.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {form.abilities.publish ? (
            <>
              {form.status === "published" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => status("close")}
                >
                  Close registration
                </Button>
              ) : null}
              {form.status === "closed" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => status("reopen")}
                >
                  Reopen registration
                </Button>
              ) : null}
              {!event && form.status !== "archived" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => status("archive")}
                >
                  Archive
                </Button>
              ) : null}
              {form.status === "archived" ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => status("restore")}
                >
                  Restore
                </Button>
              ) : null}
              {form.status === "draft" ? (
                <p className="text-sm text-muted-foreground">
                  Publish the form from{" "}
                  <Link
                    className="underline"
                    href={`/admin/forms/${form.id}/build`}
                  >
                    Build form
                  </Link>
                  .
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Publishing and closing need the Publish registration forms
              permission.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Copies and templates</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {form.abilities.create ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    const result = await duplicateFormAction(form.id);
                    if (!result.ok) return void toast.error(result.message);
                    toast.success(result.message);
                    router.push(`/admin/forms/${result.id}/build`);
                  })
                }
              >
                Duplicate as a new form
              </Button>
            ) : null}
            {!event && !form.hasRegistrations && form.abilities.edit ? (
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (
                    !window.confirm("Delete this form? This can't be undone.")
                  )
                    return;
                  start(async () => {
                    const result = await deleteFormAction(form.id);
                    if (!result.ok) return void toast.error(result.message);
                    toast.success(result.message);
                    router.push("/admin/forms");
                  });
                }}
              >
                Delete form
              </Button>
            ) : null}
          </div>
          {templateOwners.length ? (
            <SaveAsTemplate formId={form.id} owners={templateOwners} />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function SaveAsTemplate({
  formId,
  owners,
}: {
  formId: string;
  owners: Owner[];
}) {
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("general");
  const [owner, setOwner] = useState(owners[0]?.value ?? "");
  const [publish, setPublish] = useState(true);
  return (
    <form
      className="grid gap-3 rounded-md border p-3 md:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const result = await saveAsTemplateAction(formId, {
            name,
            description,
            category,
            committeeId: owner || null,
            publish,
          });
          if (!result.ok) return void toast.error(result.message);
          toast.success(result.message);
          setName("");
          setDescription("");
        });
      }}
    >
      <p className="text-sm font-medium md:col-span-4">Save as a template</p>
      <Field label="Template name" id="t-name">
        <Input
          id="t-name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Category" id="t-category">
        <select
          id="t-category"
          className={select}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          {TEMPLATE_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Owner" id="t-owner">
        <select
          id="t-owner"
          className={select}
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          {owners.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-end gap-2 pb-2 text-sm">
        <Switch checked={publish} onCheckedChange={setPublish} />
        Publish it now
      </label>
      <Field
        label="Description (optional)"
        id="t-description"
        className="md:col-span-3"
      >
        <Input
          id="t-description"
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <div className="flex items-end">
        <Button
          type="submit"
          disabled={busy || !name.trim()}
          className="w-full"
        >
          Save template
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  id,
  children,
  className,
}: {
  label: string;
  id: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
