import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { Answers, Localized, Structure } from "./structure";
import type {
  AdminForm,
  FormResponse,
  FormSummary,
  FormTemplate,
  PublicForm,
  ResponseCounts,
  ReviewDecision,
  WaitlistHead,
} from "./types";

// Typed wrappers for the private.form_* routines (migration 0057, ADR 0046). Every routine checks
// the actor's permission (or, for the public ones, the form's state); nothing here decides who may
// do what.

export type Result = { code: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Form routine unavailable");
  return rows[0].result;
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

export type FormFilter = {
  search?: string;
  status?: string;
  link?: "event" | "project" | "standalone" | "";
  committee?: string;
  offset?: number;
  limit?: number;
};

export const formsList = (actor: string, filter: FormFilter) =>
  call<Result & { total?: number; forms?: FormSummary[] }>(
    sql`SELECT private.forms_list(${actor}::uuid, ${json(filter)}) AS result`
  );

export const formGet = (actor: string, id: string) =>
  call<Result & { form?: AdminForm }>(
    sql`SELECT private.form_get(${actor}::uuid, ${id}::uuid) AS result`
  );

export const formCreate = (actor: string, spec: Record<string, unknown>) =>
  call<Result & { id?: string }>(
    sql`SELECT private.form_create(${actor}::uuid, ${json(spec)}) AS result`
  );

export const formSave = (
  actor: string,
  id: string,
  revision: number,
  spec: Record<string, unknown>
) =>
  call<Result & { form?: AdminForm; revision?: number }>(
    sql`SELECT private.form_save(${actor}::uuid, ${id}::uuid, ${revision}::integer, ${json(spec)}) AS result`
  );

export const formPublish = (actor: string, id: string, revision: number) =>
  call<Result & { form?: AdminForm; version?: number; problems?: string[] }>(
    sql`SELECT private.form_publish(${actor}::uuid, ${id}::uuid, ${revision}::integer) AS result`
  );

export const formSetStatus = (
  actor: string,
  id: string,
  action: "close" | "reopen" | "archive" | "restore"
) =>
  call<Result & { form?: AdminForm }>(
    sql`SELECT private.form_set_status(${actor}::uuid, ${id}::uuid, ${action}) AS result`
  );

export const formDuplicate = (actor: string, id: string) =>
  call<Result & { id?: string }>(
    sql`SELECT private.form_duplicate(${actor}::uuid, ${id}::uuid) AS result`
  );

export const formDelete = (actor: string, id: string) =>
  call(sql`SELECT private.form_delete(${actor}::uuid, ${id}::uuid) AS result`);

/** ADR 0052: a form to import into, and which of its questions have answers (forms.edit). */
export const formImportContext = (actor: string, id: string) =>
  call<Result & { form?: AdminForm; answered?: Record<string, number> }>(
    sql`SELECT private.form_import_context(${actor}::uuid, ${id}::uuid) AS result`
  );

/** ADR 0052: saves an import into a new form (`form` null) or a form's working copy. */
export const formImport = (
  actor: string,
  form: string | null,
  revision: number | null,
  spec: Record<string, unknown>
) =>
  call<Result & { id?: string; form?: AdminForm; questions?: string[] }>(
    sql`SELECT private.form_import(${actor}::uuid, ${form}::uuid, ${revision}::integer, ${json(spec)}) AS result`
  );

export const templatesList = (
  actor: string,
  filter: { status?: string; category?: string; search?: string }
) =>
  call<Result & { templates?: FormTemplate[] }>(
    sql`SELECT private.form_templates_list(${actor}::uuid, ${json(filter)}) AS result`
  );

export const templateGet = (actor: string, id: string) =>
  call<Result & { template?: FormTemplate }>(
    sql`SELECT private.form_template_get(${actor}::uuid, ${id}::uuid) AS result`
  );

export const templateSave = (
  actor: string,
  id: string | null,
  revision: number | null,
  spec: Record<string, unknown>
) =>
  call<Result & { template?: FormTemplate }>(
    sql`SELECT private.form_template_save(${actor}::uuid, ${id}::uuid, ${revision}::integer, ${json(spec)}) AS result`
  );

export const templateSetStatus = (
  actor: string,
  id: string,
  action: "publish" | "unpublish" | "archive" | "restore"
) =>
  call<Result & { template?: FormTemplate; problems?: string[] }>(
    sql`SELECT private.form_template_set_status(${actor}::uuid, ${id}::uuid, ${action}) AS result`
  );

export const templateDuplicate = (
  actor: string,
  id: string,
  committeeId: string | null
) =>
  call<Result & { template?: FormTemplate }>(
    sql`SELECT private.form_template_duplicate(${actor}::uuid, ${id}::uuid, ${json({ committeeId })}) AS result`
  );

export const templateFromForm = (
  actor: string,
  form: string,
  spec: Record<string, unknown>
) =>
  call<Result & { template?: FormTemplate }>(
    sql`SELECT private.form_template_from_form(${actor}::uuid, ${form}::uuid, ${json(spec)}) AS result`
  );

export type ResponseFilter = {
  status?: string;
  participation?: string;
  search?: string;
  sort?: "newest" | "oldest" | "name";
  offset?: number;
  limit?: number;
};

export const formResponses = (
  actor: string,
  form: string,
  filter: ResponseFilter
) =>
  call<
    Result & {
      total?: number;
      counts?: ResponseCounts;
      responses?: FormResponse[];
      versions?: Record<string, Structure>;
      /** ADR 0047: the first person on the waitlist, whatever the page shows. */
      nextWaitlisted?: WaitlistHead | null;
    }
  >(
    sql`SELECT private.form_responses(${actor}::uuid, ${form}::uuid, ${json(filter)}) AS result`
  );

export const formResponse = (actor: string, registration: string) =>
  call<
    Result & {
      formId?: string;
      response?: FormResponse;
      structure?: Structure;
      reviewer?: string | null;
    }
  >(
    sql`SELECT private.form_response(${actor}::uuid, ${registration}::uuid) AS result`
  );

export const formResponsesExport = (
  actor: string,
  form: string,
  spec: {
    status?: string;
    participation?: string;
    ids?: string[];
    format: "csv" | "xlsx";
  }
) =>
  call<
    Result & {
      title?: { en: string; ar: string };
      participation?: string;
      rows?: FormResponse[];
      versions?: Record<string, Structure>;
    }
  >(
    sql`SELECT private.form_responses_export(${actor}::uuid, ${form}::uuid, ${json(spec)}) AS result`
  );

/** Accepts or rejects responses, or (ADR 0047) marks confirmed ones completed or clears the mark. */
export const formReview = (
  actor: string,
  form: string,
  ids: string[],
  decision: ReviewDecision
) =>
  call<
    Result & {
      approved?: number;
      waitlisted?: number;
      rejected?: number;
      full?: number;
      skipped?: number;
      completed?: number;
      uncompleted?: number;
    }
  >(
    sql`SELECT private.form_review(${actor}::uuid, ${form}::uuid, ${json({ ids, decision })}) AS result`
  );

export const formPromote = (
  actor: string,
  form: string,
  registration: string
) =>
  call(
    sql`SELECT private.form_promote(${actor}::uuid, ${form}::uuid, ${registration}::uuid, true) AS result`
  );

export const formUploadFile = (actor: string, upload: string) =>
  call<
    Result & {
      bucket?: string;
      key?: string;
      mediaType?: string;
      fileName?: string;
      byteSize?: number;
      sha256?: string;
    }
  >(
    sql`SELECT private.form_upload_file(${actor}::uuid, ${upload}::uuid) AS result`
  );

// Public and member routines.

export const formPublic = (id: string) =>
  call<Result & { form?: PublicForm }>(
    sql`SELECT private.form_public(${id}::uuid) AS result`
  );

export type ProjectFormLink = {
  id: string;
  title: Localized;
  status: "published" | "closed";
  open: boolean;
  closesAt: string | null;
};

export const projectPublicForms = (project: string) =>
  call<Result & { forms?: ProjectFormLink[] }>(
    sql`SELECT private.project_public_forms(${project}::uuid) AS result`
  );

export const eventFormSummary = (event: string) =>
  call<Result & { formId?: string; custom?: boolean }>(
    sql`SELECT private.event_form_summary(${event}::uuid) AS result`
  );

export type Submission = {
  name?: string;
  email?: string;
  phone?: string;
  intent?: "register" | "join_waitlist";
  participation?: "individual" | "team";
  answers?: Answers;
  team?: { name: string; members: { name: string; email: string }[] } | null;
};

export const formRegister = (
  form: string,
  actor: string | null,
  ip: string | null,
  spec: Submission
) =>
  call<
    Result & {
      registrationId?: string;
      status?: string;
      problems?: { question: string | null; code: string }[];
      waitlist?: boolean;
      opensAt?: string;
    }
  >(
    sql`SELECT private.form_register(${form}::uuid, ${actor}::uuid, ${ip}::inet, ${json(spec)}) AS result`
  );

export const formUploadBegin = (
  form: string,
  actor: string | null,
  ip: string | null,
  spec: {
    questionId: string;
    mediaType: string;
    byteSize: number;
    sha256: string;
    fileName: string;
    bucket: string;
  }
) =>
  call<Result & { id?: string; key?: string }>(
    sql`SELECT private.form_upload_begin(${form}::uuid, ${actor}::uuid, ${ip}::inet, ${json(spec)}) AS result`
  );

export const formUploadReady = (upload: string) =>
  call(sql`SELECT private.form_upload_ready(${upload}::uuid) AS result`);

export const formMyRegistration = (actor: string, form: string) =>
  call<
    Result & {
      registration?: FormResponse;
      structure?: Structure;
      canEdit?: boolean;
      canWithdraw?: boolean;
    }
  >(
    sql`SELECT private.form_my_registration(${actor}::uuid, ${form}::uuid) AS result`
  );

export const formUpdateAnswers = (
  actor: string,
  form: string,
  spec: Pick<Submission, "participation" | "answers" | "team">
) =>
  call<Result & { problems?: { question: string | null; code: string }[] }>(
    sql`SELECT private.form_update_answers(${actor}::uuid, ${form}::uuid, ${json(spec)}) AS result`
  );

export const formWithdraw = (actor: string, form: string) =>
  call(
    sql`SELECT private.form_withdraw(${actor}::uuid, ${form}::uuid) AS result`
  );

export const formForEvent = (actor: string, event: string) =>
  call<Result & { id?: string; custom?: boolean }>(
    sql`SELECT private.form_for_event(${actor}::uuid, ${event}::uuid) AS result`
  );
