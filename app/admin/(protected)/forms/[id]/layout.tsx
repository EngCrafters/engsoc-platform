import type { ReactNode } from "react";
import { ErrorState } from "@/components/admin/error-state";
import { AdminPageHeader } from "@/components/admin/page-header";
import { FormTabs } from "@/components/forms/form-tabs";
import { Badge } from "@/components/ui/badge";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { localized } from "@/lib/forms/structure";
import { formGet } from "@/lib/forms/server";
import { FORM_STATUS_LABELS, type AdminForm } from "@/lib/forms/types";

export const dynamic = "force-dynamic";

const LINK_LABELS = {
  event: "Event registration",
  project: "Project application",
  standalone: "Standalone form",
};

/**
 * A registration form's workspace (ADR 0046): its title, status and link, and the sections
 * Overview, Build, Responses and Settings. An event's form also links to its event's attendance,
 * communications and certificates (phase 1: they work through the event).
 */
export default async function FormLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission("forms.view");
  if (!actor)
    return (
      <ErrorState
        title="Registration forms need a forms permission"
        description="Form permissions are assigned under Administration → Permissions."
      />
    );
  const { id } = await params;
  let form: AdminForm | null = null;
  if (isUuid(id)) {
    try {
      const result = await formGet(actor.userId, id);
      if (result.code === "SUCCESS" && result.form) form = result.form;
    } catch (error) {
      logServerError("form_workspace_failed", error);
      return (
        <ErrorState
          title="This form is unavailable"
          description="It could not be loaded. Migration 0057 is required; try again shortly."
        />
      );
    }
  }
  if (!form)
    return (
      <ErrorState
        title="This form is unavailable"
        description="It does not exist or is outside your access."
      />
    );
  const base = `/admin/forms/${form.id}`;
  const title = localized(form.title, "en") || "Untitled form";
  const tabs: { href: string; label: string; external?: boolean }[] = [
    { href: base, label: "Overview" },
    { href: `${base}/build`, label: "Build form" },
    ...(form.abilities.responses
      ? [{ href: `${base}/responses`, label: "Responses" }]
      : []),
    { href: `${base}/settings`, label: "Settings" },
  ];
  if (form.context.kind === "event") {
    const event = `/admin/events/${form.context.eventId}`;
    tabs.push(
      { href: `${event}/attendance`, label: "Attendance", external: true },
      { href: event, label: "Event and communications", external: true },
      {
        href: `/admin/certificates/issue?event=${form.context.eventId}`,
        label: "Certificates",
        external: true,
      }
    );
  }
  return (
    <section aria-labelledby="form-title" className="flex flex-col gap-5">
      <AdminPageHeader
        headingId="form-title"
        title={title}
        description={
          form.context.kind === "event"
            ? `${LINK_LABELS.event} for “${localized(form.context.title, "en")}”.`
            : form.context.kind === "project"
              ? `${LINK_LABELS.project} for “${localized(form.context.title, "en") || "a project"}”.`
              : LINK_LABELS.standalone
        }
        context={
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={form.status === "published" ? "default" : "outline"}
            >
              {FORM_STATUS_LABELS[form.status]}
            </Badge>
            {form.publishedVersion ? (
              <Badge variant="secondary">Version {form.publishedVersion}</Badge>
            ) : null}
            <Badge variant="outline">{form.committee ?? "The Society"}</Badge>
            {form.state.open ? (
              <Badge variant="secondary">Accepting registrations</Badge>
            ) : null}
          </div>
        }
      />
      <FormTabs tabs={tabs} />
      {children}
    </section>
  );
}
