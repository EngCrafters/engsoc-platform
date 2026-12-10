import { attendanceExport } from "@/lib/event-management/attendance-export";

/** A registration form's attendance list as CSV or Excel (ADR 0047). */
export function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return attendanceExport(request, "form", params);
}
