"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { composeImport, COMPOSE_PROBLEMS } from "@/lib/forms/import/compose";
import {
  ImportFailure,
  loadFromJson,
  loadFromLink,
} from "@/lib/forms/import/fetch";
import {
  googleConfig,
  googleToken,
  revokeToken,
  TOKEN_COOKIE,
  TOKEN_PATH,
  unseal,
  type TokenPayload,
} from "@/lib/forms/import/oauth";
import {
  IMPORT_ERRORS,
  type ImportErrorCode,
  type SourceForm,
  type SourceKind,
} from "@/lib/forms/import/source";
import { formMessage } from "@/lib/forms/messages";
import { formImport, formImportContext } from "@/lib/forms/server";
import {
  isQuestion,
  MAX_ITEMS,
  repairConditions,
  structureValid,
  type Item,
} from "@/lib/forms/structure";

// Server actions of the Google Forms import (ADR 0052). Reading a form needs forms.create or
// forms.edit somewhere; saving is checked by private.form_import for the form's owner.

export type LoadResult =
  | { ok: true; source: SourceForm; method: "api" | "public" | "json" }
  | { ok: false; code: string; message: string };

async function importer() {
  const manager = await getManagerContext();
  return manager.kind === "manager" &&
    (canAny(manager, "forms.create") || canAny(manager, "forms.edit"))
    ? manager
    : null;
}

const readFailure = (code: ImportErrorCode): LoadResult => ({
  ok: false,
  code,
  message: IMPORT_ERRORS[code],
});
const forbidden = {
  ok: false as const,
  code: "FORBIDDEN",
  message: formMessage("FORBIDDEN"),
};

async function forgetGoogle() {
  (await cookies()).delete({ name: TOKEN_COOKIE, path: TOKEN_PATH });
}

/** Reads a Google Form from a link (the API with a connected account, or the public page). */
export async function loadLinkAction(link: unknown): Promise<LoadResult> {
  const who = await importer();
  if (!who) return forbidden;
  if (typeof link !== "string" || link.length > 2000)
    return readFailure("invalid_link");
  try {
    const token = await googleToken(who.userId);
    const { source, method } = await loadFromLink(link, token);
    return { ok: true, source, method };
  } catch (error) {
    if (error instanceof ImportFailure) {
      if (error.code === "google_reconnect") await forgetGoogle();
      return readFailure(error.code);
    }
    logServerError("form_import_read_failed", error);
    return readFailure("unavailable");
  }
}

/** Reads a JSON export (the Forms API's Form resource). */
export async function loadJsonAction(text: unknown): Promise<LoadResult> {
  const who = await importer();
  if (!who) return forbidden;
  if (typeof text !== "string") return readFailure("invalid_json");
  try {
    return { ok: true, source: loadFromJson(text), method: "json" };
  } catch (error) {
    if (error instanceof ImportFailure) return readFailure(error.code);
    logServerError("form_import_json_failed", error);
    return readFailure("invalid_json");
  }
}

/** Disconnects Google: the token is revoked at Google and its cookie deleted. */
export async function disconnectGoogleAction(): Promise<{ ok: boolean }> {
  const who = await importer();
  if (!who) return { ok: false };
  const config = googleConfig();
  const value = (await cookies()).get(TOKEN_COOKIE)?.value;
  const payload =
    config && value
      ? unseal<TokenPayload>(value, "token", config.secret)
      : null;
  if (payload && payload.u === who.userId && typeof payload.t === "string")
    await revokeToken(payload.t);
  await forgetGoogle();
  return { ok: true };
}

type Details = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
};

export type ConfirmSpec = {
  target:
    | ({ kind: "new"; owner: string; project: string } & Details)
    | {
        kind: "existing";
        formId: string;
        revision: number;
        mode: "append" | "replace";
        removeAnswered: boolean;
        details: Details | null;
      };
  items: Item[];
  source: { kind: SourceKind; formId: string | null; title: string };
  summary: { leftOut: number; partial: number; unsupported: number };
};

type ConfirmFailure = {
  ok: false;
  code: string;
  message: string;
  problems?: string[];
  questions?: string[];
};
export type ConfirmResult =
  { ok: true; formId: string; message: string } | ConfirmFailure;

const fail = (code: string, message = formMessage(code)): ConfirmFailure => ({
  ok: false,
  code,
  message,
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) =>
  typeof v === "string" && Array.from(v).length <= max;
const count = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0
    ? Math.min(v, 10000)
    : 0;

function detailsOk(d: unknown): d is Details {
  return (
    isObj(d) &&
    str(d.titleEn, 200) &&
    str(d.titleAr, 200) &&
    str(d.descriptionEn, 5000) &&
    str(d.descriptionAr, 5000)
  );
}

/**
 * Saves an import: the server composes the form again from the form as it is now (never the
 * browser's copy of it), checks the whole result, and the database saves it in one transaction.
 */
export async function confirmImportAction(
  spec: ConfirmSpec
): Promise<ConfirmResult> {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return fail("FORBIDDEN");
  if (
    !isObj(spec) ||
    !isObj(spec.target) ||
    !Array.isArray(spec.items) ||
    spec.items.length > MAX_ITEMS ||
    !isObj(spec.source) ||
    !["google_api", "google_public", "json"].includes(
      String(spec.source.kind)
    ) ||
    !(spec.source.formId === null || str(spec.source.formId, 200)) ||
    !str(spec.source.title, 300) ||
    !isObj(spec.summary)
  )
    return fail("VALIDATION_ERROR");
  const imported = repairConditions({ items: spec.items as Item[] }).structure;
  if (!structureValid(imported))
    return {
      ...fail("VALIDATION_ERROR", COMPOSE_PROBLEMS.invalid),
      problems: ["invalid"],
    };
  const source = {
    kind: spec.source.kind,
    formId: spec.source.formId,
    title: spec.source.title,
  };
  const summary = {
    leftOut: count(spec.summary.leftOut),
    partial: count(spec.summary.partial),
    unsupported: count(spec.summary.unsupported),
  };
  const target = spec.target;
  try {
    let result;
    if (target.kind === "new") {
      if (
        !detailsOk(target) ||
        !(target.owner === "" || isUuid(target.owner)) ||
        !(target.project === "" || isUuid(target.project))
      )
        return fail("VALIDATION_ERROR");
      if (!target.titleEn.trim() && !target.titleAr.trim())
        return fail(
          "VALIDATION_ERROR",
          "The form needs a title in English or Arabic."
        );
      const composed = composeImport({
        existing: { items: [] },
        answered: {},
        imported: imported.items,
        mode: "new",
        removeAnswered: false,
      });
      if (composed.problems.length)
        return {
          ...fail("VALIDATION_ERROR", COMPOSE_PROBLEMS[composed.problems[0]]),
          problems: composed.problems,
        };
      result = await formImport(manager.userId, null, null, {
        mode: "new",
        create: {
          committeeId: target.owner || null,
          projectId: target.project || null,
          titleEn: target.titleEn.trim(),
          titleAr: target.titleAr.trim(),
        },
        draft: composed.structure,
        details: {
          descriptionEn: target.descriptionEn.trim(),
          descriptionAr: target.descriptionAr.trim(),
        },
        source,
        summary: {
          ...summary,
          imported: composed.structure.items.filter((i) => isQuestion(i.type))
            .length,
          duplicates: composed.duplicates.length,
        },
      });
    } else {
      if (
        target.kind !== "existing" ||
        !isUuid(target.formId) ||
        !Number.isInteger(target.revision) ||
        (target.mode !== "append" && target.mode !== "replace") ||
        typeof target.removeAnswered !== "boolean" ||
        !(target.details === null || detailsOk(target.details))
      )
        return fail("VALIDATION_ERROR");
      const context = await formImportContext(manager.userId, target.formId);
      if (context.code !== "SUCCESS" || !context.form)
        return fail(context.code);
      if (context.form.revision !== target.revision)
        return fail("STALE_REVISION");
      const composed = composeImport({
        existing: context.form.draft,
        answered: context.answered ?? {},
        imported: imported.items,
        mode: target.mode,
        removeAnswered: target.removeAnswered,
      });
      if (composed.problems.length)
        return {
          ...fail("VALIDATION_ERROR", COMPOSE_PROBLEMS[composed.problems[0]]),
          problems: composed.problems,
        };
      const importedIds = new Set(imported.items.map((i) => i.id));
      result = await formImport(
        manager.userId,
        target.formId,
        target.revision,
        {
          mode: target.mode,
          draft: composed.structure,
          removeAnswered: target.removeAnswered,
          ...(target.details ? { details: target.details } : {}),
          source,
          summary: {
            ...summary,
            imported: composed.structure.items.filter(
              (i) =>
                isQuestion(i.type) &&
                (importedIds.has(i.id) ||
                  Object.values(composed.renamed).includes(i.id))
            ).length,
            duplicates: composed.duplicates.length,
          },
        }
      );
    }
    if (result.code === "ANSWERED_QUESTIONS")
      return {
        ...fail(
          "ANSWERED_QUESTIONS",
          "Some of the questions being replaced already have answers. Keep them, or choose to remove them as well."
        ),
        questions: Array.isArray(result.questions) ? result.questions : [],
      };
    if (result.code !== "SUCCESS" || !result.id) return fail(result.code);
    revalidatePath("/admin/forms");
    revalidatePath(`/admin/forms/${result.id}`, "layout");
    return {
      ok: true,
      formId: result.id,
      message: "Imported. Nothing is published until you publish it.",
    };
  } catch (error) {
    logServerError("form_import_failed", error);
    return fail("SERVER_ERROR");
  }
}
