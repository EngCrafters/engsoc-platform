import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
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
import type { ProviderStatus } from "@/lib/email/limits";
import type { EmailConfiguration } from "@/lib/email/transport";

/** What the page may show about the configuration: names and counts, never a secret. */
export type SendingSetup = {
  sending: boolean;
  provider: "test" | "resend" | null;
  from: string | null;
  limits: { daily: number; authReserve: number; budget: number } | null;
  allowedRecipients: number | null;
  webhook: boolean;
  scheduler: boolean;
};

export function sendingSetup(
  config: EmailConfiguration,
  env: Record<string, string | undefined> = process.env
): SendingSetup {
  const secret = (name: string) => (env[name]?.trim().length ?? 0) >= 32;
  return {
    sending: config.sending,
    provider: config.provider ?? null,
    from: config.sending ? config.from : null,
    limits: config.sending ? (config.limits ?? null) : null,
    allowedRecipients: config.sending
      ? (config.allowedRecipients?.length ?? null)
      : null,
    webhook: Boolean(env.RESEND_WEBHOOK_SECRET?.trim()),
    scheduler: secret("CRON_SECRET") || secret("EMAIL_DISPATCH_SECRET"),
  };
}

const PROVIDERS = { resend: "Resend", test: "Test adapter (sends nothing)" };

const at = (value: string | null | undefined) =>
  value
    ? `${new Date(value).toLocaleString("en-GB", {
        timeZone: "Asia/Muscat",
        dateStyle: "medium",
        timeStyle: "short",
      })} (Oman time)`
    : null;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/**
 * The provider's state for the Email Centre (ADR 0040): which provider and sender, whether real
 * recipients or only controlled test addresses, the daily limit and what is left, the queue of
 * every sender, and what the provider reported. Accepted is not delivered: delivered, bounced and
 * complained come from the provider's signed webhook.
 */
export function ProviderStatusCard({
  setup,
  status,
}: {
  setup: SendingSetup;
  status: ProviderStatus | null;
}) {
  const limits = setup.limits;
  const used = status?.used24h ?? 0;
  const left = limits ? Math.max(0, limits.budget - used) : null;
  const queued = status
    ? status.queued.campaigns +
      status.queued.certificates +
      status.queued.notices
    : null;
  const rows: [
    string,
    number | undefined,
    number | undefined,
    number | undefined,
  ][] = status
    ? [
        [
          "Queued now",
          status.queued.campaigns,
          status.queued.certificates,
          status.queued.notices,
        ],
        [
          "Failed (certificates: now; others: last 7 days)",
          status.failed.campaigns,
          status.failed.certificates,
          status.failed.notices,
        ],
      ]
    : [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Sending status
          <Badge variant={setup.sending ? "default" : "secondary"}>
            {setup.sending ? "On" : "Off"}
          </Badge>
          {status?.pausedUntil ? (
            <Badge variant="destructive">Paused</Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          One provider and one daily limit for campaigns, tests, certificate
          emails and event notices. Accepted means the provider took the
          message; delivered, bounced and complaints come from its signed
          delivery reports.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Provider">
            {setup.provider ? PROVIDERS[setup.provider] : "Not configured"}
          </Fact>
          <Fact label="Sender">{setup.from ?? "Not configured"}</Fact>
          <Fact label="Recipients">
            {!setup.sending
              ? "Nobody (sending is off)"
              : setup.allowedRecipients
                ? `Controlled test recipients only (${setup.allowedRecipients} ${setup.allowedRecipients === 1 ? "entry" : "entries"})`
                : "Eligible members"}
          </Fact>
          <Fact label="Daily limit">
            {limits
              ? `${limits.daily} per 24 hours: ${limits.authReserve} kept for sign-in emails, ${limits.budget} for the dashboard`
              : "No limit configured"}
          </Fact>
          <Fact label="Used in the last 24 hours">
            {limits && status
              ? `${used} of ${limits.budget}${left === 0 && status.oldestExpiresAt ? `; more from ${at(status.oldestExpiresAt)}` : `; ${left} left`}`
              : status
                ? String(used)
                : "Unavailable"}
          </Fact>
          <Fact label="Provider pause">
            {status?.pausedUntil
              ? `Until ${at(status.pausedUntil)}${status.pauseReason ? `: ${status.pauseReason}` : ""}`
              : "None"}
          </Fact>
          <Fact label="Delivery reports">
            {setup.webhook
              ? "Webhook configured"
              : "Not configured (no delivered or bounce reports)"}
          </Fact>
          <Fact label="Scheduled sending">
            {setup.scheduler
              ? "Configured (the daily scheduler sends what is left)"
              : "Not configured (sending runs only while the dashboard is open)"}
          </Fact>
          <Fact label="Waiting in the queue">
            {queued === null ? "Unavailable" : String(queued)}
          </Fact>
        </dl>
        {status ? (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider reports</TableHead>
                  <TableHead className="text-right">Accepted</TableHead>
                  <TableHead className="text-right">Delivered</TableHead>
                  <TableHead className="text-right">Bounced</TableHead>
                  <TableHead className="text-right">Complaints</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(
                  [
                    ["Last 24 hours", status.last24h],
                    ["Last 7 days", status.last7d],
                  ] as const
                ).map(([label, n]) => (
                  <TableRow key={label}>
                    <TableCell>{label}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n.accepted}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n.delivered}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n.bounced}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n.complained}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Queue and failures</TableHead>
                  <TableHead className="text-right">Campaigns</TableHead>
                  <TableHead className="text-right">Certificates</TableHead>
                  <TableHead className="text-right">Event notices</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(([label, a, b, c]) => (
                  <TableRow key={label}>
                    <TableCell>{label}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {a ?? 0}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {b ?? 0}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c ?? 0}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            The provider status could not be loaded. Migration 0050 is required.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
