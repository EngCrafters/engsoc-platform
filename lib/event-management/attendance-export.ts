import "server-only";
import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/admin-events/types";
import { isSameOriginPost } from "@/lib/security/request-origin";
import type { AttendanceScope } from "./attendance";
import { listAttendance } from "./server";
import { workbook } from "./xlsx";
const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const muscat = (iso: string | null) =>
  iso
    ? new Date(new Date(iso).getTime() + 4 * 3600_000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ")
    : "";
const fail = (status: number) =>
  new Response("Attendance export unavailable. Refresh and try again.", {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const cell = (value: string) =>
  `"${(/^[\s]*[=+\-@\t\r]/.test(value) ? "'" + value : value).replaceAll('"', '""')}"`;
/**
 * The attendance list of an event or a registration form as CSV or Excel (ADRs 0032, 0047): a
 * same-origin POST from the dashboard; the database checks attendance.export in the committee.
 */
export async function attendanceExport(
  request: Request,
  kind: AttendanceScope["kind"],
  params: Promise<{ id: string }>
) {
  if (!isSameOriginPost(request)) return fail(403);
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return fail(401);
  const { id } = await params;
  if (!isUuid(id)) return fail(400);
  const scope: AttendanceScope = { kind, id };
  const declared = Number(request.headers.get("content-length"));
  if (declared > 4096) return fail(413);
  const body = await request.text();
  if (body.length > 4096) return fail(413);
  const form = new URLSearchParams(body);
  if (
    form.getAll("filter").length !== 1 ||
    form.getAll("search").length !== 1 ||
    form.getAll("format").length > 1
  )
    return fail(400);
  const format = form.get("format") ?? "csv";
  if (format !== "csv" && format !== "xlsx") return fail(400);
  try {
    const data = await listAttendance(
      manager.userId,
      scope,
      form.get("filter")!,
      form.get("search")!,
      0,
      10000,
      true,
      format
    );
    if (data.code !== "SUCCESS")
      return fail(
        data.code === "NOT_FOUND"
          ? 404
          : data.code === "EXPORT_LIMIT"
            ? 413
            : 400
      );
    if (format === "xlsx") {
      // Oman time for people reading the sheet; every cell is text, so nothing is evaluated.
      const file = workbook(
        "Attendance",
        [
          [
            "Name",
            "Email",
            "Admission",
            "Registration",
            "Attendance",
            "Method",
            "Checked in (Oman time)",
            "Registered (Oman time)",
          ],
          ...data.rows.map((r) => [
            r.name,
            r.email,
            r.walkIn ? "Walk-in" : "Registered",
            r.status,
            r.attended ? "Attended" : "Not checked in",
            r.method === "qr"
              ? "Event QR"
              : r.method === "pass"
                ? "Member pass"
                : r.method === "manual"
                  ? "Manual"
                  : "",
            muscat(r.checkedInAt),
            muscat(r.registeredAt),
          ]),
        ],
        [28, 32, 12, 14, 16, 14, 22, 22]
      );
      if (file.length > 10 * 1024 * 1024) return fail(413);
      return new Response(new Uint8Array(file), {
        headers: {
          "content-type": XLSX_TYPE,
          "content-disposition": `attachment; filename="attendance-${id}.xlsx"`,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    const lines = [
      [
        "Name",
        "Email",
        "Registration",
        "Attendance",
        "Method",
        "Checked in (UTC)",
        "Registered (UTC)",
        "Admission",
      ],
      ...data.rows.map((r) => [
        r.name,
        r.email,
        r.status,
        r.attended ? "attended" : "not checked in",
        r.method ?? "",
        r.checkedInAt ?? "",
        r.registeredAt,
        r.walkIn ? "walk-in" : "registered",
      ]),
    ];
    const csv =
      "\uFEFF" + lines.map((row) => row.map(cell).join(",")).join("\r\n");
    if (Buffer.byteLength(csv) > 10 * 1024 * 1024) return fail(413);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="attendance-${id}.csv"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return fail(503);
  }
}
