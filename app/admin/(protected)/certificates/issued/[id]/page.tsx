import Link from "next/link";
import { notFound } from "next/navigation";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/admin-events/types";
import { AdminPageHeader } from "@/components/admin/page-header";
import { ROLES } from "@/lib/certificates/design";
import {
  DELIVERY_LABELS,
  emailLabel,
  KIND_LABELS,
  STATUS_LABELS,
  STATUS_TONE,
  describeCertificateAction,
} from "@/lib/certificates/labels";
import { verificationUrl } from "@/lib/certificates/design";
import { websiteOrigin } from "@/lib/certificates/process";
import { get, type CertificateRow } from "@/lib/certificates/server";
import { CertificateActions } from "./actions-panel";

const format = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "—";

/** One issued certificate (ADR 0033). */
export default async function CertificatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager") return null;
  if (!isUuid(id)) notFound();
  const data = await get(manager.userId, id);
  if (data.code !== "SUCCESS") notFound();
  const c = data.certificate as CertificateRow;
  const canIssue =
    canAny(manager, "certificates.issue") ||
    canAny(manager, "certificates.issue_linked");
  const facts: [string, React.ReactNode][] = [
    [
      "Recipient",
      <span key="r" dir="auto">
        {c.recipientName}
      </span>,
    ],
    ["Email", c.recipientEmail ?? "—"],
    [
      "Recipient type",
      c.external ? "External (no Society account)" : "Society member",
    ],
    ["Role", ROLES[c.role] ?? c.role],
    [
      "Certificate",
      <span key="t" dir="auto">
        {c.title}
      </span>,
    ],
    ["Activity", c.activityName ?? "—"],
    ["Issued by", c.committee],
    ["Source", KIND_LABELS[c.kind]],
    ["Template", `${c.templateName} (version ${c.templateVersion})`],
    [
      "Delivery",
      `${DELIVERY_LABELS[c.delivery]} · ${emailLabel(c.emailStatus, c.emailDeliveredAt)}${c.emailError ? ` (${c.emailError})` : ""}`,
    ],
    ["Issued", format(c.issuedAt)],
    [
      "Public verification",
      c.status === "processing" || (c.status === "revoked" && !c.issuedAt) ? (
        "—"
      ) : (
        <a
          key="v"
          className="break-all underline"
          href={verificationUrl(websiteOrigin(), c.number)}
          target="_blank"
          rel="noreferrer"
        >
          {verificationUrl(websiteOrigin(), c.number)}
        </a>
      ),
    ],
  ];
  if (c.revokedAt)
    facts.push([
      "Revoked",
      `${format(c.revokedAt)} · ${c.revocationReason ?? ""}`,
    ]);
  if (c.replacedBy) facts.push(["Replaced by", c.replacedBy]);
  if (c.replaces) facts.push(["Replaces", c.replaces]);
  if (c.lastError && c.status !== "issued")
    facts.push(["Last error", c.lastError]);
  return (
    <>
      <AdminPageHeader
        title={c.number}
        description={`${c.title} for ${c.recipientName}`}
        context={
          <span
            className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_TONE[c.status]}`}
          >
            {STATUS_LABELS[c.status]}
          </span>
        }
        actions={
          <Link href="/admin/certificates/issued" className="text-sm underline">
            All certificates
          </Link>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="grid content-start gap-4">
          {(c.status === "issued" ||
            (c.status === "revoked" && c.issuedAt)) && (
            <a
              href={`/admin/certificates/issued/${c.id}/pdf`}
              target="_blank"
              rel="noreferrer"
              className="block overflow-hidden rounded-lg border bg-muted/40 p-3"
              title="Open the PDF"
            >
              {/* A PNG of the issued PDF, from the same renderer. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/admin/certificates/issued/${c.id}/pdf?format=png`}
                alt={`Certificate ${c.number}`}
                className="mx-auto w-full max-w-4xl bg-white shadow-sm"
              />
            </a>
          )}
          <dl className="grid gap-x-6 gap-y-2 rounded-lg border p-5 text-sm sm:grid-cols-[10rem_1fr]">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="grid content-start gap-4">
          <CertificateActions
            id={c.id}
            status={c.status}
            number={c.number}
            canRevoke={data.canRevoke}
            canDelete={data.canDelete === true}
            canRetry={canIssue}
            hasEmail={Boolean(c.recipientEmail)}
            emailFailed={c.status === "issued" && c.emailStatus === "failed"}
            canRetryEmail={canAny(manager, "certificates.email_retry")}
            replaced={Boolean(c.replacedBy)}
            issued={Boolean(c.issuedAt)}
          />
          <section
            aria-labelledby="c-history"
            className="rounded-lg border p-5"
          >
            <h2 id="c-history" className="mb-3 font-semibold">
              History
            </h2>
            <ol className="grid gap-2 text-sm">
              {(
                data.history as {
                  occurredAt: string;
                  action: string;
                  details: Record<string, unknown>;
                  actor: string | null;
                }[]
              ).map((h, i) => (
                <li
                  key={i}
                  className="grid gap-0.5 border-b pb-2 last:border-0"
                >
                  <span dir="auto">
                    {describeCertificateAction(h.action, h.details)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {format(h.occurredAt)} · {h.actor ?? "automatic"}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}
