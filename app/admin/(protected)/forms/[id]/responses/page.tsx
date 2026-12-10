import Link from "next/link";
import { ClipboardList } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { ErrorState } from "@/components/admin/error-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import {
  formGet,
  formResponses,
  type ResponseFilter,
} from "@/lib/forms/server";
import { STATUS_LABELS } from "@/lib/forms/types";
import { ResponsesClient } from "./responses-client";

export const dynamic = "force-dynamic";

const PAGE = 50;
const STATUSES = [
  "active",
  "pending",
  "confirmed",
  "waitlisted",
  "rejected",
  "withdrawn",
  "all",
] as const;
const select =
  "h-9 rounded-md border border-input bg-background px-3 text-sm shadow-xs";

/** A form's responses (ADR 0046): filter, search, sort, select, review and export. */
export default async function FormResponsesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const actor = await requireAnyPermission("forms.responses");
  const { id } = await params;
  if (!actor || !isUuid(id))
    return (
      <ErrorState
        title="Responses need the View responses permission"
        description="It is assigned under Administration → Permissions."
      />
    );
  const q = await searchParams;
  const status = STATUSES.includes(q.status as (typeof STATUSES)[number])
    ? (q.status as string)
    : "active";
  const participation =
    q.participation === "team" || q.participation === "individual"
      ? q.participation
      : "";
  const sort = q.sort === "oldest" || q.sort === "name" ? q.sort : "newest";
  const page = Math.max(
    0,
    Math.min(2000, Number.parseInt(q.page ?? "0", 10) || 0)
  );
  const filter: ResponseFilter = {
    status,
    participation: participation || undefined,
    search: q.search?.slice(0, 100) || undefined,
    sort,
    offset: page * PAGE,
    limit: PAGE,
  };
  let data: Awaited<ReturnType<typeof formResponses>> | null = null;
  let form: Awaited<ReturnType<typeof formGet>>["form"] = undefined;
  try {
    [data, { form }] = await Promise.all([
      formResponses(actor.userId, id, filter),
      formGet(actor.userId, id),
    ]);
  } catch (error) {
    logServerError("form_responses_failed", error);
  }
  if (!data || data.code !== "SUCCESS" || !form)
    return (
      <ErrorState
        title="Responses are unavailable"
        description="They could not be loaded, or they are outside your access."
      />
    );
  const counts = data.counts!;
  const total = data.total ?? 0;
  const href = (patch: Record<string, string>) => {
    const p = new URLSearchParams({
      status,
      ...(participation ? { participation } : {}),
      ...(filter.search ? { search: filter.search } : {}),
      sort,
      ...patch,
    });
    return `/admin/forms/${id}/responses?${p}`;
  };
  // The first person on the waitlist (the only one who can be promoted), when that list is shown.
  const firstWaitlisted =
    (data.responses ?? [])
      .filter((r) => r.status === "waitlisted")
      .sort((a, b) => a.registeredAt.localeCompare(b.registeredAt))[0]?.id ??
    null;
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label="Response status" className="flex flex-wrap gap-1">
        {STATUSES.map((s) => {
          const n =
            s === "active"
              ? counts.pending + counts.confirmed + counts.waitlisted
              : s === "all"
                ? counts.all
                : counts[s];
          return (
            <Button
              key={s}
              asChild
              size="sm"
              variant={status === s ? "secondary" : "ghost"}
            >
              <Link
                href={href({ status: s, page: "0" })}
                aria-current={status === s ? "page" : undefined}
              >
                {s === "active"
                  ? "Active"
                  : s === "all"
                    ? "All"
                    : STATUS_LABELS[s]}{" "}
                ({n})
              </Link>
            </Button>
          );
        })}
      </nav>
      <form role="search" className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="status" value={status} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="r-search">Search</Label>
          <Input
            id="r-search"
            name="search"
            defaultValue={filter.search ?? ""}
            placeholder="Name, email or team"
          />
        </div>
        {form.participation !== "individual" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="r-participation">Entries</Label>
            <select
              id="r-participation"
              name="participation"
              className={select}
              defaultValue={participation}
            >
              <option value="">Individuals and teams</option>
              <option value="individual">Individuals</option>
              <option value="team">Teams</option>
            </select>
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="r-sort">Order</Label>
          <select
            id="r-sort"
            name="sort"
            className={select}
            defaultValue={sort}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">By name</option>
          </select>
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
      </form>
      {data.responses?.length ? (
        <ResponsesClient
          formId={id}
          responses={data.responses}
          versions={data.versions ?? {}}
          latest={form.published}
          canReview={form.abilities.review}
          canExport={form.abilities.export}
          showTeam={form.participation !== "individual"}
          firstWaitlisted={
            status === "waitlisted" || status === "active" || status === "all"
              ? firstWaitlisted
              : null
          }
          filters={{ status, participation }}
        />
      ) : (
        <EmptyState
          icon={ClipboardList}
          title="No responses here"
          description={
            counts.all
              ? "Nothing matches these filters."
              : "Nobody has registered yet."
          }
        />
      )}
      {total > PAGE ? (
        <nav
          aria-label="Pages"
          className="flex items-center justify-between text-sm"
        >
          <span>
            {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}
          </span>
          <div className="flex gap-2">
            {page > 0 ? (
              <Button asChild size="sm" variant="outline">
                <Link href={href({ page: String(page - 1) })}>Previous</Link>
              </Button>
            ) : null}
            {(page + 1) * PAGE < total ? (
              <Button asChild size="sm" variant="outline">
                <Link href={href({ page: String(page + 1) })}>Next</Link>
              </Button>
            ) : null}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
