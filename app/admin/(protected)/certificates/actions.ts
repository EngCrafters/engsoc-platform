"use server";
import { revalidatePath } from "next/cache";
import { normalizeCertificateMedia } from "@/lib/media/designs";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/admin-events/types";
import { isSchemaMismatch, logServerError } from "@/lib/api/log";
import {
  CATEGORIES,
  FIELDS,
  SAMPLE_VALUES,
  missingFields,
  parseDesign,
  starterDesign,
  type FieldKey,
} from "@/lib/certificates/design";
import { readRecipientFile } from "@/lib/certificates/import";
import {
  dispatchCertificateEmails,
  processCertificates,
  websiteOrigin,
} from "@/lib/certificates/process";
import { renderCertificatePng } from "@/lib/certificates/render";
import * as db from "@/lib/certificates/server";
import {
  certificateFieldsAvailable,
  certificateValues,
  renderCertificateEmail,
} from "@/lib/email/certificate-email";
import { parseDesign as parseEmailDesign } from "@/lib/email/design";
import { loadShared, loadVersion } from "@/lib/email/render";
import {
  DEFAULT_CERTIFICATE_VERSION,
  publishedTemplate,
} from "@/lib/email/templates";
import { readBackground } from "@/lib/certificates/storage";

// Certificate dashboard actions (ADR 0033). Each re-reads the signed-in person and validates its
// input; the database decides every permission over the record's committee.

/** Every action answers with a code and, on success, the routine's fields. */
type Result = db.Json;
const fail = (code: string, extra: Record<string, unknown> = {}): Result => ({
  code,
  ...extra,
});
async function manager() {
  const actor = await getManagerContext();
  return actor.kind === "manager" ? actor : null;
}
const CATEGORY_IDS = CATEGORIES.map((c) => c[0]) as string[];
const ROLES = [
  "attendee",
  "participant",
  "organizer",
  "volunteer",
  "speaker",
  "leader",
  "member",
  "contributor",
  "recipient",
];
const text = (v: unknown, max: number) =>
  typeof v === "string" && v.length <= max ? v : null;
async function guarded(
  name: string,
  work: () => Promise<Result>
): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    logServerError(name, error);
    // A routine this code needs is missing: the database is behind, which a retry cannot fix.
    return fail(isSchemaMismatch(error) ? "SCHEMA_OUTDATED" : "SERVER_ERROR");
  }
}

// ---------------------------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------------------------
export async function createTemplateAction(
  name: string,
  category: string,
  committee: string | null,
  team: string | null,
  starter: string,
  orientation: string
) {
  const actor = await manager();
  if (
    !actor ||
    !text(name, 120)?.trim() ||
    !CATEGORY_IDS.includes(category) ||
    (committee !== null && !isUuid(committee)) ||
    (team !== null && !isUuid(team)) ||
    !["blank", "classic", "modern", "bilingual"].includes(starter) ||
    !["landscape", "portrait"].includes(orientation)
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_create_failed", () =>
    db.templateCreate(
      actor.userId,
      name.trim(),
      category,
      committee,
      team,
      starterDesign(starter as "blank", orientation as "landscape")
    )
  );
}

export async function saveTemplateAction(
  id: string,
  revision: number,
  name: string,
  description: string | null,
  category: string,
  design: unknown
) {
  const actor = await manager();
  const clean = parseDesign(design);
  if (
    !actor ||
    !isUuid(id) ||
    !Number.isInteger(revision) ||
    !text(name, 120)?.trim() ||
    (description !== null && text(description, 500) === null) ||
    !CATEGORY_IDS.includes(category) ||
    !clean
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_save_failed", async () => {
    // Library images carry the library's own URLs (ADR 0043).
    const checked = await normalizeCertificateMedia(actor.userId, clean);
    if ("problem" in checked) return fail(checked.problem);
    return db.templateSave(
      actor.userId,
      id,
      revision,
      name.trim(),
      description?.trim() || null,
      category,
      checked.design
    );
  });
}

export async function publishTemplateAction(id: string, revision: number) {
  const actor = await manager();
  if (!actor || !isUuid(id) || !Number.isInteger(revision))
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_publish_failed", () =>
    db.templatePublish(actor.userId, id, revision)
  );
}

export async function archiveTemplateAction(id: string, archive: boolean) {
  const actor = await manager();
  if (!actor || !isUuid(id) || typeof archive !== "boolean")
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_archive_failed", () =>
    db.templateArchive(actor.userId, id, archive)
  );
}

export async function duplicateTemplateAction(
  id: string,
  name: string,
  committee: string | null
) {
  const actor = await manager();
  if (
    !actor ||
    !isUuid(id) ||
    !text(name, 120)?.trim() ||
    (committee !== null && !isUuid(committee))
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_duplicate_failed", () =>
    db.templateDuplicate(actor.userId, id, name.trim(), committee)
  );
}

export async function loadVersionAction(
  id: string,
  version: number,
  revision: number
) {
  const actor = await manager();
  if (
    !actor ||
    !isUuid(id) ||
    !Number.isInteger(version) ||
    !Number.isInteger(revision)
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_template_version_failed", async () => {
    const result = await db.templateLoadVersion(
      actor.userId,
      id,
      version,
      revision
    );
    if (result.code !== "SUCCESS") return result;
    // The studio shows the loaded version at once, as the draft the database now holds.
    const loaded = await db.templateVersionDesign(actor.userId, id, version);
    return {
      ...result,
      design: loaded.code === "SUCCESS" ? loaded.design : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Issuance
// ---------------------------------------------------------------------------------------------
export async function recipientsAction(kind: "event" | "project", id: string) {
  const actor = await manager();
  if (!actor || !isUuid(id) || !["event", "project"].includes(kind))
    return fail("VALIDATION_ERROR");
  return guarded("certificate_recipients_failed", () =>
    kind === "event"
      ? db.eventRecipients(actor.userId, id)
      : db.projectRecipients(actor.userId, id)
  );
}

export async function memberSearchAction(query: string) {
  const actor = await manager();
  if (!actor || !text(query, 100) || query.trim().length < 2)
    return fail("VALIDATION_ERROR");
  return guarded("certificate_member_search_failed", () =>
    db.memberSearch(actor.userId, query.trim())
  );
}

const FILTER_KEYS = [
  "categories",
  "institutions",
  "years",
  "disciplines",
  "interests",
  "statuses",
  "squ",
  "leadership",
  "committees",
  "teams",
];

/** The member filters' options (the Email Centre's), for the Members method. */
export async function memberFilterOptionsAction() {
  const actor = await manager();
  if (!actor) return fail("AUTH_REQUIRED");
  return guarded("certificate_member_filters_failed", () =>
    db.memberFilterOptions(actor.userId)
  );
}

/**
 * Members selected by the filters and an optional name or email search: one page of 25, or with
 * `all` every match up to 1,000. The search may be empty: the filters alone select members, and
 * with neither every member is listed. The routine validates every value and checks
 * certificates.issue.
 */
export async function memberAudienceAction(
  filters: Record<string, unknown>,
  search: string,
  offset: number,
  all: boolean
) {
  const actor = await manager();
  if (!actor) return fail("AUTH_REQUIRED");
  if (
    !filters ||
    typeof filters !== "object" ||
    Array.isArray(filters) ||
    Object.entries(filters).some(
      ([k, v]) => !FILTER_KEYS.includes(k) || !Array.isArray(v) || v.length > 50
    ) ||
    // An empty search is valid (`text` returns "" for it, which is falsy): only a non-string or
    // an over-long one is refused.
    text(search ?? "", 100) === null ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 100000 ||
    typeof all !== "boolean"
  )
    return fail("VALIDATION_ERROR");
  // Years travel as text, as the Email Centre stores them.
  const clean = Object.fromEntries(
    Object.entries(filters)
      .filter(([, v]) => (v as unknown[]).length)
      .map(([k, v]) => [k, (v as unknown[]).map((x) => String(x))])
  );
  return guarded("certificate_member_audience_failed", () =>
    db.memberAudience(actor.userId, clean, (search ?? "").trim(), offset, all)
  );
}

export async function importRecipientsAction(form: FormData): Promise<Result> {
  const actor = await manager();
  const file = form.get("file");
  if (!actor || !(file instanceof File)) return fail("VALIDATION_ERROR");
  if (!canAny(actor, "certificates.issue")) return fail("FORBIDDEN");
  try {
    return { code: "SUCCESS", ...(await readRecipientFile(file, ROLES)) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    return fail(
      reason === "TOO_LARGE" ? "IMPORT_TOO_LARGE" : "IMPORT_UNREADABLE"
    );
  }
}

type IssueSpec = {
  /** ADR 0047: "form" issues to selected confirmed responses of a registration form. */
  kind: "event" | "project" | "individual" | "bulk" | "form";
  templateId: string;
  committeeId: string | null;
  eventId: string | null;
  projectId: string | null;
  formId?: string | null;
  delivery: "profile" | "profile_email";
  /** ADR 0041: a published email template for profile_email (null: the default one). */
  emailTemplateId?: string | null;
  title: string;
  values: Partial<
    Record<
      | "activityName"
      | "activityDate"
      | "issueDate"
      | "signatoryName"
      | "signatoryTitle"
      | "customText",
      string
    >
  >;
  recipients: {
    registrationId?: string;
    memberId?: string;
    name?: string;
    email?: string;
    role?: string;
  }[];
};
const VALUE_KEYS = [
  "activityName",
  "activityDate",
  "issueDate",
  "signatoryName",
  "signatoryTitle",
  "customText",
] as const;

function validSpec(spec: IssueSpec) {
  const uuidOrNull = (v: unknown) =>
    v === null || v === undefined || (typeof v === "string" && isUuid(v));
  return (
    spec &&
    ["event", "project", "individual", "bulk", "form"].includes(spec.kind) &&
    typeof spec.templateId === "string" &&
    isUuid(spec.templateId) &&
    uuidOrNull(spec.committeeId) &&
    uuidOrNull(spec.formId) &&
    (spec.kind !== "form" || Boolean(spec.formId)) &&
    uuidOrNull(spec.eventId) &&
    uuidOrNull(spec.projectId) &&
    uuidOrNull(spec.emailTemplateId) &&
    (!spec.emailTemplateId || spec.delivery === "profile_email") &&
    ["profile", "profile_email"].includes(spec.delivery) &&
    text(spec.title, 200) !== null &&
    spec.values &&
    typeof spec.values === "object" &&
    Object.entries(spec.values).every(
      ([k, v]) =>
        (VALUE_KEYS as readonly string[]).includes(k) &&
        (v === undefined || text(v, 300) !== null)
    ) &&
    (!spec.values.activityDate ||
      /^\d{4}-\d{2}-\d{2}$/.test(spec.values.activityDate)) &&
    (!spec.values.issueDate ||
      /^\d{4}-\d{2}-\d{2}$/.test(spec.values.issueDate)) &&
    Array.isArray(spec.recipients) &&
    spec.recipients.length >= 1 &&
    spec.recipients.length <= 1000 &&
    spec.recipients.every(
      (r) =>
        r &&
        typeof r === "object" &&
        uuidOrNull(r.registrationId) &&
        uuidOrNull(r.memberId) &&
        (r.name === undefined || text(r.name, 200) !== null) &&
        (r.email === undefined || text(r.email, 254) !== null) &&
        (r.role === undefined || ROLES.includes(r.role))
    )
  );
}

/**
 * Issues a batch. Fields the template prints but that would be empty are reported first
 * (MISSING_FIELDS) unless the issuer confirmed them; the database then validates every recipient.
 */
export async function issueAction(spec: IssueSpec, confirmMissing = false) {
  const actor = await manager();
  if (!actor || !validSpec(spec)) return fail("VALIDATION_ERROR");
  return guarded("certificate_issue_failed", async () => {
    const [options, settings] = await Promise.all([
      db.issueOptions(actor.userId),
      db.settingsGet(actor.userId),
    ]);
    const template =
      options.code === "SUCCESS"
        ? (
            options.templates as { id: string; design: unknown; name: string }[]
          ).find((t) => t.id === spec.templateId)
        : null;
    const design = template ? parseDesign(template.design) : null;
    if (!design) return fail("TEMPLATE_UNAVAILABLE");
    const event = spec.eventId
      ? (options.events as { id: string; title: string; date: string }[]).find(
          (e) => e.id === spec.eventId
        )
      : null;
    const project = spec.projectId
      ? (options.projects as { id: string; title: string }[]).find(
          (p) => p.id === spec.projectId
        )
      : null;
    const sample = {
      ...SAMPLE_VALUES,
      recipientName: "x",
      certificateTitle: spec.title || "x",
      activityName:
        spec.values.activityName ||
        event?.title ||
        project?.title ||
        // A form batch takes the form's title in the database (ADR 0047).
        (spec.kind === "form" ? "x" : ""),
      activityDate: spec.values.activityDate || (event ? "x" : ""),
      activityDateAr: spec.values.activityDate || (event ? "x" : ""),
      signatoryName: spec.values.signatoryName || settings.signatoryName || "",
      signatoryTitle:
        spec.values.signatoryTitle || settings.signatoryTitle || "",
      customText: spec.values.customText || "",
    } as Record<FieldKey, string>;
    const missing = missingFields(design, sample);
    if (missing.length && !confirmMissing)
      return fail("MISSING_FIELDS", {
        fields: missing.map((k) => FIELDS.find((f) => f[0] === k)?.[1] ?? k),
      });
    const values = Object.fromEntries(
      Object.entries(spec.values).filter(([, v]) => v?.trim())
    );
    const result = await db.issue(actor.userId, { ...spec, values });
    // Render the first few at once: most batches are done before the page polls.
    if (result.code === "SUCCESS")
      await processCertificates({
        batch: result.batchId as string,
        limit: 5,
        budgetMs: 8_000,
      });
    return result;
  });
}

/** One processing step for a batch (the issue page calls it until nothing is left), then emails. */
export async function processBatchAction(batch: string) {
  const actor = await manager();
  if (!actor || !isUuid(batch)) return fail("VALIDATION_ERROR");
  return guarded("certificate_batch_process_failed", async () => {
    const progress = await db.batchProgress(actor.userId, batch);
    if (progress.code !== "SUCCESS") return progress;
    if (progress.counts.processing > 0)
      await processCertificates({ batch, limit: 10, budgetMs: 15_000 });
    await dispatchCertificateEmails({ limit: 10 });
    return db.batchProgress(actor.userId, batch);
  });
}

/** A preview of one recipient's certificate (PNG) before anything is issued. */
export async function previewCertificateAction(
  templateId: string,
  values: Partial<Record<FieldKey, string>>
) {
  const actor = await manager();
  if (!actor || !isUuid(templateId) || !values || typeof values !== "object")
    return fail("VALIDATION_ERROR");
  return guarded("certificate_preview_failed", async () => {
    const options = await db.issueOptions(actor.userId);
    const template =
      options.code === "SUCCESS"
        ? (options.templates as { id: string; design: unknown }[]).find(
            (t) => t.id === templateId
          )
        : null;
    const design = template ? parseDesign(template.design) : null;
    if (!design) return fail("TEMPLATE_UNAVAILABLE");
    const clean = Object.fromEntries(
      Object.entries(values).filter(
        ([k, v]) =>
          FIELDS.some((f) => f[0] === k) &&
          typeof v === "string" &&
          v.length <= 300
      )
    );
    const background = design.background.imageKey
      ? await readBackground(design.background.imageKey)
      : null;
    const png = await renderCertificatePng(
      {
        design,
        values: clean,
        background,
        qrUrl: `${websiteOrigin()}/certificates/verify/PREVIEW`,
        title: "Preview",
      },
      900
    );
    return {
      code: "SUCCESS",
      image: `data:image/png;base64,${png.toString("base64")}`,
    };
  });
}

export async function automationAction(
  event: string,
  template: string,
  enabled: boolean,
  delivery: string,
  title: string
) {
  const actor = await manager();
  if (
    !actor ||
    !isUuid(event) ||
    !isUuid(template) ||
    typeof enabled !== "boolean" ||
    !["profile", "profile_email"].includes(delivery) ||
    text(title, 200) === null
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_automation_failed", () =>
    db.eventSettingsSave(
      actor.userId,
      event,
      template,
      enabled,
      delivery,
      title.trim() || null
    )
  );
}

/**
 * A registration form's certificate rule (ADR 0047): disabled, manual, or issued automatically on
 * acceptance, attendance or completion, with its template, delivery and title. The database checks
 * certificates.automation (and certificates.email_send for automatic email delivery).
 */
export async function formRuleAction(
  form: string,
  spec: {
    rule: string;
    templateId: string | null;
    delivery: string;
    title: string;
  }
) {
  const actor = await manager();
  if (
    !actor ||
    !isUuid(form) ||
    !spec ||
    typeof spec !== "object" ||
    ![
      "disabled",
      "manual",
      "on_acceptance",
      "on_attendance",
      "on_completion",
    ].includes(spec.rule) ||
    (spec.templateId !== null && !isUuid(spec.templateId)) ||
    !["profile", "profile_email"].includes(spec.delivery) ||
    text(spec.title, 200) === null
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_form_rule_failed", async () => {
    const result = await db.formSettingsSave(actor.userId, form, {
      rule: spec.rule,
      templateId: spec.templateId,
      delivery: spec.delivery,
      title: spec.title.trim() || null,
    });
    if (result.code === "SUCCESS")
      revalidatePath(`/admin/forms/${form}/certificates`);
    return result;
  });
}

// ---------------------------------------------------------------------------------------------
// Issued certificates
// ---------------------------------------------------------------------------------------------
const DELETE_STATUSES = ["all", "processing", "issued", "failed", "revoked"];
const DELETE_KINDS = [
  "all",
  "event",
  "project",
  "individual",
  "bulk",
  "automatic",
  "form",
];

/**
 * Deletes certificates for good (ADR 0048): chosen ones, or what the issued list's filters select
 * with the number the organizer confirmed. The database checks certificates.delete for each one and
 * reports those it could not delete; the rest are deleted together.
 */
export async function deleteCertificatesAction(
  target:
    | { ids: string[] }
    | {
        filter: {
          status: string;
          kind: string;
          search: string;
          batch: string | null;
          event: string | null;
        };
        expected: number;
      }
) {
  const actor = await manager();
  if (!actor || !canAny(actor, "certificates.delete")) return fail("FORBIDDEN");
  const valid =
    target &&
    typeof target === "object" &&
    ("ids" in target
      ? Array.isArray(target.ids) &&
        target.ids.length >= 1 &&
        target.ids.length <= 1000 &&
        target.ids.every((id) => typeof id === "string" && isUuid(id))
      : "filter" in target &&
        target.filter &&
        typeof target.filter === "object" &&
        DELETE_STATUSES.includes(target.filter.status) &&
        DELETE_KINDS.includes(target.filter.kind) &&
        text(target.filter.search, 120) !== null &&
        (target.filter.batch === null || isUuid(target.filter.batch)) &&
        (target.filter.event === null || isUuid(target.filter.event)) &&
        Number.isInteger(target.expected) &&
        target.expected >= 1 &&
        target.expected <= 1000);
  if (!valid) return fail("VALIDATION_ERROR");
  return guarded("certificate_delete_failed", async () => {
    const result = await db.remove(
      actor.userId,
      "ids" in target
        ? { ids: target.ids }
        : {
            filter: {
              status: target.filter.status,
              kind: target.filter.kind,
              search: target.filter.search,
              batch: target.filter.batch,
              event: target.filter.event,
            },
            expected: target.expected,
          }
    );
    if (result.code === "SUCCESS") revalidatePath("/admin/certificates/issued");
    return result;
  });
}

export async function revokeAction(id: string, reason: string) {
  const actor = await manager();
  if (!actor || !isUuid(id) || !text(reason, 300)?.trim())
    return fail("VALIDATION_ERROR");
  return guarded("certificate_revoke_failed", () =>
    db.revoke(actor.userId, id, reason.trim())
  );
}

export async function reissueAction(
  id: string,
  reason: string,
  latest: boolean
) {
  const actor = await manager();
  if (
    !actor ||
    !isUuid(id) ||
    !text(reason, 300)?.trim() ||
    typeof latest !== "boolean"
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_reissue_failed", async () => {
    const result = await db.reissue(actor.userId, id, reason.trim(), latest);
    if (result.code === "SUCCESS") {
      await processCertificates({ ids: [result.id as string], limit: 1 });
      await dispatchCertificateEmails({ limit: 5 });
    }
    return result;
  });
}

export async function retryAction(id: string) {
  const actor = await manager();
  if (!actor || !isUuid(id)) return fail("VALIDATION_ERROR");
  return guarded("certificate_retry_failed", async () => {
    const result = await db.retry(actor.userId, id);
    if (result.code === "SUCCESS")
      await processCertificates({ ids: [id], limit: 1 });
    return result;
  });
}

export async function resendAction(id: string) {
  const actor = await manager();
  if (!actor || !isUuid(id)) return fail("VALIDATION_ERROR");
  return guarded("certificate_resend_failed", async () => {
    const result = await db.resend(actor.userId, id);
    if (result.code === "SUCCESS")
      await dispatchCertificateEmails({ limit: 5 });
    return result;
  });
}

/** Sends failed certificate emails again, without issuing the certificates again (ADR 0041). */
export async function retryEmailsAction(ids: string[]) {
  const actor = await manager();
  if (
    !actor ||
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 200 ||
    !ids.every((id) => typeof id === "string" && isUuid(id))
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_email_retry_failed", async () => {
    const result = await db.emailRetry(actor.userId, ids);
    if (result.code === "SUCCESS")
      await dispatchCertificateEmails({ limit: 10 });
    return result;
  });
}

/**
 * The certificate email as its first recipient will see it (ADR 0041): the chosen published
 * template, or the default one, with this batch's details; and the fields the template uses that a
 * batch of this kind cannot supply.
 */
export async function previewCertificateEmailAction(input: {
  templateId: string | null;
  kind: string;
  title: string;
  committee: string;
  activityName: string | null;
  activityDate: string | null;
  customText: string | null;
  recipient: { name: string; email: string };
}) {
  const actor = await manager();
  if (
    !actor ||
    !input ||
    (input.templateId !== null && !isUuid(input.templateId)) ||
    !["event", "project", "individual", "bulk"].includes(input.kind) ||
    text(input.title, 200) === null ||
    text(input.committee, 200) === null ||
    (input.activityName !== null && text(input.activityName, 300) === null) ||
    (input.activityDate !== null && text(input.activityDate, 30) === null) ||
    (input.customText !== null && text(input.customText, 300) === null) ||
    text(input.recipient?.name, 200) === null ||
    text(input.recipient?.email, 254) === null
  )
    return fail("VALIDATION_ERROR");
  return guarded("certificate_email_preview_failed", async () => {
    let version: {
      design: unknown;
      subjectEn: string | null;
      subjectAr: string | null;
      fields: string[];
    } | null = null;
    if (input.templateId) {
      const published = await publishedTemplate(actor.userId, input.templateId);
      if (published.code !== "SUCCESS" || !published.version)
        return fail("NOT_FOUND");
      version = published.version;
    } else {
      const loaded = await loadVersion(DEFAULT_CERTIFICATE_VERSION);
      if (loaded) version = loaded.version;
    }
    const design = version ? parseEmailDesign(version.design) : null;
    if (!version || !design) return fail("NOT_FOUND");
    const available = certificateFieldsAvailable(input.kind);
    const values = certificateValues(
      {
        name: input.recipient.name,
        email: input.recipient.email,
        number: "ES-27-0001-PREVW",
        title: input.title,
        activityName: input.activityName,
        committee: input.committee,
        fields: {
          certificateTitle: input.title,
          activityName: input.activityName,
          activityDate: input.activityDate,
          committeeName: input.committee,
          customText: input.customText,
          certificateType: input.title,
        },
        issuedAt: new Date().toISOString(),
        batchKind: input.kind,
      },
      "https://example.invalid/certificates (preview)"
    );
    const rendered = renderCertificateEmail(
      design,
      { en: version.subjectEn, ar: version.subjectAr },
      values,
      await loadShared(design),
      ""
    );
    return {
      code: "SUCCESS",
      subject: rendered.subject,
      html: rendered.html,
      missing: version.fields.filter((f) => !available.includes(f)),
    };
  });
}

export async function saveSettingsAction(settings: Record<string, unknown>) {
  const actor = await manager();
  if (!actor || !settings || typeof settings !== "object")
    return fail("VALIDATION_ERROR");
  return guarded("certificate_settings_failed", () =>
    db.settingsSave(actor.userId, settings)
  );
}
