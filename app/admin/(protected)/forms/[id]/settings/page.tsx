import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { ownerOptions } from "@/lib/forms/owners";
import { formGet } from "@/lib/forms/server";
import { localized } from "@/lib/forms/structure";
import { publicProjects } from "@/lib/projects/server";
import { SettingsClient } from "./settings-client";

export const dynamic = "force-dynamic";

/** A form's settings (ADR 0046). */
export default async function FormSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission("forms.view");
  const { id } = await params;
  if (!actor || !isUuid(id)) return null;
  const result = await formGet(actor.userId, id);
  if (!result.form) return null;
  let projects: { id: string; title: string }[] = [];
  if (result.form.context.kind !== "event") {
    try {
      const list = await publicProjects(null, 0);
      if (list.code === "SUCCESS")
        projects = list.projects.map((p) => ({
          id: p.id,
          title: localized(p.content.title, "en") || "Untitled project",
        }));
    } catch (error) {
      logServerError("form_settings_projects_failed", error);
    }
  }
  return (
    <SettingsClient
      form={result.form}
      projects={projects}
      templateOwners={ownerOptions(actor, "forms.templates")}
    />
  );
}
