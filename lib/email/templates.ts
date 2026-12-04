import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * The Template Studio's routines (ADR 0041, migration 0051). Each runtime routine checks the live
 * actor: Society templates need email.manage, a committee's or team's need email.templates or
 * email.templates_publish in that committee. The send-time routines run without an actor, after
 * Core authorized the worker.
 */

type Result = { code: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Email template routine unavailable");
  return rows[0].result;
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

export type TemplatePurpose =
  | "general"
  | "event"
  | "membership"
  | "project"
  | "certificate"
  | "other"
  | "section";

export type TemplateRow = {
  id: string;
  name: string;
  description: string | null;
  purpose: TemplatePurpose;
  committeeId: string | null;
  committee: string | null;
  teamId: string | null;
  team: string | null;
  status: "draft" | "published" | "archived";
  changed: boolean;
  kind: "plain" | "designed";
  revision: number;
  updatedAt: string;
  publishedVersionId: string | null;
  publishedVersion: number | null;
  abilities: { edit: boolean; publish: boolean };
};

export type TemplateDetail = TemplateRow & {
  subjectEn: string | null;
  subjectAr: string | null;
  bodyEn: string | null;
  bodyAr: string | null;
  design: unknown;
  createdByEmail: string | null;
  updatedByEmail: string | null;
};

export type TemplateVersionRow = {
  id: string;
  version: number;
  name: string;
  publishedAt: string;
  publishedByEmail: string | null;
  fields: string[];
};

export type TemplateVersion = {
  id: string;
  templateId: string;
  version: number;
  name: string;
  purpose: TemplatePurpose;
  subjectEn: string | null;
  subjectAr: string | null;
  bodyEn: string | null;
  bodyAr: string | null;
  design: unknown;
  fields: string[];
  committeeId: string | null;
};

export type TemplateFilter = {
  search?: string;
  status?: "active" | "draft" | "published" | "archived" | "all";
  purpose?: TemplatePurpose | "messages";
  owner?: string;
};

export type TemplateContent = {
  name: string;
  description: string | null;
  purpose: TemplatePurpose;
  subjectEn: string | null;
  subjectAr: string | null;
  bodyEn: string | null;
  bodyAr: string | null;
  design: unknown;
};

/** The default certificate-delivery template and its first version (migration 0051). */
export const DEFAULT_CERTIFICATE_TEMPLATE =
  "0e000000-0000-4000-8000-000000000001";
export const DEFAULT_CERTIFICATE_VERSION =
  "0e000000-0000-4000-8000-000000000002";

export const listTemplates = (actor: string, filter: TemplateFilter = {}) =>
  call<Result & { templates?: TemplateRow[] }>(
    sql`SELECT private.email_templates_list(${actor}::uuid, ${json(filter)}) AS result`
  );

export const getTemplate = (actor: string, id: string) =>
  call<Result & { template?: TemplateDetail; versions?: TemplateVersionRow[] }>(
    sql`SELECT private.email_template_get(${actor}::uuid, ${id}::uuid) AS result`
  );

export const createTemplate = (
  actor: string,
  spec: Partial<TemplateContent> & {
    name: string;
    committeeId: string | null;
    teamId: string | null;
  }
) =>
  call<Result & { id?: string; revision?: number }>(
    sql`SELECT private.email_template_create(${actor}::uuid, ${json(spec)}) AS result`
  );

export const saveTemplate = (
  actor: string,
  id: string,
  revision: number,
  content: TemplateContent
) =>
  call<Result & { revision?: number }>(
    sql`SELECT private.email_template_save(${actor}::uuid, ${id}::uuid, ${revision}::integer, ${json(content)}) AS result`
  );

export const publishTemplate = (
  actor: string,
  id: string,
  revision: number,
  fields: string[]
) =>
  call<Result & { version?: number; versionId?: string }>(
    sql`SELECT private.email_template_publish(${actor}::uuid, ${id}::uuid, ${revision}::integer,
      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(fields)}::text::jsonb))) AS result`
  );

export const setTemplateArchived = (
  actor: string,
  id: string,
  archived: boolean
) =>
  call(
    sql`SELECT private.email_template_set_archived(${actor}::uuid, ${id}::uuid, ${archived}::boolean) AS result`
  );

export const duplicateTemplate = (
  actor: string,
  id: string,
  spec: { name: string; committeeId: string | null; teamId: string | null }
) =>
  call<Result & { id?: string }>(
    sql`SELECT private.email_template_duplicate(${actor}::uuid, ${id}::uuid, ${json(spec)}) AS result`
  );

export const restoreTemplateVersion = (
  actor: string,
  id: string,
  revision: number,
  version: string
) =>
  call<Result & { revision?: number }>(
    sql`SELECT private.email_template_restore_version(${actor}::uuid, ${id}::uuid, ${revision}::integer, ${version}::uuid) AS result`
  );

export const publishedTemplate = (actor: string, id: string) =>
  call<Result & { version?: TemplateVersion }>(
    sql`SELECT private.email_template_published(${actor}::uuid, ${id}::uuid) AS result`
  );

/** Send time: a version by id, without an actor. */
export const versionForSend = (id: string) =>
  call<Result & { version?: TemplateVersion }>(
    sql`SELECT private.email_template_version_for_send(${id}::uuid) AS result`
  );

/** Published header and footer designs by template id (layout only). */
export const sharedSections = (ids: string[]) =>
  call<Result & { sections?: Record<string, unknown[]> }>(
    sql`SELECT private.email_shared_sections(${json(ids)}) AS result`
  );

export const registerImage = (
  actor: string,
  committee: string | null,
  image: {
    key: string;
    type: string;
    width: number;
    height: number;
    bytes: number;
  }
) =>
  call<Result & { id?: string }>(
    sql`SELECT private.email_image_register(${actor}::uuid, ${committee}::uuid, ${image.key}::text, ${image.type}::text, ${image.width}::integer, ${image.height}::integer, ${image.bytes}::integer) AS result`
  );

export const listImages = (actor: string, committee: string | null) =>
  call<
    Result & {
      images?: {
        id: string;
        width: number;
        height: number;
        createdAt: string;
      }[];
    }
  >(
    sql`SELECT private.email_images_list(${actor}::uuid, ${committee}::uuid) AS result`
  );

export const imageForServing = (id: string) =>
  call<Result & { key?: string; type?: string }>(
    sql`SELECT private.email_image_get(${id}::uuid) AS result`
  );

export const eventOptions = (
  actor: string,
  committee: string | null,
  search: string
) =>
  call<
    Result & {
      events?: {
        id: string;
        title: string;
        date: string;
        committee: string | null;
      }[];
    }
  >(
    sql`SELECT private.email_event_options(${actor}::uuid, ${committee}::uuid, ${search}::text) AS result`
  );

export const TEMPLATE_MESSAGES: Record<string, string> = {
  FORBIDDEN: "You don't have the permission this needs for that owner.",
  NOT_FOUND: "This template is not available.",
  STALE_REVISION:
    "Someone else saved this template meanwhile. Reload to see their version.",
  ARCHIVED: "This template is archived. Restore it to change it.",
  CONTENT_INCOMPLETE:
    "Add a subject and content (a design, or a message) before publishing.",
  VALIDATION_ERROR: "Some details are not valid.",
  SERVER_ERROR: "Something went wrong. Nothing was changed; try again.",
};
