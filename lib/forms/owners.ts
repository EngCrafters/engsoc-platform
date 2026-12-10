import type { Manager } from "@/lib/auth/manager";
import type { PermissionKey } from "@/lib/auth/permissions";

/**
 * Where a person may create or keep forms and templates with this permission: the Society (with
 * a Society-wide grant) and each committee in their scope. The database checks again.
 */
export function ownerOptions(
  manager: Pick<Manager, "access" | "allCommittees">,
  key: PermissionKey
): { value: string; label: string }[] {
  const scope = manager.access.permissions[key];
  if (!scope) return [];
  const committees =
    scope === "all"
      ? manager.allCommittees
      : manager.allCommittees.filter((c) => scope.includes(c.id));
  return [
    ...(scope === "all" ? [{ value: "", label: "The Society" }] : []),
    ...committees.map((c) => ({ value: c.id, label: c.name })),
  ];
}
