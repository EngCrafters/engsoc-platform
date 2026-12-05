import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/admin-events/types";
import { AdminPageHeader } from "@/components/admin/page-header";
import {
  emailLabel,
  KIND_LABELS,
  STATUS_LABELS,
  STATUS_TONE,
} from "@/lib/certificates/labels";
import { list, type CertificateRow } from "@/lib/certificates/server";
import { RetryFailedEmails } from "./retry-emails";

const format = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "—";

/** Issued certificates: search, filter, open (ADR 0033). */
export default async function IssuedPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [manager, p] = await Promise.all([getManagerContext(), searchParams]);
  if (manager.kind !== "manager") return null;
  const status = ["processing", "issued", "failed", "revoked"].includes(
    p.status ?? ""
  )
    ? p.status!
    : "all";
  const kind = Object.keys(KIND_LABELS).includes(p.kind ?? "")
    ? p.kind!
    : "all";
  const search = (p.q ?? "").slice(0, 120);
  const batch = p.batch && isUuid(p.batch) ? p.batch : null;
  const offset = Math.max(
    0,
    Math.min(100000, Number.parseInt(p.offset ?? "0", 10) || 0)
  );
  const data = await list(manager.userId, {
    status,
    kind,
    search,
    batch,
    event: null,
    offset,
  });
  const rows = (data.code === "SUCCESS" ? data.rows : []) as CertificateRow[];
  const page = (o: number) =>
    `?${new URLSearchParams({ ...(status !== "all" ? { status } : {}), ...(kind !== "all" ? { kind } : {}), ...(search ? { q: search } : {}), ...(batch ? { batch } : {}), offset: String(o) })}`;
  return (
    <>
      <AdminPageHeader
        title="Issued certificates"
        description="Every certificate issued in your scope. Open one to download, revoke, reissue or resend it."
      />
      <form className="flex flex-wrap items-end gap-3" role="search">
        <div className="grid gap-1">
          <label htmlFor="c-q" className="text-sm font-medium">
            Search
          </label>
          <input
            id="c-q"
            name="q"
            defaultValue={search}
            maxLength={120}
            placeholder="Number, name, email or activity"
            className="h-9 w-64 rounded-md border bg-background px-3 text-sm"
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor="c-status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="c-status"
            name="status"
            defaultValue={status}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="all">All</option>
            {Object.entries(STATUS_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <label htmlFor="c-kind" className="text-sm font-medium">
            Source
          </label>
          <select
            id="c-kind"
            name="kind"
            defaultValue={kind}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="all">All</option>
            {Object.entries(KIND_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        {batch && <input type="hidden" name="batch" value={batch} />}
        <button type="submit" className="h-9 rounded-md border px-3 text-sm">
          Apply
        </button>
        {batch && (
          <Link href="/admin/certificates/issued" className="text-sm underline">
            Show all batches
          </Link>
        )}
      </form>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {data.code === "SUCCESS"
          ? `${data.total} certificate${data.total === 1 ? "" : "s"}`
          : "Certificates could not be loaded."}
      </p>
      {canAny(manager, "certificates.email_retry") &&
      rows
        .slice(0, 50)
        .some((r) => r.status === "issued" && r.emailStatus === "failed") ? (
        <RetryFailedEmails
          ids={rows
            .slice(0, 50)
            .filter((r) => r.status === "issued" && r.emailStatus === "failed")
            .map((r) => r.id)}
        />
      ) : null}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/40">
            <tr>
              {[
                "Number",
                "Recipient",
                "Certificate",
                "Source",
                "Status",
                "Delivery",
                "Issued",
              ].map((h) => (
                <th key={h} className="p-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 50).map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <td className="whitespace-nowrap p-3 font-mono text-xs">
                  <Link
                    href={`/admin/certificates/issued/${r.id}`}
                    className="underline"
                  >
                    {r.number}
                  </Link>
                </td>
                <td className="p-3" dir="auto">
                  {r.recipientName}
                  <span className="block text-xs text-muted-foreground">
                    {r.external
                      ? `External · ${r.recipientEmail}`
                      : (r.recipientEmail ?? "Member")}
                  </span>
                </td>
                <td className="p-3" dir="auto">
                  {r.title}
                  {r.activityName && (
                    <span className="block text-xs text-muted-foreground">
                      {r.activityName}
                    </span>
                  )}
                </td>
                <td className="p-3 text-xs">
                  {KIND_LABELS[r.kind]}
                  <span className="block text-muted-foreground">
                    {r.committee}
                  </span>
                </td>
                <td className="p-3">
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_TONE[r.status]}`}
                  >
                    {STATUS_LABELS[r.status]}
                  </span>
                </td>
                <td className="p-3 text-xs">
                  {emailLabel(r.emailStatus, r.emailDeliveredAt)}
                </td>
                <td className="whitespace-nowrap p-3 text-xs">
                  {format(r.issuedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-4 text-sm text-muted-foreground">
            No certificates match.
          </p>
        )}
      </div>
      <div className="flex gap-2">
        {offset > 0 && (
          <Link
            href={page(Math.max(0, offset - 50))}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            Previous
          </Link>
        )}
        {rows.length > 50 && (
          <Link
            href={page(offset + 50)}
            className="rounded-md border px-3 py-1.5 text-sm"
          >
            Next
          </Link>
        )}
      </div>
    </>
  );
}
