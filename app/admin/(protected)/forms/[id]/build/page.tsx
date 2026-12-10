import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { formGet } from "@/lib/forms/server";
import { BuildClient } from "./build-client";

export const dynamic = "force-dynamic";

/** The form builder (ADR 0046). The layout has already checked access and loaded the form. */
export default async function FormBuildPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission("forms.view");
  const { id } = await params;
  if (!actor || !isUuid(id)) return null;
  const result = await formGet(actor.userId, id);
  if (!result.form) return null;
  return <BuildClient form={result.form} />;
}
