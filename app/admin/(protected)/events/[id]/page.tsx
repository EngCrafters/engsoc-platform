import { notFound } from "next/navigation";
import Link from "next/link";
import { CalendarClock, Users } from "lucide-react";
import { getManagerContext } from "@/lib/auth/manager";
import { can } from "@/lib/auth/permissions";
import { getAdminEvent } from "@/lib/admin-events/server";
import { getEventLifecycleStatus } from "@/lib/admin-events/status";
import { logServerError } from "@/lib/api/log";
import {
  noticeSummary,
  scheduleChangeNotices,
  type NoticeSummary,
} from "@/lib/event-management/change-notices";
import { emailConfiguration } from "@/lib/email/transport";
import { AdminPageHeader } from "@/components/admin/page-header";
import { EventDetailTabs } from "@/components/admin/event-detail-tabs";
import { EventStatusBadge } from "@/components/admin/event-status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { EventForm } from "../event-form";
import { LifecycleActions } from "../lifecycle-actions";
import { PermanentDeletionDialog } from "@/components/admin/permanent-deletion-dialog";

/** Where the notices of the latest date change stand (ADR 0035). */
function RescheduleNotice({
  summary,
  sending,
}: {
  summary: NoticeSummary;
  sending: boolean;
}) {
  const counts = summary.counts;
  if (!counts || !summary.reschedules) return null;
  const parts = [
    counts.sent ? `${counts.sent} sent` : null,
    counts.waiting ? `${counts.waiting} waiting` : null,
    counts.failed ? `${counts.failed} failed` : null,
    counts.skipped
      ? `${counts.skipped} not sent (registration ended, address suppressed or date changed again)`
      : null,
  ].filter(Boolean);
  return (
    <Alert>
      <CalendarClock aria-hidden="true" />
      <AlertTitle>
        Date changed{" "}
        {summary.reschedules === 1 ? "once" : `${summary.reschedules} times`}
      </AlertTitle>
      <AlertDescription>
        {parts.length
          ? `Participants told of the latest date: ${parts.join(", ")}.`
          : "No participant needed a notice for the latest change."}
        {counts.waiting && !sending
          ? " Email sending is turned off, so notices wait until a provider is configured."
          : ""}
      </AlertDescription>
    </Alert>
  );
}

export default async function EventPage({
  params,
}: PageProps<"/admin/events/[id]">) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager") return null;
  const event = await getAdminEvent(manager.userId, id);
  if (!event) notFound();
  const status = getEventLifecycleStatus(event);
  let notices: NoticeSummary | null = null;
  try {
    notices = await noticeSummary(manager.userId, event.id);
  } catch (error) {
    // The summary is informative only; the event page works without it.
    logServerError("event_notice_summary_failed", error);
  }
  const sending = emailConfiguration().sending;
  // Waiting notices are sent after this page renders, as well as by the email worker.
  if (sending && notices?.counts?.waiting) scheduleChangeNotices();
  return (
    <section aria-labelledby="edit-event-title" className="flex flex-col gap-6">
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
      {notices?.code === "SUCCESS" ? (
        <RescheduleNotice summary={notices} sending={sending} />
      ) : null}
      <EventDetailTabs
        details={
          <EventForm
            event={event}
            eventStatus={status}
            committees={manager.committees}
          />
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
