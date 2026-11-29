import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { AdminPageHeader } from "@/components/admin/page-header";
import { describeCertificateAction } from "@/lib/certificates/labels";
import { history } from "@/lib/certificates/server";

const PAGE = 50;
const format = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(iso));

/** The certificate audit history in the actor's scope, newest first (ADR 0033). */
export default async function CertificateHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const [manager, p] = await Promise.all([getManagerContext(), searchParams]);
  if (manager.kind !== "manager") return null;
  const offset = Math.max(
    0,
    Math.min(100000, Number.parseInt(p.offset ?? "0", 10) || 0)
  );
  const data = await history(manager.userId, offset, PAGE + 1);
  const rows = (data.code === "SUCCESS" ? data.rows : []) as {
    id: string;
    occurredAt: string;
    action: string;
    details: Record<string, unknown>;
    committee: string | null;
    actor: string | null;
  }[];
  return (
    <>
      <AdminPageHeader
        title="Certificate history"
        description="Every template change, issuance, revocation, reissue, resend and setting change, with who did it."
      />
      {data.code !== "SUCCESS" ? (
        <p className="rounded-lg border p-4 text-sm">
          The history is not available to your account.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{data.total} entries</p>
          <ol className="grid gap-2 rounded-lg border p-5 text-sm">
            {rows.slice(0, PAGE).map((r) => (
              <li
                key={r.id}
                className="grid gap-0.5 border-b pb-2 last:border-0"
              >
                <span dir="auto">
                  {describeCertificateAction(r.action, r.details)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {format(r.occurredAt)} · {r.actor ?? "automatic"} ·{" "}
                  {r.committee ?? "Society"}
                </span>
              </li>
            ))}
            {!rows.length && (
              <li className="text-muted-foreground">Nothing yet.</li>
            )}
          </ol>
          <div className="flex gap-2">
            {offset > 0 && (
              <Link
                href={`?offset=${Math.max(0, offset - PAGE)}`}
                className="rounded-md border px-3 py-1.5 text-sm"
              >
                Newer
              </Link>
            )}
            {rows.length > PAGE && (
              <Link
                href={`?offset=${offset + PAGE}`}
                className="rounded-md border px-3 py-1.5 text-sm"
              >
                Older
              </Link>
            )}
          </div>
        </>
      )}
    </>
  );
}
