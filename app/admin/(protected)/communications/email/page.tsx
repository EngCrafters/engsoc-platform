import Link from "next/link";
import { Mail, MailPlus } from "lucide-react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { EmptyState } from "@/components/admin/empty-state";
import { ErrorState } from "@/components/admin/error-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { can, canAny } from "@/lib/auth/permissions";
import {
  EMAIL_PERMISSIONS,
  listCampaigns,
  listTemplates,
  type CampaignStatus,
  type DeliveryCounts,
} from "@/lib/email/server";
import { providerStatus, type ProviderStatus } from "@/lib/email/limits";
import { emailConfiguration } from "@/lib/email/transport";
import { createDraftAction } from "./actions";
import { STATUS_LABELS, when } from "./labels";
import { ProviderStatusCard, sendingSetup } from "./provider-status";
import { TemplateList, type TemplateRow } from "./template-list";

export const dynamic = "force-dynamic";

type CampaignRow = {
  id: string;
  status: CampaignStatus;
  subject: string | null;
  createdAt: string;
  createdByEmail: string | null;
  queuedAt: string | null;
  recipientCount: number | null;
  counts: DeliveryCounts | null;
  haltReason: string | null;
  committee: string | null;
};

/**
 * Communications → Email Centre (ADR 0028, permissions ADR 0035): messages to eligible members of
 * the Society or of one committee, for holders of an Email Centre permission. Each person sees the
 * messages of their scope, and the actions their permissions allow.
 */
export default async function EmailCentrePage() {
  const actor = await requireAnyPermission(...EMAIL_PERMISSIONS);
  if (!actor)
    return (
      <ErrorState
        title="The Email Centre needs an Email Centre permission"
        description="Viewing, composing, sending and templates are assigned under Administration → Permissions."
      />
    );
  const canCompose = canAny(actor, "email.compose");
  const canManage = can(actor, "email.manage");
  const config = emailConfiguration();
  let campaigns: CampaignRow[] | null = null;
  let templates: TemplateRow[] = [];
  let status: ProviderStatus | null = null;
  try {
    const [list, saved] = await Promise.all([
      listCampaigns(actor.userId, 0),
      listTemplates(actor.userId),
    ]);
    if (list.code === "SUCCESS") campaigns = list.campaigns as CampaignRow[];
    if (saved.code === "SUCCESS") templates = saved.templates as TemplateRow[];
  } catch (error) {
    logServerError("email_centre_failed", error);
  }
  // The provider status (ADR 0040) never blocks the page: without it the card says so.
  try {
    const result = await providerStatus(actor.userId);
    if (result.code === "SUCCESS") status = result as unknown as ProviderStatus;
  } catch (error) {
    logServerError("email_provider_status_failed", error);
  }
  if (!campaigns)
    return (
      <ErrorState
        title="The Email Centre is unavailable"
        description="Its messages could not be loaded. Migration 0036 is required."
      />
    );

  return (
    <section aria-labelledby="email-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="email-title"
        title="Email Centre"
        description="Write to eligible members of the Society or of your committee. Each member receives an individual message; unsubscribed and suppressed addresses are always left out."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href="/admin/communications/email/templates">
                Email templates
              </Link>
            </Button>
            {canCompose ? (
              <form action={createDraftAction}>
                <Button type="submit">
                  <MailPlus aria-hidden="true" data-icon="inline-start" />
                  New message
                </Button>
              </form>
            ) : null}
          </div>
        }
      />
      {config.sending ? null : (
        <Alert>
          <Mail aria-hidden="true" />
          <AlertTitle>Sending is turned off</AlertTitle>
          <AlertDescription>
            {config.reason} Missing configuration: {config.missing.join(", ")}.
          </AlertDescription>
        </Alert>
      )}
      <ProviderStatusCard setup={sendingSetup(config)} status={status} />

      <Card>
        <CardHeader>
          <CardTitle>Messages</CardTitle>
          <CardDescription>
            Drafts and sent messages, newest first. Accepted means the provider
            took the message; it is not proof of delivery.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {campaigns.length === 0 ? (
            <EmptyState
              icon={Mail}
              title="No messages yet"
              description={
                canCompose
                  ? "Start a new message to choose an audience and write it in English, Arabic or both."
                  : "Messages in your scope appear here once someone writes one."
              }
            />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table className="min-w-[50rem]">
                <TableHeader className="bg-muted/50">
                  <TableRow>
                    <TableHead>Subject</TableHead>
                    <TableHead>From</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Recipients</TableHead>
                    <TableHead className="text-right">Accepted</TableHead>
                    <TableHead className="text-right">Failed</TableHead>
                    <TableHead>Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {campaigns.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="max-w-72">
                        <Link
                          href={`/admin/communications/email/${c.id}`}
                          className="block truncate font-medium underline-offset-4 hover:underline"
                          dir="auto"
                        >
                          {c.subject || "Untitled message"}
                        </Link>
                      </TableCell>
                      <TableCell className="text-sm">
                        {c.committee ?? "Society"}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            c.status === "halted"
                              ? "destructive"
                              : c.status === "draft"
                                ? "outline"
                                : "secondary"
                          }
                        >
                          {STATUS_LABELS[c.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.recipientCount ?? "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.counts
                          ? c.counts.accepted + c.counts.delivered
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.counts ? c.counts.failed : "—"}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {when(c.createdAt)}
                        {c.createdByEmail ? ` · ${c.createdByEmail}` : ""}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Templates</CardTitle>
          <CardDescription>
            Reusable plain subjects and messages. Load one into a draft from the
            message editor; designed templates are under Email templates.
            {canManage
              ? ""
              : " Managing these needs the Society email templates permission."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TemplateList templates={templates} canManage={canManage} />
        </CardContent>
      </Card>
    </section>
  );
}
