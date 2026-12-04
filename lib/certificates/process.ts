import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { after } from "next/server";
import { logServerError } from "@/lib/api/log";
import { certificateEmailFromTemplate } from "@/lib/email/certificate-email";
import { SendWindow } from "@/lib/email/limits";
import { publicWebsiteOrigin } from "@/lib/event-management/qr";
import {
  emailConfiguration,
  type EmailConfiguration,
} from "@/lib/email/transport";
import { fieldValues, parseDesign, verificationUrl } from "./design";
import { renderCertificatePdf } from "./render";
import { readBackground } from "./storage";
import {
  emailClaim,
  emailComplete,
  linkCreate,
  processClaim,
  processComplete,
  type RenderRecord,
} from "./server";

// The issuance engine's second half (ADR 0033). The database creates certificates as 'processing';
// here each one is rendered once from its frozen record (which proves the PDF can be produced: the
// template, its background and every field), then marked issued or, after three failures, failed.
// Email delivery is separate: an issued certificate whose delivery includes email is queued, and a
// failed email never touches the certificate. Both steps finish within their request.

/** The validated website origin printed in QR codes and sent in links (shared with attendance). */
export const websiteOrigin = publicWebsiteOrigin;

/** The PDF of one certificate record, exactly as issued. */
export async function certificatePdf(record: RenderRecord) {
  const design = parseDesign(record.design);
  if (!design) throw new Error("The template design could not be read.");
  let background = null;
  if (design.background.imageKey) {
    background = await readBackground(design.background.imageKey);
    if (!background) throw new Error("The template background is unavailable.");
  }
  const values = fieldValues(record.fields, record.number);
  return renderCertificatePdf({
    design,
    values,
    background,
    qrUrl: verificationUrl(websiteOrigin(), record.number),
    title: `${values.certificateTitle || "Certificate"} · ${values.recipientName}`,
    subject: `Certificate ${record.number}`,
    date: record.issuedAt ? new Date(record.issuedAt) : undefined,
  });
}

export type ProcessResult = {
  claimed: number;
  issued: number;
  failed: number;
  retrying: number;
};

/** Renders and issues up to `limit` processing certificates (optionally of one batch, or these ids). */
export async function processCertificates(
  options: {
    batch?: string | null;
    ids?: string[] | null;
    limit?: number;
    budgetMs?: number;
  } = {}
): Promise<ProcessResult> {
  const started = Date.now();
  const result: ProcessResult = {
    claimed: 0,
    issued: 0,
    failed: 0,
    retrying: 0,
  };
  const claimed = await processClaim(
    Math.min(options.limit ?? 10, 50),
    options.batch ?? null,
    options.ids?.length ? options.ids : null
  );
  if (claimed.code !== "SUCCESS") return result;
  result.claimed = claimed.certificates.length;
  for (const record of claimed.certificates) {
    // Out of time: the rest stay leased and are taken again after their lease ends.
    if (Date.now() - started > (options.budgetMs ?? 20_000)) break;
    let ok = false;
    let error: string | null = null;
    try {
      await certificatePdf(record);
      ok = true;
    } catch (e) {
      error = e instanceof Error ? e.message.slice(0, 280) : "Render failed";
      logServerError("certificate_render_failed", e);
    }
    const done = await processComplete(record.id, ok, error);
    if (done.status === "issued") result.issued++;
    else if (done.status === "failed") result.failed++;
    else result.retrying++;
  }
  return result;
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!
  );

/** The certificate email: a short bilingual note with the link (download for external recipients). */
export function certificateEmail(
  d: {
    name: string;
    title: string;
    activityName: string | null;
    committee: string;
    number: string;
    external: boolean;
  },
  link: string,
  linkDays: number
) {
  const what = d.activityName ? `${d.title} — ${d.activityName}` : d.title;
  const subject =
    `Your certificate: ${what} | شهادتك من الجماعة الهندسية`.slice(0, 300);
  const en = d.external
    ? `Dear ${d.name},\n\nThe ${d.committee} of the Engineering Society, Sultan Qaboos University, has issued you a certificate: ${what}.\n\nDownload it (this link works for ${linkDays} days): ${link}\n\nCertificate number: ${d.number}. Anyone can check it at ${verificationUrl(websiteOrigin(), d.number)}.`
    : `Dear ${d.name},\n\nThe ${d.committee} has issued you a certificate: ${what}.\n\nIt is in your profile, under Certificates: ${link}\n\nCertificate number: ${d.number}.`;
  const ar = d.external
    ? `عزيزنا ${d.name}،\n\nأصدرت لك ${d.committee} في الجماعة الهندسية بجامعة السلطان قابوس شهادة: ${what}.\n\nيمكنك تنزيلها من هذا الرابط (صالح لمدة ${linkDays} يومًا): ${link}\n\nرقم الشهادة: ${d.number}.`
    : `عزيزنا ${d.name}،\n\nأصدرت لك ${d.committee} شهادة: ${what}.\n\nتجدها في ملفك الشخصي ضمن الشهادات: ${link}\n\nرقم الشهادة: ${d.number}.`;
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
    )}<p style="font-size:12px;color:#6b7280">Engineering Society · الجماعة الهندسية</p></div></body></html>`;
  return { subject, text: `${en}\n\n---\n\n${ar}`, html };
}

export type EmailResult = {
  enabled: boolean;
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
};

/**
 * Sends queued certificate emails through the Email Centre's transport (ADR 0028). With sending off
 * (no provider configured) nothing is claimed: the emails wait, and the certificates are unaffected.
 */
export async function dispatchCertificateEmails(
  options: { limit?: number; config?: EmailConfiguration } = {}
): Promise<EmailResult> {
  const config = options.config ?? emailConfiguration();
  const result: EmailResult = {
    enabled: config.sending,
    claimed: 0,
    sent: 0,
    retrying: 0,
    failed: 0,
  };
  if (!config.sending) return result;
  // Within the daily budget (ADR 0040): emails over it stay queued, unclaimed.
  const capacity = await SendWindow.open(
    config,
    Math.min(options.limit ?? 10, 25)
  );
  if (!capacity || capacity.size === 0) return result;
  try {
    await sendCertificateEmails(capacity, result);
  } finally {
    await capacity.close();
  }
  return result;
}

async function sendCertificateEmails(
  capacity: SendWindow,
  result: EmailResult
) {
  const claimed = await emailClaim(capacity.size);
  if (claimed.code !== "SUCCESS") return;
  result.claimed = claimed.deliveries.length;
  for (const d of claimed.deliveries) {
    // The provider paused: the rest wait for their lease to end and are claimed again later.
    if (capacity.halted) break;
    try {
      let link = `${websiteOrigin()}/certificates`;
      if (d.external) {
        // A fresh token per email; the database keeps only its hash and an expiry.
        const token = randomBytes(32).toString("hex");
        const created = await linkCreate(
          d.id,
          createHash("sha256").update(token).digest("hex")
        );
        if (created.code !== "SUCCESS") throw new Error("link unavailable");
        link = `${websiteOrigin()}/certificates/download#token=${token}`;
      }
      // ADR 0041: the batch's email template, or the default one; the fixed email if neither loads.
      const message =
        (await certificateEmailFromTemplate(d, link).catch(() => null)) ??
        certificateEmail(d, link, claimed.linkDays);
      const outcome = await capacity.send(
        {
          to: d.email,
          subject: message.subject,
          html: message.html,
          text: message.text,
          headers: {},
          // One key per send attempt of one round (a resend is a new round): each attempt carries
          // a fresh download link, so a repeated key would be a different message.
          idempotencyKey: `certificate-${d.id}-${d.round}-${d.attempt}`,
        },
        "certificate",
        d.id
      );
      if (outcome.kind === "accepted") {
        await emailComplete(d.id, "sent", null);
        result.sent++;
      } else {
        await emailComplete(d.id, outcome.kind, outcome.reason);
        if (outcome.kind === "permanent") result.failed++;
        else result.retrying++;
      }
    } catch (error) {
      logServerError("certificate_email_failed", error);
      await emailComplete(d.id, "temporary", "Delivery error").catch(
        () => undefined
      );
      result.retrying++;
    }
  }
}

/** One pass of both steps, best effort (after attendance, on dashboard pages, from the scheduler). */
export async function runCertificateWork(
  options: { limit?: number; ids?: string[] | null } = {}
) {
  try {
    const processed = await processCertificates({
      limit: options.limit ?? 10,
      ids: options.ids ?? null,
    });
    const emailed = await dispatchCertificateEmails({
      limit: options.limit ?? 10,
    });
    return { processed, emailed };
  } catch (error) {
    logServerError("certificate_work_failed", error);
    return null;
  }
}

/**
 * Runs `runCertificateWork` after the current response. Scheduling never throws: attendance and
 * page renders that call this have already succeeded, and the certificate stays 'processing' for
 * the next pass if it cannot be scheduled.
 */
export function scheduleCertificateWork(limit: number) {
  try {
    after(() => runCertificateWork({ limit }));
  } catch (error) {
    logServerError("certificate_work_unscheduled", error);
  }
}
