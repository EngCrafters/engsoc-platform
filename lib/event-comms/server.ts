import "server-only";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import type {
  CommScope,
  DefaultGroup,
  EventCommKind,
  RecipientGroup,
} from "./kinds";

// Typed wrappers for the communication routines of events (migration 0052, ADR 0042) and of
// registration forms (migration 0058, ADR 0047; an event's routines are wrappers over its form's).
// Every routine checks the actor's permission in the committee; nothing here decides who may send.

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
  status: "confirmed" | "waitlisted" | "pending" | "rejected";
  attended: boolean;
  walkIn: boolean;
};

export type CommOverview = {
  code: "SUCCESS";
  /** The event, or for a form without one its activity (ADR 0047: id null, formId set). */
  event: {
    id: string | null;
    formId?: string;
    title: string;
    eventDate: string | null;
    endsAt?: string | null;
    location: string | null;
    status: string;
    archived: boolean;
    /** Whether it can send now (ADR 0047). */
    available?: boolean;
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
    id: string | null;
    formId?: string;
    title: string;
    /** ADR 0050: the name for each language part, null where there is none. */
    titleEn?: string | null;
    titleAr?: string | null;
    eventDate: string | null;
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

/** The routine for a scope: an event's (the 0052 contract) or a form's (0058). */
const ROUTINES = {
  overview: ["event_comm_overview", "form_comm_overview"],
  preview: ["event_comm_preview", "form_comm_preview"],
  send: ["event_comm_send", "form_comm_send"],
  deliveries: ["event_comm_deliveries", "form_comm_deliveries"],
  retry: ["event_comm_retry", "form_comm_retry"],
  settings: ["event_comm_settings_save", "form_comm_settings_save"],
  reminder: ["event_reminder_save", "form_reminder_save"],
} as const;
const routine = (name: keyof typeof ROUTINES, scope: CommScope) =>
  sql.raw(`private.${ROUTINES[name][scope.kind === "form" ? 1 : 0]}`);

export const commOverview = (actor: string, scope: CommScope) =>
  call(
    sql`SELECT ${routine("overview", scope)}(${actor}::uuid, ${scope.id}::uuid) AS result`
  );

export const commPreview = (actor: string, scope: CommScope, spec: CommSpec) =>
  call<CommPreview & Result>(
    sql`SELECT ${routine("preview", scope)}(${actor}::uuid, ${scope.id}::uuid, ${json(spec)}) AS result`
  );

export const commSend = (actor: string, scope: CommScope, spec: CommSpec) =>
  call(
    sql`SELECT ${routine("send", scope)}(${actor}::uuid, ${scope.id}::uuid, ${json(spec)}) AS result`
  );

export const commCancel = (actor: string, campaign: string) =>
  call(
    sql`SELECT private.event_comm_cancel(${actor}::uuid, ${campaign}::uuid) AS result`
  );

export const commDeliveries = (
  actor: string,
  scope: CommScope,
  target: CommTarget
) =>
  call(
    sql`SELECT ${routine("deliveries", scope)}(${actor}::uuid, ${scope.id}::uuid, ${json(target)}) AS result`
  );

export const commRetry = (
  actor: string,
  scope: CommScope,
  target: CommTarget
) =>
  call(
    sql`SELECT ${routine("retry", scope)}(${actor}::uuid, ${scope.id}::uuid, ${json(target)}) AS result`
  );

export const saveCommSettings = (
  actor: string,
  scope: CommScope,
  settings: Record<string, unknown>
) =>
  call(
    sql`SELECT ${routine("settings", scope)}(${actor}::uuid, ${scope.id}::uuid, ${json(settings)}) AS result`
  );

export const saveReminder = (
  actor: string,
  scope: CommScope,
  rule: string | null,
  spec: Record<string, unknown>
) =>
  call(
    sql`SELECT ${routine("reminder", scope)}(${actor}::uuid, ${scope.id}::uuid, ${rule}::uuid, ${json(spec)}) AS result`
  );

export const deleteReminder = (actor: string, rule: string) =>
  call(
    sql`SELECT private.event_reminder_delete(${actor}::uuid, ${rule}::uuid) AS result`
  );

/** Something the email worker should act on now: waiting, or scheduled or due by now. */
export function hasDueEmail(overview: CommOverview) {
  const now = Date.now();
  return (
    overview.history.some(
      (r) =>
        r.status === "queued" ||
        r.status === "sending" ||
        (r.status === "scheduled" &&
          r.sendAfter !== null &&
          Date.parse(r.sendAfter) <= now)
    ) ||
    overview.automatic.some((a) => a.counts.pending > 0) ||
    overview.reminders.some(
      (r) => r.enabled && !r.handled && Date.parse(r.dueAt) <= now
    )
  );
}

/** Plain words for the routines' codes, shown in the dashboard. */
export const COMM_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: "Check the highlighted details and try again.",
  NOT_FOUND: "This event, form or email was not found, or you cannot see it.",
  FORBIDDEN: "You do not have permission to do this here.",
  EVENT_UNAVAILABLE:
    "This event or form is archived or not published, so it cannot send emails.",
  NO_RECIPIENTS:
    "Nobody to send to: the group is empty, or everyone in it already received this email.",
  FIELDS_UNAVAILABLE:
    "The template uses fields this email cannot fill. Choose another template.",
  INVALID_TRANSITION: "This email can no longer be changed.",
  NOTHING_TO_RETRY: "There are no failed emails to send again.",
  LIMIT_REACHED: "An event or form can have at most ten reminder rules.",
  SERVER_ERROR: "Something went wrong. Nothing was sent; try again.",
};
