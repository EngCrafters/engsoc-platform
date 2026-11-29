import { notFound } from "next/navigation";
import { getManagerContext } from "@/lib/auth/manager";
import { AdminPageHeader } from "@/components/admin/page-header";
import { issueOptions, settingsGet } from "@/lib/certificates/server";
import { IssueWizard } from "./wizard";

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
