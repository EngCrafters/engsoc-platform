"use client";

import { useMemo, useState, useTransition } from "react";
import { Eye, Search } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { previewCommAction, type PreviewState } from "./actions";
import { FIELDS } from "@/lib/email/design";
import {
  GROUP_LABELS,
  RECIPIENT_GROUPS,
  type CommScope,
  type DefaultGroup,
  type EventCommKind,
  type RecipientGroup,
} from "@/lib/event-comms/kinds";
import type { CommTemplate, Person } from "@/lib/event-comms/server";

// The fields of one event email (ADR 0042), shared by the Communications tab and the date-change
// dialog. Everything is checked again on the server.

export type ComposerValue = {
  kind: EventCommKind;
  templateId: string;
  language: "en" | "ar" | "both";
  recipients: RecipientGroup;
  registrations: string[];
  subjectEn: string;
  subjectAr: string;
  customTextEn: string;
  customTextAr: string;
  resend: boolean;
};

export const selectClass =
  "h-10 w-full rounded-md border bg-background px-3 text-sm disabled:opacity-60";

export const LANGUAGE_LABELS = {
  both: "English and Arabic",
  en: "English",
  ar: "Arabic",
} as const;

/** The composer's value as the server actions expect it. */
export const specOf = (v: ComposerValue) => ({
  kind: v.kind,
  templateId: v.templateId,
  language: v.language,
  recipients: v.recipients,
  registrations: v.recipients === "selected" ? v.registrations : [],
  subjectEn: v.subjectEn.trim() || null,
  subjectAr: v.subjectAr.trim() || null,
  customTextEn: v.customTextEn.trim() || null,
  customTextAr: v.customTextAr.trim() || null,
  resend: v.resend,
});

export function ComposerFields({
  value,
  onChange,
  templates,
  people,
  groups,
  allowSelected = true,
  allowResend = true,
  disabled = false,
}: {
  value: ComposerValue;
  onChange: (next: ComposerValue) => void;
  templates: CommTemplate[];
  people: Person[];
  groups: Partial<Record<DefaultGroup, number>>;
  allowSelected?: boolean;
  allowResend?: boolean;
  disabled?: boolean;
}) {
  const set = (patch: Partial<ComposerValue>) =>
    onChange({ ...value, ...patch });
  const template = templates.find((t) => t.id === value.templateId);
  const id = (name: string) => `comm-${value.kind}-${name}`;
  const showEn = value.language !== "ar";
  const showAr = value.language !== "en";
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={id("template")}>Template</Label>
          <select
            id={id("template")}
            className={selectClass}
            value={value.templateId}
            disabled={disabled}
            onChange={(e) => set({ templateId: e.target.value })}
          >
            {template ? null : (
              <option value={value.templateId}>
                Unavailable template (choose another)
              </option>
            )}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · v{t.version}
                {t.committee ? ` · ${t.team ?? t.committee}` : " · Society"}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Published templates of the Society and this event&apos;s committee.
            Design new ones in the Email Centre&apos;s Template Studio.
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id("language")}>Language</Label>
          <select
            id={id("language")}
            className={selectClass}
            value={value.language}
            disabled={disabled}
            onChange={(e) =>
              set({ language: e.target.value as ComposerValue["language"] })
            }
          >
            {Object.entries(LANGUAGE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={id("recipients")}>Recipients</Label>
        <select
          id={id("recipients")}
          className={selectClass}
          value={value.recipients}
          disabled={disabled}
          onChange={(e) =>
            set({ recipients: e.target.value as RecipientGroup })
          }
        >
          {RECIPIENT_GROUPS.filter(
            (g) =>
              (allowSelected || g !== "selected") &&
              // The review groups (ADR 0047) only where someone awaits or failed review.
              (g === value.recipients ||
                !["all", "pending", "rejected"].includes(g) ||
                ((groups.pending ?? 0) + (groups.rejected ?? 0) > 0 &&
                  (g === "all" || (groups[g as DefaultGroup] ?? 0) > 0)))
          ).map((g) => (
            <option key={g} value={g}>
              {GROUP_LABELS[g]}
              {g !== "selected" && groups[g] !== undefined
                ? ` (${groups[g]})`
                : ""}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          Counts are registrations; the preview shows the exact people, one
          email per address.
        </p>
      </div>
      {value.recipients === "selected" ? (
        <PeoplePicker
          people={people}
          selected={value.registrations}
          disabled={disabled}
          onChange={(registrations) => set({ registrations })}
        />
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {showEn ? (
          <div className="grid gap-1.5">
            <Label htmlFor={id("subject-en")}>Subject (English)</Label>
            <Input
              id={id("subject-en")}
              value={value.subjectEn}
              maxLength={200}
              disabled={disabled}
              placeholder={template?.subjectEn ?? "The template's subject"}
              onChange={(e) => set({ subjectEn: e.target.value })}
            />
          </div>
        ) : null}
        {showAr ? (
          <div className="grid gap-1.5">
            <Label htmlFor={id("subject-ar")}>Subject (Arabic)</Label>
            <Input
              id={id("subject-ar")}
              dir="rtl"
              value={value.subjectAr}
              maxLength={200}
              disabled={disabled}
              placeholder={template?.subjectAr ?? "The template's subject"}
              onChange={(e) => set({ subjectAr: e.target.value })}
            />
          </div>
        ) : null}
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        Leave a subject empty to use the template&apos;s. Subjects can use
        fields such as {"{{eventName}}"}.
      </p>

      <div className="grid gap-4 sm:grid-cols-2">
        {showEn ? (
          <div className="grid gap-1.5">
            <Label htmlFor={id("custom-en")}>Custom message (English)</Label>
            <Textarea
              id={id("custom-en")}
              value={value.customTextEn}
              maxLength={2000}
              disabled={disabled}
              className="min-h-24"
              onChange={(e) => set({ customTextEn: e.target.value })}
            />
          </div>
        ) : null}
        {showAr ? (
          <div className="grid gap-1.5">
            <Label htmlFor={id("custom-ar")}>Custom message (Arabic)</Label>
            <Textarea
              id={id("custom-ar")}
              dir="rtl"
              value={value.customTextAr}
              maxLength={2000}
              disabled={disabled}
              className="min-h-24"
              onChange={(e) => set({ customTextAr: e.target.value })}
            />
          </div>
        ) : null}
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        Fills {"{{customText}}"} in the template. Empty: that paragraph is left
        out.
      </p>

      {allowResend ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={value.resend}
            disabled={disabled}
            onChange={(e) => set({ resend: e.target.checked })}
          />
          <span>
            Send again to people who already received this email
            <span className="block text-xs text-muted-foreground">
              Off: anyone who already has it (waiting or sent) is left out.
            </span>
          </span>
        </label>
      ) : null}
    </div>
  );
}

function PeoplePicker({
  people,
  selected,
  onChange,
  disabled,
}: {
  people: Person[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const chosen = useMemo(() => new Set(selected), [selected]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q
      ? people.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.email.toLowerCase().includes(q)
        )
      : people;
  }, [people, query]);
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search
            aria-hidden="true"
            className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search people"
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or email"
            className="pl-8"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || shown.length === 0}
          onClick={() =>
            onChange([...new Set([...selected, ...shown.map((p) => p.id)])])
          }
        >
          Select shown
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled || selected.length === 0}
          onClick={() => onChange([])}
        >
          Clear
        </Button>
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {selected.length} selected of {people.length}
      </p>
      <ul className="max-h-56 overflow-y-auto text-sm">
        {shown.map((p) => (
          <li key={p.id}>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-muted">
              <input
                type="checkbox"
                checked={chosen.has(p.id)}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...selected, p.id]
                      : selected.filter((id) => id !== p.id)
                  )
                }
              />
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {p.name}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {p.status === "waitlisted"
                  ? "Waitlisted"
                  : p.attended
                    ? p.walkIn
                      ? "Walk-in"
                      : "Attended"
                    : "Confirmed"}
              </span>
            </label>
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="px-1 py-2 text-muted-foreground">Nobody matches.</li>
        ) : null}
      </ul>
    </div>
  );
}

/**
 * The recipients and the email one of them would receive, from the server. `pending`: the new
 * date and location about to be saved (the date-change dialog).
 */
export function PreviewPane({
  scope,
  value,
  pending = null,
  onResult,
}: {
  /** An event id, or a scope (a registration form without an event, ADR 0047). */
  scope: CommScope | string;
  value: ComposerValue;
  pending?: { eventDate: string; location: string | null } | null;
  onResult?: (result: PreviewState) => void;
}) {
  const [result, setResult] = useState<PreviewState>(null);
  const [loading, start] = useTransition();
  const run = () =>
    start(async () => {
      const next = await previewCommAction(scope, specOf(value), pending);
      setResult(next);
      onResult?.(next);
    });
  const willSend =
    result && result.total !== undefined
      ? result.total - (result.excluded ?? 0)
      : null;
  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant="outline"
        onClick={run}
        disabled={loading}
        className="self-start"
      >
        {loading ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <Eye aria-hidden="true" data-icon="inline-start" />
        )}
        {result ? "Refresh preview" : "Preview recipients and email"}
      </Button>
      {result ? (
        <div className="flex flex-col gap-3" aria-live="polite">
          {result.code !== "SUCCESS" ? (
            <Alert variant="destructive">
              <AlertTitle>This email cannot be sent as it is</AlertTitle>
              <AlertDescription>
                {result.message}
                {result.fields?.length
                  ? ` Fields it cannot fill: ${result.fields
                      .map(
                        (f) => FIELDS[f as keyof typeof FIELDS] ?? `{{${f}}}`
                      )
                      .join(", ")}.`
                  : ""}
                {result.field === "subject"
                  ? " Add a subject for each chosen language."
                  : ""}
              </AlertDescription>
            </Alert>
          ) : null}
          {willSend !== null ? (
            <p className="text-sm">
              <span className="font-medium tabular-nums">{willSend}</span>{" "}
              {willSend === 1 ? "person" : "people"} will receive this email
              {result.excluded
                ? `; ${result.excluded} already received it and ${result.excluded === 1 ? "is" : "are"} left out`
                : ""}
              .
            </p>
          ) : null}
          {result.recipients?.length ? (
            <details className="rounded-md border p-2 text-sm">
              <summary className="cursor-pointer">Show recipients</summary>
              <ul className="mt-2 max-h-48 overflow-y-auto">
                {result.recipients.map((r) => (
                  <li
                    key={r.registrationId}
                    className="flex justify-between gap-3 py-0.5"
                  >
                    <span dir="auto" className="truncate">
                      {r.name}{" "}
                      <span className="text-muted-foreground">{r.email}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {r.alreadySent && !value.resend
                        ? "Already received"
                        : r.status === "waitlisted"
                          ? "Waitlisted"
                          : "Confirmed"}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {result.html ? (
            <>
              <p className="text-sm">
                <span className="text-muted-foreground">Subject: </span>
                <span dir="auto">{result.subject}</span>
                {result.templateName ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · {result.templateName} v{result.templateVersion}
                  </span>
                ) : null}
              </p>
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={result.html}
                className="h-[26rem] w-full rounded-md border bg-white"
              />
              <p className="text-xs text-muted-foreground">
                Shown with the first recipient&apos;s details. Each person
                receives their own copy.
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
