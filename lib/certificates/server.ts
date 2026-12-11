import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";

// Typed calls to the certificate routines (ADR 0033, migration 0042). Every routine checks the
// actor's permission over the record's committee (or society-wide for Society records); nothing here
// decides who may do what.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = { code: string; [key: string]: any };
async function call<T = Json>(query: ReturnType<typeof sql>): Promise<T> {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Certificate operation unavailable");
  return rows[0].result;
}

export type TemplateSummary = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  committeeId: string | null;
  committee: string | null;
  teamId: string | null;
  team: string | null;
  status: "draft" | "published" | "archived";
  revision: number;
  publishedVersion: number | null;
  draftChanged: boolean;
  updatedAt: string;
  createdAt: string;
  canDesign: boolean;
  canPublish: boolean;
};
export type CertificateRow = {
  id: string;
  number: string;
  status: "processing" | "issued" | "failed" | "revoked";
  recipientName: string;
  recipientEmail: string | null;
  memberId: string | null;
  external: boolean;
  role: string;
  title: string;
  activityName: string | null;
  committeeId: string | null;
  committee: string;
  eventId: string | null;
  projectId: string | null;
  batchId: string;
  kind: string;
  delivery: "profile" | "profile_email";
  emailStatus: "none" | "queued" | "sent" | "failed" | "skipped";
  emailError: string | null;
  /** ADR 0043: when the provider reported delivery (sent emails only). */
  emailDeliveredAt?: string | null;
  lastError: string | null;
  issuedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  revocationReason: string | null;
  replacedBy: string | null;
  replaces: string | null;
  templateName: string;
  templateVersion: number;
  templateId: string;
};
export type RenderRecord = {
  id: string;
  number: string;
  status: string;
  fields: Record<string, unknown>;
  design: unknown;
  issuedAt: string | null;
};

export const settingsGet = (actor: string) =>
  call(sql`SELECT private.cert_settings_get(${actor}::uuid) AS result`);
export const settingsSave = (
  actor: string,
  settings: Record<string, unknown>
) =>
  call(
    sql`SELECT private.cert_settings_save(${actor}::uuid, ${JSON.stringify(settings)}::text::jsonb) AS result`
  );
export const overview = (actor: string) =>
  call(sql`SELECT private.cert_overview(${actor}::uuid) AS result`);
export const history = (actor: string, offset: number, limit = 51) =>
  call(
    sql`SELECT private.cert_history(${actor}::uuid, ${offset}::integer, ${limit}::integer) AS result`
  );

export const templatesList = (actor: string, status: string, search: string) =>
  call(
    sql`SELECT private.cert_templates_list(${actor}::uuid, ${status}, ${search}) AS result`
  );
export const templateGet = (actor: string, id: string) =>
  call(
    sql`SELECT private.cert_template_get(${actor}::uuid, ${id}::uuid) AS result`
  );
export const templateVersionDesign = (
  actor: string,
  id: string,
  version: number
) =>
  call(
    sql`SELECT private.cert_template_version_design(${actor}::uuid, ${id}::uuid, ${version}::integer) AS result`
  );
export const templateCreate = (
  actor: string,
  name: string,
  category: string,
  committee: string | null,
  team: string | null,
  design: unknown
) =>
  call(
    sql`SELECT private.cert_template_create(${actor}::uuid, ${name}, ${category}, ${committee}::uuid, ${team}::uuid, ${JSON.stringify(design)}::text::jsonb) AS result`
  );
export const templateSave = (
  actor: string,
  id: string,
  revision: number,
  name: string,
  description: string | null,
  category: string,
  design: unknown
) =>
  call(
    sql`SELECT private.cert_template_save(${actor}::uuid, ${id}::uuid, ${revision}::integer, ${name}, ${description}, ${category}, ${JSON.stringify(design)}::text::jsonb) AS result`
  );
export const templatePublish = (actor: string, id: string, revision: number) =>
  call(
    sql`SELECT private.cert_template_publish(${actor}::uuid, ${id}::uuid, ${revision}::integer) AS result`
  );
export const templateArchive = (actor: string, id: string, archive: boolean) =>
  call(
    sql`SELECT private.cert_template_archive(${actor}::uuid, ${id}::uuid, ${archive}) AS result`
  );
export const templateDuplicate = (
  actor: string,
  id: string,
  name: string,
  committee: string | null
) =>
  call(
    sql`SELECT private.cert_template_duplicate(${actor}::uuid, ${id}::uuid, ${name}, ${committee}::uuid) AS result`
  );
export const templateLoadVersion = (
  actor: string,
  id: string,
  version: number,
  revision: number
) =>
  call(
    sql`SELECT private.cert_template_load_version(${actor}::uuid, ${id}::uuid, ${version}::integer, ${revision}::integer) AS result`
  );

export const issueOptions = (actor: string) =>
  call(sql`SELECT private.cert_issue_options(${actor}::uuid) AS result`);
export const eventRecipients = (actor: string, event: string) =>
  call(
    sql`SELECT private.cert_event_recipients(${actor}::uuid, ${event}::uuid) AS result`
  );
export const projectRecipients = (actor: string, project: string) =>
  call(
    sql`SELECT private.cert_project_recipients(${actor}::uuid, ${project}::uuid) AS result`
  );
export const memberSearch = (actor: string, query: string) =>
  call(
    sql`SELECT private.cert_member_search(${actor}::uuid, ${query}) AS result`
  );
/** The Email Centre's member filters, for choosing certificate recipients (0043, ADR 0034). */
export const memberFilterOptions = (actor: string) =>
  call(
    sql`SELECT private.cert_member_filter_options(${actor}::uuid) AS result`
  );
/** The members the filters select: a page of 25, or every match up to 1,000 with `all`. */
export const memberAudience = (
  actor: string,
  filters: Record<string, unknown>,
  search: string,
  offset: number,
  all: boolean
) =>
  call(
    sql`SELECT private.cert_member_audience(${actor}::uuid, ${JSON.stringify(filters)}::text::jsonb, ${search}, ${offset}::integer, ${all}) AS result`
  );
// ADR 0041: issues through cert_issue, attaching an email template (emailTemplateId) in the same
// transaction when one is chosen.
export const issue = (actor: string, spec: Record<string, unknown>) =>
  call(
    sql`SELECT private.cert_issue_with_email(${actor}::uuid, ${JSON.stringify(spec)}::text::jsonb) AS result`
  );
/** Requeues failed certificate emails without touching the certificates (ADR 0041). */
export const emailRetry = (actor: string, ids: string[]) =>
  call(
    sql`SELECT private.cert_email_retry(${actor}::uuid, ${JSON.stringify(ids)}::text::jsonb) AS result`
  );
export const batchProgress = (actor: string, batch: string) =>
  call(
    sql`SELECT private.cert_batch_progress(${actor}::uuid, ${batch}::uuid) AS result`
  );
export const eventSettingsSave = (
  actor: string,
  event: string,
  template: string,
  enabled: boolean,
  delivery: string,
  title: string | null
) =>
  call(
    sql`SELECT private.cert_event_settings_save(${actor}::uuid, ${event}::uuid, ${template}::uuid, ${enabled}, ${delivery}, ${title}) AS result`
  );

/** A registration form's certificates (ADR 0047): its rule, templates, confirmed responses, issued. */
export const formOverview = (actor: string, form: string) =>
  call(
    sql`SELECT private.cert_form_overview(${actor}::uuid, ${form}::uuid) AS result`
  );
/** A form's rule and its template, delivery and title (certificates.automation). */
export const formSettingsSave = (
  actor: string,
  form: string,
  spec: {
    rule: string;
    templateId: string | null;
    delivery: string;
    title: string | null;
  }
) =>
  call(
    sql`SELECT private.cert_form_settings_save(${actor}::uuid, ${form}::uuid, ${JSON.stringify(spec)}::text::jsonb) AS result`
  );

export const list = (
  actor: string,
  filter: {
    status: string;
    kind: string;
    search: string;
    batch: string | null;
    event: string | null;
    offset: number;
  }
) =>
  call(
    sql`SELECT private.cert_list(${actor}::uuid, ${filter.status}, ${filter.kind}, ${filter.search}, ${filter.batch}::uuid, ${filter.event}::uuid, ${filter.offset}::integer) AS result`
  );
/**
 * Deletes certificates for good (ADR 0048): chosen ones (`ids`), or what the list's filters
 * select with the number the organizer confirmed. The routine checks certificates.delete for each.
 */
export const remove = (
  actor: string,
  spec:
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
) =>
  call(
    sql`SELECT private.cert_delete(${actor}::uuid, ${JSON.stringify(spec)}::text::jsonb) AS result`
  );
export const get = (actor: string, id: string) =>
  call(sql`SELECT private.cert_get(${actor}::uuid, ${id}::uuid) AS result`);
export const revoke = (actor: string, id: string, reason: string) =>
  call(
    sql`SELECT private.cert_revoke(${actor}::uuid, ${id}::uuid, ${reason}) AS result`
  );
export const reissue = (
  actor: string,
  id: string,
  reason: string,
  latest: boolean
) =>
  call(
    sql`SELECT private.cert_reissue(${actor}::uuid, ${id}::uuid, ${reason}, ${latest}) AS result`
  );
export const retry = (actor: string, id: string) =>
  call(sql`SELECT private.cert_retry(${actor}::uuid, ${id}::uuid) AS result`);
export const resend = (actor: string, id: string) =>
  call(sql`SELECT private.cert_resend(${actor}::uuid, ${id}::uuid) AS result`);

// Processing and delivery: called by Core itself, never on a person's behalf.
export const processClaim = (
  limit: number,
  batch: string | null,
  ids: string[] | null
) =>
  call<{ code: string; certificates: RenderRecord[] }>(
    sql`SELECT private.cert_process_claim(${limit}::integer, ${batch}::uuid, ${ids ? `{${ids.join(",")}}` : null}::uuid[]) AS result`
  );
export const processComplete = (
  id: string,
  ok: boolean,
  error: string | null
) =>
  call(
    sql`SELECT private.cert_process_complete(${id}::uuid, ${ok}, ${error}) AS result`
  );
export const emailClaim = (limit: number) =>
  call<{
    code: string;
    deliveries: {
      id: string;
      number: string;
      email: string;
      round: number;
      attempt: number;
      name: string;
      title: string;
      activityName: string | null;
      committee: string;
      external: boolean;
      // ADR 0041: the batch's template and the certificate's fields.
      fields?: Record<string, unknown> | null;
      issuedAt?: string | null;
      batchKind?: string | null;
      templateVersionId?: string | null;
    }[];
    linkDays: number;
  }>(sql`SELECT private.cert_email_claim(${limit}::integer) AS result`);
export const emailComplete = (
  id: string,
  outcome: "sent" | "temporary" | "permanent",
  error: string | null
) =>
  call(
    sql`SELECT private.cert_email_complete(${id}::uuid, ${outcome}, ${error}) AS result`
  );
export const linkCreate = (id: string, tokenHash: string) =>
  call(
    sql`SELECT private.cert_link_create(${id}::uuid, ${tokenHash}) AS result`
  );
export const linkResolve = (tokenHash: string) =>
  call<{ code: string; render?: RenderRecord; expiresAt?: string }>(
    sql`SELECT private.cert_link_resolve(${tokenHash}) AS result`
  );

// The member's own and the public's.
export const memberList = (actor: string) =>
  call(sql`SELECT private.cert_member_list(${actor}::uuid) AS result`);
export const memberRender = (actor: string, id: string) =>
  call<{ code: string; render?: RenderRecord }>(
    sql`SELECT private.cert_member_render(${actor}::uuid, ${id}::uuid) AS result`
  );
export const verify = (number: string, ip: string | null) =>
  call(sql`SELECT private.cert_verify(${number}, ${ip}::inet) AS result`);
