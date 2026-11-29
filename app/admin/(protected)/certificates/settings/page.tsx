import { getManagerContext } from "@/lib/auth/manager";
import { AdminPageHeader } from "@/components/admin/page-header";
import { emailConfiguration } from "@/lib/email/transport";
import { settingsGet } from "@/lib/certificates/server";
import { SettingsForm } from "./form";

/** Certificate numbering, issuance policies and delivery defaults (ADR 0033). */
export default async function CertificateSettingsPage() {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return null;
  const settings = await settingsGet(manager.userId);
  const email = emailConfiguration();
  if (settings.code !== "SUCCESS")
    return (
      <p className="rounded-lg border p-4 text-sm">
        Certificate settings are not available to your account.
      </p>
    );
  return (
    <>
      <AdminPageHeader
        title="Certificate settings"
        description="How certificate numbers look, who may receive certificates, and how they are delivered by default."
      />
      <p className="rounded-lg border p-4 text-sm" role="status">
        Email delivery:{" "}
        {email.sending
          ? "on. Emails are sent as certificates are issued."
          : `off (${email.reason}). Certificates still reach members' profiles; emails wait until sending is set up in the Email Centre configuration.`}
      </p>
      <SettingsForm initial={JSON.parse(JSON.stringify(settings))} />
    </>
  );
}
