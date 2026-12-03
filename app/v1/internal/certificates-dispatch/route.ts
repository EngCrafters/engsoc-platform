import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { logServerError } from "@/lib/api/log";
import {
  dispatchCertificateEmails,
  processCertificates,
} from "@/lib/certificates/process";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Finishes certificates waiting for their PDF and sends queued certificate emails (ADR 0033), for a
 * scheduler holding the same secret as the Email Centre dispatch (EMAIL_DISPATCH_SECRET or
 * CRON_SECRET). Certificates are also finished on dashboard pages, in the member's library and right
 * after attendance, so this is a safety net rather than the only path.
 */
function authorized(request: Request) {
  // Either secret: Vercel Cron sends CRON_SECRET (ADR 0040).
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return [process.env.EMAIL_DISPATCH_SECRET, process.env.CRON_SECRET].some(
    (value) => {
      const secret = value?.trim();
      if (!secret || secret.length < 32) return false;
      const expected = Buffer.from(`Bearer ${secret}`);
      return (
        given.length === expected.length && timingSafeEqual(given, expected)
      );
    }
  );
}

async function run(request: Request) {
  if (!authorized(request))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const processed = await processCertificates({
      limit: 25,
      budgetMs: 30_000,
    });
    const emailed = await dispatchCertificateEmails({ limit: 25 });
    return NextResponse.json(
      { processed, emailed },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    logServerError("certificate_dispatch_failed", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}

export const GET = run;
export const POST = run;
