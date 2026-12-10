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
import { requireAnyPermission } from "@/lib/administration/access";
import { canAny } from "@/lib/auth/permissions";
import { logServerError } from "@/lib/api/log";
import { formMessage } from "@/lib/forms/messages";
import { ownerOptions } from "@/lib/forms/owners";
import { templatesList } from "@/lib/forms/server";
import { isQuestion } from "@/lib/forms/structure";
import { TEMPLATE_CATEGORIES, type FormTemplate } from "@/lib/forms/types";
import { createTemplateAction } from "../actions";
import { TemplateActions } from "./template-actions";

export const dynamic = "force-dynamic";

const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";
const CATEGORY = Object.fromEntries(
  TEMPLATE_CATEGORIES.map((c) => [c.value, c.label])
);

/** The registration template library (ADR 0046): starters and the Society's and committees' own. */
export default async function TemplatesPage({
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
        title="Registration templates need a forms permission"
        description="Form permissions are assigned under Administration → Permissions."
      />
    );
  const q = await searchParams;
  const manager = canAny(actor, "forms.templates");
  const status = ["usable", "all", "draft", "published", "archived"].includes(
    q.status ?? ""
  )
    ? q.status!
    : manager
      ? "all"
      : "usable";
  let templates: FormTemplate[] | null = null;
  try {
    const result = await templatesList(actor.userId, {
      status,
      category: q.category && CATEGORY[q.category] ? q.category : undefined,
      search: q.search?.slice(0, 100) || undefined,
    });
    if (result.code === "SUCCESS") templates = result.templates ?? [];
  } catch (error) {
    logServerError("form_templates_failed", error);
  }
  if (!templates)
    return (
      <ErrorState
        title="Templates are unavailable"
        description="They could not be loaded. Migration 0057 is required."
      />
    );
  const owners = ownerOptions(actor, "forms.templates");
  const createOwners = ownerOptions(actor, "forms.create");
  const error = q.error ? formMessage(q.error) : null;
  return (
    <section aria-labelledby="templates-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="templates-title"
        title="Registration templates"
        description="Start forms from a template: its questions, logic and registration settings are copied into the new form, which keeps no link to the template."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/forms">Back to forms</Link>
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
              Or save any form as a template from its settings.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              action={createTemplateAction}
              className="grid gap-4 md:grid-cols-4"
            >
              <div className="flex flex-col gap-2 md:col-span-2">
                <Label htmlFor="nt-name">Name</Label>
                <Input
                  id="nt-name"
                  name="name"
                  required
                  maxLength={120}
                  placeholder="Hackathon team entry"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="nt-category">Category</Label>
                <select
                  id="nt-category"
                  name="category"
                  className={select}
                  defaultValue="general"
                >
                  {TEMPLATE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="nt-owner">Owner</Label>
                <select id="nt-owner" name="owner" className={select}>
                  {owners.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-4">
                <Button type="submit">Create and edit</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}
      <form role="search" className="grid gap-3 md:grid-cols-4">
        <div className="flex flex-col gap-2 md:col-span-2">
          <Label htmlFor="ts-search">Search</Label>
          <Input
            id="ts-search"
            name="search"
            defaultValue={q.search ?? ""}
            placeholder="Name or description"
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ts-category">Category</Label>
          <select
            id="ts-category"
            name="category"
            className={select}
            defaultValue={q.category ?? ""}
          >
            <option value="">Any</option>
            {TEMPLATE_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="ts-status">Status</Label>
          <select
            id="ts-status"
            name="status"
            className={select}
            defaultValue={status}
          >
            <option value="usable">Published</option>
            {manager ? (
              <>
                <option value="all">All</option>
                <option value="draft">Drafts</option>
                <option value="archived">Archived</option>
              </>
            ) : null}
          </select>
        </div>
        <div className="md:col-span-4">
          <Button type="submit" variant="outline">
            Apply
          </Button>
        </div>
      </form>
      {templates.length ? (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => (
            <li key={t.id}>
              <Card className="h-full">
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    {t.name}
                    {t.builtIn ? (
                      <Badge variant="secondary">Starter</Badge>
                    ) : null}
                    {t.status !== "published" ? (
                      <Badge variant="outline">
                        {t.status === "draft" ? "Draft" : "Archived"}
                      </Badge>
                    ) : null}
                  </CardTitle>
                  <CardDescription>
                    {t.description || "No description."}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <p className="text-xs text-muted-foreground">
                    {CATEGORY[t.category]} ·{" "}
                    {t.structure.items.filter((i) => isQuestion(i.type)).length}{" "}
                    questions ·{" "}
                    {t.settings.acceptance === "manual"
                      ? "reviewed"
                      : "automatic acceptance"}
                    {t.settings.participation &&
                    t.settings.participation !== "individual"
                      ? " · teams"
                      : ""}{" "}
                    · {t.committee ?? "The Society"}
                  </p>
                  <TemplateActions
                    template={t}
                    owners={owners}
                    canUse={createOwners.length > 0}
                  />
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={LayoutTemplate}
          title="No templates here"
          description="Change the filters, or create one."
        />
      )}
    </section>
  );
}
