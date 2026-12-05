import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { DefaultGroup, EventCommKind, RecipientGroup } from "./kinds";

// Typed wrappers for the event communication routines (migration 0052, ADR 0042). Every routine
// checks the actor's permission in the event's committee; nothing here decides who may send.

type Result = { code: string } & Record<string, unknown>;

async function call<T extends Result = Result>(query: ReturnType<typeof sql>) {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Event communication routine unavailable");
  return rows[0].result;
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

export type DeliveryCounts = {
  pending: number;
  sending: number;
  accepted: number;
  delivered: number;
  failed: number;
  skipped: number;
  total: number;
};

export type CommSetting = {
  kind: EventCommKind;
  enabled: boolean;
  templateId: string;
  language: "en" | "ar" | "both";
  recipients: DefaultGroup;
  subjectEn: string | null;
  subjectAr: string | null;
  customTextEn: string | null;
  customTextAr: string | null;
  saved: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
  senderAuthorized: boolean;
  problem: { code: string; field?: string; fields?: string[] } | null;
};

export type CommTemplate = {
  id: string;
  name: string;
  purpose: string;
  committee: string | null;
  team: string | null;
  version: number;
  versionId: string;
  fields: string[];
  subjectEn: string | null;
  subjectAr: string | null;
};

export type ReminderRule = {
  id: string;
  kind: EventCommKind;
  offsetMinutes: number;
  recipients: DefaultGroup;
  templateId: string;
  template: string | null;
  language: "en" | "ar" | "both";
  subjectEn: string | null;
  subjectAr: string | null;
  customTextEn: string | null;
  customTextAr: string | null;
  enabled: boolean;
  dueAt: string;
  /** Sent (or passed when saved) for the event's current date. */
  handled: boolean;
  updatedByEmail: string | null;
  senderAuthorized: boolean;
};

export type CommRecord = {
  id: string;
  kind: EventCommKind;
  origin: "manual" | "reminder_rule";
  status:
    | "draft"
    | "scheduled"
    | "queued"
    | "sending"
    | "completed"
    | "cancelled"
    | "halted";
  language: "en" | "ar" | "both";
  subjectEn: string | null;
  subjectAr: string | null;
  customTextEn: string | null;
  customTextAr: string | null;
  recipients: RecipientGroup;
  registrations: string[];
  resend: boolean;
  template: { id: string; name: string; version: number } | null;
  recipientCount: number | null;
  counts: DeliveryCounts | null;
  round: number | null;
  createdAt: string;
  createdByEmail: string | null;
  queuedAt: string | null;
  queuedByEmail: string | null;
  sendAfter: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  haltedAt: string | null;
  haltReason:
    | "SENDER_NOT_AUTHORIZED"
    | "MISSED"
    | "EVENT_UNAVAILABLE"
    | "TEMPLATE_UNAVAILABLE"
    | null;
  ruleId: string | null;
};

export type AutomaticSummary = {
  kind: EventCommKind;
  messages: number;
  lastAt: string;
  counts: DeliveryCounts;
};

export type Person = {
  id: string;
  name: string;
  email: string;
  status: "confirmed" | "waitlisted";
  attended: boolean;
  walkIn: boolean;
};

export type CommOverview = {
  code: "SUCCESS";
  event: {
    id: string;
    title: string;
    eventDate: string;
    location: string | null;
    status: string;
    archived: boolean;
    committeeId: string;
    committee: string | null;
    committeeAr: string | null;
  };
  abilities: {
    view: boolean;
    send: boolean;
    reminders: boolean;
    templates: boolean;
    history: boolean;
    retry: boolean;
  };
  previous: {
    previousEventDate: string | null;
    locationChanged: boolean;
    previousEventLocation: string | null;
  };
  groups: Record<DefaultGroup, number>;
  settings: CommSetting[];
  templates: CommTemplate[];
  reminders: ReminderRule[];
  history: CommRecord[];
  automatic: AutomaticSummary[];
  people: Person[];
};

/** What the composer sends: one email to a group or a selection, now, later or as a draft. */
export type CommSpec = {
  kind: EventCommKind;
  templateId: string;
  language: "en" | "ar" | "both";
  recipients: RecipientGroup;
  registrations?: string[];
  subjectEn?: string | null;
  subjectAr?: string | null;
  customTextEn?: string | null;
  customTextAr?: string | null;
  resend?: boolean;
  sendAfter?: string | null;
  draft?: boolean;
  draftId?: string | null;
  requestKey?: string;
  /** Preview only: a new date or location is about to be saved (ADR 0042). */
  pendingChange?: boolean;
};

export type PreviewRecipient = {
  registrationId: string;
  name: string;
  email: string;
  status: string;
  alreadySent: boolean;
};

export type CommPreview = {
  code: string;
  content?: {
    code: string;
    field?: string;
    fields?: string[];
    versionId?: string;
    templateId?: string;
    version?: number;
    name?: string;
    subjectEn?: string | null;
    subjectAr?: string | null;
  };
  previous?: CommOverview["previous"];
  event?: {
    id: string;
    title: string;
    eventDate: string;
    location: string | null;
    committee: string | null;
    committeeAr: string | null;
  };
  total?: number;
  recipients?: PreviewRecipient[];
  resend?: boolean;
};

export type DeliveryRow = {
  id: string;
  name: string;
  email: string;
  status: keyof Omit<DeliveryCounts, "total">;
  attempts: number;
  round: number;
  error: string | null;
  skipReason: string | null;
  updatedAt: string;
  acceptedAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
};

export type CommTarget = { campaignId: string } | { automaticKind: string };

export const commOverview = (actor: string, event: string) =>
  call(
    sql`SELECT private.event_comm_overview(${actor}::uuid, ${event}::uuid) AS result`
  );

export const commPreview = (actor: string, event: string, spec: CommSpec) =>
  call<CommPreview & Result>(
    sql`SELECT private.event_comm_preview(${actor}::uuid, ${event}::uuid, ${json(spec)}) AS result`
  );

export const commSend = (actor: string, event: string, spec: CommSpec) =>
  call(
    sql`SELECT private.event_comm_send(${actor}::uuid, ${event}::uuid, ${json(spec)}) AS result`
  );

export const commCancel = (actor: string, campaign: string) =>
  call(
    sql`SELECT private.event_comm_cancel(${actor}::uuid, ${campaign}::uuid) AS result`
  );

export const commDeliveries = (
  actor: string,
  event: string,
  target: CommTarget
) =>
  call(
    sql`SELECT private.event_comm_deliveries(${actor}::uuid, ${event}::uuid, ${json(target)}) AS result`
  );

export const commRetry = (actor: string, event: string, target: CommTarget) =>
  call(
    sql`SELECT private.event_comm_retry(${actor}::uuid, ${event}::uuid, ${json(target)}) AS result`
  );

export const saveCommSettings = (
  actor: string,
  event: string,
  settings: Record<string, unknown>
) =>
  call(
    sql`SELECT private.event_comm_settings_save(${actor}::uuid, ${event}::uuid, ${json(settings)}) AS result`
  );

export const saveReminder = (
  actor: string,
  event: string,
  rule: string | null,
  spec: Record<string, unknown>
) =>
  call(
    sql`SELECT private.event_reminder_save(${actor}::uuid, ${event}::uuid, ${rule}::uuid, ${json(spec)}) AS result`
  );

export const deleteReminder = (actor: string, rule: string) =>
  call(
    sql`SELECT private.event_reminder_delete(${actor}::uuid, ${rule}::uuid) AS result`
  );

/** Plain words for the routines' codes, shown in the dashboard. */
export const COMM_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: "Check the highlighted details and try again.",
  NOT_FOUND: "This event or email was not found, or you cannot see it.",
  FORBIDDEN: "You do not have permission to do this for this event.",
  EVENT_UNAVAILABLE:
    "This event is archived or not published, so it cannot send emails.",
  NO_RECIPIENTS:
    "Nobody to send to: the group is empty, or everyone in it already received this email.",
  FIELDS_UNAVAILABLE:
    "The template uses fields this email cannot fill. Choose another template.",
  INVALID_TRANSITION: "This email can no longer be changed.",
  NOTHING_TO_RETRY: "There are no failed emails to send again.",
  LIMIT_REACHED: "An event can have at most ten reminder rules.",
  SERVER_ERROR: "Something went wrong. Nothing was sent; try again.",
};
