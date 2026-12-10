import "server-only";

import { after } from "next/server";
import { logServerError } from "@/lib/api/log";

/**
 * Finishes certificates that a registration, review or promotion may just have issued
 * automatically (ADR 0047), after the current response. The renderer is loaded only then, so
 * registration routes don't carry it. Never throws: an unfinished certificate stays 'processing'
 * for the next pass (a certificates page or the worker).
 */
export function scheduleAutomaticCertificates(limit = 5) {
  try {
    after(async () => {
      try {
        const { runCertificateWork } = await import("./process");
        await runCertificateWork({ limit });
      } catch (error) {
        logServerError("certificate_work_after_failed", error);
      }
    });
  } catch (error) {
    logServerError("certificate_work_unscheduled", error);
  }
}
