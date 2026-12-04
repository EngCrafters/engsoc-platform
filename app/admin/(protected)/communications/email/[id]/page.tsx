import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { ErrorState } from "@/components/admin/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isUuid, requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import {
  EMAIL_PERMISSIONS,
  filterOptions,
  getCampaign,
  listTemplates,
  memberNames,
  type CampaignDetail,
} from "@/lib/email/server";
import {
  listTemplates as listStudioTemplates,
  publishedTemplate,
} from "@/lib/email/templates";
import { emailConfiguration } from "@/lib/email/transport";
import { STATUS_LABELS } from "../labels";
import type { TemplateRow } from "../template-list";
import {
  Composer,
  type DesignedTemplate,
  type FilterOptions,
} from "./composer";
import { CampaignProgress } from "./campaign-progress";
import { DraftView } from "./draft-view";

export const dynamic = "force-dynamic";

/**
 * One message (ADR 0028). A draft opens in the editor for composers of its scope and read-only for
 * everyone else who can see it; a queued or sent message shows its progress, with Stop sending for
 * senders of its scope.
 */
export default async function EmailMessagePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, actor] = await Promise.all([
    params,
    requireAnyPermission(...EMAIL_PERMISSIONS),
  ]);
  if (!actor)
    return (
      <ErrorState
        title="The Email Centre needs an Email Centre permission"
        description="Viewing, composing, sending and templates are assigned under Administration → Permissions."
      />
    );
  if (!isUuid(id)) notFound();
  const config = emailConfiguration();
  let detail: CampaignDetail | null = null;
  let options: FilterOptions | null = null;
  let templates: TemplateRow[] = [];
  let designed: DesignedTemplate[] = [];
  let names: { id: string; name: string; email: string }[] = [];
  try {
    const result = await getCampaign(actor.userId, id);
    if (result.code === "NOT_FOUND") notFound();
    if (result.code === "SUCCESS") detail = result as unknown as CampaignDetail;
    if (detail?.campaign.status === "draft" && detail.abilities.edit) {
      const audience = detail.campaign.audience;
      const ids = [...(audience.include ?? []), ...(audience.exclude ?? [])];
      const [opts, saved, named] = await Promise.all([
        filterOptions(actor.userId),
        listTemplates(actor.userId),
        ids.length ? memberNames(actor.userId, ids) : Promise.resolve(null),
      ]);
      if (opts.code === "SUCCESS") options = opts as unknown as FilterOptions;
      // ADR 0041: a Society message also needs Society-wide recipients.
      if (options && !detail.abilities.society)
        options = { ...options, composeSociety: false, sendSociety: false };
      // Published designed templates, with the fields each needs (one call per template).
      const studio = await listStudioTemplates(actor.userId, {
        status: "published",
        purpose: "messages",
      });
      const rows = (studio.templates ?? []).filter(
        (t) => t.kind === "designed"
      );
      const versions = await Promise.all(
        rows.slice(0, 60).map((t) => publishedTemplate(actor.userId, t.id))
      );
      designed = versions.flatMap((v) =>
        v.code === "SUCCESS" && v.version
          ? [
              {
                id: v.version.templateId,
                name: v.version.name,
                committeeId: v.version.committeeId,
                version: v.version.version,
                fields: v.version.fields,
                subjectEn: v.version.subjectEn,
                subjectAr: v.version.subjectAr,
              },
            ]
          : []
      );
      if (saved.code === "SUCCESS")
        templates = saved.templates as TemplateRow[];
      names = named?.members ?? [];
    }
  } catch (error) {
    if (error && typeof error === "object" && "digest" in error) throw error;
    logServerError("email_message_failed", error);
  }
  const editing = detail?.campaign.status === "draft" && detail.abilities.edit;
  if (!detail || (editing && !options))
    return (
      <ErrorState
        title="This message is unavailable"
        description="It could not be loaded. Try again shortly."
      />
    );
  const { campaign, abilities } = detail;
  const subject =
    campaign.subjectEn || campaign.subjectAr || "Untitled message";
  const scope = campaign.committee ?? "the Society";

  return (
    <section
      aria-labelledby="email-message-title"
      className="flex flex-col gap-6"
    >
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/admin/communications/email">
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            Email Centre
          </Link>
        </Button>
      </div>
      <AdminPageHeader
        headingId="email-message-title"
        title={editing ? "Write a message" : subject}
        description={
          editing
            ? "Choose who receives it, write it in English, Arabic or both, preview it, send yourself a test, then confirm the exact recipient count."
            : campaign.status === "draft"
              ? `A draft from ${scope}. Only composers of its scope can change it.`
              : `From ${scope}. Queued ${campaign.queuedAt ? new Date(campaign.queuedAt).toLocaleString("en-GB", { timeZone: "Asia/Muscat" }) : ""}${campaign.queuedByEmail ? ` by ${campaign.queuedByEmail}` : ""}.`
        }
        context={
          <Badge variant="outline">{STATUS_LABELS[campaign.status]}</Badge>
        }
      />
      {editing ? (
        <Composer
          campaign={campaign}
          options={options!}
          templates={templates}
          designed={designed}
          initialNames={names}
          sending={
            config.sending
              ? { enabled: true, reason: null }
              : { enabled: false, reason: config.reason }
          }
          abilities={abilities}
          actorEmail={actor.email}
        />
      ) : campaign.status === "draft" ? (
        <DraftView campaign={campaign} />
      ) : (
        <CampaignProgress
          initial={detail}
          sendingEnabled={config.sending}
          disabledReason={config.sending ? null : config.reason}
        />
      )}
    </section>
  );
}
