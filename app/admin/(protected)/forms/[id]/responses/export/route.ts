import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { responseTable, responsesCsv, responsesXlsx } from "@/lib/forms/export";
import { formResponsesExport } from "@/lib/forms/server";
import { isSameOriginPost } from "@/lib/security/request-origin";

export const dynamic = "force-dynamic";

const STATUSES = new Set([
  "active",
  "all",
  "pending",
  "confirmed",
  "waitlisted",
  "rejected",
  "withdrawn",
  "superseded",
]);

/**
 * A form's responses as CSV or Excel (ADR 0046): the dashboard's own form posts here. At most
 * 10,000 rows; each export is audited by the database.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isSameOriginPost(request)) return new Response(null, { status: 403 });
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return new Response(null, { status: 403 });
  const { id } = await params;
  if (!isUuid(id)) return new Response(null, { status: 404 });
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 512 * 1024) return new Response(null, { status: 413 });
  let body: FormData;
  try {
    body = await request.formData();
  } catch {
    return new Response(null, { status: 400 });
  }
  const format = body.get("format") === "xlsx" ? "xlsx" : "csv";
  const status = String(body.get("status") ?? "all");
  const participation = String(body.get("participation") ?? "");
  const ids = body.getAll("ids").map(String);
  if (
    !STATUSES.has(status) ||
    !["", "individual", "team"].includes(participation) ||
    ids.length > 10000 ||
    !ids.every(isUuid)
  )
    return new Response(null, { status: 400 });
  try {
    const result = await formResponsesExport(manager.userId, id, {
      status,
      ...(participation ? { participation } : {}),
      ...(ids.length ? { ids } : {}),
      format,
    });
    if (result.code === "TOO_MANY")
      return new Response(
        "More than 10,000 responses match. Narrow the filters.",
        { status: 413 }
      );
    if (result.code !== "SUCCESS" || !result.rows)
      return new Response(null, {
        status: result.code === "FORBIDDEN" ? 403 : 404,
      });
    const table = responseTable(result.rows, result.versions ?? {}, {
      team: result.participation !== "individual",
    });
    const date = new Date().toISOString().slice(0, 10);
    const name = `responses-${id.slice(0, 8)}-${date}.${format}`;
    const headers = {
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    };
    if (format === "xlsx")
      return new Response(new Uint8Array(responsesXlsx(table)), {
        headers: {
          ...headers,
          "content-type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      });
    return new Response(responsesCsv(table), {
      headers: { ...headers, "content-type": "text/csv; charset=utf-8" },
    });
  } catch (error) {
    logServerError("form_export_failed", error);
    return new Response(null, { status: 503 });
  }
}
