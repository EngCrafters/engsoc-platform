import { notFound } from "next/navigation";
import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/admin-events/types";
import { AdminPageHeader } from "@/components/admin/page-header";
import { templateGet, templatesList } from "@/lib/certificates/server";
import { StudioLoader } from "./studio/loader";

/** The Template Studio for one template (ADR 0033). */
export default async function TemplateStudioPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager") return null;
  if (!isUuid(id)) notFound();
  const [data, list] = await Promise.all([
    templateGet(manager.userId, id),
    templatesList(manager.userId, "all", ""),
  ]);
  if (data.code !== "SUCCESS") notFound();
  const committees =
    list.code === "SUCCESS"
      ? [
          ...(list.canGlobal
            ? [{ id: "", name: "The Society (all committees)" }]
            : []),
          ...(list.committees as { id: string; name: string }[]),
        ]
      : [];
  return (
    <>
      <AdminPageHeader
        title={data.template.name}
        description="Drag elements from the left onto the certificate, select them to edit their properties on the right, then save and publish."
        actions={
          <Link
            href="/admin/certificates/templates"
            className="text-sm underline"
          >
            All templates
          </Link>
        }
      />
      <StudioLoader
        template={data.template}
        initialDesign={data.draft}
        versions={data.versions}
        committees={committees}
        mediaOwners={[
          ...(can(manager, "media.upload")
            ? [{ value: "", label: "The Society" }]
            : []),
          ...manager.allCommittees
            .filter((c) => !c.archived && can(manager, "media.upload", c.id))
            .map((c) => ({ value: c.id, label: c.name })),
        ]}
      />
    </>
  );
}
