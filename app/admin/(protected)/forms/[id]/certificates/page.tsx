import { ErrorState } from "@/components/admin/error-state";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { scheduleAutomaticCertificates } from "@/lib/certificates/schedule";
import { formOverview } from "@/lib/certificates/server";
import { formGet } from "@/lib/forms/server";
import {
  FormCertificates,
  type FormCertificateOverview,
} from "./certificates-client";

export const dynamic = "force-dynamic";

/**
 * A registration form's certificates (ADR 0047): the certificate engine with the form as its
 * context. The rule (disabled, manual, or automatic on acceptance, attendance or completion), its
 * template, delivery and title; issuing to selected confirmed responses; and the form's issued
 * certificates, which open in the certificate pages for reissue, revocation and email retries.
 */
export default async function FormCertificatesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission("forms.view");
  const { id } = await params;
  if (!actor || !isUuid(id)) return null;
  const result = await formGet(actor.userId, id);
  if (!result.form) return null;
  let overview: Awaited<ReturnType<typeof formOverview>>;
  try {
    overview = await formOverview(actor.userId, id);
  } catch (error) {
    logServerError("form_certificates_failed", error);
    return (
      <ErrorState
        title="Certificates are unavailable"
        description="They could not be loaded. Migration 0058 is required; try again shortly."
      />
    );
  }
  if (overview.code !== "SUCCESS")
    return (
      <ErrorState
        title="Certificates need a certificate permission"
        description="Seeing this form's certificates needs certificates.view, .issue_linked or .automation in its committee, assigned under Administration → Permissions."
      />
    );
  const data = overview as unknown as FormCertificateOverview;
  // Certificates waiting for their PDF or email are finished after this response.
  if (
    data.issued.some(
      (c) => c.status === "processing" || c.emailStatus === "queued"
    )
  )
    scheduleAutomaticCertificates(20);
  return (
    <FormCertificates
      formId={id}
      eventForm={result.form.context.kind === "event"}
      overview={data}
    />
  );
}
