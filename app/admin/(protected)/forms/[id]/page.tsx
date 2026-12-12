import Link from "next/link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { publicWebsiteOrigin } from "@/lib/event-management/qr";
import { formatEventDate } from "@/lib/events/format";
import { METHOD_NOTICE } from "@/lib/admin-events/registration";
import { formGet } from "@/lib/forms/server";
import { formRegistrationStatus } from "@/lib/forms/settings";

export const dynamic = "force-dynamic";

const when = (iso: string | null) =>
  iso ? formatEventDate(new Date(iso), true) : "—";
const ACCEPTANCE = {
  automatic: "Automatic: accepted while seats remain",
  manual: "Reviewed: organizers approve each response",
};
const PARTICIPATION = {
  individual: "Individuals only",
  team: "Teams only",
  either: "Individuals or teams",
};

/** A form at a glance (ADR 0046): whether it takes registrations, the counts and its link. */
export default async function FormOverviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireAnyPermission("forms.view");
  const { id } = await params;
  if (!actor || !isUuid(id)) return null;
  const result = await formGet(actor.userId, id);
  const form = result.form;
  if (!form) return null;
  const s = form.state;
  const status = formRegistrationStatus(form);
  const elsewhere = METHOD_NOTICE[s.method ?? "internal"];
  let link: string | null = null;
  try {
    const origin = publicWebsiteOrigin();
    link =
      form.context.kind === "event"
        ? `${origin}/events/${form.context.eventId}`
        : form.status === "draft"
          ? null
          : `${origin}/forms/${form.id}`;
  } catch {
    link = null;
  }
  const changed = JSON.stringify(form.draft) !== JSON.stringify(form.published);
  const base = `/admin/forms/${form.id}`;
  return (
    <div className="flex flex-col gap-5">
      {changed && form.abilities.edit ? (
        <Alert>
          <AlertDescription>
            The builder has changes that people don&apos;t see yet.{" "}
            <Link className="underline" href={`${base}/build`}>
              Review and publish them
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Registration</CardTitle>
            <CardDescription>
              {s.open
                ? s.full
                  ? s.waitlistAvailable
                    ? "Full: new registrations join the waitlist."
                    : "Full: no waitlist."
                  : "Open."
                : `${status.title}.${status.detail ? ` ${status.detail}` : ""}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-3 gap-2 text-center">
            <Stat
              label="Accepted"
              value={s.confirmed}
              suffix={s.capacity ? `of ${s.capacity}` : undefined}
            />
            <Stat label="Waitlisted" value={s.waitlisted} />
            <Stat label="Pending review" value={s.pending} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>How it works</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5 text-sm">
            <p>{ACCEPTANCE[form.acceptance]}</p>
            <p>
              {PARTICIPATION[form.participation]}
              {form.participation !== "individual"
                ? ` (teams of ${form.teamMin}–${form.teamMax})`
                : ""}
            </p>
            <p>
              {form.audience === "members"
                ? "Society members only (signed in)"
                : "Anyone, members or not"}
            </p>
            <p>Waitlist: {form.waitlist ? "on" : "off"}</p>
            <p>
              Opens {when(s.opensAt)} · closes {when(s.closesAt)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Where people register</CardTitle>
            <CardDescription>
              {elsewhere
                ? `${elsewhere.title}. The event's page says how.`
                : form.context.kind === "event"
                  ? "On the event's page on the website."
                  : "On the form's own page on the website."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {link ? (
              <a
                className="break-all underline"
                href={link}
                target="_blank"
                rel="noreferrer"
              >
                {link}
              </a>
            ) : (
              <p className="text-muted-foreground">
                Publish the form to get its link.
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`${base}/build`}>Build the form</Link>
        </Button>
        {form.abilities.responses ? (
          <Button asChild variant="outline">
            <Link href={`${base}/responses`}>See responses</Link>
          </Button>
        ) : null}
        <Button asChild variant="outline">
          <Link href={`${base}/settings`}>Settings</Link>
        </Button>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  suffix,
}: {
  label: string;
  value: number;
  suffix?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      <span className="text-xs text-muted-foreground">
        {label}
        {suffix ? ` ${suffix}` : ""}
      </span>
    </div>
  );
}
