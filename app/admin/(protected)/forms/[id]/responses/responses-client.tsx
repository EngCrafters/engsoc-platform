"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  answerText,
  isQuestion,
  localized,
  type Structure,
} from "@/lib/forms/structure";
import {
  STATUS_LABELS,
  type FormResponse,
  type RegistrationStatus,
  type ReviewDecision,
  type WaitlistHead,
} from "@/lib/forms/types";
import { promoteAction, reviewAction } from "../../actions";

const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(iso));

const STATUS_VARIANT: Record<
  RegistrationStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  confirmed: "default",
  waitlisted: "secondary",
  pending: "outline",
  rejected: "destructive",
  withdrawn: "outline",
  superseded: "outline",
};

/** Promotes the head of the waitlist, after the organizer confirms having reached the person. */
function usePromote(formId: string) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const promote = (registration: string, name: string) => {
    if (
      !window.confirm(
        `Promote ${name} from the waitlist? Confirm you have reached them first.`
      )
    )
      return;
    start(async () => {
      const result = await promoteAction(formId, registration);
      if (!result.ok) return void toast.error(result.message);
      toast.success(result.message);
      router.refresh();
    });
  };
  return { busy, promote };
}

/** The first person on the waitlist, whatever page or filter the list shows (ADR 0047). */
export function NextWaitlisted({
  formId,
  next,
}: {
  formId: string;
  next: WaitlistHead;
}) {
  const { busy, promote } = usePromote(formId);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
      <span>
        Next on the waitlist:{" "}
        <Link
          className="font-medium underline"
          href={`/admin/forms/${formId}/responses/${next.id}`}
        >
          {next.name}
        </Link>
        , since {when(next.registeredAt)}.
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => promote(next.id, next.name)}
      >
        Promote
      </Button>
    </div>
  );
}

export function ResponsesClient({
  formId,
  responses,
  versions,
  latest,
  canReview,
  canExport,
  showTeam,
  firstWaitlisted,
  filters,
}: {
  formId: string;
  responses: FormResponse[];
  versions: Record<string, Structure>;
  latest: Structure | null;
  canReview: boolean;
  canExport: boolean;
  showTeam: boolean;
  firstWaitlisted: string | null;
  filters: { status: string; participation: string };
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reviewing, start] = useTransition();
  const { busy: promoting, promote } = usePromote(formId);
  const busy = reviewing || promoting;
  const columns = (latest?.items ?? [])
    .filter((i) => isQuestion(i.type) && i.type !== "file")
    .slice(0, 3);
  const all =
    responses.length > 0 && responses.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  function review(decision: ReviewDecision) {
    const ids = [...selected];
    if (
      decision === "reject" &&
      !window.confirm(
        `Reject ${ids.length} response${ids.length === 1 ? "" : "s"}?`
      )
    )
      return;
    start(async () => {
      const result = await reviewAction(formId, ids, decision);
      if (!result.ok) return void toast.error(result.message);
      toast.success(result.message);
      setSelected(new Set());
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {(canReview || canExport) && responses.length ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2"
          aria-label="Selected responses"
        >
          <span className="text-sm">
            {selected.size
              ? `${selected.size} selected`
              : "Select responses to act on them."}
          </span>
          {canReview ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={busy || !selected.size}
                onClick={() => review("approve")}
              >
                Accept
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !selected.size}
                onClick={() => review("reject")}
              >
                Reject
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !selected.size}
                onClick={() => review("complete")}
              >
                Mark completed
              </Button>
            </>
          ) : null}
          {canExport ? (
            <form
              method="post"
              action={`/admin/forms/${formId}/responses/export`}
              className="flex gap-2"
            >
              {[...selected].map((id) => (
                <input key={id} type="hidden" name="ids" value={id} />
              ))}
              <input type="hidden" name="status" value={filters.status} />
              <input
                type="hidden"
                name="participation"
                value={filters.participation}
              />
              <Button
                type="submit"
                name="format"
                value="csv"
                size="sm"
                variant="outline"
              >
                {selected.size ? "Export selected (CSV)" : "Export all (CSV)"}
              </Button>
              <Button
                type="submit"
                name="format"
                value="xlsx"
                size="sm"
                variant="outline"
              >
                {selected.size
                  ? "Export selected (Excel)"
                  : "Export all (Excel)"}
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <input
                  type="checkbox"
                  aria-label="Select every response on this page"
                  checked={all}
                  onChange={() =>
                    setSelected(
                      all ? new Set() : new Set(responses.map((r) => r.id))
                    )
                  }
                />
              </TableHead>
              <TableHead>Registrant</TableHead>
              <TableHead>Submitted</TableHead>
              <TableHead>Status</TableHead>
              {showTeam ? <TableHead>Team</TableHead> : null}
              {columns.map((c) => (
                <TableHead key={c.id} className="max-w-48 truncate">
                  {localized(c.label, "en")}
                </TableHead>
              ))}
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {responses.map((r) => {
              const own = versions[String(r.formVersion)];
              return (
                <TableRow
                  key={r.id}
                  data-state={selected.has(r.id) ? "selected" : undefined}
                >
                  <TableCell>
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.name}`}
                      checked={selected.has(r.id)}
                      onChange={() => toggle(r.id)}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium">{r.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {r.email}
                        {r.member ? " · member" : ""}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm">
                    {when(r.registeredAt)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[r.status]}>
                      {STATUS_LABELS[r.status]}
                    </Badge>
                    {r.attended ? (
                      <Badge variant="secondary" className="ms-1">
                        Attended
                      </Badge>
                    ) : null}
                    {r.completedAt ? (
                      <Badge variant="secondary" className="ms-1">
                        Completed
                      </Badge>
                    ) : null}
                  </TableCell>
                  {showTeam ? (
                    <TableCell className="text-sm">
                      {r.team
                        ? `${r.team.name} (${r.team.members.length + 1})`
                        : "Individual"}
                    </TableCell>
                  ) : null}
                  {columns.map((c) => (
                    <TableCell key={c.id} className="max-w-48 truncate text-sm">
                      {answerText(
                        own?.items.find((i) => i.id === c.id) ?? c,
                        r.answers[c.id],
                        "en"
                      )}
                    </TableCell>
                  ))}
                  <TableCell className="whitespace-nowrap">
                    <Button asChild size="sm" variant="ghost">
                      <Link href={`/admin/forms/${formId}/responses/${r.id}`}>
                        View
                      </Link>
                    </Button>
                    {canReview && r.id === firstWaitlisted ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => promote(r.id, r.name)}
                      >
                        Promote
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
