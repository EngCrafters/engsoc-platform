import "server-only";

import { sql } from "drizzle-orm";
import { after } from "next/server";
import { db } from "@/db";
import { logServerError } from "@/lib/api/log";
import { SendWindow } from "@/lib/email/limits";
import {
  emailConfiguration,
  type EmailConfiguration,
} from "@/lib/email/transport";
import { publicWebsiteOrigin } from "./qr";

// Notices of a new event date (ADR 0035, migration 0044). Moving an event's date queues one notice
// per confirmed or waitlisted registration in the same transaction; here they are sent through the
// Email Centre's transport. With sending off (no provider configured) nothing is claimed and the
// notices wait. A notice's id is its idempotency key, so a retried send cannot duplicate a message.

export type ChangeNotice = {
  id: string;
  eventId: string;
  email: string;
  name: string;
  title: string;
  location: string | null;
  previousDate: string;
  newDate: string;
  attempt: number;
};

export type NoticeSummary = {
  code: string;
  movedAt?: string | null;
  counts?: { waiting: number; sent: number; failed: number; skipped: number };
  reschedules?: number;
};

export type NoticeResult = {
  enabled: boolean;
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
};

const BATCH_SIZE = 25;
const LEASE_SECONDS = 120;
const TIME_BUDGET_MS = 20_000;

async function call<T>(query: ReturnType<typeof sql>): Promise<T> {
  const rows = await db.execute<{ result: T }>(query);
  if (!rows.length) throw new Error("Event notice routine unavailable");
  return rows[0].result;
}

export const claimNotices = (limit: number, leaseSeconds: number) =>
  call<{ code: string; notices?: ChangeNotice[] }>(
    sql`SELECT private.event_change_notice_claim(${limit}::integer, ${leaseSeconds}::integer) AS result`
  );

export const completeNotice = (
  id: string,
  outcome: "sent" | "retry" | "failed",
  error: string | null
) =>
  call<{ code: string }>(
    sql`SELECT private.event_change_notice_complete(${id}::uuid, ${outcome}::text, ${error}::text) AS result`
  );

/** The latest move's notices, for the event page (events.view for its committee). */
export const noticeSummary = (actor: string, event: string) =>
  call<NoticeSummary>(
    sql`SELECT private.event_change_notice_summary(${actor}::uuid, ${event}::uuid) AS result`
  );

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!
  );

/** A date as the participant reads it: Muscat time, in English or Arabic. */
export function noticeDate(iso: string, locale: "en" | "ar") {
  return new Date(iso).toLocaleString(locale === "ar" ? "ar-OM" : "en-GB", {
    timeZone: "Asia/Muscat",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The notice: a short bilingual message with both dates and a link to the event. */
export function changeNoticeEmail(notice: ChangeNotice, link: string) {
  const subject =
    `New date: ${notice.title} | موعد جديد: ${notice.title}`.slice(0, 300);
  const where = notice.location ? `\nLocation: ${notice.location}` : "";
  const whereAr = notice.location ? `\nالمكان: ${notice.location}` : "";
  const en = `Dear ${notice.name},\n\n${notice.title} has moved to a new date.\n\nNew date: ${noticeDate(notice.newDate, "en")} (Muscat time)\nPreviously: ${noticeDate(notice.previousDate, "en")}${where}\n\nYour registration is kept; you don't need to register again. Event details: ${link}`;
  const ar = `عزيزنا ${notice.name}،\n\nتغيّر موعد ${notice.title}.\n\nالموعد الجديد: ${noticeDate(notice.newDate, "ar")} (بتوقيت مسقط)\nالموعد السابق: ${noticeDate(notice.previousDate, "ar")}${whereAr}\n\nتسجيلك محفوظ ولا تحتاج إلى التسجيل مرة أخرى. تفاصيل الفعالية: ${link}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(subject)}</title></head><body style="margin:0;background:#f8fafc;font-family:system-ui,'Segoe UI',Tahoma,Arial,sans-serif;color:#111827"><div style="max-width:600px;margin:0 auto;padding:24px;background:#fff">${[
    ["en", "ltr", en],
    ["ar", "rtl", ar],
  ]
    .map(
      ([lang, dir, body]) =>
        `<div lang="${lang}" dir="${dir}" style="margin:0 0 24px;line-height:1.6">${esc(
          body
        )
          .replaceAll("\n", "<br>")
          .replace(esc(link), `<a href="${esc(link)}">${esc(link)}</a>`)}</div>`
    )
    .join(
      '<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0">'
    )}<p style="font-size:12px;color:#6b7280">Engineering Society · الجمعية الهندسية</p></div></body></html>`;
  return { subject, text: `${en}\n\n---\n\n${ar}`, html };
}

/** The event's public page, which shows the new date. */
export function eventPageUrl(eventId: string) {
  return new URL(
    `/events/${encodeURIComponent(eventId)}`,
    publicWebsiteOrigin()
  ).toString();
}

/**
 * Sends one bounded batch of due notices. The database skips notices whose registration ended,
 * whose event was archived or moved again, or whose address is suppressed. Finishes before
 * returning, and is safe to run concurrently (leases) and to repeat.
 */
export async function dispatchChangeNotices(
  options: { limit?: number; config?: EmailConfiguration } = {}
): Promise<NoticeResult> {
  const config = options.config ?? emailConfiguration();
  const result: NoticeResult = {
    enabled: config.sending,
    claimed: 0,
    sent: 0,
    retrying: 0,
    failed: 0,
  };
  if (!config.sending) return result;
  const started = Date.now();
  // Within the daily budget (ADR 0040): notices over it stay pending, unclaimed.
  const capacity = await SendWindow.open(
    config,
    Math.min(options.limit ?? BATCH_SIZE, BATCH_SIZE)
  );
  if (!capacity || capacity.size === 0) return result;
  try {
    await sendNotices(capacity, started, result);
  } finally {
    await capacity.close();
  }
  return result;
}

async function sendNotices(
  capacity: SendWindow,
  started: number,
  result: NoticeResult
) {
  const claimed = await claimNotices(capacity.size, LEASE_SECONDS);
  const notices = claimed.code === "SUCCESS" ? (claimed.notices ?? []) : [];
  result.claimed = notices.length;
  for (const notice of notices) {
    // Out of time, or the provider paused: the rest stay leased and are claimed again later.
    if (Date.now() - started > TIME_BUDGET_MS || capacity.halted) break;
    try {
      const message = changeNoticeEmail(notice, eventPageUrl(notice.eventId));
      const outcome = await capacity.send(
        {
          to: notice.email,
          subject: message.subject,
          html: message.html,
          text: message.text,
          headers: {},
          idempotencyKey: `event-change-${notice.id}`,
        },
        "notice",
        notice.id
      );
      if (outcome.kind === "accepted") {
        await completeNotice(notice.id, "sent", null);
        result.sent++;
      } else if (outcome.kind === "temporary") {
        await completeNotice(notice.id, "retry", outcome.reason);
        result.retrying++;
      } else {
        await completeNotice(notice.id, "failed", outcome.reason);
        result.failed++;
      }
    } catch (error) {
      logServerError("event_notice_failed", error);
      await completeNotice(
        notice.id,
        "retry",
        "The provider could not be reached."
      ).catch((completion) =>
        logServerError("event_notice_outcome_failed", completion)
      );
      result.retrying++;
    }
  }
}

/**
 * Sends the notices of a move after the current response. Scheduling never throws: the new date is
 * already saved, and unsent notices wait for the next pass (the event page or the email worker).
 */
export function scheduleChangeNotices() {
  try {
    after(async () => {
      try {
        await dispatchChangeNotices();
      } catch (error) {
        logServerError("event_notices_failed", error);
      }
    });
  } catch (error) {
    logServerError("event_notices_unscheduled", error);
  }
}
