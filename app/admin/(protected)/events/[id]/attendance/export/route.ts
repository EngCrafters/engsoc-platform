import { attendanceExport } from "@/lib/event-management/attendance-export";

/** An event's attendance list as CSV or Excel (ADR 0032). */
export function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return attendanceExport(request, "event", params);
}
