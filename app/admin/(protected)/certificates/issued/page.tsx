import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { can, canAny } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/admin-events/types";
import { AdminPageHeader } from "@/components/admin/page-header";
import { KIND_LABELS, STATUS_LABELS } from "@/lib/certificates/labels";
import { list, type CertificateRow } from "@/lib/certificates/server";
import { IssuedTable } from "./issued-table";
import { RetryFailedEmails } from "./retry-emails";

/**
 * Issued certificates: search, filter, open (ADR 0033); one event's with `?event=`; permanent
 * deletion for holders of certificates.delete (ADR 0048).
 */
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
  const event = p.event && isUuid(p.event) ? p.event : null;
  const offset = Math.max(
    0,
    Math.min(100000, Number.parseInt(p.offset ?? "0", 10) || 0)
  );
  const data = await list(manager.userId, {
    status,
    kind,
    search,
    batch,
    event,
    offset,
  });
  const rows = (data.code === "SUCCESS" ? data.rows : []) as CertificateRow[];
  const page = (o: number) =>
    `?${new URLSearchParams({ ...(status !== "all" ? { status } : {}), ...(kind !== "all" ? { kind } : {}), ...(search ? { q: search } : {}), ...(batch ? { batch } : {}), ...(event ? { event } : {}), offset: String(o) })}`;
  return (
    <>
      <AdminPageHeader
        title="Issued certificates"
        description="Every certificate issued in your scope. Open one to download, revoke, reissue or resend it; delete permanently from its menu if you may."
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
        {event && <input type="hidden" name="event" value={event} />}
        <button type="submit" className="h-9 rounded-md border px-3 text-sm">
          Apply
        </button>
        {batch && (
          <Link href="/admin/certificates/issued" className="text-sm underline">
            Show all batches
          </Link>
        )}
        {event && (
          <span className="text-sm">
            One event&apos;s certificates ·{" "}
            <Link href="/admin/certificates/issued" className="underline">
              Show every event
            </Link>
          </span>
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
      <IssuedTable
        key={`${status}|${kind}|${search}|${batch}|${event}|${offset}`}
        rows={rows.slice(0, 50)}
        total={data.code === "SUCCESS" ? (data.total as number) : 0}
        filter={{ status, kind, search, batch, event }}
        deletable={rows
          .slice(0, 50)
          .filter((r) => can(manager, "certificates.delete", r.committeeId))
          .map((r) => r.id)}
      />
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
