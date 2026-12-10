import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarCheck } from "lucide-react";
import { AttendanceManager } from "@/components/admin/attendance/attendance-manager";
import { EmptyState } from "@/components/admin/empty-state";
import { ErrorState } from "@/components/admin/error-state";
import { Button } from "@/components/ui/button";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import type { AttendanceScope } from "@/lib/event-management/attendance";
import {
  attendanceQr,
  attendanceUrl,
  checkinDisplay,
} from "@/lib/event-management/qr";
import {
  attendanceHistory,
  listAttendance,
  manageAttendance,
} from "@/lib/event-management/server";
import { formGet } from "@/lib/forms/server";
import { localized } from "@/lib/forms/structure";

export const dynamic = "force-dynamic";
export const metadata = { referrer: "same-origin" as const };

/**
 * A registration form's attendance (ADR 0047): the event attendance engine for a form without an
 * event, with the same session, live QR, member passes, manual records, lists, export and
 * history. An event's form keeps its attendance on the event's page. The attendance keys decide
 * what the account sees; the database checks them again on every call.
 */
export default async function FormAttendancePage({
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
    redirect(`/admin/events/${form.context.eventId}/attendance`);
  const scope: AttendanceScope = { kind: "form", id };
  let data: {
    session: Awaited<ReturnType<typeof manageAttendance>>;
    view: {
      display: Awaited<ReturnType<typeof checkinDisplay>>;
      printQr: string;
      list: Awaited<ReturnType<typeof listAttendance>>;
      history: Awaited<ReturnType<typeof attendanceHistory>>;
    } | null;
  };
  try {
    const session = await manageAttendance(actor.userId, scope, "read");
    data = { session, view: null };
    if (session.code === "SUCCESS" && form.attendanceEnabled) {
      const [list, history, display, printQr] = await Promise.all([
        listAttendance(actor.userId, scope),
        attendanceHistory(actor.userId, scope),
        checkinDisplay(scope, session),
        attendanceQr(attendanceUrl(scope)),
      ]);
      data.view = { display, printQr, list, history };
    }
  } catch (error) {
    logServerError("form_attendance_failed", error);
    return (
      <ErrorState
        title="Attendance is unavailable"
        description="It could not be loaded. Migration 0058 is required; try again shortly."
      />
    );
  }
  if (data.session.code !== "SUCCESS")
    return (
      <ErrorState
        title="Attendance needs an attendance permission"
        description="Viewing or running this form's attendance needs attendance.view or attendance.configure in its committee, assigned under Administration → Permissions."
      />
    );
  if (!data.view)
    return (
      <EmptyState
        icon={CalendarCheck}
        title="This form does not take attendance"
        description="Turn on attendance in the form's settings, with the activity's date and place, to check people in with the live QR, member passes or by hand."
        action={
          form.abilities.edit ? (
            <Button asChild variant="outline">
              <Link href={`/admin/forms/${id}/settings#activity`}>
                Open settings
              </Link>
            </Button>
          ) : undefined
        }
      />
    );
  const { display, printQr, list, history } = data.view;
  return (
    <AttendanceManager
      scope={scope}
      title={localized(form.title, "en") || "Registration form"}
      canManage={data.session.canManage}
      initialSession={display}
      printQr={printQr}
      initialList={list.code === "SUCCESS" ? list : null}
      initialHistory={history.code === "SUCCESS" ? history : null}
    />
  );
}
