import Link from "next/link";
import { LayoutTemplate } from "lucide-react";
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
import { can } from "@/lib/auth/permissions";
import { EMAIL_PERMISSIONS, filterOptions } from "@/lib/email/server";
import {
  listTemplates,
  TEMPLATE_MESSAGES,
  type TemplateFilter,
  type TemplatePurpose,
  type TemplateRow,
} from "@/lib/email/templates";
import { createTemplateAction } from "./actions";
import { PURPOSE_LABELS, TEMPLATE_STATUS_LABELS, ownerOptions } from "./labels";

export const dynamic = "force-dynamic";

const STATUSES = ["active", "draft", "published", "archived", "all"] as const;
const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";

/**
 * The template library (ADR 0041): Society, committee and team templates the person can see, by
 * status, purpose and owner, with search. Filters never need a search term.
 */
export default async function TemplateLibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const actor = await requireAnyPermission(...EMAIL_PERMISSIONS);
  if (!actor)
    return (
      <ErrorState
        title="The Template Studio needs an Email Centre permission"
        description="Template permissions are assigned under Administration → Permissions."
      />
    );
  const params = await searchParams;
  const filter: TemplateFilter = {
    search: params.search?.slice(0, 100) || undefined,
    status: STATUSES.includes(params.status as (typeof STATUSES)[number])
      ? (params.status as TemplateFilter["status"])
      : "active",
    purpose:
      params.purpose && params.purpose in PURPOSE_LABELS
        ? (params.purpose as TemplatePurpose)
        : undefined,
    owner: params.owner || undefined,
  };
  let templates: TemplateRow[] | null = null;
  let committees: {
    id: string;
    name: string;
    teams?: { id: string; name: string }[];
  }[] = [];
  try {
    const [list, options] = await Promise.all([
      listTemplates(actor.userId, filter),
      filterOptions(actor.userId),
    ]);
    if (list.code === "SUCCESS") templates = list.templates ?? [];
    if (options.code === "SUCCESS")
      committees =
        (options as { committees?: typeof committees }).committees ?? [];
  } catch (error) {
    logServerError("email_template_library_failed", error);
  }
  if (!templates)
    return (
      <ErrorState
        title="The Template Studio is unavailable"
        description="Its templates could not be loaded. Migration 0051 is required."
      />
    );
  const owners = ownerOptions(
    can(actor, "email.manage"),
    actor.access.permissions["email.templates"],
    committees
  );
  const error = params.error
    ? (TEMPLATE_MESSAGES[params.error] ?? TEMPLATE_MESSAGES.SERVER_ERROR)
    : null;

  return (
    <section aria-labelledby="templates-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="templates-title"
        title="Email templates"
        description="Design professional emails once and reuse them for announcements, events, membership, projects and certificates. Published versions never change: edit the draft and publish again."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/communications/email">
              Back to the Email Centre
            </Link>
          </Button>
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
            <CardTitle>New template</CardTitle>
            <CardDescription>
              A designed template starts with a logo header and a message you
              can build on. A plain template keeps the simple formatted text.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              action={createTemplateAction}
              className="grid gap-4 md:grid-cols-4"
            >
              <div className="flex flex-col gap-2 md:col-span-2">
                <Label htmlFor="new-name">Name</Label>
                <Input
                  id="new-name"
                  name="name"
                  required
                  maxLength={120}
                  placeholder="Workshop invitation"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-purpose">Purpose</Label>
                <select
                  id="new-purpose"
                  name="purpose"
                  className={select}
                  defaultValue="general"
                >
                  {Object.entries(PURPOSE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-kind">Kind</Label>
                <select
                  id="new-kind"
                  name="kind"
                  className={select}
                  defaultValue="designed"
                >
                  <option value="designed">Designed (blocks)</option>
                  <option value="plain">Plain text</option>
                </select>
              </div>
              <div className="flex flex-col gap-2 md:col-span-3">
                <Label htmlFor="new-owner">Owner</Label>
                <select id="new-owner" name="owner" className={select}>
                  {owners.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <Button type="submit" className="w-full">
                  Create and open
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Library</CardTitle>
          <CardDescription>
            Society templates are open to every Email Centre user; committee and
            team templates to the people who work with that committee.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form className="grid gap-3 md:grid-cols-5" role="search">
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="t-search">Search</Label>
              <Input
                id="t-search"
                name="search"
                defaultValue={filter.search ?? ""}
                placeholder="Name or description"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="t-status">Status</Label>
              <select
                id="t-status"
                name="status"
                className={select}
                defaultValue={filter.status}
              >
                <option value="active">Drafts and published</option>
                <option value="draft">Drafts</option>
                <option value="published">Published</option>
                <option value="archived">Archived</option>
                <option value="all">All</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="t-purpose">Purpose</Label>
              <select
                id="t-purpose"
                name="purpose"
                className={select}
                defaultValue={filter.purpose ?? ""}
              >
                <option value="">Any purpose</option>
                {Object.entries(PURPOSE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="t-owner">Owner</Label>
              <select
                id="t-owner"
                name="owner"
                className={select}
                defaultValue={filter.owner ?? ""}
              >
                <option value="">Any owner</option>
                <option value="society">The Society</option>
                {committees.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2 md:col-span-5">
              <Button type="submit" variant="secondary">
                Apply
              </Button>
              <Button asChild variant="ghost">
                <Link href="/admin/communications/email/templates">Clear</Link>
              </Button>
            </div>
          </form>

          {templates.length === 0 ? (
            <EmptyState
              icon={LayoutTemplate}
              title="No templates match"
              description="Change the filters, or create a template above."
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Template</TableHead>
                  <TableHead>Purpose</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {templates.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell>
                      <Link
                        href={`/admin/communications/email/templates/${t.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {t.name}
                      </Link>
                      {t.description ? (
                        <p className="text-xs text-muted-foreground">
                          {t.description}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {PURPOSE_LABELS[t.purpose]}
                      {t.kind === "plain" ? (
                        <span className="text-xs text-muted-foreground">
                          {" "}
                          · plain
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {t.committee
                        ? t.team
                          ? `${t.committee} → ${t.team}`
                          : t.committee
                        : "The Society"}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <Badge
                          variant={
                            t.status === "published" ? "default" : "secondary"
                          }
                        >
                          {TEMPLATE_STATUS_LABELS[t.status]}
                          {t.status === "published" && t.publishedVersion
                            ? ` · v${t.publishedVersion}`
                            : ""}
                        </Badge>
                        {t.changed ? (
                          <Badge variant="outline">Unpublished changes</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {new Date(t.updatedAt).toLocaleDateString("en-GB", {
                        timeZone: "Asia/Muscat",
                        dateStyle: "medium",
                      })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
