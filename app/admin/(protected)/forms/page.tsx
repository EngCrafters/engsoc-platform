import Link from "next/link";
import { ClipboardList, FileInput } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { EmptyState } from "@/components/admin/empty-state";
import { ErrorState } from "@/components/admin/error-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { formMessage } from "@/lib/forms/messages";
import { ownerOptions } from "@/lib/forms/owners";
import { formsList, templatesList, type FormFilter } from "@/lib/forms/server";
import { localized } from "@/lib/forms/structure";
import {
  FORM_STATUS_LABELS,
  type FormSummary,
  type FormTemplate,
} from "@/lib/forms/types";
import { publicProjects } from "@/lib/projects/server";
import { createFormAction } from "./actions";

export const dynamic = "force-dynamic";

const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";
const PAGE = 30;
const LINK = {
  event: "Event",
  project: "Project",
  standalone: "Standalone",
} as const;

/**
 * Registration forms (ADR 0046): every form the person may see, events' forms included, with
 * filters; a new standalone or project form, blank or from a template.
 */
export default async function FormsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const actor = await requireAnyPermission(
    "forms.view",
    "forms.create",
    "forms.templates"
  );
  if (!actor)
    return (
      <ErrorState
        title="Registration forms need a forms permission"
        description="Form permissions are assigned under Administration → Permissions."
      />
    );
  const q = await searchParams;
  const page = Math.max(0, Number.parseInt(q.page ?? "0", 10) || 0);
  const filter: FormFilter = {
    search: q.search?.slice(0, 100) || undefined,
    status: [
      "active",
      "all",
      "draft",
      "published",
      "closed",
      "archived",
    ].includes(q.status ?? "")
      ? q.status
      : "active",
    link:
      (["event", "project", "standalone"] as const).find((l) => l === q.link) ??
      "",
    offset: page * PAGE,
    limit: PAGE,
  };
  let forms: FormSummary[] | null = null;
  let total = 0;
  let templates: FormTemplate[] = [];
  let projects: { id: string; title: string }[] = [];
  try {
    const [list, library, published] = await Promise.all([
      formsList(actor.userId, filter),
      templatesList(actor.userId, { status: "usable" }),
      publicProjects(null, 0).catch(() => null),
    ]);
    if (list.code === "SUCCESS") {
      forms = list.forms ?? [];
      total = list.total ?? 0;
    } else if (list.code === "FORBIDDEN") forms = [];
    if (library.code === "SUCCESS") templates = library.templates ?? [];
    if (published?.code === "SUCCESS")
      projects = published.projects.map((p) => ({
        id: p.id,
        title: localized(p.content.title, "en") || "Untitled project",
      }));
  } catch (error) {
    logServerError("forms_list_failed", error);
  }
  if (!forms)
    return (
      <ErrorState
        title="Registration forms are unavailable"
        description="They could not be loaded. Migration 0057 is required."
      />
    );
  const owners = ownerOptions(actor, "forms.create");
  const error = q.error ? formMessage(q.error) : null;
  const href = (patch: Record<string, string>) =>
    `/admin/forms?${new URLSearchParams({ ...(filter.search ? { search: filter.search } : {}), status: filter.status ?? "active", ...(filter.link ? { link: filter.link } : {}), ...patch })}`;

  return (
    <section aria-labelledby="forms-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="forms-title"
        title="Registration forms"
        description="Build a form once, link it to an event or a project or let it stand alone, and work with its responses here. Every event has its own form."
        actions={
          <>
            {owners.length ? (
              <Button asChild variant="outline">
                <Link href="/admin/forms/import">
                  <FileInput aria-hidden="true" data-icon="inline-start" />
                  Import from Google Forms
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link href="/admin/forms/templates">Template library</Link>
            </Button>
          </>
        }
      />
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {owners.length ? (
        <Card>
          <CardHeader>
            <CardTitle>New form</CardTitle>
            <CardDescription>
              For an event, open its form from the event (or the list below).
              Start blank or from a template; you can change everything
              afterwards. Already have it in Google Forms?{" "}
              <Link
                href="/admin/forms/import"
                className="font-medium text-foreground underline underline-offset-4"
              >
                Import from Google Forms
              </Link>
              .
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              action={createFormAction}
              className="grid gap-4 md:grid-cols-6"
            >
              <div className="flex flex-col gap-2 md:col-span-2">
                <Label htmlFor="new-title">Title</Label>
                <Input
                  id="new-title"
                  name="title"
                  required
                  maxLength={200}
                  placeholder="Volunteer sign-up"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-language">Title language</Label>
                <select
                  id="new-language"
                  name="language"
                  className={select}
                  defaultValue="en"
                >
                  <option value="en">English</option>
                  <option value="ar">Arabic</option>
                </select>
              </div>
              <div className="flex flex-col gap-2 md:col-span-3">
                <Label htmlFor="new-template">Start from</Label>
                <select
                  id="new-template"
                  name="template"
                  className={select}
                  defaultValue={
                    templates.some((t) => t.id === q.template)
                      ? q.template
                      : (templates.find(
                          (t) => t.builtIn && t.name === "Blank Form"
                        )?.id ?? "")
                  }
                >
                  <option value="">Blank form</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.committee ? ` (${t.committee})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2 md:col-span-2">
                <Label htmlFor="new-owner">Owner</Label>
                <select id="new-owner" name="owner" className={select}>
                  {owners.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2 md:col-span-3">
                <Label htmlFor="new-project">Linked project (optional)</Label>
                <select
                  id="new-project"
                  name="project"
                  className={select}
                  defaultValue=""
                >
                  <option value="">None: a standalone form</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <Button type="submit" className="w-full">
                  Create and build
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Forms</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form role="search" className="grid gap-3 md:grid-cols-4">
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="f-search">Search</Label>
              <Input
                id="f-search"
                name="search"
                defaultValue={filter.search ?? ""}
                placeholder="Title, or the event's title"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="f-status">Status</Label>
              <select
                id="f-status"
                name="status"
                className={select}
                defaultValue={filter.status}
              >
                <option value="active">Not archived</option>
                <option value="draft">Drafts</option>
                <option value="published">Published</option>
                <option value="closed">Closed</option>
                <option value="archived">Archived</option>
                <option value="all">All</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="f-link">Linked to</Label>
              <select
                id="f-link"
                name="link"
                className={select}
                defaultValue={filter.link}
              >
                <option value="">Anything</option>
                <option value="event">Events</option>
                <option value="project">Projects</option>
                <option value="standalone">Nothing (standalone)</option>
              </select>
            </div>
            <div className="md:col-span-4">
              <Button type="submit" variant="outline">
                Apply
              </Button>
            </div>
          </form>
          {forms.length ? (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Form</TableHead>
                    <TableHead>Linked to</TableHead>
                    <TableHead>Owner</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-end">
                      Accepted · waitlist · pending
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {forms.map((f) => (
                    <TableRow key={f.id}>
                      <TableCell>
                        <Link
                          className="font-medium underline-offset-4 hover:underline"
                          href={`/admin/forms/${f.id}`}
                        >
                          {localized(f.title, "en") || "Untitled form"}
                        </Link>
                        {f.changed && f.status !== "draft" ? (
                          <Badge variant="outline" className="ms-2">
                            Unpublished changes
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-sm">
                        {LINK[f.context.kind]}
                      </TableCell>
                      <TableCell className="text-sm">
                        {f.committee ?? "The Society"}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            f.status === "published" ? "default" : "outline"
                          }
                        >
                          {FORM_STATUS_LABELS[f.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-end tabular-nums text-sm">
                        {f.state.confirmed}
                        {f.state.capacity ? `/${f.state.capacity}` : ""} ·{" "}
                        {f.state.waitlisted} · {f.state.pending}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <EmptyState
              icon={ClipboardList}
              title="No forms here"
              description="Create one above, or change the filters."
            />
          )}
          {total > PAGE ? (
            <nav
              aria-label="Pages"
              className="flex items-center justify-between text-sm"
            >
              <span>
                {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of{" "}
                {total}
              </span>
              <div className="flex gap-2">
                {page > 0 ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href={href({ page: String(page - 1) })}>
                      Previous
                    </Link>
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
        </CardContent>
      </Card>
    </section>
  );
}
