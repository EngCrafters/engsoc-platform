"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import {
  designProblems,
  fieldsUsed,
  parseDesign,
  unknownFields,
  type Section,
} from "@/lib/email/design";
import { loadShared } from "@/lib/email/render";
import { normalizeEmailMedia } from "@/lib/media/designs";
import { EMAIL_PERMISSIONS } from "@/lib/email/server";
import {
  createTemplate,
  duplicateTemplate,
  getTemplate,
  publishTemplate,
  restoreTemplateVersion,
  saveTemplate,
  setTemplateArchived,
  TEMPLATE_MESSAGES,
  type TemplateContent,
  type TemplatePurpose,
} from "@/lib/email/templates";

export type StudioState = {
  code: string;
  message: string;
  revision?: number;
  id?: string;
};

const PURPOSES: TemplatePurpose[] = [
  "general",
  "event",
  "membership",
  "project",
  "certificate",
  "other",
  "section",
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

const reader = () => requireAnyPermission(...EMAIL_PERMISSIONS);
const message = (code: string) =>
  TEMPLATE_MESSAGES[code] ?? TEMPLATE_MESSAGES.SERVER_ERROR;

const oneLine = (value: unknown, max: number) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > max) return undefined;
  return [...value].some(
    (ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127
  )
    ? undefined
    : value.trim() || null;
};
const multiLine = (value: unknown, max: number) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > max) return undefined;
  return value.replace(/\r\n?/g, "\n").trim() || null;
};

/** The owner chosen in a form: "society", "committee:<id>" or "team:<committee>:<team>". */
function ownerOf(
  value: unknown
): { committeeId: string | null; teamId: string | null } | null {
  if (value === "society") return { committeeId: null, teamId: null };
  if (typeof value !== "string") return null;
  const [kind, a, b] = value.split(":");
  if (kind === "committee" && isUuid(a))
    return { committeeId: a, teamId: null };
  if (kind === "team" && isUuid(a) && isUuid(b))
    return { committeeId: a, teamId: b };
  return null;
}

/** Validates what the studio sends; the design is cleaned by the same parser that renders. */
function cleanContent(value: unknown): TemplateContent | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const name = oneLine(v.name, 120);
  const description = oneLine(v.description, 300);
  const subjectEn = oneLine(v.subjectEn, 200);
  const subjectAr = oneLine(v.subjectAr, 200);
  const bodyEn = multiLine(v.bodyEn, 20000);
  const bodyAr = multiLine(v.bodyAr, 20000);
  const purpose = PURPOSES.includes(v.purpose as TemplatePurpose)
    ? (v.purpose as TemplatePurpose)
    : null;
  const design =
    v.design === null || v.design === undefined ? null : parseDesign(v.design);
  if (
    !name ||
    description === undefined ||
    subjectEn === undefined ||
    subjectAr === undefined ||
    bodyEn === undefined ||
    bodyAr === undefined ||
    !purpose ||
    (v.design !== null && v.design !== undefined && !design) ||
    (purpose === "section" && !design)
  )
    return null;
  return {
    name,
    description,
    purpose,
    subjectEn,
    subjectAr,
    bodyEn,
    bodyAr,
    design,
  };
}

export async function createTemplateAction(formData: FormData) {
  const who = await reader();
  if (!who) redirect("/admin/communications/email/templates?error=FORBIDDEN");
  const owner = ownerOf(formData.get("owner"));
  const name = oneLine(formData.get("name"), 120);
  const purpose = formData.get("purpose");
  const kind = formData.get("kind");
  if (!owner || !name || !PURPOSES.includes(purpose as TemplatePurpose))
    redirect("/admin/communications/email/templates?error=VALIDATION_ERROR");
  const { blankDesign } = await import("@/lib/email/design");
  let id: string | undefined;
  let code = "SERVER_ERROR";
  try {
    const result = await createTemplate(who.userId, {
      name,
      purpose: purpose as TemplatePurpose,
      design: kind === "plain" && purpose !== "section" ? null : blankDesign(),
      subjectEn:
        purpose === "section" ? null : "Message from the Engineering Society",
      subjectAr: purpose === "section" ? null : "رسالة من الجماعة الهندسية",
      bodyEn:
        kind === "plain" && purpose !== "section" ? "Hello {{name}}," : null,
      bodyAr: null,
      description: null,
      ...owner,
    });
    code = result.code;
    id = result.id;
  } catch (error) {
    logServerError("email_template_create_failed", error);
  }
  if (code !== "SUCCESS" || !id)
    redirect(`/admin/communications/email/templates?error=${code}`);
  redirect(`/admin/communications/email/templates/${id}`);
}

export async function saveStudioTemplateAction(
  id: string,
  revision: number,
  value: unknown
): Promise<StudioState> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const content = cleanContent(value);
  if (!isUuid(id) || !Number.isSafeInteger(revision) || !content)
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    // Library images carry the library's own URLs (ADR 0043).
    if (content.design) {
      const checked = await normalizeEmailMedia(
        who.userId,
        content.design as NonNullable<ReturnType<typeof parseDesign>>
      );
      if ("problem" in checked)
        return { code: "VALIDATION_ERROR", message: checked.problem };
      content.design = checked.design;
    }
    const result = await saveTemplate(who.userId, id, revision, content);
    if (result.code === "SUCCESS")
      revalidatePath(`/admin/communications/email/templates/${id}`);
    return {
      code: result.code,
      message:
        result.code === "SUCCESS" ? "Draft saved." : message(result.code),
      revision: result.revision,
    };
  } catch (error) {
    logServerError("email_template_save_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

/**
 * Publishes the saved working copy at `revision`: its design is parsed again, checked for
 * problems and unknown fields, and its fields are recorded with the version.
 */
export async function publishStudioTemplateAction(
  id: string,
  revision: number
): Promise<StudioState> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (!isUuid(id) || !Number.isSafeInteger(revision))
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const current = await getTemplate(who.userId, id);
    if (current.code !== "SUCCESS" || !current.template)
      return { code: current.code, message: message(current.code) };
    const t = current.template;
    if (t.revision !== revision)
      return { code: "STALE_REVISION", message: message("STALE_REVISION") };
    const design = t.design ? parseDesign(t.design) : null;
    if (t.design && !design)
      return {
        code: "VALIDATION_ERROR",
        message: "The saved design is not valid.",
      };
    const problems = design ? designProblems(design) : [];
    if (problems.length)
      return { code: "VALIDATION_ERROR", message: problems.join(" ") };
    const fields = fieldsUsed(design, [
      t.subjectEn,
      t.subjectAr,
      t.bodyEn,
      t.bodyAr,
    ]);
    const unknown = unknownFields(fields);
    if (unknown.length)
      return {
        code: "VALIDATION_ERROR",
        message: `Unknown fields: ${unknown.map((f) => `{{${f}}}`).join(", ")}.`,
      };
    const result = await publishTemplate(who.userId, id, revision, fields);
    if (result.code === "SUCCESS") {
      revalidatePath(`/admin/communications/email/templates/${id}`);
      revalidatePath("/admin/communications/email/templates");
    }
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? `Published as version ${result.version}.`
          : message(result.code),
    };
  } catch (error) {
    logServerError("email_template_publish_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function archiveStudioTemplateAction(
  id: string,
  archived: boolean
): Promise<StudioState> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (!isUuid(id) || typeof archived !== "boolean")
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await setTemplateArchived(who.userId, id, archived);
    if (result.code === "SUCCESS") {
      revalidatePath(`/admin/communications/email/templates/${id}`);
      revalidatePath("/admin/communications/email/templates");
    }
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? archived
            ? "Archived. It can no longer be chosen for new emails."
            : "Restored."
          : message(result.code),
    };
  } catch (error) {
    logServerError("email_template_archive_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function duplicateStudioTemplateAction(
  id: string,
  owner: string,
  name: string
): Promise<StudioState> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  const target = ownerOf(owner);
  const cleanName = oneLine(name, 120);
  if (!isUuid(id) || !target || cleanName === undefined)
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await duplicateTemplate(who.userId, id, {
      name: cleanName ?? "",
      ...target,
    });
    if (result.code === "SUCCESS")
      revalidatePath("/admin/communications/email/templates");
    return {
      code: result.code,
      message:
        result.code === "SUCCESS" ? "Copy created." : message(result.code),
      id: result.id,
    };
  } catch (error) {
    logServerError("email_template_duplicate_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

export async function restoreStudioVersionAction(
  id: string,
  revision: number,
  version: string
): Promise<StudioState> {
  const who = await reader();
  if (!who) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (!isUuid(id) || !isUuid(version) || !Number.isSafeInteger(revision))
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await restoreTemplateVersion(
      who.userId,
      id,
      revision,
      version
    );
    if (result.code === "SUCCESS")
      revalidatePath(`/admin/communications/email/templates/${id}`);
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? "The version is back in the draft. Publish it to use it again."
          : message(result.code),
      revision: result.revision,
    };
  } catch (error) {
    logServerError("email_template_restore_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}

/** Published header and footer sections for the preview. */
export async function sharedSectionsAction(
  ids: string[]
): Promise<Record<string, Section[]>> {
  const who = await reader();
  if (!who || !Array.isArray(ids) || ids.length > 12 || !ids.every(isUuid))
    return {};
  try {
    return await loadShared({
      version: 1,
      theme: {
        font: "system",
        fontSize: 16,
        textColor: "#000000",
        linkColor: "#000000",
        background: "#ffffff",
        contentBackground: "#ffffff",
      },
      sections: ids.map((id, i) => ({
        id: `s${i}`,
        role: "header",
        shared: id,
      })),
    });
  } catch (error) {
    logServerError("email_shared_sections_failed", error);
    return {};
  }
}
