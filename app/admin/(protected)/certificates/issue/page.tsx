import { notFound } from "next/navigation";
import { getManagerContext } from "@/lib/auth/manager";
import { AdminPageHeader } from "@/components/admin/page-header";
import { canAny } from "@/lib/auth/permissions";
import { issueOptions, settingsGet } from "@/lib/certificates/server";
import { listTemplates } from "@/lib/email/templates";
import { IssueWizard, type EmailTemplateOption } from "./wizard";

/** Issue certificates: events, projects, individuals and lists, plus automatic attendance (ADR 0033). */
export default async function IssuePage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; method?: string }>;
}) {
  const [manager, params] = await Promise.all([
    getManagerContext(),
    searchParams,
  ]);
  if (manager.kind !== "manager") return null;
  const [options, settings] = await Promise.all([
    issueOptions(manager.userId),
    settingsGet(manager.userId),
  ]);
  if (options.code !== "SUCCESS") notFound();
  // ADR 0041: published designed email templates, for those who may choose one.
  const chooseEmailTemplate = canAny(manager, "certificates.email_templates");
  let emailTemplates: EmailTemplateOption[] = [];
  if (chooseEmailTemplate) {
    const list = await listTemplates(manager.userId, {
      status: "published",
      purpose: "messages",
    }).catch(() => null);
    emailTemplates = (list?.templates ?? [])
      .filter((t) => t.kind === "designed")
      .sort(
        (a, b) =>
          Number(b.purpose === "certificate") -
          Number(a.purpose === "certificate")
      )
      .map((t) => ({ id: t.id, name: t.name, committeeId: t.committeeId }));
  }
  return (
    <>
      <AdminPageHeader
        title="Issue certificates"
        description="Choose who receives a certificate and which published template it uses. Every certificate gets its own number and can be verified publicly."
      />
      <IssueWizard
        options={JSON.parse(JSON.stringify(options))}
        settings={{
          signatoryName: settings.signatoryName ?? "",
          signatoryTitle: settings.signatoryTitle ?? "",
          numberPrefix: settings.numberPrefix ?? "ES",
        }}
        initialEvent={params.event ?? null}
        emailTemplates={emailTemplates}
        chooseEmailTemplate={chooseEmailTemplate}
        initialMethod={
          ["event", "project", "individual", "bulk"].includes(
            params.method ?? ""
          )
            ? (params.method as "event")
            : null
        }
      />
    </>
  );
}
