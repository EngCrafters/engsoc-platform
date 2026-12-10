import { notFound } from "next/navigation";
import Link from "next/link";
import { Users } from "lucide-react";
import { getManagerContext } from "@/lib/auth/manager";
import { can } from "@/lib/auth/permissions";
import { getAdminEvent } from "@/lib/admin-events/server";
import { getEventLifecycleStatus } from "@/lib/admin-events/status";
import { logServerError } from "@/lib/api/log";
import { formForEvent } from "@/lib/forms/server";
import { scheduleEmailDispatch } from "@/lib/email/dispatch";
import { emailConfiguration } from "@/lib/email/transport";
import { commOverview, type CommOverview } from "@/lib/event-comms/server";
import { AdminPageHeader } from "@/components/admin/page-header";
import { EventDetailTabs } from "@/components/admin/event-detail-tabs";
import { EventStatusBadge } from "@/components/admin/event-status-badge";
import { Button } from "@/components/ui/button";
import { EventForm } from "../event-form";
import { decodeReport } from "@/lib/images/profiles";
import { CoverNotice } from "./cover-notice";
import { LifecycleActions } from "../lifecycle-actions";
import { PermanentDeletionDialog } from "@/components/admin/permanent-deletion-dialog";
import {
  CommunicationsPanel,
  type SendingStatus,
} from "./communications/panel";

/** Something the email worker should act on now: waiting, or scheduled or due by now. */
function hasDueEmail(overview: CommOverview) {
  const now = Date.now();
  return (
    overview.history.some(
      (r) =>
        r.status === "queued" ||
        r.status === "sending" ||
        (r.status === "scheduled" &&
          r.sendAfter !== null &&
          Date.parse(r.sendAfter) <= now)
    ) ||
    overview.automatic.some((a) => a.counts.pending > 0) ||
    overview.reminders.some(
      (r) => r.enabled && !r.handled && Date.parse(r.dueAt) <= now
    )
  );
}

export default async function EventPage({
  params,
  searchParams,
}: PageProps<"/admin/events/[id]">) {
  const [{ id }, manager, search] = await Promise.all([
    params,
    getManagerContext(),
    searchParams,
  ]);
  // A new event's cover report, from the redirect that created it (ADR 0044).
  const coverReport = decodeReport(
    typeof search.image === "string" ? search.image : null
  );
  if (manager.kind !== "manager") return null;
  const event = await getAdminEvent(manager.userId, id);
  if (!event) notFound();
  const status = getEventLifecycleStatus(event);
  const config = emailConfiguration();
  const sending: SendingStatus = {
    on: config.sending,
    reason: config.sending ? null : config.reason,
    allowlist: config.sending && Boolean(config.allowedRecipients?.length),
  };
  // Event communications (ADR 0042), for whoever may see them in this committee.
  let comms: CommOverview | null = null;
  if (can(manager, "events.comms_view", event.committeeId)) {
    try {
      const result = await commOverview(manager.userId, event.id);
      if (result.code === "SUCCESS") comms = result as unknown as CommOverview;
    } catch (error) {
      // The rest of the page works without it; the tab says it could not load.
      logServerError("event_comm_overview_failed", error);
    }
  }
  // The event's registration form (ADR 0046), for whoever may see forms in this committee.
  let formId: string | null = null;
  if (can(manager, "forms.view", event.committeeId)) {
    try {
      const found = await formForEvent(manager.userId, event.id);
      if (found.code === "SUCCESS" && found.id) formId = found.id;
    } catch (error) {
      logServerError("event_form_lookup_failed", error);
    }
  }
  // Waiting and due event emails are sent after this page renders, as well as by the email worker.
  if (comms && sending.on && hasDueEmail(comms)) scheduleEmailDispatch();
  return (
    <section aria-labelledby="edit-event-title" className="flex flex-col gap-6">
      {coverReport && <CoverNotice report={coverReport} />}
      <AdminPageHeader
        headingId="edit-event-title"
        title={event.title}
        description={`Edit details for this ${event.committeeName} event. Lifecycle controls use the saved revision.`}
        context={
          <>
            <EventStatusBadge status={status} />
            <span className="text-sm text-muted-foreground">
              {event.committeeName}
            </span>
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {formId ? (
              <Button asChild variant="outline">
                <Link href={`/admin/forms/${formId}`}>Registration form</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link href={`/admin/events/${event.id}/attendance`}>
                Attendance &amp; QR
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/admin/events/${event.id}/registrations`}>
                <Users aria-hidden="true" data-icon="inline-start" />
                Registrations
                <span className="text-muted-foreground tabular-nums">
                  {event.confirmedCount + event.waitlistedCount}
                </span>
              </Link>
            </Button>
          </div>
        }
      />
      <EventDetailTabs
        details={
          <EventForm
            event={event}
            eventStatus={status}
            committees={manager.committees}
            notify={
              comms
                ? {
                    canSend: comms.abilities.send,
                    templates: comms.templates,
                    people: comms.people,
                    groups: comms.groups,
                    settings: comms.settings.filter(
                      (s) =>
                        s.kind === "date_changed" ||
                        s.kind === "location_changed"
                    ),
                    sending,
                  }
                : null
            }
          />
        }
        communications={
          can(manager, "events.comms_view", event.committeeId) ? (
            comms ? (
              <CommunicationsPanel overview={comms} sending={sending} />
            ) : (
              <p className="text-sm text-destructive">
                The event&apos;s communications could not be loaded. Reload the
                page to try again.
              </p>
            )
          ) : undefined
        }
        lifecycle={
          <div className="flex flex-col gap-6">
            <LifecycleActions
              eventId={event.id}
              revision={event.revision}
              status={event.status}
              archived={Boolean(event.archivedAt)}
              reviewRequired={event.reviewRequired}
              isFlagger={event.flaggedBy === manager.userId}
              canReview={can(manager, "events.approve", event.committeeId)}
              isApproved={event.approvedBy !== null}
              isPast={status === "past"}
              lifecycleStatus={status}
            />
            {can(manager, "events.delete", event.committeeId) ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 p-4">
                <div className="flex max-w-xl flex-col gap-1">
                  <p className="text-sm font-medium">Delete permanently</p>
                  <p className="text-sm text-muted-foreground">
                    Removes the event, its registrations with their personal
                    data, and its cover image for good. Only archived events or
                    never-published drafts can be deleted; archiving stays the
                    reversible option.
                  </p>
                </div>
                <PermanentDeletionDialog kind="event" id={event.id} />
              </div>
            ) : null}
          </div>
        }
      />
    </section>
  );
}
