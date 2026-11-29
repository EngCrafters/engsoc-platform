import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { AdminPageHeader } from "@/components/admin/page-header";
import { CATEGORIES } from "@/lib/certificates/design";
import { STATUS_TONE } from "@/lib/certificates/labels";
import { templatesList, type TemplateSummary } from "@/lib/certificates/server";
import { NewTemplate } from "./new-template";

const CATEGORY = Object.fromEntries(CATEGORIES) as Record<string, string>;

/** The Template Studio's library: committee and Society templates (ADR 0033). */
export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const [manager, params] = await Promise.all([
    getManagerContext(),
    searchParams,
  ]);
  if (manager.kind !== "manager") return null;
  const status = ["draft", "published", "archived"].includes(
    params.status ?? ""
  )
    ? params.status!
    : "all";
  const search = (params.q ?? "").slice(0, 120);
  const data = await templatesList(manager.userId, status, search);
  const templates = (
    data.code === "SUCCESS" ? data.templates : []
  ) as TemplateSummary[];
  const owners =
    data.code === "SUCCESS"
      ? [
          ...(data.canGlobal
            ? [{ id: "", name: "The Society (all committees)" }]
            : []),
          ...(data.committees as { id: string; name: string }[]),
        ]
      : [];
  return (
    <>
      <AdminPageHeader
        title="Template Studio"
        description="Design certificates with the drag-and-drop studio. Publish a template to issue certificates with it; editing it later never changes certificates already issued."
      />
      {owners.length > 0 && (
        <NewTemplate owners={owners} teams={data.teams ?? []} />
      )}
      <form className="flex flex-wrap items-end gap-3" role="search">
        <div className="grid gap-1">
          <label htmlFor="tpl-q" className="text-sm font-medium">
            Search templates
          </label>
          <input
            id="tpl-q"
            name="q"
            defaultValue={search}
            maxLength={120}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor="tpl-status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="tpl-status"
            name="status"
            defaultValue={status}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="all">Drafts and published</option>
            <option value="published">Published</option>
            <option value="draft">Drafts</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <button type="submit" className="h-9 rounded-md border px-3 text-sm">
          Apply
        </button>
      </form>
      {templates.length === 0 ? (
        <p className="rounded-lg border p-6 text-sm text-muted-foreground">
          No templates here yet.
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <li
              key={t.id}
              className="flex flex-col overflow-hidden rounded-lg border"
            >
              <Link
                href={`/admin/certificates/templates/${t.id}`}
                className="block bg-muted/40 p-3"
              >
                {/* A server-rendered PNG of the template with sample values. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/admin/certificates/templates/${t.id}/thumbnail?r=${t.revision}`}
                  alt={`Preview of ${t.name}`}
                  loading="lazy"
                  className="mx-auto max-h-48 w-auto bg-white shadow-sm"
                />
              </Link>
              <div className="grid gap-1 p-4">
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={`/admin/certificates/templates/${t.id}`}
                    className="font-medium hover:underline"
                    dir="auto"
                  >
                    {t.name}
                  </Link>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATUS_TONE[t.status]}`}
                  >
                    {t.status === "published"
                      ? `Published v${t.publishedVersion}`
                      : t.status[0].toUpperCase() + t.status.slice(1)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {CATEGORY[t.category]} ·{" "}
                  {t.committee
                    ? `${t.committee}${t.team ? ` · ${t.team}` : ""}`
                    : "Society template"}
                  {t.draftChanged && t.status === "published"
                    ? " · unpublished changes"
                    : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
