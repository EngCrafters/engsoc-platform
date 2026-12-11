import Link from "next/link";
import { AdminPageHeader } from "@/components/admin/page-header";
import { ErrorState } from "@/components/admin/error-state";
import { Button } from "@/components/ui/button";
import { isUuid, requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { googleConnection } from "@/lib/forms/import/oauth";
import { formMessage } from "@/lib/forms/messages";
import { ownerOptions } from "@/lib/forms/owners";
import { formImportContext } from "@/lib/forms/server";
import { localized } from "@/lib/forms/structure";
import { publicProjects } from "@/lib/projects/server";
import { ImportClient, type ImportTarget } from "./import-client";

export const dynamic = "force-dynamic";

const NOTICES: Record<string, { tone: "info" | "error"; text: string }> = {
  connected: {
    tone: "info",
    text: "Your Google account is connected for up to an hour. Paste the form's edit link to read it through Google.",
  },
  denied: {
    tone: "error",
    text: "Google access wasn't granted. Nothing was connected.",
  },
  expired: {
    tone: "error",
    text: "The Google sign-in took too long or was started in another window. Connect again.",
  },
  failed: {
    tone: "error",
    text: "Google couldn't be connected. Try again in a moment.",
  },
  scope: {
    tone: "error",
    text: "Google didn't grant access to your forms. Connect again and allow viewing your Google Forms.",
  },
  not_configured: {
    tone: "error",
    text: "Google accounts can't be connected here yet: the Google OAuth client isn't configured. Use the form's public link or a JSON export.",
  },
};

/**
 * Import from Google Forms (ADR 0052): read a Google Form from a link, a connected Google account
 * or a JSON export, review and edit what will be imported, and save it as a new draft form or
 * into an existing form's working copy.
 */
export default async function FormImportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const actor = await requireAnyPermission("forms.create", "forms.edit");
  if (!actor)
    return (
      <ErrorState
        title="Importing forms needs a forms permission"
        description="Creating or editing registration forms is assigned under Administration → Permissions."
      />
    );
  const q = await searchParams;
  const into = q.into && isUuid(q.into) ? q.into.toLowerCase() : null;
  let target: ImportTarget | null = null;
  if (into) {
    let code = "SERVER_ERROR";
    try {
      const context = await formImportContext(actor.userId, into);
      code = context.code;
      if (context.code === "SUCCESS" && context.form) {
        const form = context.form;
        if (form.status === "archived") code = "INVALID_TRANSITION";
        else
          target = {
            id: form.id,
            title: localized(form.title, "en") || "Untitled form",
            status: form.status,
            revision: form.revision,
            draft: form.draft,
            answered: context.answered ?? {},
            eventForm: form.context.kind === "event",
            hasRegistrations: form.hasRegistrations,
            participation: form.participation,
            teamMin: form.teamMin,
            teamMax: form.teamMax,
            phoneMode: form.state.phoneMode,
            titleEn: form.titleEn,
            titleAr: form.titleAr,
            descriptionEn: form.descriptionEn,
            descriptionAr: form.descriptionAr,
          };
      }
    } catch (error) {
      logServerError("form_import_context_failed", error);
    }
    if (!target)
      return (
        <ErrorState
          title="Questions can't be imported into this form"
          description={
            code === "INVALID_TRANSITION"
              ? "This form is archived. Restore it in its settings first."
              : formMessage(code)
          }
        />
      );
  }
  const owners = ownerOptions(actor, "forms.create");
  if (!target && !owners.length)
    return (
      <ErrorState
        title="Creating forms needs the forms.create permission"
        description="To import into a form you can edit, open the form's Questions tab and choose Import from Google Forms."
      />
    );
  let projects: { id: string; title: string }[] = [];
  if (!target) {
    const published = await publicProjects(null, 0).catch(() => null);
    if (published?.code === "SUCCESS")
      projects = published.projects.map((p) => ({
        id: p.id,
        title: localized(p.content.title, "en") || "Untitled project",
      }));
  }
  const google = await googleConnection(actor.userId);
  const notice = q.google ? (NOTICES[q.google] ?? null) : null;

  return (
    <section aria-labelledby="import-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="import-title"
        title="Import from Google Forms"
        description={
          target
            ? `Copy a Google Form's questions into “${target.title}”. Only the questions are copied — never Google's responses — and nothing is published until you publish the form.`
            : "Copy a Google Form's questions into a new registration form. Only the questions are copied — never Google's responses — and the new form starts as a draft."
        }
        actions={
          <Button asChild variant="outline">
            <Link
              href={target ? `/admin/forms/${target.id}/build` : "/admin/forms"}
            >
              {target ? "Back to the form" : "Back to forms"}
            </Link>
          </Button>
        }
      />
      <ImportClient
        target={target}
        owners={owners}
        projects={projects}
        google={google}
        notice={notice}
      />
    </section>
  );
}
