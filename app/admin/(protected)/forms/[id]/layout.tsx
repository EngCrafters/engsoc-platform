import Link from "next/link";
import type { ReactNode } from "react";
import { ErrorState } from "@/components/admin/error-state";
import { AdminPageHeader } from "@/components/admin/page-header";
import { FormTabs } from "@/components/forms/form-tabs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { METHOD_NOTICE } from "@/lib/admin-events/registration";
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
 * A registration form's workspace (ADRs 0046, 0047): its title, status and link, and the sections
 * Overview, Build, Responses, Attendance, Communications, Certificates and Settings, each shown
 * when the account holds that engine's view permission. An event's form keeps its attendance and
 * communications on the event's pages, so those tabs link there.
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
  ];
  const event =
    form.context.kind === "event"
      ? `/admin/events/${form.context.eventId}`
      : null;
  if (form.abilities.attendance)
    tabs.push(
      event
        ? { href: `${event}/attendance`, label: "Attendance", external: true }
        : { href: `${base}/attendance`, label: "Attendance" }
    );
  if (form.abilities.communications)
    tabs.push(
      event
        ? {
            href: `${event}?tab=communications`,
            label: "Communications",
            external: true,
          }
        : { href: `${base}/communications`, label: "Communications" }
    );
  if (form.abilities.certificates)
    tabs.push({ href: `${base}/certificates`, label: "Certificates" });
  tabs.push({ href: `${base}/settings`, label: "Settings" });
  // ADR 0053: an event may register people elsewhere, or not at all.
  const notice = event ? METHOD_NOTICE[form.state.method ?? "internal"] : null;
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
      {notice ? (
        <Alert>
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>
            {notice.text} This form takes no new registrations; its questions,
            responses and settings are kept.{" "}
            <Link href={event!}>Change it on the event</Link>.
          </AlertDescription>
        </Alert>
      ) : null}
      <FormTabs tabs={tabs} />
      {children}
    </section>
  );
}
