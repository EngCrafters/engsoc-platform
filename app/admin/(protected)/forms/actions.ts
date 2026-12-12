"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getManagerContext } from "@/lib/auth/manager";
import { logServerError } from "@/lib/api/log";
import { scheduleAutomaticCertificates } from "@/lib/certificates/schedule";
import { scheduleEmailDispatch } from "@/lib/email/dispatch";
import { formText, isUuid } from "@/lib/administration/access";
import {
  formCreate,
  formDelete,
  formDuplicate,
  formPromote,
  formPublish,
  formReview,
  formSave,
  formSetStatus,
  templateDuplicate,
  templateFromForm,
  templateSave,
  templateSetStatus,
} from "@/lib/forms/server";
import { formMessage, publishProblem } from "@/lib/forms/messages";
import {
  repairConditions,
  structureValid,
  type Structure,
} from "@/lib/forms/structure";
import type {
  AdminForm,
  FormTemplate,
  ReviewDecision,
} from "@/lib/forms/types";

// Server actions for registration forms (ADR 0046). Each resolves the signed-in person; every
// routine checks the permission for the form's or template's owner.

export type ActionResult<T = unknown> =
  | ({ ok: true; message: string } & T)
  | {
      ok: false;
      code: string;
      message: string;
      problems?: string[];
      /** The setting the database refused, when it names one. */
      field?: string;
    };

async function actor() {
  const manager = await getManagerContext();
  return manager.kind === "manager" ? manager.userId : null;
}

const fail = (code: string, problems?: string[]): ActionResult<never> => ({
  ok: false,
  code,
  message: formMessage(code),
  ...(problems ? { problems } : {}),
});

/** A new standalone or project form, from scratch or a template; opens its builder. */
export async function createFormAction(formData: FormData) {
  const who = await actor();
  if (!who) redirect("/admin/forms?error=FORBIDDEN");
  const committee = formText(formData, "owner") ?? "";
  const template = formText(formData, "template") ?? "";
  const project = formText(formData, "project") ?? "";
  const title = (formText(formData, "title") ?? "").trim();
  const language = formText(formData, "language") === "ar" ? "ar" : "en";
  if (
    (committee && !isUuid(committee)) ||
    (template && !isUuid(template)) ||
    (project && !isUuid(project)) ||
    !title
  )
    redirect("/admin/forms?error=VALIDATION_ERROR");
  let id: string | undefined;
  let code = "SERVER_ERROR";
  try {
    const result = await formCreate(who, {
      committeeId: committee || null,
      templateId: template || null,
      projectId: project || null,
      [language === "ar" ? "titleAr" : "titleEn"]: title.slice(0, 200),
    });
    code = result.code;
    id = result.id;
  } catch (error) {
    logServerError("form_create_failed", error);
  }
  if (code !== "SUCCESS" || !id) redirect(`/admin/forms?error=${code}`);
  redirect(`/admin/forms/${id}/build`);
}

export async function saveFormAction(
  id: string,
  revision: number,
  spec: Record<string, unknown>
): Promise<ActionResult<{ form: AdminForm; repaired: string[] }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id) || !Number.isInteger(revision))
    return fail("VALIDATION_ERROR");
  let repaired: string[] = [];
  const next = { ...spec };
  if ("draft" in next) {
    if (!structureValid(next.draft)) {
      // A condition left pointing at a deleted or moved question is removed rather than refused.
      const fixed = repairConditions(next.draft as Structure);
      if (!structureValid(fixed.structure)) return fail("VALIDATION_ERROR");
      next.draft = fixed.structure;
      repaired = fixed.dropped;
    }
  }
  try {
    const result = await formSave(who, id, revision, next);
    // ADR 0047: attendance stays on while certificates are issued on attendance.
    if (
      result.code === "VALIDATION_ERROR" &&
      result.field === "attendanceEnabled"
    )
      return {
        ok: false,
        code: result.code,
        field: "attendanceEnabled",
        message:
          "Attendance stays on while this form's certificates are issued on attendance. Change the certificate rule first.",
      };
    if (result.code !== "SUCCESS" || !result.form) return fail(result.code);
    revalidatePath(`/admin/forms/${id}`, "layout");
    return { ok: true, message: "Saved.", form: result.form, repaired };
  } catch (error) {
    logServerError("form_save_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function publishFormAction(
  id: string,
  revision: number
): Promise<ActionResult<{ form: AdminForm; version: number }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id)) return fail("VALIDATION_ERROR");
  try {
    const result = await formPublish(who, id, revision);
    if (result.code === "NOT_READY")
      return {
        ok: false,
        code: "NOT_READY",
        message: [...new Set((result.problems ?? []).map(publishProblem))].join(
          " "
        ),
        problems: result.problems ?? [],
      };
    if (result.code !== "SUCCESS" || !result.form) return fail(result.code);
    revalidatePath(`/admin/forms/${id}`, "layout");
    return {
      ok: true,
      message: `Published version ${result.version}. New registrations answer it.`,
      form: result.form,
      version: result.version ?? 0,
    };
  } catch (error) {
    logServerError("form_publish_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function formStatusAction(
  id: string,
  action: "close" | "reopen" | "archive" | "restore"
): Promise<ActionResult<{ form: AdminForm }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (
    !isUuid(id) ||
    !["close", "reopen", "archive", "restore"].includes(action)
  )
    return fail("VALIDATION_ERROR");
  try {
    const result = await formSetStatus(who, id, action);
    if (result.code !== "SUCCESS" || !result.form) return fail(result.code);
    revalidatePath(`/admin/forms/${id}`, "layout");
    revalidatePath("/admin/forms");
    const words = {
      close: "Registration closed.",
      reopen: "Registration reopened.",
      archive: "Form archived.",
      restore: "Form restored.",
    };
    return { ok: true, message: words[action], form: result.form };
  } catch (error) {
    logServerError("form_status_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function duplicateFormAction(
  id: string
): Promise<ActionResult<{ id: string }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id)) return fail("VALIDATION_ERROR");
  try {
    const result = await formDuplicate(who, id);
    if (result.code !== "SUCCESS" || !result.id) return fail(result.code);
    revalidatePath("/admin/forms");
    return { ok: true, message: "Copy created as a draft.", id: result.id };
  } catch (error) {
    logServerError("form_duplicate_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function deleteFormAction(id: string): Promise<ActionResult> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id)) return fail("VALIDATION_ERROR");
  try {
    const result = await formDelete(who, id);
    if (result.code !== "SUCCESS") return fail(result.code);
    revalidatePath("/admin/forms");
    return { ok: true, message: "Form deleted." };
  } catch (error) {
    logServerError("form_delete_failed", error);
    return fail("SERVER_ERROR");
  }
}

/**
 * Accepts or rejects responses, or marks confirmed ones completed (or clears the mark). The review
 * emails that are turned on, and certificates issued on acceptance or completion, are queued by the
 * database in the same transaction (ADR 0047) and sent after this response.
 */
export async function reviewAction(
  form: string,
  ids: string[],
  decision: ReviewDecision
): Promise<ActionResult<{ summary: string }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (
    !isUuid(form) ||
    !ids.length ||
    ids.length > 500 ||
    !ids.every(isUuid) ||
    !["approve", "reject", "complete", "uncomplete"].includes(decision)
  )
    return fail("VALIDATION_ERROR");
  try {
    const r = await formReview(who, form, ids, decision);
    if (r.code !== "SUCCESS") return fail(r.code);
    if (r.approved || r.waitlisted || r.rejected) scheduleEmailDispatch();
    if (r.approved || r.completed) scheduleAutomaticCertificates(20);
    revalidatePath(`/admin/forms/${form}`, "layout");
    const parts = [
      r.completed ? `${r.completed} marked completed` : "",
      r.uncompleted ? `${r.uncompleted} no longer marked completed` : "",
      r.approved ? `${r.approved} accepted` : "",
      r.waitlisted ? `${r.waitlisted} placed on the waitlist` : "",
      r.rejected ? `${r.rejected} rejected` : "",
      r.full
        ? `${r.full} left pending because the form is full and has no waitlist`
        : "",
      r.skipped
        ? decision === "complete"
          ? `${r.skipped} skipped (not confirmed, or already completed)`
          : decision === "uncomplete"
            ? `${r.skipped} skipped (not marked completed)`
            : `${r.skipped} skipped (already decided or registered again)`
        : "",
    ].filter(Boolean);
    const summary = parts.length ? `${parts.join(", ")}.` : "Nothing changed.";
    return { ok: true, message: summary, summary };
  } catch (error) {
    logServerError("form_review_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function promoteAction(
  form: string,
  registration: string
): Promise<ActionResult> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(form) || !isUuid(registration)) return fail("VALIDATION_ERROR");
  try {
    const result = await formPromote(who, form, registration);
    if (result.code !== "SUCCESS") {
      const special: Record<string, string> = {
        QUEUE_ORDER_CONFLICT:
          "Only the first person on the waitlist can be promoted.",
        CAPACITY_BELOW_COUNT:
          "Every seat is taken. Raise the capacity or free a seat first.",
      };
      return {
        ok: false,
        code: result.code,
        message: special[result.code] ?? formMessage(result.code),
      };
    }
    scheduleEmailDispatch();
    scheduleAutomaticCertificates();
    revalidatePath(`/admin/forms/${form}`, "layout");
    return { ok: true, message: "Promoted from the waitlist." };
  } catch (error) {
    logServerError("form_promote_failed", error);
    return fail("SERVER_ERROR");
  }
}

// Templates

export async function saveAsTemplateAction(
  form: string,
  spec: {
    name: string;
    description: string;
    category: string;
    committeeId: string | null;
    publish: boolean;
  }
): Promise<ActionResult<{ template: FormTemplate }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(form) || (spec.committeeId && !isUuid(spec.committeeId)))
    return fail("VALIDATION_ERROR");
  try {
    const result = await templateFromForm(who, form, spec);
    if (result.code !== "SUCCESS" || !result.template) return fail(result.code);
    revalidatePath("/admin/forms/templates");
    return {
      ok: true,
      message: "Saved to the template library.",
      template: result.template,
    };
  } catch (error) {
    logServerError("form_template_from_form_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function createTemplateAction(formData: FormData) {
  const who = await actor();
  if (!who) redirect("/admin/forms/templates?error=FORBIDDEN");
  const committee = formText(formData, "owner") ?? "";
  const name = (formText(formData, "name") ?? "").trim();
  const category = formText(formData, "category") ?? "general";
  if ((committee && !isUuid(committee)) || !name)
    redirect("/admin/forms/templates?error=VALIDATION_ERROR");
  let id: string | undefined;
  let code = "SERVER_ERROR";
  try {
    const result = await templateSave(who, null, null, {
      committeeId: committee || null,
      name,
      category,
    });
    code = result.code;
    id = result.template?.id;
  } catch (error) {
    logServerError("form_template_create_failed", error);
  }
  if (code !== "SUCCESS" || !id)
    redirect(`/admin/forms/templates?error=${code}`);
  redirect(`/admin/forms/templates/${id}`);
}

export async function saveTemplateAction(
  id: string,
  revision: number,
  spec: Record<string, unknown>
): Promise<ActionResult<{ template: FormTemplate }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id)) return fail("VALIDATION_ERROR");
  const next = { ...spec };
  if ("structure" in next && !structureValid(next.structure)) {
    const fixed = repairConditions(next.structure as Structure);
    if (!structureValid(fixed.structure)) return fail("VALIDATION_ERROR");
    next.structure = fixed.structure;
  }
  try {
    const result = await templateSave(who, id, revision, next);
    if (result.code !== "SUCCESS" || !result.template) return fail(result.code);
    revalidatePath("/admin/forms/templates");
    return { ok: true, message: "Template saved.", template: result.template };
  } catch (error) {
    logServerError("form_template_save_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function templateStatusAction(
  id: string,
  action: "publish" | "unpublish" | "archive" | "restore"
): Promise<ActionResult<{ template: FormTemplate }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (
    !isUuid(id) ||
    !["publish", "unpublish", "archive", "restore"].includes(action)
  )
    return fail("VALIDATION_ERROR");
  try {
    const result = await templateSetStatus(who, id, action);
    if (result.code === "NOT_READY")
      return {
        ok: false,
        code: "NOT_READY",
        message: [...new Set((result.problems ?? []).map(publishProblem))].join(
          " "
        ),
      };
    if (result.code !== "SUCCESS" || !result.template) return fail(result.code);
    revalidatePath("/admin/forms/templates");
    const words = {
      publish: "Template published.",
      unpublish: "Template returned to draft.",
      archive: "Template archived.",
      restore: "Template restored.",
    };
    return { ok: true, message: words[action], template: result.template };
  } catch (error) {
    logServerError("form_template_status_failed", error);
    return fail("SERVER_ERROR");
  }
}

export async function duplicateTemplateAction(
  id: string,
  committeeId: string | null
): Promise<ActionResult<{ id: string }>> {
  const who = await actor();
  if (!who) return fail("FORBIDDEN");
  if (!isUuid(id) || (committeeId && !isUuid(committeeId)))
    return fail("VALIDATION_ERROR");
  try {
    const result = await templateDuplicate(who, id, committeeId);
    if (result.code !== "SUCCESS" || !result.template) return fail(result.code);
    revalidatePath("/admin/forms/templates");
    return {
      ok: true,
      message: "Copy created as a draft.",
      id: result.template.id,
    };
  } catch (error) {
    logServerError("form_template_duplicate_failed", error);
    return fail("SERVER_ERROR");
  }
}
