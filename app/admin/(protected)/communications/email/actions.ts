"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  isUuid,
  requireAnyPermission,
  requirePermission,
} from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { can } from "@/lib/auth/permissions";
import { dispatchEmailBatch, type BatchResult } from "@/lib/email/dispatch";
import {
  SAMPLE_VALUES,
  parseDesign,
  renderDesign,
  type FieldValues,
} from "@/lib/email/design";
import { renderMessage, type RenderedMessage } from "@/lib/email/format";
import { SendWindow } from "@/lib/email/limits";
import {
  EMAIL_MESSAGES,
  EMAIL_PERMISSIONS,
  archiveTemplate,
  audiencePreview,
  cancelCampaign,
  getCampaign,
  memberNames,
  queueCampaign,
  recordTest,
  saveCampaign,
  saveTemplate,
  searchMembers,
  type Audience,
  type CampaignContent,
  type CampaignDetail,
  type Recipient,
} from "@/lib/email/server";
import {
  assetOrigin,
  campaignValues,
  loadShared,
  subjectFor,
} from "@/lib/email/render";
import { eventOptions, publishedTemplate } from "@/lib/email/templates";
import { emailConfiguration } from "@/lib/email/transport";

/**
 * Email Centre actions (ADR 0028, permissions ADR 0035). Each needs its permission in some scope
 * for the signed-in person: email.view to read, email.compose to write drafts and test them,
 * email.send to queue and stop, and email.manage (society-wide) for templates. The routines check
 * the permission again for the campaign's own scope, and the worker rechecks the sender before
 * every send.
 */

export type EmailActionState = { code: string; message: string };

const reader = () => requireAnyPermission(...EMAIL_PERMISSIONS);
const composer = () => requireAnyPermission("email.compose");
const sender = () => requireAnyPermission("email.send");
const templateManager = () => requirePermission("email.manage");
/** null (the Society) or a committee id; anything else is refused. */
const scopeOf = (value: unknown): string | null | undefined =>
  value === null ? null : isUuid(value) ? value : undefined;
const message = (code: string) =>
  EMAIL_MESSAGES[code] ?? EMAIL_MESSAGES.SERVER_ERROR;
const UUID_LIST_KEYS = [
  "committees",
  "teams",
  "include",
  "exclude",
  "events",
] as const;
const TEXT_LIST_KEYS = [
  "categories",
  "institutions",
  "disciplines",
  "interests",
  "statuses",
  "squ",
  "leadership",
  "participation",
  "selection",
] as const;

/** Shape only (the database validates the values): known keys, bounded arrays of the right type. */
export async function cleanAudience(value: unknown): Promise<Audience | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, list] of Object.entries(input)) {
    if (!Array.isArray(list)) return null;
    if ((UUID_LIST_KEYS as readonly string[]).includes(key)) {
      if (list.length > 500 || !list.every(isUuid)) return null;
    } else if ((TEXT_LIST_KEYS as readonly string[]).includes(key)) {
      if (
        list.length > 50 ||
        !list.every((v) => typeof v === "string" && v.length <= 60)
      )
        return null;
    } else if (key === "years") {
      if (!list.every((v) => Number.isInteger(v) && v >= 1 && v <= 7))
        return null;
    } else return null;
    if (list.length) out[key] = [...new Set(list)];
  }
  return out as Audience;
}

async function cleanContent(value: unknown): Promise<CampaignContent | null> {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const text = (x: unknown, max: number) =>
    x === null || x === undefined || x === ""
      ? null
      : typeof x === "string" && x.length <= max
        ? x
        : undefined;
  const audience = await cleanAudience(v.audience ?? {});
  // The scope is sent only when the editor chose one; a missing key keeps the draft's.
  const committeeId =
    v.committeeId === undefined ? undefined : scopeOf(v.committeeId);
  const content = {
    language: v.language,
    subjectEn: text(v.subjectEn, 200),
    subjectAr: text(v.subjectAr, 200),
    bodyEn: text(v.bodyEn, 20000),
    bodyAr: text(v.bodyAr, 20000),
    customTextEn: text(v.customTextEn, 2000),
    customTextAr: text(v.customTextAr, 2000),
    templateId:
      v.templateId === null || v.templateId === undefined
        ? null
        : isUuid(v.templateId)
          ? v.templateId
          : undefined,
    audience,
    ...(v.committeeId === undefined ? {} : { committeeId }),
  };
  if (
    (content.language !== "en" &&
      content.language !== "ar" &&
      content.language !== "both") ||
    [
      content.subjectEn,
      content.subjectAr,
      content.bodyEn,
      content.bodyAr,
      content.customTextEn,
      content.customTextAr,
      content.templateId,
    ].some((x) => x === undefined) ||
    (v.committeeId !== undefined && committeeId === undefined) ||
    !audience
  )
    return null;
  return content as CampaignContent;
}

/**
 * A new draft starts in the Society's scope, or in the composer's first committee. A Society draft
 * also needs Society-wide recipients (ADR 0041); a society-wide composer without them starts in
 * the first committee.
 */
export async function createDraftAction() {
  const who = await composer();
  if (!who) redirect("/admin/communications/email");
  const scope = who.access.permissions["email.compose"];
  const committeeId =
    can(who, "email.compose") && can(who, "email.audience_society")
      ? null
      : Array.isArray(scope)
        ? scope[0]
        : who.allCommittees[0]?.id;
  if (committeeId === undefined) redirect("/admin/communications/email");
  const result = await saveCampaign(who.userId, null, null, {
    language: "en",
    subjectEn: null,
    subjectAr: null,
    bodyEn: null,
    bodyAr: null,
    audience: {},
    committeeId,
  });
  if (result.code !== "SUCCESS" || typeof result.id !== "string")
    redirect("/admin/communications/email?error=1");
  redirect(`/admin/communications/email/${result.id}`);
}

export async function saveDraftAction(
  id: string,
  revision: number,
  value: unknown
): Promise<EmailActionState & { revision?: number }> {
  const who = await composer();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const content = await cleanContent(value);
  if (!isUuid(id) || !Number.isSafeInteger(revision) || !content)
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await saveCampaign(who.userId, id, revision, content);
    if (result.code === "SUCCESS")
      revalidatePath("/admin/communications/email");
    return {
      code: result.code,
      message:
        result.code === "SUCCESS" ? "Draft saved." : message(result.code),
      ...(typeof result.revision === "number"
        ? { revision: result.revision }
        : {}),
    };
  } catch (error) {
    logServerError("email_draft_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

/** The audience as it would be sent in a scope: the Society (null) or one committee. */
export async function previewAudienceAction(
  value: unknown,
  search: string,
  offset: number,
  committeeId: string | null = null,
  show: "all" | "selected" | "unselected" = "all"
): Promise<
  EmailActionState & {
    count?: number;
    listed?: number;
    matching?: number;
    recipients?: Recipient[];
  }
> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const audience = await cleanAudience(value);
  const scope = scopeOf(committeeId);
  if (
    !audience ||
    scope === undefined ||
    typeof search !== "string" ||
    search.length > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !["all", "selected", "unselected"].includes(show)
  )
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await audiencePreview(
      who.userId,
      audience,
      search.trim() || null,
      offset,
      scope,
      show
    );
    return {
      code: result.code,
      message: message(result.code),
      count: result.count,
      listed: result.listed,
      matching: result.matching,
      recipients: result.recipients,
    };
  } catch (error) {
    logServerError("email_audience_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function searchMembersAction(query: string) {
  const who = await composer();
  if (!who || typeof query !== "string" || query.length > 100) return [];
  try {
    const result = await searchMembers(who.userId, query);
    return result.members ?? [];
  } catch {
    return [];
  }
}

export async function memberNamesAction(ids: string[]) {
  const who = await reader();
  if (!who || !Array.isArray(ids) || ids.length > 1000 || !ids.every(isUuid))
    return [];
  if (ids.length === 0) return [];
  try {
    return (await memberNames(who.userId, ids)).members ?? [];
  } catch {
    return [];
  }
}

/** Keeps the real values and fills what a queued campaign would resolve with samples. */
const withSamples = (values: FieldValues): FieldValues => ({
  ...SAMPLE_VALUES,
  ...Object.fromEntries(Object.entries(values).filter(([, v]) => v)),
});

/**
 * A draft as a recipient sees it, by the same code that sends: the plain message, or the chosen
 * published template (ADR 0041) with the draft's subjects and custom text. Fields a queued
 * campaign resolves (committee, team, event) show sample values here.
 */
async function renderDraft(
  actor: string,
  content: CampaignContent,
  recipient: { name: string; email: string },
  unsubscribeUrl: string | null,
  origin: string | null
): Promise<RenderedMessage | null> {
  if (!content.templateId)
    return renderMessage(content, { name: recipient.name, unsubscribeUrl });
  const published = await publishedTemplate(actor, content.templateId);
  const design =
    published.code === "SUCCESS" && published.version
      ? parseDesign(published.version.design)
      : null;
  if (!design) return null;
  const values = campaignValues({
    ...content,
    email: recipient.email,
    name: recipient.name,
  });
  return renderDesign(design, {
    language: content.language,
    subject: subjectFor(
      content.language,
      content.subjectEn,
      content.subjectAr,
      {
        en: withSamples(values.en),
        ar: withSamples(values.ar),
      }
    ),
    values: withSamples(values.en),
    valuesAr: withSamples(values.ar),
    assetOrigin: origin,
    unsubscribeUrl,
    shared: await loadShared(design),
  });
}

/** The message as a recipient sees it, rendered by the same code that sends it. */
export async function renderPreviewAction(
  value: unknown
): Promise<RenderedMessage | null> {
  const who = await reader();
  const content = await cleanContent(value);
  if (!who || !content) return null;
  try {
    return await renderDraft(
      who.userId,
      content,
      { name: "Member Name", email: "member@example.org" },
      "https://example.invalid/unsubscribe (preview)",
      ""
    );
  } catch (error) {
    logServerError("email_preview_failed", error);
    return null;
  }
}

/** Events the draft's scope may filter by (ADR 0041). */
export async function eventOptionsAction(
  committeeId: string | null,
  search: string
) {
  const who = await reader();
  const scope = scopeOf(committeeId);
  if (
    !who ||
    scope === undefined ||
    typeof search !== "string" ||
    search.length > 100
  )
    return [];
  try {
    const result = await eventOptions(who.userId, scope, search.trim());
    return result.code === "SUCCESS" ? (result.events ?? []) : [];
  } catch {
    return [];
  }
}

/** A test goes only to the sender's own sign-in address. */
export async function sendTestAction(
  id: string,
  value: unknown
): Promise<EmailActionState> {
  const who = await composer();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const content = await cleanContent(value);
  if (!isUuid(id) || !content)
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  const config = emailConfiguration();
  if (!config.sending)
    return { code: "SENDING_DISABLED", message: config.reason };
  if (!who.email)
    return {
      code: "VALIDATION_ERROR",
      message: "Your account has no email address.",
    };
  try {
    const rendered = await renderDraft(
      who.userId,
      content,
      { name: "Test recipient", email: who.email },
      null,
      assetOrigin()
    );
    if (!rendered)
      return {
        code: "VALIDATION_ERROR",
        message:
          "The chosen template is no longer published. Choose another one.",
      };
    // Only a composer of this campaign's scope may send its test: checked before anything is sent.
    const campaign = await getCampaign(who.userId, id);
    const abilities = (campaign as { abilities?: { edit?: boolean } })
      .abilities;
    if (campaign.code !== "SUCCESS" || !abilities?.edit)
      return campaign.code === "NOT_FOUND"
        ? { code: "NOT_FOUND", message: message("NOT_FOUND") }
        : { code: "FORBIDDEN", message: message("FORBIDDEN") };
    // A test counts against the daily budget like any message (ADR 0040).
    const capacity = await SendWindow.open(config, 1);
    if (!capacity || capacity.size === 0)
      return {
        code: "SENDING_DISABLED",
        message:
          capacity?.limited?.reason === "paused"
            ? `Sending is paused${capacity.limited.detail ? `: ${capacity.limited.detail}` : ""}. Try again later.`
            : "The daily sending limit is reached. Try again when capacity frees.",
      };
    const outcome = await capacity
      .send(
        {
          to: who.email,
          subject: `[Test] ${rendered.subject}`,
          html: rendered.html,
          text: rendered.text,
          headers: {},
          idempotencyKey: `test-${id}-${Date.now()}`,
        },
        "test",
        id
      )
      .finally(() => capacity.close());
    await recordTest(
      who.userId,
      id,
      outcome.kind === "accepted" ? "accepted" : "failed"
    );
    return outcome.kind === "accepted"
      ? {
          code: "SUCCESS",
          message: `Test accepted by the email provider for ${who.email}. Acceptance is not proof of delivery; check the inbox.`,
        }
      : {
          code: "SERVER_ERROR",
          message: `The test was not sent: ${outcome.reason}`,
        };
  } catch (error) {
    logServerError("email_test_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

/** Queues a saved draft after the sender confirmed the exact recipient count. */
export async function queueCampaignAction(
  id: string,
  revision: number,
  expected: number
): Promise<EmailActionState & { count?: number }> {
  const who = await sender();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (
    !isUuid(id) ||
    !Number.isSafeInteger(revision) ||
    !Number.isSafeInteger(expected)
  )
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  const config = emailConfiguration();
  if (!config.sending)
    return { code: "SENDING_DISABLED", message: config.reason };
  try {
    const result = await queueCampaign(who.userId, id, revision, expected);
    if (result.code === "SUCCESS") {
      revalidatePath("/admin/communications/email");
      revalidatePath(`/admin/communications/email/${id}`);
    }
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? `Queued for ${result.recipients} recipients. Sending runs in the background.`
          : result.code === "FIELDS_UNAVAILABLE" && Array.isArray(result.fields)
            ? `${message(result.code)} Missing: ${(result.fields as string[]).map((f) => `{{${f}}}`).join(", ")}.`
            : message(result.code),
      ...(typeof result.count === "number" ? { count: result.count } : {}),
    };
  } catch (error) {
    logServerError("email_queue_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function cancelCampaignAction(
  id: string
): Promise<EmailActionState> {
  const who = await sender();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (!isUuid(id))
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await cancelCampaign(who.userId, id);
    revalidatePath(`/admin/communications/email/${id}`);
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? "Sending stopped. Messages already accepted by the provider cannot be recalled."
          : message(result.code),
    };
  } catch (error) {
    logServerError("email_cancel_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

/**
 * Runs one bounded batch for this campaign and returns its progress. The campaign page calls it
 * repeatedly while sending; each call finishes its batch inside the request.
 */
export async function runBatchAction(
  id: string
): Promise<{ batch: BatchResult | null; detail: CampaignDetail | null }> {
  const who = await reader();
  if (!who || !isUuid(id)) return { batch: null, detail: null };
  let batch: BatchResult | null = null;
  try {
    // Only someone who can see this campaign moves it on; the worker rechecks its sender.
    const visible = await getCampaign(who.userId, id);
    if (visible.code !== "SUCCESS") return { batch: null, detail: null };
    batch = await dispatchEmailBatch({ campaignId: id });
  } catch (error) {
    logServerError("email_batch_failed", error);
  }
  try {
    const result = await getCampaign(who.userId, id);
    return {
      batch,
      detail:
        result.code === "SUCCESS"
          ? (result as unknown as CampaignDetail)
          : null,
    };
  } catch {
    return { batch, detail: null };
  }
}

export async function saveTemplateAction(
  value: unknown
): Promise<EmailActionState> {
  const who = await templateManager();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const v = (value ?? {}) as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  const content = await cleanContent({
    ...v,
    language: "both",
    audience: {},
    committeeId: undefined,
  });
  if (!name || name.length > 120 || !content)
    return {
      code: "VALIDATION_ERROR",
      message: "Give the template a name of up to 120 characters.",
    };
  try {
    const result = await saveTemplate(who.userId, null, null, {
      name,
      subjectEn: content.subjectEn,
      subjectAr: content.subjectAr,
      bodyEn: content.bodyEn,
      bodyAr: content.bodyAr,
    });
    revalidatePath("/admin/communications/email");
    return {
      code: result.code,
      message:
        result.code === "SUCCESS" ? "Template saved." : message(result.code),
    };
  } catch (error) {
    logServerError("email_template_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function archiveTemplateAction(
  id: string
): Promise<EmailActionState> {
  const who = await templateManager();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (!isUuid(id))
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await archiveTemplate(who.userId, id);
    revalidatePath("/admin/communications/email");
    return {
      code: result.code,
      message:
        result.code === "SUCCESS" ? "Template removed." : message(result.code),
    };
  } catch (error) {
    logServerError("email_template_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}
