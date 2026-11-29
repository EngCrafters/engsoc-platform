import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { AdminPageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { describeCertificateAction } from "@/lib/certificates/labels";
import { scheduleCertificateWork } from "@/lib/certificates/process";
import { overview } from "@/lib/certificates/server";

const format = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(iso));

/** Certificate overview: statistics, issuance status and recent activity (ADR 0033). */
export default async function CertificatesOverviewPage() {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return null;
  const canIssue =
    canAny(manager, "certificates.issue") ||
    canAny(manager, "certificates.issue_linked");
  const canDesign =
    canAny(manager, "certificates.design") ||
    canAny(manager, "certificates.global");
  const loaded = canAny(manager, "certificates.view")
    ? await overview(manager.userId)
    : null;
  const data = loaded?.code === "SUCCESS" ? loaded : null;
  // Automatic certificates waiting for their PDF are finished after this response.
  if (
    data &&
    (data.certificates.processing > 0 || data.certificates.emailQueued > 0)
  )
    scheduleCertificateWork(20);
  return (
    <>
      <AdminPageHeader
        title="Certificates"
        description="Design certificate templates, issue them for events, projects, individuals and lists, and follow their delivery and verification."
        actions={
          <div className="flex flex-wrap gap-2">
            {canDesign && (
              <Button variant="outline" asChild>
                <Link href="/admin/certificates/templates">
                  Open the Template Studio
                </Link>
              </Button>
            )}
            {canIssue && (
              <Button asChild>
                <Link href="/admin/certificates/issue">Issue certificates</Link>
              </Button>
            )}
          </div>
        }
      />
      {!data ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          Your access lets you design or issue certificates; statistics need the
          View certificates permission.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              [
                "Issued",
                data.certificates.issued,
                "/admin/certificates/issued?status=issued",
              ],
              [
                "This month",
                data.certificates.thisMonth,
                "/admin/certificates/issued?status=issued",
              ],
              [
                "Processing",
                data.certificates.processing,
                "/admin/certificates/issued?status=processing",
              ],
              [
                "Failed",
                data.certificates.failed,
                "/admin/certificates/issued?status=failed",
              ],
              [
                "Revoked",
                data.certificates.revoked,
                "/admin/certificates/issued?status=revoked",
              ],
              [
                "External recipients",
                data.certificates.external,
                "/admin/certificates/issued",
              ],
              [
                "Emails waiting",
                data.certificates.emailQueued,
                "/admin/certificates/issued",
              ],
              [
                "Emails failed",
                data.certificates.emailFailed,
                "/admin/certificates/issued",
              ],
            ].map(([label, count, href]) => (
              <Link
                key={label as string}
                href={href as string}
                className="rounded-lg border p-4 hover:bg-muted/50"
              >
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="text-2xl font-semibold tabular-nums">
                  {count as number}
                </p>
              </Link>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <section aria-labelledby="recent" className="rounded-lg border p-5">
              <h2 id="recent" className="mb-3 font-semibold">
                Recent activity
              </h2>
              {data.recent.length ? (
                <ol className="grid gap-2 text-sm">
                  {(
                    data.recent as {
                      id: string;
                      occurredAt: string;
                      action: string;
                      details: Record<string, unknown>;
                      actor: string | null;
                    }[]
                  ).map((r) => (
                    <li
                      key={r.id}
                      className="grid gap-0.5 border-b pb-2 last:border-0"
                    >
                      <span dir="auto">
                        {describeCertificateAction(r.action, r.details)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {format(r.occurredAt)} · {r.actor ?? "automatic"}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No certificate activity yet.
                </p>
              )}
              <Link
                href="/admin/certificates/history"
                className="mt-3 inline-block text-sm underline"
              >
                Full history
              </Link>
            </section>
            <section
              aria-labelledby="templates"
              className="grid content-start gap-3 rounded-lg border p-5"
            >
              <h2 id="templates" className="font-semibold">
                Templates
              </h2>
              <dl className="grid grid-cols-3 gap-2 text-center text-sm">
                {[
                  ["Published", data.templates.published],
                  ["Drafts", data.templates.draft],
                  ["Archived", data.templates.archived],
                ].map(([label, n]) => (
                  <div key={label} className="rounded-md border p-2">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="text-lg font-semibold tabular-nums">{n}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-sm text-muted-foreground">
                {data.automations} event{data.automations === 1 ? "" : "s"}{" "}
                issue{data.automations === 1 ? "s" : ""} attendance certificates
                automatically.
              </p>
            </section>
          </div>
        </>
      )}
    </>
  );
}
