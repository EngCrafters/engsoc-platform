"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CATEGORY_TITLES,
  FIELDS,
  ROLES,
  missingFields,
  parseDesign,
  type FieldKey,
} from "@/lib/certificates/design";
import {
  DELIVERY_LABELS,
  certificateErrorMessage,
} from "@/lib/certificates/labels";
import { MemberFinder } from "./member-finder";
import {
  automationAction,
  importRecipientsAction,
  previewCertificateEmailAction,
  issueAction,
  memberSearchAction,
  previewCertificateAction,
  processBatchAction,
  recipientsAction,
} from "../actions";

type Method = "event" | "project" | "individual" | "bulk";
type Template = {
  id: string;
  name: string;
  category: string;
  committeeId: string | null;
  committee: string | null;
  version: number;
  design: unknown;
};
type EventOption = {
  id: string;
  title: string;
  date: string;
  committeeId: string;
  committee: string;
  attended: number;
  confirmed: number;
  issued: number;
  linked: boolean;
  automation: boolean;
};
type ProjectOption = {
  id: string;
  title: string;
  committeeId: string;
  committee: string;
  status: string;
  leader: string | null;
};
type Options = {
  societyIssue: boolean;
  defaultDelivery: "profile" | "profile_email";
  allowExternal: boolean;
  committees: { id: string; name: string; issue: boolean; linked: boolean }[];
  templates: Template[];
  events: EventOption[];
  projects: ProjectOption[];
};
type Recipient = {
  key: string;
  registrationId?: string;
  memberId?: string;
  name: string;
  email: string;
  role: string;
  note?: string;
};

const SKIP: Record<string, string> = {
  DUPLICATE: "already holds this certificate",
  NOT_ATTENDED: "did not attend",
  NOT_REGISTERED: "is not a confirmed registration",
  MEMBER_NOT_FOUND: "is no longer a member",
  INVALID_EMAIL: "has no valid email",
  INVALID_NAME: "has no valid name",
  INVALID_ROLE: "has an unknown role",
  EXTERNAL_DISABLED:
    "is external, and external recipients are turned off in Settings",
  INVALID_RECIPIENT: "could not be read",
};
const IMPORT_PROBLEMS: Record<string, string> = {
  MISSING_NAME: "no name",
  INVALID_EMAIL: "invalid email",
  DUPLICATE: "duplicate email in the list",
  NAME_TOO_LONG: "name too long",
  INVALID_ROLE: "unknown role",
};
const fmtDate = (iso: string, locale: "en" | "ar" = "en") =>
  /^\d{4}-\d{2}-\d{2}/.test(iso)
    ? new Intl.DateTimeFormat(locale === "ar" ? "ar-OM-u-nu-arab" : "en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso.length === 10 ? `${iso}T12:00:00+04:00` : iso))
    : "";
const today = () =>
  new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
const SELECT = "h-9 w-full rounded-md border bg-background px-3 text-sm";

/** A published email template for certificate emails (ADR 0041). */
export type EmailTemplateOption = {
  id: string;
  name: string;
  committeeId: string | null;
};

export function IssueWizard({
  options,
  settings,
  initialEvent,
  initialMethod,
  emailTemplates = [],
  chooseEmailTemplate = false,
}: {
  emailTemplates?: EmailTemplateOption[];
  chooseEmailTemplate?: boolean;
  options: Options;
  settings: {
    signatoryName: string;
    signatoryTitle: string;
    numberPrefix: string;
  };
  initialEvent: string | null;
  initialMethod: Method | null;
}) {
  const linkedEvents = options.events.filter((e) => e.linked);
  const automationEvents = options.events.filter((e) => e.automation);
  const issueCommittees = [
    ...(options.societyIssue
      ? [{ id: "", name: "The Society (no committee)" }]
      : []),
    ...options.committees.filter((c) => c.issue),
  ];
  const methods: [Method, string][] = [
    ...(linkedEvents.length
      ? ([["event", "Event participants"]] as [Method, string][])
      : []),
    ...(options.projects.length
      ? ([["project", "Project team"]] as [Method, string][])
      : []),
    ...(issueCommittees.length
      ? ([
          ["individual", "Members"],
          ["bulk", "A list of people"],
        ] as [Method, string][])
      : []),
  ];
  const [method, setMethod] = useState<Method | null>(
    initialMethod && methods.some((m) => m[0] === initialMethod)
      ? initialMethod
      : (methods[0]?.[0] ?? null)
  );
  const [eventId, setEventId] = useState(
    initialEvent && linkedEvents.some((e) => e.id === initialEvent)
      ? initialEvent
      : (linkedEvents[0]?.id ?? "")
  );
  const [projectId, setProjectId] = useState(options.projects[0]?.id ?? "");
  const [committeeId, setCommitteeId] = useState(issueCommittees[0]?.id ?? "");
  const event = options.events.find((e) => e.id === eventId) ?? null;
  const project = options.projects.find((p) => p.id === projectId) ?? null;
  const scope =
    method === "event"
      ? (event?.committeeId ?? null)
      : method === "project"
        ? (project?.committeeId ?? null)
        : committeeId || null;
  const templates = options.templates.filter(
    (t) => t.committeeId === null || t.committeeId === scope
  );
  const [templateId, setTemplateId] = useState("");
  const template =
    templates.find((t) => t.id === templateId) ?? templates[0] ?? null;
  const design = template ? parseDesign(template.design) : null;
  const [title, setTitle] = useState("");
  const [delivery, setDelivery] = useState(options.defaultDelivery);
  // ADR 0041: the email template ("" is the default certificate template), and its preview.
  const [emailTemplateId, setEmailTemplateId] = useState("");
  const [emailPreview, setEmailPreview] = useState<{
    subject: string;
    html: string;
    missing: string[];
  } | null>(null);
  const [emailPreviewError, setEmailPreviewError] = useState("");
  const usableEmailTemplates = emailTemplates.filter(
    (t) => t.committeeId === null || t.committeeId === scope
  );
  const chosenEmailTemplate = usableEmailTemplates.some(
    (t) => t.id === emailTemplateId
  )
    ? emailTemplateId
    : "";
  const [values, setValues] = useState({
    activityName: "",
    activityDate: "",
    issueDate: "",
    signatoryName: "",
    signatoryTitle: "",
    customText: "",
  });
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [role, setRole] = useState("attendee");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<string[] | null>(null);
  const [result, setResult] = useState<{
    batchId: string;
    created: number;
    skipped: { index: number; reason: string; name?: string }[];
    list: Recipient[];
  } | null>(null);
  const [progress, setProgress] = useState<{
    total: number;
    issued: number;
    processing: number;
    failed: number;
    emailQueued: number;
    emailSent: number;
    emailFailed: number;
  } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [imported, setImported] = useState<{
    problems: { line: number; reason: string; value: string }[];
    total: number;
    truncated: boolean;
  } | null>(null);
  const [eventData, setEventData] = useState<
    {
      registrationId: string;
      name: string;
      email: string;
      memberId: string | null;
      attended: boolean;
      walkIn: boolean;
      certificates: { role: string; number: string }[];
    }[]
  >([]);
  const [automation, setAutomation] = useState<{
    templateId: string;
    enabled: boolean;
    delivery: string;
    title: string;
  } | null>(null);

  // Recipients for events and projects come from their records.
  useEffect(() => {
    const loadRecipients = async () => {
      setError("");
      setResult(null);
      setProgress(null);
      setPreview(null);
      if (method === "event" && eventId) {
        setLoading(true);
        const data = await recipientsAction("event", eventId);
        setLoading(false);
        if (data.code !== "SUCCESS")
          return setError(certificateErrorMessage(data.code));
        setEventData(data.recipients);
        setAutomation(
          data.automation
            ? {
                templateId: data.automation.templateId,
                enabled: data.automation.enabled,
                delivery: data.automation.delivery,
                title: data.automation.title,
              }
            : null
        );
      } else if (method === "project" && projectId) {
        setLoading(true);
        const data = await recipientsAction("project", projectId);
        setLoading(false);
        if (data.code !== "SUCCESS")
          return setError(certificateErrorMessage(data.code));
        const list = (
          data.recipients as {
            memberId: string | null;
            name: string;
            email: string | null;
            role: string;
          }[]
        ).map((r, i) => ({
          key: `p${i}`,
          memberId: r.memberId ?? undefined,
          name: r.name,
          email: r.email ?? "",
          role: r.role,
          note: r.memberId
            ? undefined
            : "Not a member: add an email to include them",
        }));
        setRecipients(list);
        setSelected(new Set(list.filter((r) => r.memberId).map((r) => r.key)));
      } else {
        setRecipients([]);
        setSelected(new Set());
      }
    };
    const id = setTimeout(() => void loadRecipients(), 0);
    return () => clearTimeout(id);
  }, [method, eventId, projectId]);

  // Event recipients for the chosen role: attendees by default, everyone confirmed for participants.
  useEffect(() => {
    if (method !== "event") return;
    const list = eventData
      .filter((r) => (role === "attendee" ? r.attended : true))
      .map((r) => ({
        key: r.registrationId,
        registrationId: r.registrationId,
        memberId: r.memberId ?? undefined,
        name: r.name,
        email: r.email,
        role,
        note: r.certificates.some((c) => c.role === role)
          ? `already holds ${r.certificates.find((c) => c.role === role)!.number}`
          : r.walkIn
            ? "walk-in"
            : undefined,
      }));
    const id = setTimeout(() => {
      setRecipients(list);
      setSelected(
        new Set(
          list.filter((r) => !r.note?.startsWith("already")).map((r) => r.key)
        )
      );
    }, 0);
    return () => clearTimeout(id);
  }, [eventData, role, method]);

  const chosen = recipients.filter((r) => selected.has(r.key));
  const fieldPreview = (
    r: Recipient | undefined
  ): Partial<Record<FieldKey, string>> => {
    const activityName =
      values.activityName || event?.title || project?.title || "";
    const activityDate =
      values.activityDate ||
      (method === "event" && event ? event.date.slice(0, 10) : "");
    const issueDate = values.issueDate || today();
    return {
      recipientName: r?.name ?? "",
      certificateTitle:
        title || (template ? CATEGORY_TITLES[template.category].en : ""),
      certificateType: template ? CATEGORY_TITLES[template.category].en : "",
      certificateTypeAr: template ? CATEGORY_TITLES[template.category].ar : "",
      activityName,
      activityDate: activityDate ? fmtDate(activityDate) : "",
      activityDateAr: activityDate ? fmtDate(activityDate, "ar") : "",
      committeeName:
        (method === "event"
          ? event?.committee
          : method === "project"
            ? project?.committee
            : issueCommittees.find((c) => c.id === committeeId)?.name) ||
        "Engineering Society",
      issueDate: fmtDate(issueDate),
      issueDateAr: fmtDate(issueDate, "ar"),
      certificateNumber: `${settings.numberPrefix}-${today().slice(2, 4)}-0000-PREVIEW`,
      signatoryName: values.signatoryName || settings.signatoryName,
      signatoryTitle: values.signatoryTitle || settings.signatoryTitle,
      customText: values.customText,
      role: ROLES[r?.role ?? role] ?? "",
    };
  };
  const missingNow =
    design && chosen.length
      ? missingFields(design, fieldPreview(chosen[0])).filter(
          (k) => k !== "recipientName"
        )
      : [];
  const missingLabels = missingNow.map(
    (k) => FIELDS.find((f) => f[0] === k)?.[1] ?? k
  );

  const issue = async (confirm = false) => {
    if (!template || !method || !chosen.length) return;
    setLoading(true);
    setError("");
    setMissing(null);
    const list = chosen;
    const data = await issueAction(
      {
        kind: method,
        templateId: template.id,
        committeeId:
          method === "individual" || method === "bulk"
            ? committeeId || null
            : null,
        eventId: method === "event" ? eventId : null,
        projectId: method === "project" ? projectId : null,
        delivery,
        emailTemplateId:
          delivery === "profile_email" && chosenEmailTemplate
            ? chosenEmailTemplate
            : null,
        title,
        values: Object.fromEntries(
          Object.entries(values).filter(([, v]) => v.trim())
        ),
        recipients: list.map((r) => ({
          ...(r.registrationId
            ? { registrationId: r.registrationId }
            : r.memberId
              ? { memberId: r.memberId }
              : { email: r.email }),
          // A member's or registrant's name comes from their record; an external one's from the form.
          ...(r.registrationId || r.memberId ? {} : { name: r.name }),
          role: r.role,
        })),
      },
      confirm
    );
    setLoading(false);
    if (data.code === "MISSING_FIELDS" && "fields" in data)
      return setMissing(data.fields as string[]);
    if (data.code === "NOTHING_TO_ISSUE")
      return setError(
        `Nothing to issue: ${(data.skipped as { reason: string }[]).map((s) => SKIP[s.reason] ?? s.reason).join("; ")}.`
      );
    if (data.code === "FIELDS_UNAVAILABLE" && Array.isArray(data.fields))
      return setError(
        `Nothing was issued: the email template uses fields these certificates cannot supply (${(data.fields as string[]).map((f) => `{{${f}}}`).join(", ")}). Choose another email template.`
      );
    if (data.code === "FORBIDDEN" && data.field === "delivery")
      return setError(
        "Nothing was issued: sending certificates by email needs the “Send certificate emails” permission for this committee. Choose “Profile only”, or ask an administrator."
      );
    if (data.code !== "SUCCESS")
      return setError(
        data.code === "TEMPLATE_UNAVAILABLE"
          ? "This template is not published for this committee."
          : certificateErrorMessage(data.code)
      );
    setResult({
      batchId: data.batchId as string,
      created: data.created as number,
      skipped: data.skipped as never,
      list,
    });
    setProgress(null);
  };

  // Track the batch until every certificate is produced (and its email sent, when sending is on).
  const polling = useRef(false);
  useEffect(() => {
    if (!result || polling.current) return;
    let stop = false;
    polling.current = true;
    const step = async () => {
      while (!stop) {
        const data = await processBatchAction(result.batchId);
        if (data.code !== "SUCCESS") break;
        setProgress(data.counts);
        if (data.counts.processing === 0) break;
        await new Promise((r) => setTimeout(r, 1200));
      }
      polling.current = false;
    };
    void step();
    return () => {
      stop = true;
    };
  }, [result]);

  if (!methods.length && !automationEvents.length)
    return (
      <p className="rounded-lg border p-4 text-sm text-muted-foreground">
        Your access does not include issuing certificates.
      </p>
    );
  if (!options.templates.length)
    return (
      <p className="rounded-lg border p-4 text-sm">
        There is no published template yet.{" "}
        <Link href="/admin/certificates/templates" className="underline">
          Design and publish one in the Template Studio
        </Link>{" "}
        first.
      </p>
    );

  return (
    <div className="grid gap-6">
      <div
        role="tablist"
        aria-label="How to choose recipients"
        className="flex flex-wrap gap-2"
      >
        {methods.map(([m, label]) => (
          <Button
            key={m}
            role="tab"
            aria-selected={method === m}
            variant={method === m ? "default" : "outline"}
            onClick={() => setMethod(m)}
          >
            {label}
          </Button>
        ))}
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section
          aria-label="Recipients"
          className="grid content-start gap-4 rounded-lg border p-5"
        >
          {method === "event" && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="issue-event">Event</Label>
                <select
                  id="issue-event"
                  className={SELECT}
                  value={eventId}
                  onChange={(e) => setEventId(e.target.value)}
                >
                  {linkedEvents.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title} · {fmtDate(e.date)} · {e.attended} attended ·{" "}
                      {e.issued} certificates
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="issue-role">Recognize them as</Label>
                <select
                  id="issue-role"
                  className={SELECT}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                >
                  <option value="attendee">
                    Attendees (attendance recorded)
                  </option>
                  <option value="participant">Registered participants</option>
                  <option value="organizer">Organizers</option>
                  <option value="volunteer">Volunteers</option>
                  <option value="speaker">Speakers</option>
                </select>
              </div>
            </>
          )}
          {method === "project" && (
            <div className="grid gap-1">
              <Label htmlFor="issue-project">Project</Label>
              <select
                id="issue-project"
                className={SELECT}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                {options.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · {p.committee}
                  </option>
                ))}
              </select>
            </div>
          )}
          {(method === "individual" || method === "bulk") && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="issue-committee">Issued by</Label>
                <select
                  id="issue-committee"
                  className={SELECT}
                  value={committeeId}
                  onChange={(e) => setCommitteeId(e.target.value)}
                >
                  {issueCommittees.map((c) => (
                    <option key={c.id || "society"} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <PeoplePicker
                method={method}
                allowExternal={options.allowExternal}
                added={
                  new Set(
                    recipients
                      .map((r) => r.memberId)
                      .filter(Boolean) as string[]
                  )
                }
                onAdd={(list) => {
                  setRecipients((current) => {
                    const emails = new Set(
                      current.map((x) => x.email).filter(Boolean)
                    );
                    const fresh = list.filter(
                      (r) => !r.email || !emails.has(r.email)
                    );
                    return fresh.length ? [...current, ...fresh] : current;
                  });
                  setSelected(
                    (s) => new Set([...s, ...list.map((r) => r.key)])
                  );
                }}
                onImport={(list, report) => {
                  setRecipients(list);
                  setSelected(new Set(list.map((r) => r.key)));
                  setImported(report);
                }}
                role={role}
                setRole={setRole}
              />
              {imported && (
                <div className="rounded-md border p-3 text-sm" role="status">
                  {imported.total} rows read
                  {imported.truncated ? " (only the first 1,000)" : ""};{" "}
                  {imported.problems.length} cannot be used.
                  {imported.problems.length > 0 && (
                    <ul className="mt-2 grid max-h-40 gap-0.5 overflow-auto text-xs text-destructive">
                      {imported.problems.map((p) => (
                        <li key={`${p.line}-${p.reason}`}>
                          Line {p.line}: {IMPORT_PROBLEMS[p.reason] ?? p.reason}{" "}
                          ({p.value})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
          {loading && (
            <p role="status" className="text-sm text-muted-foreground">
              Working…
            </p>
          )}
          <RecipientTable
            recipients={recipients}
            selected={selected}
            editableRole={
              method === "project" ||
              method === "bulk" ||
              method === "individual"
            }
            onToggle={(key) =>
              setSelected((s) => {
                const n = new Set(s);
                if (n.has(key)) n.delete(key);
                else n.add(key);
                return n;
              })
            }
            onAll={(on) =>
              setSelected(
                on ? new Set(recipients.map((r) => r.key)) : new Set()
              )
            }
            onEdit={(key, patch) =>
              setRecipients((list) =>
                list.map((r) => (r.key === key ? { ...r, ...patch } : r))
              )
            }
            onRemove={
              method === "individual" || method === "bulk"
                ? (key) =>
                    setRecipients((list) => list.filter((r) => r.key !== key))
                : undefined
            }
          />
        </section>
        <section
          aria-label="Certificate"
          className="grid content-start gap-4 rounded-lg border p-5"
        >
          <div className="grid gap-1">
            <Label htmlFor="issue-template">Template</Label>
            <select
              id="issue-template"
              className={SELECT}
              value={template?.id ?? ""}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (v{t.version}) · {t.committee ?? "Society"}
                </option>
              ))}
            </select>
            {!templates.length && (
              <p className="text-xs text-destructive">
                No published template belongs to this committee or the Society.
              </p>
            )}
          </div>
          <div className="grid gap-1">
            <Label htmlFor="issue-title">Certificate title</Label>
            <Input
              id="issue-title"
              maxLength={200}
              value={title}
              placeholder={
                template ? CATEGORY_TITLES[template.category].en : ""
              }
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Delivery</legend>
            {(["profile", "profile_email"] as const).map((d) => (
              <label key={d} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="delivery"
                  checked={delivery === d}
                  onChange={() => setDelivery(d)}
                />
                {DELIVERY_LABELS[d]}
              </label>
            ))}
            <p className="text-xs text-muted-foreground">
              External recipients always receive a time-limited download link by
              email (when email sending is set up). An email that fails never
              affects the certificate.
            </p>
            {delivery === "profile_email" ? (
              <div className="mt-2 grid gap-2 rounded-md border p-3">
                {chooseEmailTemplate ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="email-template">Email template</Label>
                    <select
                      id="email-template"
                      className={SELECT}
                      value={chosenEmailTemplate}
                      onChange={(e) => {
                        setEmailTemplateId(e.target.value);
                        setEmailPreview(null);
                      }}
                    >
                      <option value="">Default certificate email</option>
                      {usableEmailTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <p className="text-sm">
                    The default certificate email is used.
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                  disabled={!method}
                  onClick={async () => {
                    setEmailPreviewError("");
                    const fp = fieldPreview(chosen[0]);
                    const data = await previewCertificateEmailAction({
                      templateId: chosenEmailTemplate || null,
                      kind: method ?? "individual",
                      title: fp.certificateTitle || "Certificate",
                      committee: fp.committeeName || "Engineering Society",
                      activityName: fp.activityName || null,
                      activityDate: fp.activityDate || null,
                      customText: values.customText.trim() || null,
                      recipient: {
                        name: chosen[0]?.name || "Recipient",
                        email: chosen[0]?.email || "recipient@example.org",
                      },
                    });
                    if (data.code === "SUCCESS")
                      setEmailPreview({
                        subject: String(data.subject ?? ""),
                        html: String(data.html ?? ""),
                        missing: (data.missing as string[]) ?? [],
                      });
                    else
                      setEmailPreviewError(
                        "The email preview could not be prepared."
                      );
                  }}
                >
                  Preview the email{chosen[0] ? ` to ${chosen[0].name}` : ""}
                </Button>
                {emailPreviewError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {emailPreviewError}
                  </p>
                ) : null}
                {emailPreview ? (
                  <div className="grid gap-2">
                    {emailPreview.missing.length ? (
                      <p role="alert" className="text-sm text-destructive">
                        This template uses fields these certificates cannot
                        supply:{" "}
                        {emailPreview.missing.map((f) => `{{${f}}}`).join(", ")}
                        . They would be empty; choose another template.
                      </p>
                    ) : null}
                    <p className="text-sm">
                      <span className="text-muted-foreground">Subject: </span>
                      <span dir="auto">{emailPreview.subject}</span>
                    </p>
                    <iframe
                      title="Certificate email preview"
                      sandbox=""
                      srcDoc={emailPreview.html}
                      className="h-[28rem] w-full rounded-md border bg-white"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </fieldset>
          <details
            className="rounded-md border p-3"
            open={method === "individual" || method === "bulk"}
          >
            <summary className="cursor-pointer text-sm font-medium">
              Certificate details
            </summary>
            <div className="mt-3 grid gap-3">
              {(
                [
                  [
                    "activityName",
                    "Event or project name",
                    method === "event"
                      ? event?.title
                      : method === "project"
                        ? project?.title
                        : "Optional",
                  ],
                  ["activityDate", "Event or project date", "YYYY-MM-DD"],
                  ["issueDate", "Issue date", `Today (${today()})`],
                  [
                    "signatoryName",
                    "Authorized signatory",
                    settings.signatoryName || "Set a default in Settings",
                  ],
                  [
                    "signatoryTitle",
                    "Signatory title",
                    settings.signatoryTitle || "",
                  ],
                  [
                    "customText",
                    "Custom text",
                    "Printed where the template uses {{customText}}",
                  ],
                ] as const
              ).map(([key, label, placeholder]) => (
                <div key={key} className="grid gap-1">
                  <Label htmlFor={`v-${key}`} className="text-xs">
                    {label}
                  </Label>
                  <Input
                    id={`v-${key}`}
                    type={key.endsWith("Date") ? "date" : "text"}
                    maxLength={300}
                    value={values[key]}
                    placeholder={placeholder ?? ""}
                    onChange={(e) =>
                      setValues((v) => ({ ...v, [key]: e.target.value }))
                    }
                  />
                </div>
              ))}
            </div>
          </details>
          {missingLabels.length > 0 && (
            <p
              role="alert"
              className="rounded-md border border-amber-500 p-3 text-sm text-amber-800 dark:text-amber-300"
            >
              The template prints these fields, but they would be empty:{" "}
              <strong>{missingLabels.join(", ")}</strong>. Fill them in above or
              in Settings.
            </p>
          )}
          {missing && (
            <div
              role="alert"
              className="grid gap-2 rounded-md border border-amber-500 p-3 text-sm"
            >
              <p>These fields would print empty: {missing.join(", ")}.</p>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => void issue(true)}
              >
                Issue anyway
              </Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={!template || !chosen.length || loading}
              onClick={async () => {
                setLoading(true);
                const data = await previewCertificateAction(
                  template!.id,
                  fieldPreview(chosen[0])
                );
                setLoading(false);
                if (data.code === "SUCCESS" && "image" in data)
                  setPreview(data.image);
                else setError(certificateErrorMessage(data.code));
              }}
            >
              Preview
            </Button>
            <Button
              type="button"
              disabled={
                !template ||
                !chosen.length ||
                loading ||
                Boolean(result && progress?.processing)
              }
              onClick={() => void issue(false)}
            >
              Issue {chosen.length} certificate{chosen.length === 1 ? "" : "s"}
            </Button>
          </div>
          {preview && (
            <figure className="grid gap-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={preview}
                alt={`Preview of ${chosen[0]?.name ?? "the certificate"}`}
                className="w-full border bg-white"
              />
              <figcaption className="text-xs text-muted-foreground">
                Preview for {chosen[0]?.name}; the number is assigned on issue.
              </figcaption>
            </figure>
          )}
          {result && (
            <div
              role="status"
              className="grid gap-2 rounded-md border p-3 text-sm"
            >
              <p className="font-medium">
                {result.created} certificate{result.created === 1 ? "" : "s"}{" "}
                created
                {result.skipped.length
                  ? `, ${result.skipped.length} skipped`
                  : ""}
                .
              </p>
              {progress && (
                <p>
                  Issued {progress.issued} of {progress.total}
                  {progress.processing
                    ? ` · ${progress.processing} being produced`
                    : ""}
                  {progress.failed ? ` · ${progress.failed} failed` : ""}
                  {progress.emailSent ||
                  progress.emailQueued ||
                  progress.emailFailed
                    ? ` · emails: ${progress.emailSent} sent, ${progress.emailQueued} waiting, ${progress.emailFailed} failed`
                    : ""}
                </p>
              )}
              {result.skipped.length > 0 && (
                <ul className="grid gap-0.5 text-xs text-muted-foreground">
                  {result.skipped.map((s) => (
                    <li key={s.index}>
                      {s.name ??
                        result.list[s.index]?.name ??
                        `Recipient ${s.index + 1}`}{" "}
                      {SKIP[s.reason] ?? s.reason}
                    </li>
                  ))}
                </ul>
              )}
              <Link
                href={`/admin/certificates/issued?batch=${result.batchId}`}
                className="underline"
              >
                See these certificates
              </Link>
            </div>
          )}
        </section>
      </div>
      {automationEvents.length > 0 && (
        <Automation
          events={automationEvents}
          templates={options.templates}
          initialEvent={eventId}
          current={method === "event" ? automation : null}
        />
      )}
    </div>
  );
}

function PeoplePicker({
  method,
  allowExternal,
  added,
  onAdd,
  onImport,
  role,
  setRole,
}: {
  method: "individual" | "bulk";
  allowExternal: boolean;
  added: Set<string>;
  onAdd: (r: Recipient[]) => void;
  onImport: (
    list: Recipient[],
    report: {
      problems: { line: number; reason: string; value: string }[];
      total: number;
      truncated: boolean;
    }
  ) => void;
  role: string;
  setRole: (r: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<
    { id: string; name: string; email: string }[]
  >([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <Label htmlFor="issue-person-role">Role on the certificate</Label>
        <select
          id="issue-person-role"
          className={SELECT}
          value={role}
          onChange={(e) => setRole(e.target.value)}
        >
          {Object.entries(ROLES).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
      {method === "individual" ? (
        <MemberFinder
          added={added}
          onAdd={(members) =>
            onAdd(
              members.map((m) => ({
                key: `m-${m.id}`,
                memberId: m.id,
                name: m.name,
                email: m.email,
                role,
              }))
            )
          }
        />
      ) : (
        <form
          className="grid gap-1"
          role="search"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = await memberSearchAction(query);
            setFound(data.code === "SUCCESS" ? data.members : []);
            setMessage(
              data.code === "SUCCESS" && !data.members.length
                ? "No member matches."
                : ""
            );
          }}
        >
          <Label htmlFor="issue-member-search">Find a Society member</Label>
          <div className="flex gap-2">
            <Input
              id="issue-member-search"
              value={query}
              minLength={2}
              maxLength={100}
              placeholder="Name or email"
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button type="submit" variant="outline">
              Search
            </Button>
          </div>
          {message && (
            <p className="text-xs text-muted-foreground">{message}</p>
          )}
          {found.length > 0 && (
            <ul className="grid gap-1">
              {found.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm"
                >
                  <span dir="auto">
                    {m.name}{" "}
                    <span className="text-xs text-muted-foreground">
                      {m.email}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      onAdd([
                        {
                          key: `m-${m.id}`,
                          memberId: m.id,
                          name: m.name,
                          email: m.email,
                          role,
                        },
                      ])
                    }
                  >
                    Add
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </form>
      )}
      {allowExternal && (
        <form
          className="grid gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !name.trim() ||
              !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
            )
              return setMessage("Enter a name and a valid email.");
            onAdd([
              {
                key: `x-${email.trim().toLowerCase()}`,
                name: name.trim(),
                email: email.trim().toLowerCase(),
                role,
                note: "external",
              },
            ]);
            setName("");
            setEmail("");
          }}
        >
          <span className="text-sm font-medium">
            Or someone outside the Society
          </span>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              aria-label="External recipient name"
              placeholder="Full name"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              aria-label="External recipient email"
              type="email"
              placeholder="Email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button type="submit" variant="outline">
              Add
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            No account or membership is created; they receive a download link by
            email.
          </p>
        </form>
      )}
      {method === "bulk" && (
        <div className="grid gap-1">
          <Label htmlFor="issue-import">Import a list (CSV or Excel)</Label>
          <input
            id="issue-import"
            type="file"
            accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              const form = new FormData();
              form.set("file", file);
              const data = await importRecipientsAction(form);
              if (data.code !== "SUCCESS" || !("recipients" in data))
                return setMessage(
                  data.code === "IMPORT_TOO_LARGE"
                    ? "The file is larger than 2 MB."
                    : "The file could not be read: use CSV or .xlsx with name and email columns."
                );
              setMessage("");
              onImport(
                (
                  data.recipients as {
                    line: number;
                    name: string;
                    email: string;
                    role: string | null;
                  }[]
                ).map((r) => ({
                  key: `i-${r.line}`,
                  name: r.name,
                  email: r.email,
                  role: r.role ?? role,
                })),
                {
                  problems: data.problems,
                  total: data.total,
                  truncated: data.truncated,
                }
              );
            }}
          />
          <p className="text-xs text-muted-foreground">
            First row: name, email and (optionally) role. Up to 1,000 people;
            duplicates and invalid emails are listed and left out.
          </p>
        </div>
      )}
    </div>
  );
}

function RecipientTable({
  recipients,
  selected,
  editableRole,
  onToggle,
  onAll,
  onEdit,
  onRemove,
}: {
  recipients: Recipient[];
  selected: Set<string>;
  editableRole: boolean;
  onToggle: (k: string) => void;
  onAll: (on: boolean) => void;
  onEdit: (k: string, p: Partial<Recipient>) => void;
  onRemove?: (k: string) => void;
}) {
  if (!recipients.length)
    return <p className="text-sm text-muted-foreground">No recipients yet.</p>;
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <thead className="border-b bg-muted/40">
          <tr>
            <th className="p-2">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={selected.size === recipients.length}
                onChange={(e) => onAll(e.target.checked)}
              />
            </th>
            <th className="p-2 font-medium">Name</th>
            <th className="p-2 font-medium">Email</th>
            <th className="p-2 font-medium">Role</th>
            {onRemove && <th className="p-2" />}
          </tr>
        </thead>
        <tbody>
          {recipients.map((r) => (
            <tr key={r.key} className="border-b last:border-0">
              <td className="p-2">
                <input
                  type="checkbox"
                  aria-label={`Include ${r.name}`}
                  checked={selected.has(r.key)}
                  onChange={() => onToggle(r.key)}
                />
              </td>
              <td className="p-2" dir="auto">
                {r.name}
                {r.note && (
                  <span className="block text-xs text-muted-foreground">
                    {r.note}
                  </span>
                )}
              </td>
              <td className="p-2">
                {r.memberId || r.registrationId ? (
                  <span className="text-xs">{r.email}</span>
                ) : (
                  <Input
                    aria-label={`Email for ${r.name}`}
                    className="h-8"
                    type="email"
                    value={r.email}
                    onChange={(e) =>
                      onEdit(r.key, {
                        email: e.target.value.trim().toLowerCase(),
                      })
                    }
                  />
                )}
              </td>
              <td className="p-2">
                {editableRole ? (
                  <select
                    aria-label={`Role of ${r.name}`}
                    className="h-8 rounded-md border bg-background px-2 text-xs"
                    value={r.role}
                    onChange={(e) => onEdit(r.key, { role: e.target.value })}
                  >
                    {Object.entries(ROLES).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-xs">{ROLES[r.role]}</span>
                )}
              </td>
              {onRemove && (
                <td className="p-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onRemove(r.key)}
                  >
                    Remove
                  </Button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Automation({
  events,
  templates,
  initialEvent,
  current,
}: {
  events: EventOption[];
  templates: Template[];
  initialEvent: string;
  current: {
    templateId: string;
    enabled: boolean;
    delivery: string;
    title: string;
  } | null;
}) {
  const [eventId, setEventId] = useState(
    events.some((e) => e.id === initialEvent) ? initialEvent : events[0].id
  );
  const event = events.find((e) => e.id === eventId)!;
  const usable = templates.filter(
    (t) => t.committeeId === null || t.committeeId === event.committeeId
  );
  const [templateId, setTemplateId] = useState(
    current?.templateId ?? usable[0]?.id ?? ""
  );
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [delivery, setDelivery] = useState(current?.delivery ?? "profile");
  const [title, setTitle] = useState(current?.title ?? "");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const id = setTimeout(async () => {
      const data = await recipientsAction("event", eventId);
      const a = data.code === "SUCCESS" ? data.automation : null;
      setEnabled(a?.enabled ?? false);
      setTemplateId(a?.templateId ?? usable[0]?.id ?? "");
      setDelivery(a?.delivery ?? "profile");
      setTitle(a?.title ?? "");
      setMessage("");
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId]);
  return (
    <section
      aria-labelledby="automation"
      className="grid gap-4 rounded-lg border p-5"
    >
      <div>
        <h2 id="automation" className="font-semibold">
          Automatic attendance certificates
        </h2>
        <p className="text-sm text-muted-foreground">
          When on, every attendance recorded for the event (QR, member pass,
          manual or walk-in) issues an attendance certificate straight away.
          Attendance itself never depends on it.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="auto-event">Event</Label>
          <select
            id="auto-event"
            className={SELECT}
            value={eventId}
            onChange={(e) => setEventId(e.target.value)}
          >
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title} · {fmtDate(e.date)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="auto-template">Template</Label>
          <select
            id="auto-template"
            className={SELECT}
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {usable.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} (v{t.version})
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="auto-title">Certificate title</Label>
          <Input
            id="auto-title"
            maxLength={200}
            value={title}
            placeholder="Certificate of Attendance"
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="auto-delivery">Delivery</Label>
          <select
            id="auto-delivery"
            className={SELECT}
            value={delivery}
            onChange={(e) => setDelivery(e.target.value)}
          >
            <option value="profile">{DELIVERY_LABELS.profile}</option>
            <option value="profile_email">
              {DELIVERY_LABELS.profile_email}
            </option>
          </select>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />{" "}
        Issue attendance certificates automatically for this event
      </label>
      <div className="flex items-center gap-3">
        <Button
          type="button"
          disabled={!templateId}
          onClick={async () => {
            const data = await automationAction(
              eventId,
              templateId,
              enabled,
              delivery,
              title
            );
            setMessage(
              data.code === "SUCCESS"
                ? enabled
                  ? "Saved: attendance now issues certificates automatically."
                  : "Saved: automatic certificates are off."
                : data.code === "TEMPLATE_UNAVAILABLE"
                  ? "This template is not published for the event's committee."
                  : certificateErrorMessage(data.code)
            );
          }}
        >
          Save automation
        </Button>
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </section>
  );
}
