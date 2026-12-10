import { notFound } from "next/navigation";
import Link from "next/link";
import { getManagerContext } from "@/lib/auth/manager";
import { can } from "@/lib/auth/permissions";
import { getAdminEvent } from "@/lib/admin-events/server";
import {
  attendanceHistory,
  listAttendance,
  manageAttendance,
} from "@/lib/event-management/server";
import {
  attendanceQr,
  attendanceUrl,
  checkinDisplay,
} from "@/lib/event-management/qr";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AttendanceManager } from "@/components/admin/attendance/attendance-manager";
import type { AttendanceScope } from "@/lib/event-management/attendance";
export const metadata = { referrer: "same-origin" as const };

/**
 * An event's attendance (ADRs 0020, 0022, 0032): settings and the session, the live QR, member
 * pass scanning, statistics, the participant list and the history. Since 0058 (ADR 0047) the
 * attendance keys decide: attendance.view reads it, .configure runs the session, .scan, .record
 * and .export do the rest, over the event's committee or society-wide. The database checks them
 * again on every call.
 */
export default async function AttendancePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, manager] = await Promise.all([params, getManagerContext()]);
  if (manager.kind !== "manager") return null;
  const event = await getAdminEvent(manager.userId, id);
  if (!event) notFound();
  const canView = can(manager, "attendance.view", event.committeeId);
  const canManage = can(manager, "attendance.configure", event.committeeId);
  if (!canView && !canManage) notFound();
  const scope: AttendanceScope = { kind: "event", id };
  const [session, list, history] = await Promise.all([
    manageAttendance(manager.userId, scope, "read"),
    listAttendance(manager.userId, scope),
    attendanceHistory(manager.userId, scope),
  ]);
  if (session.code !== "SUCCESS") notFound();
  const [display, printQr] = await Promise.all([
    checkinDisplay(scope, session),
    attendanceQr(attendanceUrl(scope)),
  ]);
  return (
    <section className="flex flex-col gap-6">
      <AdminPageHeader
        title={`Attendance · ${event.title}`}
        description="Set how members check in, run the session, scan member passes and follow attendance."
        actions={
          <Link href={`/admin/events/${id}`} className="text-sm underline">
            Back to event
          </Link>
        }
      />
      <AttendanceManager
        scope={scope}
        title={event.title}
        canManage={session.canManage}
        initialSession={display}
        printQr={printQr}
        initialList={list.code === "SUCCESS" ? list : null}
        initialHistory={history.code === "SUCCESS" ? history : null}
      />
    </section>
  );
}
