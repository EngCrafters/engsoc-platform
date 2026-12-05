import { notFound } from "next/navigation";
import { ErrorState } from "@/components/admin/error-state";
import { requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { can } from "@/lib/auth/permissions";
import { parseDesign, type Section } from "@/lib/email/design";
import { loadShared } from "@/lib/email/render";
import { EMAIL_PERMISSIONS, filterOptions } from "@/lib/email/server";
import {
  getTemplate,
  listTemplates,
  type TemplateDetail,
  type TemplateRow,
  type TemplateVersionRow,
} from "@/lib/email/templates";
import { ownerOptions } from "../labels";
import { TemplateStudio } from "./studio";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One template in the Template Studio (ADR 0041). */
export default async function TemplateStudioPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission(...EMAIL_PERMISSIONS);
  if (!actor)
    return (
      <ErrorState
        title="The Template Studio needs an Email Centre permission"
        description="Template permissions are assigned under Administration → Permissions."
      />
    );
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  let template: TemplateDetail | null = null;
  let versions: TemplateVersionRow[] = [];
  let sections: TemplateRow[] = [];
  let shared: Record<string, Section[]> = {};
  let committees: {
    id: string;
    name: string;
    teams?: { id: string; name: string }[];
  }[] = [];
  try {
    const result = await getTemplate(actor.userId, id);
    if (result.code === "NOT_FOUND") notFound();
    if (result.code === "SUCCESS" && result.template) {
      template = result.template;
      versions = result.versions ?? [];
      const design = template.design ? parseDesign(template.design) : null;
      const [list, options, loaded] = await Promise.all([
        listTemplates(actor.userId, {
          status: "published",
          purpose: "section",
        }),
        filterOptions(actor.userId),
        design ? loadShared(design) : Promise.resolve({}),
      ]);
      if (list.code === "SUCCESS")
        sections = (list.templates ?? []).filter((t) => t.id !== id);
      if (options.code === "SUCCESS")
        committees =
          (options as { committees?: typeof committees }).committees ?? [];
      shared = loaded;
    }
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    logServerError("email_template_studio_failed", error);
  }
  if (!template)
    return (
      <ErrorState
        title="This template is unavailable"
        description="It could not be loaded. Try again shortly."
      />
    );
  const owners = ownerOptions(
    can(actor, "email.manage"),
    actor.access.permissions["email.templates"],
    committees
  );
  // Where images may be uploaded from the studio's picker (ADR 0043): the Society, and each
  // committee where the viewer holds media.upload.
  const mediaOwners = [
    ...(can(actor, "media.upload")
      ? [{ value: "", label: "The Society" }]
      : []),
    ...committees
      .filter((c) => can(actor, "media.upload", c.id))
      .map((c) => ({ value: c.id, label: c.name })),
  ];
  return (
    <TemplateStudio
      template={template}
      versions={versions}
      sections={sections.map((s) => ({ id: s.id, name: s.name }))}
      initialShared={shared}
      owners={owners}
      mediaOwners={mediaOwners}
    />
  );
}
