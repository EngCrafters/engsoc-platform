"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  emailLabel,
  KIND_LABELS,
  STATUS_LABELS,
  STATUS_TONE,
} from "@/lib/certificates/labels";
import type { CertificateRow } from "@/lib/certificates/server";
import {
  DeleteCertificatesDialog,
  outcomeText,
  type DeletionTarget,
} from "./delete-dialog";

const format = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "—";

export type IssuedFilter = {
  status: string;
  kind: string;
  search: string;
  batch: string | null;
  event: string | null;
};

/**
 * The issued list's table (ADR 0033), with permanent deletion for holders of
 * certificates.delete (ADR 0048): a row's menu, chosen rows, or everything the filters select.
 */
export function IssuedTable({
  rows,
  total,
  filter,
  deletable,
}: {
  rows: CertificateRow[];
  total: number;
  filter: IssuedFilter;
  /** Rows the account may delete (certificates.delete in their scope). */
  deletable: string[];
}) {
  const router = useRouter();
  const allowed = useMemo(() => new Set(deletable), [deletable]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [everything, setEverything] = useState(false);
  const [pending, setPending] = useState<{
    target: DeletionTarget;
    count: number;
    number?: string;
  } | null>(null);
  const canDelete = allowed.size > 0;
  const onPage = rows.filter((r) => allowed.has(r.id));
  const allOnPage =
    onPage.length > 0 && onPage.every((r) => selected.has(r.id));
  const toggle = (id: string) => {
    setEverything(false);
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const selectedCount = everything ? total : selected.size;
  const askBulk = () =>
    setPending(
      everything
        ? { target: { filter, expected: total }, count: total }
        : {
            target: { ids: [...selected] },
            count: selected.size,
            number:
              selected.size === 1
                ? rows.find((r) => selected.has(r.id))?.number
                : undefined,
          }
    );
  return (
    <>
      {canDelete && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2 text-sm"
          aria-label="Selected certificates"
        >
          <span aria-live="polite">
            {selectedCount
              ? `${selectedCount} selected${everything ? " (everything matching the filters)" : ""}`
              : "Select certificates to delete them permanently."}
          </span>
          {allOnPage && !everything && total > onPage.length ? (
            total <= 1000 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setEverything(true)}
              >
                Select all {total} matching the filters
              </Button>
            ) : (
              <span className="text-muted-foreground">
                More than 1,000 match: narrow the filters to select them all.
              </span>
            )
          ) : null}
          {selectedCount ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSelected(new Set());
                  setEverything(false);
                }}
              >
                Clear
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={askBulk}
              >
                <Trash2 data-icon="inline-start" aria-hidden="true" />
                Delete permanently
              </Button>
            </>
          ) : null}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/40">
            <tr>
              {canDelete && (
                <th className="w-8 p-3">
                  <input
                    type="checkbox"
                    aria-label="Select every certificate on this page you may delete"
                    checked={allOnPage}
                    disabled={!onPage.length}
                    onChange={() => {
                      setEverything(false);
                      setSelected(
                        allOnPage ? new Set() : new Set(onPage.map((r) => r.id))
                      );
                    }}
                  />
                </th>
              )}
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
              <th className="p-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                className="border-b last:border-0"
                data-state={
                  everything || selected.has(r.id) ? "selected" : undefined
                }
              >
                {canDelete && (
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.number}`}
                      checked={
                        allowed.has(r.id) && (everything || selected.has(r.id))
                      }
                      disabled={!allowed.has(r.id) || everything}
                      onChange={() => toggle(r.id)}
                    />
                  </td>
                )}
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
                  {KIND_LABELS[r.kind] ?? r.kind}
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
                <td className="p-3 text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Actions for ${r.number}`}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-52">
                      <DropdownMenuItem asChild>
                        <Link href={`/admin/certificates/issued/${r.id}`}>
                          Open (download, revoke, reissue)
                        </Link>
                      </DropdownMenuItem>
                      {allowed.has(r.id) ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() =>
                              setPending({
                                target: { ids: [r.id] },
                                count: 1,
                                number: r.number,
                              })
                            }
                          >
                            <Trash2 aria-hidden="true" />
                            Delete permanently
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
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
      {pending ? (
        <DeleteCertificatesDialog
          open
          onOpenChange={(open) => (open ? null : setPending(null))}
          target={pending.target}
          count={pending.count}
          number={pending.number}
          onDeleted={(outcome) => {
            const text = outcomeText(outcome);
            if (outcome.skipped.length) toast.warning(text);
            else toast.success(text);
            setSelected(new Set());
            setEverything(false);
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}
