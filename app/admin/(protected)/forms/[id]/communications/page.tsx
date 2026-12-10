import { redirect } from "next/navigation";
import { ErrorState } from "@/components/admin/error-state";
import {
  CommunicationsPanel,
  type SendingStatus,
} from "@/components/admin/event-comms/panel";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { scheduleEmailDispatch } from "@/lib/email/dispatch";
import { emailConfiguration } from "@/lib/email/transport";
import {
  commOverview,
  hasDueEmail,
  type CommOverview,
} from "@/lib/event-comms/server";
import { formGet } from "@/lib/forms/server";

export const dynamic = "force-dynamic";

/**
 * A registration form's communications (ADR 0047): the event communications engine for a form
 * without an event. Automatic emails on submission, acceptance, rejection, the waitlist and
 * promotion (off until turned on), sending now, scheduling or drafts to the form's groups or
 * selected people, reminder rules from the activity's start, and the history with delivery states
 * and retries. An event's form keeps its communications on the event's page.
 */
export default async function FormCommunicationsPage({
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
  if (form.context.kind === "event")
    redirect(`/admin/events/${form.context.eventId}?tab=communications`);
  const config = emailConfiguration();
  const sending: SendingStatus = {
    on: config.sending,
    reason: config.sending ? null : config.reason,
    allowlist: config.sending && Boolean(config.allowedRecipients?.length),
  };
  let overview: Awaited<ReturnType<typeof commOverview>>;
  try {
    overview = await commOverview(actor.userId, { kind: "form", id });
  } catch (error) {
    logServerError("form_comm_overview_failed", error);
    return (
      <ErrorState
        title="Communications are unavailable"
        description="They could not be loaded. Migration 0058 is required; try again shortly."
      />
    );
  }
  if (overview.code !== "SUCCESS")
    return (
      <ErrorState
        title="Communications need a communications permission"
        description="Seeing this form's emails needs events.comms_view in its committee, assigned under Administration → Permissions."
      />
    );
  const comms = overview as unknown as CommOverview;
  // Waiting and due emails are sent after this page renders, as well as by the email worker.
  if (sending.on && hasDueEmail(comms)) scheduleEmailDispatch();
  return <CommunicationsPanel overview={comms} sending={sending} />;
}
