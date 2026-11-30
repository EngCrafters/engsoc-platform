"use server";

import { revalidatePath } from "next/cache";
import {
  isUuid,
  requireAnyPermission,
  requirePermission,
} from "@/lib/administration/access";
import {
  ENROLLMENT_MESSAGES,
  setRegistrationOpen,
} from "@/lib/administration/enrollment";
import { logServerError } from "@/lib/api/log";

/**
 * Registration settings on a committee's page (ADR 0036). The action checks the permission it
 * needs before calling its routine, which decides again for the committee: committees.manage for
 * the committee's own setting, teams.manage for a team's. Since ADR 0038 there is nothing to
 * approve: registrants join the roster when their membership starts.
 */

export type EnrollmentActionState = { code: string; message: string };

const message = (code: string) =>
  ENROLLMENT_MESSAGES[code] ?? ENROLLMENT_MESSAGES.SERVER_ERROR;

export async function setRegistrationOpenAction(
  committeeId: string,
  kind: "committee" | "team",
  id: string,
  open: boolean
): Promise<EnrollmentActionState> {
  const actor =
    kind === "committee"
      ? await requirePermission("committees.manage")
      : await requireAnyPermission("teams.manage");
  if (!actor) return { code: "FORBIDDEN", message: message("FORBIDDEN") };
  if (
    !isUuid(committeeId) ||
    !isUuid(id) ||
    (kind !== "committee" && kind !== "team") ||
    typeof open !== "boolean"
  )
    return { code: "VALIDATION_ERROR", message: message("VALIDATION_ERROR") };
  try {
    const result = await setRegistrationOpen(actor.userId, kind, id, open);
    if (result.code === "SUCCESS")
      revalidatePath(`/admin/administration/committees/${committeeId}`);
    return {
      code: result.code,
      message:
        result.code === "SUCCESS"
          ? open
            ? "Open for registration."
            : "Closed for registration."
          : message(result.code),
    };
  } catch (error) {
    logServerError("enrollment_setting_failed", error);
    return { code: "SERVER_ERROR", message: message("SERVER_ERROR") };
  }
}
