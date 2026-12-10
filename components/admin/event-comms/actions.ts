"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getManagerContext } from "@/lib/auth/manager";
import { logServerError } from "@/lib/api/log";
import { isUuid } from "@/lib/admin-events/types";
import {
  dispatchEmailBatch,
  scheduleEmailDispatch,
} from "@/lib/email/dispatch";
import { emailConfiguration } from "@/lib/email/transport";
import {
  AUTOMATIC_KINDS,
  commPath,
  commScope,
  isGroup,
  isKind,
  RULE_KINDS,
  type CommScope,
  type EventCommKind,
} from "@/lib/event-comms/kinds";
import {
  renderCommPreview,
  type PendingChange,
} from "@/lib/event-comms/preview";
import {
  COMM_MESSAGES,
  commCancel,
  commDeliveries,
  commOverview,
  commPreview,
  commRetry,
  commSend,
  deleteReminder,
  saveCommSettings,
  saveReminder,
  type CommSpec,
  type CommTarget,
  type DeliveryRow,
  type PreviewRecipient,
} from "@/lib/event-comms/server";

// Communications of an event (ADR 0042) or of a registration form without one (ADR 0047). Each
// action takes the event id (the 0052 contract) or a scope, checks the signed-in manager, and the
// database checks the permission in the committee for every read and write.

export type CommActionState = {
  code: string;
  message: string;
  field?: string;
  fields?: string[];
} & Record<string, unknown>;

const message = (code: string) =>
  COMM_MESSAGES[code] ?? COMM_MESSAGES.SERVER_ERROR;

const failure = (code: string, extra: Record<string, unknown> = {}) =>
  ({ code, message: message(code), ...extra }) as CommActionState;

async function managerId() {
  const manager = await getManagerContext();
  return manager.kind === "manager" ? manager.userId : null;
}

const text = (value: unknown, max: number) =>
  value === null || value === undefined
    ? null
    : typeof value === "string" && value.trim().length <= max
      ? value.trim() || null
      : undefined;

/** The composer's specification, shape-checked (the database validates it again). */
function cleanSpec(value: unknown): CommSpec | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const subjectEn = text(v.subjectEn, 200);
  const subjectAr = text(v.subjectAr, 200);
  const customTextEn = text(v.customTextEn, 2000);
  const customTextAr = text(v.customTextAr, 2000);
  const registrations = Array.isArray(v.registrations) ? v.registrations : [];
  if (
    !isKind(v.kind) ||
    typeof v.templateId !== "string" ||
    !isUuid(v.templateId) ||
    !["en", "ar", "both"].includes(v.language as string) ||
    !isGroup(v.recipients) ||
    registrations.length > 2000 ||
    registrations.some((id) => typeof id !== "string" || !isUuid(id)) ||
    (v.recipients === "selected" && registrations.length === 0) ||
    [subjectEn, subjectAr, customTextEn, customTextAr].includes(undefined) ||
    (v.sendAfter != null &&
      (typeof v.sendAfter !== "string" ||
        Number.isNaN(Date.parse(v.sendAfter)))) ||
    (v.draftId != null &&
      (typeof v.draftId !== "string" || !isUuid(v.draftId))) ||
    (v.requestKey != null &&
      (typeof v.requestKey !== "string" || !isUuid(v.requestKey)))
  )
    return null;
  return {
    kind: v.kind,
    templateId: v.templateId.toLowerCase(),
    language: v.language as CommSpec["language"],
    recipients: v.recipients,
    registrations:
      v.recipients === "selected"
        ? (registrations as string[]).map((id) => id.toLowerCase())
        : [],
    subjectEn: subjectEn ?? null,
    subjectAr: subjectAr ?? null,
    customTextEn: customTextEn ?? null,
    customTextAr: customTextAr ?? null,
    resend: v.resend === true,
    sendAfter: (v.sendAfter as string | null | undefined) ?? null,
    draft: v.draft === true,
    draftId: (v.draftId as string | null | undefined) ?? null,
    requestKey:
      (v.requestKey as string | undefined)?.toLowerCase() ?? randomUUID(),
  };
}

const cleanTarget = (value: unknown): CommTarget | null => {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.campaignId === "string" && isUuid(v.campaignId))
    return { campaignId: v.campaignId.toLowerCase() };
  if (
    typeof v.automaticKind === "string" &&
    (AUTOMATIC_KINDS as readonly string[]).includes(v.automaticKind)
  )
    return { automaticKind: v.automaticKind };
  return null;
};

const refresh = (scope: CommScope | null) => {
  if (scope) revalidatePath(commPath(scope));
};

export type PreviewState =
  | (CommActionState & {
      total?: number;
      excluded?: number;
      recipients?: PreviewRecipient[];
      subject?: string;
      html?: string;
      text?: string;
      templateName?: string;
      templateVersion?: number;
    })
  | null;

/**
 * Recipients and the rendered email for one recipient, before sending. With `pending` (the date
 * change dialog), the new date and location the organizer is about to save.
 */
export async function previewCommAction(
  where: unknown,
  value: unknown,
  pending: PendingChange | null = null
): Promise<PreviewState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  const spec = cleanSpec(value);
  const pendingOk =
    pending === null ||
    (typeof pending === "object" &&
      typeof pending.eventDate === "string" &&
      !Number.isNaN(Date.parse(pending.eventDate)) &&
      (pending.location === null ||
        (typeof pending.location === "string" &&
          pending.location.length <= 500)));
  if (!scope || !spec || !pendingOk) return failure("VALIDATION_ERROR");
  try {
    const result = await commPreview(actor, scope, {
      ...spec,
      pendingChange: pending !== null,
    });
    if (result.code !== "SUCCESS")
      return failure(result.code, { field: result.field as string });
    const recipients = result.recipients ?? [];
    const excluded = spec.resend
      ? 0
      : recipients.filter((r) => r.alreadySent).length;
    const content = result.content;
    if (!content || content.code !== "SUCCESS")
      return failure(content?.code ?? "VALIDATION_ERROR", {
        field: content?.field,
        fields: content?.fields,
        total: result.total,
        excluded,
        recipients: recipients.slice(0, 300),
      });
    const rendered = await renderCommPreview(result, spec, pending);
    return {
      code: "SUCCESS",
      message: "",
      total: result.total,
      excluded,
      recipients: recipients.slice(0, 300),
      subject: rendered?.subject,
      html: rendered?.html,
      text: rendered?.text,
      templateName: content.name,
      templateVersion: content.version,
    };
  } catch (error) {
    logServerError("event_comm_preview_failed", error);
    return failure("SERVER_ERROR");
  }
}

/** Sends now (dispatched right after this response), schedules, or saves a draft. */
export async function sendCommAction(
  where: unknown,
  value: unknown
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  const spec = cleanSpec(value);
  if (!scope || !spec) return failure("VALIDATION_ERROR");
  try {
    const result = await commSend(actor, scope, spec);
    if (result.code !== "SUCCESS")
      return failure(result.code, {
        field: result.field as string | undefined,
        fields: result.fields as string[] | undefined,
        total: result.total,
      });
    if (result.status === "queued")
      scheduleEmailDispatch(result.campaignId as string);
    refresh(scope);
    return { ...result, code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_comm_send_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function cancelCommAction(
  where: unknown,
  campaignId: string
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  if (!scope || !isUuid(campaignId)) return failure("VALIDATION_ERROR");
  try {
    const result = await commCancel(actor, campaignId);
    if (result.code !== "SUCCESS") return failure(result.code);
    refresh(scope);
    return { ...result, code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_comm_cancel_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function retryCommAction(
  where: unknown,
  value: unknown
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  const target = cleanTarget(value);
  if (!scope || !target) return failure("VALIDATION_ERROR");
  try {
    const result = await commRetry(actor, scope, target);
    if (result.code !== "SUCCESS") return failure(result.code);
    scheduleEmailDispatch("campaignId" in target ? target.campaignId : null);
    refresh(scope);
    return { ...result, code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_comm_retry_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function deliveriesAction(
  where: unknown,
  value: unknown
): Promise<{ code: string; deliveries: DeliveryRow[] }> {
  const scope = commScope(where);
  const actor = await managerId();
  const target = cleanTarget(value);
  if (!actor || !scope || !target) return { code: "FORBIDDEN", deliveries: [] };
  try {
    const result = await commDeliveries(actor, scope, target);
    return {
      code: result.code,
      deliveries:
        result.code === "SUCCESS" ? (result.deliveries as DeliveryRow[]) : [],
    };
  } catch (error) {
    logServerError("event_comm_deliveries_failed", error);
    return { code: "SERVER_ERROR", deliveries: [] };
  }
}

/**
 * Sends one bounded batch of this event's waiting email now and reports what happened, so the
 * page shows real delivery states (the worker sends the rest later).
 */
export async function sendWaitingAction(
  where: unknown,
  campaignId: string | null
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  if (!scope || (campaignId !== null && !isUuid(campaignId)))
    return failure("VALIDATION_ERROR");
  const config = emailConfiguration();
  if (!config.sending)
    return {
      code: "SENDING_OFF",
      message: `Email sending is turned off here: ${config.reason} The emails stay queued.`,
    };
  try {
    // Only someone who can see this event's communications moves them on; the worker rechecks
    // each sender's permission.
    const overview = await commOverview(actor, scope);
    if (overview.code !== "SUCCESS") return failure(overview.code);
    const batch = await dispatchEmailBatch({ campaignId, config });
    refresh(scope);
    return {
      code: "SUCCESS",
      message: "",
      claimed: batch.claimed,
      accepted: batch.accepted,
      retrying: batch.retrying,
      failed: batch.failed,
      limited: batch.limited ?? null,
    };
  } catch (error) {
    logServerError("event_comm_dispatch_failed", error);
    return failure("SERVER_ERROR");
  }
}

function cleanDefaults(value: unknown, kinds: readonly EventCommKind[] | null) {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const out = {
    kind: v.kind,
    templateId: typeof v.templateId === "string" ? v.templateId : null,
    language: v.language,
    recipients: v.recipients,
    subjectEn: text(v.subjectEn, 200),
    subjectAr: text(v.subjectAr, 200),
    customTextEn: text(v.customTextEn, 2000),
    customTextAr: text(v.customTextAr, 2000),
    enabled: v.enabled === true,
  };
  if (
    !isKind(out.kind) ||
    (kinds && !kinds.includes(out.kind)) ||
    !out.templateId ||
    !isUuid(out.templateId) ||
    !["en", "ar", "both"].includes(out.language as string) ||
    !isGroup(out.recipients) ||
    out.recipients === "selected" ||
    [out.subjectEn, out.subjectAr, out.customTextEn, out.customTextAr].includes(
      undefined
    )
  )
    return null;
  return out;
}

export async function saveSettingsAction(
  where: unknown,
  value: unknown
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  const settings = cleanDefaults(value, null);
  if (!scope || !settings) return failure("VALIDATION_ERROR");
  try {
    const result = await saveCommSettings(actor, scope, settings);
    if (result.code !== "SUCCESS")
      return failure(result.code, {
        field: result.field as string | undefined,
        fields: result.fields as string[] | undefined,
      });
    refresh(scope);
    return { code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_comm_settings_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function saveReminderAction(
  where: unknown,
  ruleId: string | null,
  value: unknown
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  const rule = cleanDefaults(value, RULE_KINDS);
  const offset = (value as Record<string, unknown> | null)?.offsetMinutes;
  if (
    !scope ||
    (ruleId !== null && !isUuid(ruleId)) ||
    !rule ||
    typeof offset !== "number" ||
    !Number.isInteger(offset)
  )
    return failure("VALIDATION_ERROR");
  try {
    const result = await saveReminder(actor, scope, ruleId, {
      ...rule,
      enabled: (value as Record<string, unknown>).enabled !== false,
      offsetMinutes: offset,
    });
    if (result.code !== "SUCCESS")
      return failure(result.code, {
        field: result.field as string | undefined,
        fields: result.fields as string[] | undefined,
      });
    refresh(scope);
    return { ...result, code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_reminder_save_failed", error);
    return failure("SERVER_ERROR");
  }
}

export async function deleteReminderAction(
  where: unknown,
  ruleId: string
): Promise<CommActionState> {
  const scope = commScope(where);
  const actor = await managerId();
  if (!actor) return failure("FORBIDDEN");
  if (!scope || !isUuid(ruleId)) return failure("VALIDATION_ERROR");
  try {
    const result = await deleteReminder(actor, ruleId);
    if (result.code !== "SUCCESS") return failure(result.code);
    refresh(scope);
    return { code: "SUCCESS", message: "" };
  } catch (error) {
    logServerError("event_reminder_delete_failed", error);
    return failure("SERVER_ERROR");
  }
}
