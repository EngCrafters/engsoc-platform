// Responses as a table (ADR 0046): one row per registration, one column per question of every
// version that was answered (a question keeps its column across versions by its stable id, under
// its latest label), plus the team. Pure, so it is unit tested; the routes add the download headers.
import { csvCell } from "@/lib/admin-registrations/csv";
import { workbook } from "@/lib/event-management/xlsx";
import {
  answerText,
  isQuestion,
  localized,
  type Item,
  type Structure,
} from "./structure";
import { STATUS_LABELS, type FormResponse } from "./types";

const muscat = (iso: string | null) =>
  iso
    ? new Date(new Date(iso).getTime() + 4 * 3600_000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ")
    : "";

/** Every question across versions, in the latest version's order, then any no longer present. */
export function exportColumns(versions: Record<string, Structure>): Item[] {
  const numbers = Object.keys(versions)
    .map(Number)
    .sort((a, b) => b - a);
  const seen = new Map<string, Item>();
  for (const n of numbers)
    for (const item of versions[String(n)].items)
      if (isQuestion(item.type) && !seen.has(item.id)) seen.set(item.id, item);
  return [...seen.values()];
}

export function responseTable(
  rows: FormResponse[],
  versions: Record<string, Structure>,
  options: { team: boolean }
): string[][] {
  const columns = exportColumns(versions);
  const maxTeam = Math.max(0, ...rows.map((r) => r.team?.members.length ?? 0));
  const header = [
    "Name",
    "Email",
    "Phone",
    "Member",
    "Status",
    "Submitted (Oman time)",
    "Reviewed (Oman time)",
    "Checked in (Oman time)",
    "Completed (Oman time)",
    "Form version",
    ...(options.team ? ["Participation", "Team name"] : []),
    ...(options.team
      ? Array.from({ length: maxTeam }, (_, i) => [
          `Team member ${i + 2}`,
          `Team member ${i + 2} email`,
        ]).flat()
      : []),
    ...columns.map((c) => localized(c.label, "en") || c.id),
  ];
  const body = rows.map((r) => {
    const own = versions[String(r.formVersion)];
    const files = Object.fromEntries(r.uploads.map((u) => [u.id, u.fileName]));
    return [
      r.name,
      r.email,
      r.phone ?? "",
      r.member ? "Yes" : "No",
      STATUS_LABELS[r.status] ?? r.status,
      muscat(r.registeredAt),
      muscat(r.reviewedAt),
      muscat(r.attended ? r.checkedInAt : null),
      muscat(r.completedAt ?? null),
      String(r.formVersion),
      ...(options.team
        ? [r.team ? "Team" : "Individual", r.team?.name ?? ""]
        : []),
      ...(options.team
        ? Array.from({ length: maxTeam }, (_, i) => {
            const m = r.team?.members[i];
            return [m?.name ?? "", m?.email ?? ""];
          }).flat()
        : []),
      ...columns.map((c) =>
        answerText(
          own?.items.find((i) => i.id === c.id) ?? c,
          r.answers[c.id],
          "en",
          files
        )
      ),
    ];
  });
  return [header, ...body];
}

export function responsesCsv(table: string[][]) {
  return `\uFEFF${table.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** An Excel workbook of the table (text cells; formulas never run). */
export function responsesXlsx(table: string[][]) {
  return workbook(
    "Responses",
    table,
    table[0].map((h, i) =>
      i < 2 ? 28 : Math.min(40, Math.max(12, h.length + 2))
    )
  );
}
