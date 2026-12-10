import Link from "next/link";
import { AdminPageHeader } from "@/components/admin/page-header";
import { ErrorState } from "@/components/admin/error-state";
import { Button } from "@/components/ui/button";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { templateGet } from "@/lib/forms/server";
import type { FormTemplate } from "@/lib/forms/types";
import { TemplateEditor } from "./template-editor";

export const dynamic = "force-dynamic";

/** One registration template (ADR 0046). */
export default async function TemplatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission(
    "forms.view",
    "forms.create",
    "forms.templates"
  );
  const { id } = await params;
  if (!actor || !isUuid(id))
    return (
      <ErrorState
        title="This template is unavailable"
        description="It does not exist or is outside your access."
      />
    );
  let template: FormTemplate | undefined;
  try {
    template = (await templateGet(actor.userId, id)).template;
  } catch (error) {
    logServerError("form_template_failed", error);
  }
  if (!template)
    return (
      <ErrorState
        title="This template is unavailable"
        description="It does not exist or is outside your access."
      />
    );
  return (
    <section aria-labelledby="template-title" className="flex flex-col gap-5">
      <AdminPageHeader
        headingId="template-title"
        title={template.name}
        description={
          template.builtIn
            ? "A starter template from the Society."
            : `Owned by ${template.committee ?? "the Society"}.`
        }
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/forms/templates">Back to the library</Link>
          </Button>
        }
      />
      <TemplateEditor template={template} />
    </section>
  );
}
