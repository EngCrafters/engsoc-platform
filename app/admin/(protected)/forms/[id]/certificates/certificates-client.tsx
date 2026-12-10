"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Award } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  certificateErrorMessage,
  DELIVERY_LABELS,
  emailLabel,
  STATUS_LABELS,
} from "@/lib/certificates/labels";
import type { CertificateRow } from "@/lib/certificates/server";
import {
  formRuleAction,
  issueAction,
  processBatchAction,
} from "../../../certificates/actions";
import { RetryFailedEmails } from "../../../certificates/issued/retry-emails";

type Rule =
  "disabled" | "manual" | "on_acceptance" | "on_attendance" | "on_completion";

export type FormCertificateOverview = {
  code: "SUCCESS";
  form: {
    id: string;
    eventId: string | null;
    status: string;
    committeeId: string | null;
    attendanceEnabled: boolean;
    activity: { startsAt: string | null; title: string | null } | null;
  };
  settings: {
    rule: Rule;
    saved: boolean;
    templateId: string | null;
    template: string | null;
    templateStatus: string | null;
    enabled: boolean;
    delivery: "profile" | "profile_email";
    title: string | null;
    updatedAt: string | null;
  };
  abilities: {
    configure: boolean;
    issue: boolean;
    revoke: boolean;
    email: boolean;
  };
  templates: {
    id: string;
    name: string;
    category: string;
    committee: string | null;
  }[];
  recipients: {
    registrationId: string;
    name: string;
    email: string;
    memberId: string | null;
    attended: boolean;
    walkIn: boolean;
    completedAt: string | null;
    certificates: {
      id: string;
      role: string;
      number: string;
      status: string;
      emailStatus: string;
    }[];
  }[];
  issued: CertificateRow[];
};

const RULES: { value: Rule; label: string; help: string }[] = [
  {
    value: "disabled",
    label: "Disabled",
    help: "This form issues no certificates.",
  },
  {
    value: "manual",
    label: "Manual",
    help: "Only what organizers issue to the responses they select below.",
  },
  {
    value: "on_acceptance",
    label: "On acceptance",
    help: "Issued as soon as a response is confirmed: accepted by an organizer, promoted, or confirmed automatically.",
  },
  {
    value: "on_attendance",
    label: "On attendance",
    help: "Issued when a confirmed response's attendance is recorded. Needs attendance turned on.",
  },
  {
    value: "on_completion",
    label: "On completion",
    help: "Issued when an organizer marks a confirmed response completed in Responses.",
  },
];

const ROLES = [
  ["participant", "Participant"],
  ["attendee", "Attendee (attended only)"],
  ["volunteer", "Volunteer"],
  ["organizer", "Organizer"],
  ["speaker", "Speaker"],
] as const;

const day = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "";
/** The activity's start as the certificate's date (YYYY-MM-DD in Oman time). */
const activityDate = (iso: string | null | undefined) =>
  iso
    ? new Date(new Date(iso).getTime() + 4 * 3600_000)
        .toISOString()
        .slice(0, 10)
    : undefined;

/**
 * The form's certificate rule, issuing to selected confirmed responses, and what was issued
 * (ADR 0047). Everything goes through the existing certificate engine and is checked again there.
 */
export function FormCertificates({
  formId,
  eventForm,
  overview,
}: {
  formId: string;
  eventForm: boolean;
  overview: FormCertificateOverview;
}) {
  const router = useRouter();
  const { settings, abilities, templates } = overview;
  const [rule, setRule] = useState<Rule>(settings.rule);
  const [templateId, setTemplateId] = useState(
    settings.templateId ?? templates[0]?.id ?? ""
  );
  const [delivery, setDelivery] = useState(settings.delivery);
  const [title, setTitle] = useState(settings.title ?? "");
  const [saving, startSave] = useTransition();
  const [ruleError, setRuleError] = useState<string | null>(null);

  const saveRule = () =>
    startSave(async () => {
      setRuleError(null);
      const result = await formRuleAction(formId, {
        rule,
        templateId: rule === "disabled" ? templateId || null : templateId,
        delivery,
        title,
      });
      if (result.code !== "SUCCESS") {
        setRuleError(
          result.field === "attendance"
            ? "Turn on attendance in the form's settings before issuing on attendance."
            : result.field === "template"
              ? "Choose a published template."
              : result.field === "delivery"
                ? "Automatic email delivery needs the Send certificate emails permission."
                : certificateErrorMessage(result.code)
        );
        return;
      }
      toast.success("Certificate rule saved");
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-8">
      {eventForm ? (
        <Alert>
          <AlertDescription>
            This is the event&apos;s registration form: its rule is the
            event&apos;s certificate setting, which the certificate pages also
            show. An automatic attendance certificate keeps its existing key, so
            nobody receives a second one.
          </AlertDescription>
        </Alert>
      ) : null}
      <section
        aria-labelledby="cert-rule"
        className="flex flex-col gap-4 rounded-lg border p-5"
      >
        <div>
          <h2 id="cert-rule" className="text-base font-semibold">
            Certificate rule
          </h2>
          <p className="text-sm text-muted-foreground">
            When this form&apos;s participants receive certificates.
            {settings.updatedAt
              ? ` Last changed ${day(settings.updatedAt)}.`
              : ""}
          </p>
        </div>
        <fieldset
          className="grid gap-2"
          disabled={!abilities.configure || saving}
        >
          <legend className="sr-only">Rule</legend>
          {RULES.map((r) => {
            const blocked =
              r.value === "on_attendance" && !overview.form.attendanceEnabled;
            return (
              <label
                key={r.value}
                className="flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary has-[:disabled]:cursor-default has-[:disabled]:opacity-70"
              >
                <input
                  type="radio"
                  name="certificate-rule"
                  value={r.value}
                  className="mt-1"
                  checked={rule === r.value}
                  disabled={blocked}
                  onChange={() => setRule(r.value)}
                />
                <span>
                  <span className="font-medium">{r.label}</span>
                  <span className="block text-xs text-muted-foreground">
                    {r.help}
                    {blocked ? " Attendance is off for this form." : ""}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {rule !== "disabled" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-2">
              <Label htmlFor="cert-template">Template</Label>
              <select
                id="cert-template"
                className="h-9 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm"
                value={templateId}
                disabled={!abilities.configure || saving}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                {templates.length === 0 ? (
                  <option value="">No published templates</option>
                ) : null}
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.committee ? ` · ${t.committee}` : " · Society"}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid min-w-0 gap-2">
              <Label htmlFor="cert-title">Certificate title</Label>
              <Input
                id="cert-title"
                maxLength={200}
                placeholder="From the template's category"
                value={title}
                disabled={!abilities.configure || saving}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="grid min-w-0 gap-2 sm:col-span-2">
              <Label htmlFor="cert-delivery">Delivery</Label>
              <select
                id="cert-delivery"
                className="h-9 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm sm:max-w-xs"
                value={delivery}
                disabled={!abilities.configure || saving}
                onChange={(e) =>
                  setDelivery(e.target.value as "profile" | "profile_email")
                }
              >
                {Object.entries(DELIVERY_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Email uses the certificate email template from the certificate
                settings.
              </p>
            </div>
          </div>
        ) : null}
        {settings.templateStatus && settings.templateStatus !== "published" ? (
          <p className="text-sm text-destructive">
            Its template ({settings.template}) is no longer published, so
            nothing is issued automatically. Choose another template.
          </p>
        ) : null}
        {ruleError ? (
          <p role="alert" className="text-sm text-destructive">
            {ruleError}
          </p>
        ) : null}
        {abilities.configure ? (
          <div>
            <Button
              type="button"
              disabled={saving || (rule !== "disabled" && !templateId)}
              onClick={saveRule}
            >
              {saving ? <Spinner data-icon="inline-start" /> : null}
              Save rule
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Changing the rule needs the certificate automation permission.
          </p>
        )}
      </section>

      {settings.rule === "disabled" ? (
        <EmptyState
          icon={Award}
          title="Certificates are off for this form"
          description="Choose Manual or an automatic rule above to issue certificates to this form's participants."
        />
      ) : abilities.issue ? (
        <IssuePanel
          formId={formId}
          overview={overview}
          initialTemplate={templateId}
        />
      ) : null}

      <IssuedList overview={overview} />
    </div>
  );
}

function IssuePanel({
  formId,
  overview,
  initialTemplate,
}: {
  formId: string;
  overview: FormCertificateOverview;
  initialTemplate: string;
}) {
  const router = useRouter();
  const [templateId, setTemplateId] = useState(initialTemplate);
  const [role, setRole] = useState<string>("participant");
  const [delivery, setDelivery] = useState(overview.settings.delivery);
  const [title, setTitle] = useState(overview.settings.title ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  // Who already holds a certificate in this role.
  const held = useMemo(
    () =>
      new Set(
        overview.recipients
          .filter((r) =>
            r.certificates.some(
              (c) => c.role === role && c.status !== "revoked"
            )
          )
          .map((r) => r.registrationId)
      ),
    [overview.recipients, role]
  );
  const eligible = overview.recipients.filter(
    (r) => role !== "attendee" || r.attended
  );
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const issue = (confirmMissing: boolean) =>
    start(async () => {
      setMessage(null);
      const date = activityDate(overview.form.activity?.startsAt);
      const result = await issueAction(
        {
          kind: "form",
          formId,
          templateId,
          committeeId: null,
          eventId: null,
          projectId: null,
          delivery,
          title,
          values: date ? { activityDate: date } : {},
          recipients: [...selected].map((registrationId) => ({
            registrationId,
            role,
          })),
        },
        confirmMissing
      );
      if (result.code === "MISSING_FIELDS" && !confirmMissing) {
        if (
          window.confirm(
            `The template prints fields that would be empty: ${(result.fields as string[]).join(", ")}. Issue anyway?`
          )
        )
          issue(true);
        return;
      }
      if (result.code !== "SUCCESS") {
        setMessage(certificateErrorMessage(result.code));
        return;
      }
      // Render the rest of the batch before showing it (most are done already).
      for (let i = 0; i < 10; i++) {
        const progress = await processBatchAction(result.batchId as string);
        if (progress.code !== "SUCCESS" || progress.counts.processing === 0)
          break;
        await new Promise((r) => setTimeout(r, 1200));
      }
      const skipped = (result.skipped as unknown[]).length;
      toast.success(
        `Issued ${result.created} certificate${result.created === 1 ? "" : "s"}`,
        skipped
          ? {
              description: `${skipped} skipped (already issued or not eligible).`,
            }
          : undefined
      );
      setSelected(new Set());
      router.refresh();
    });

  return (
    <section
      aria-labelledby="cert-issue"
      className="flex flex-col gap-4 rounded-lg border p-5"
    >
      <div>
        <h2 id="cert-issue" className="text-base font-semibold">
          Issue certificates
        </h2>
        <p className="text-sm text-muted-foreground">
          To confirmed responses you select. Each person receives one
          certificate per role; reissue or revoke one from its page.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="issue-template">Template</Label>
          <select
            id="issue-template"
            className="h-9 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {overview.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="issue-role">Role</Label>
          <select
            id="issue-role"
            className="h-9 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm"
            value={role}
            onChange={(e) => {
              setRole(e.target.value);
              setSelected(new Set());
            }}
          >
            {ROLES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="issue-delivery">Delivery</Label>
          <select
            id="issue-delivery"
            className="h-9 w-full min-w-0 rounded-md border bg-transparent px-3 text-sm"
            value={delivery}
            onChange={(e) =>
              setDelivery(e.target.value as "profile" | "profile_email")
            }
          >
            <option value="profile">{DELIVERY_LABELS.profile}</option>
            {overview.abilities.email ? (
              <option value="profile_email">
                {DELIVERY_LABELS.profile_email}
              </option>
            ) : null}
          </select>
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="issue-title">Title</Label>
          <Input
            id="issue-title"
            maxLength={200}
            placeholder="From the template"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
      </div>
      {eligible.length ? (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setSelected(
                  new Set(
                    eligible
                      .filter((r) => !held.has(r.registrationId))
                      .map((r) => r.registrationId)
                  )
                )
              }
            >
              Select everyone without one
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </Button>
            <span className="text-muted-foreground">
              {selected.size} selected
            </span>
          </div>
          <div className="max-h-96 overflow-auto rounded-md border">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 border-b bg-muted/60">
                <tr>
                  {["", "Name", "Email", "Attended", "Completed", "Has"].map(
                    (h, i) => (
                      <th key={i} className="p-2 font-medium">
                        {h}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {eligible.map((r) => (
                  <tr key={r.registrationId} className="border-b last:border-0">
                    <td className="p-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.name}`}
                        checked={selected.has(r.registrationId)}
                        disabled={held.has(r.registrationId)}
                        onChange={() => toggle(r.registrationId)}
                      />
                    </td>
                    <td className="p-2" dir="auto">
                      {r.name}
                    </td>
                    <td className="p-2">{r.email}</td>
                    <td className="p-2">{r.attended ? "Yes" : "No"}</td>
                    <td className="p-2">
                      {r.completedAt ? day(r.completedAt) : "No"}
                    </td>
                    <td className="p-2">
                      {r.certificates.length
                        ? r.certificates
                            .map((c) => `${c.number} (${c.role})`)
                            .join(", ")
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {role === "attendee"
            ? "Nobody confirmed has attended yet."
            : "No confirmed responses yet."}
        </p>
      )}
      {message ? (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
      <div>
        <Button
          type="button"
          disabled={pending || selected.size === 0 || !templateId}
          onClick={() => issue(false)}
        >
          {pending ? <Spinner data-icon="inline-start" /> : null}
          Issue to {selected.size} {selected.size === 1 ? "person" : "people"}
        </Button>
      </div>
    </section>
  );
}

function IssuedList({ overview }: { overview: FormCertificateOverview }) {
  const failed = overview.issued
    .filter((c) => c.status === "issued" && c.emailStatus === "failed")
    .map((c) => c.id);
  return (
    <section aria-labelledby="cert-issued" className="flex flex-col gap-3">
      <div>
        <h2 id="cert-issued" className="text-base font-semibold">
          Issued for this form
        </h2>
        <p className="text-sm text-muted-foreground">
          Open a certificate to reissue, revoke or send it again. Every issued
          certificate can be verified on the website by its number.
        </p>
      </div>
      {overview.abilities.email && failed.length ? (
        <RetryFailedEmails ids={failed.slice(0, 200)} />
      ) : null}
      {overview.issued.length ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                {[
                  "Number",
                  "Recipient",
                  "Role",
                  "Status",
                  "Email",
                  "Issued",
                ].map((h) => (
                  <th key={h} className="p-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {overview.issued.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="p-3">
                    <Link
                      href={`/admin/certificates/issued/${c.id}`}
                      className="font-mono underline"
                    >
                      {c.number}
                    </Link>
                  </td>
                  <td className="p-3" dir="auto">
                    {c.recipientName}
                  </td>
                  <td className="p-3">{c.role}</td>
                  <td className="p-3">
                    <Badge
                      variant={c.status === "issued" ? "default" : "outline"}
                    >
                      {STATUS_LABELS[c.status] ?? c.status}
                    </Badge>
                  </td>
                  <td className="p-3">
                    {c.delivery === "profile_email"
                      ? emailLabel(c.emailStatus, c.emailDeliveredAt)
                      : "Profile only"}
                  </td>
                  <td className="whitespace-nowrap p-3">
                    {day(c.issuedAt ?? c.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No certificates issued for this form yet.
        </p>
      )}
    </section>
  );
}
