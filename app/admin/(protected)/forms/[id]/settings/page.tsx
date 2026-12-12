import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { getAdminEvent } from "@/lib/admin-events/server";
import { logServerError } from "@/lib/api/log";
import { ownerOptions } from "@/lib/forms/owners";
import { formGet } from "@/lib/forms/server";
import { localized } from "@/lib/forms/structure";
import { publicProjects } from "@/lib/projects/server";
import { SettingsClient, type EventTexts } from "./settings-client";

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
  // The event's own texts, so its form's settings can say when they repeat them.
  let eventTexts: EventTexts | null = null;
  if (result.form.context.kind === "event") {
    try {
      const event = await getAdminEvent(
        actor.userId,
        result.form.context.eventId
      );
      if (event)
        eventTexts = {
          titles: [event.title, event.titleEn ?? null, event.titleAr ?? null],
          descriptions: [
            event.descriptionEn ?? null,
            event.descriptionAr ?? null,
          ],
        };
    } catch (error) {
      logServerError("form_settings_event_failed", error);
    }
  } else {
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
      eventTexts={eventTexts}
      projects={projects}
      templateOwners={ownerOptions(actor, "forms.templates")}
    />
  );
}
