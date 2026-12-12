import { can, type HasAccess } from "@/lib/auth/permissions";
import type { FormAccess } from "./registration-fields";

/**
 * Where someone may see, edit, and open or close the registration forms of events (ADR 0053): the
 * event editor shows the form's dates and state, which belong to the form's own permissions. The
 * database checks each of them again.
 */
export function formAccess(
  who: HasAccess,
  committees: readonly { id: string }[]
): Record<keyof FormAccess, string[]> {
  const where = (key: "forms.view" | "forms.edit" | "forms.publish") =>
    committees.filter(({ id }) => can(who, key, id)).map(({ id }) => id);
  return {
    view: where("forms.view"),
    edit: where("forms.edit"),
    publish: where("forms.publish"),
  };
}
