import "server-only";

import { inflateRawSync } from "node:zlib";

// Recipient lists for bulk issuance (ADR 0033): a CSV file or an Excel workbook (.xlsx, first sheet),
// read without a dependency. A header row names the columns (name, email, role; English or Arabic);
// without one, the first column is the name and the second the email. Every row is validated and
// duplicates are flagged; nothing is issued from here.

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 1000;

export type ImportedRecipient = {
  line: number;
  name: string;
  email: string;
  role: string | null;
};
export type ImportProblem = {
  line: number;
  reason:
    | "MISSING_NAME"
    | "INVALID_EMAIL"
    | "DUPLICATE"
    | "NAME_TOO_LONG"
    | "INVALID_ROLE";
  value: string;
};
export type ImportResult = {
  recipients: ImportedRecipient[];
  problems: ImportProblem[];
  total: number;
  truncated: boolean;
};

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF), with comma, semicolon or tab separators. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map(
    (d) => [d, firstLine.split(d).length] as const
  );
  const sep = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function unzip(bytes: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("NOT_XLSX");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count && i < 500; i++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("NOT_XLSX");
    const method = bytes.readUInt16LE(at + 10);
    const packedSize = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra + comment;
    if (
      !/^(xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml))$/.test(
        name
      )
    )
      continue;
    if (size > 20 * 1024 * 1024) throw new Error("TOO_LARGE");
    const start =
      local +
      30 +
      bytes.readUInt16LE(local + 26) +
      bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + packedSize);
    files.set(
      name,
      method === 0
        ? Buffer.from(data)
        : inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 })
    );
  }
  return files;
}

const decode = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
    e === "lt"
      ? "<"
      : e === "gt"
        ? ">"
        : e === "amp"
          ? "&"
          : e === "quot"
            ? '"'
            : e === "apos"
              ? "'"
              : String.fromCodePoint(
                  e[1] === "x"
                    ? Number.parseInt(e.slice(2), 16)
                    : Number.parseInt(e.slice(1), 10)
                )
  );
const texts = (xml: string) =>
  Array.from(xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g), (m) =>
    decode(m[1])
  ).join("");
const columnIndex = (ref: string) => {
  const letters = ref.replace(/\d+$/, "");
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};

/** The first worksheet of an .xlsx as rows of text. */
export function parseXlsx(bytes: Buffer): string[][] {
  const files = unzip(bytes);
  const workbook = files.get("xl/workbook.xml")?.toString("utf8");
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
  if (!workbook || !rels) throw new Error("NOT_XLSX");
  const rid = workbook.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const target =
    rid &&
    rels.match(
      new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`)
    )?.[1];
  const sheetName = target
    ? `xl/${target.replace(/^\/?xl\//, "").replace(/^\//, "")}`
    : "xl/worksheets/sheet1.xml";
  const sheet = files.get(sheetName)?.toString("utf8");
  if (!sheet) throw new Error("NOT_XLSX");
  const shared = Array.from(
    (files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(
      /<si>([\s\S]*?)<\/si>/g
    ),
    (m) => texts(m[1])
  );
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const type = attrs.match(/\bt="([a-zA-Z]+)"/)?.[1];
      const inner = c[2] ?? "";
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      const value =
        type === "s"
          ? (shared[Number(v)] ?? "")
          : type === "inlineStr"
            ? texts(inner)
            : v !== undefined
              ? decode(v)
              : "";
      const index = ref ? columnIndex(ref) : row.length;
      if (index > 50) continue;
      while (row.length < index) row.push("");
      row[index] = value;
    }
    rows.push(row);
    if (rows.length > MAX_IMPORT_ROWS + 1) break;
  }
  return rows;
}

const HEADERS: Record<"name" | "email" | "role", RegExp> = {
  name: /^(full\s*name|name|recipient|الاسم|الاسم الكامل)$/i,
  email: /^(e-?mail|email address|البريد|البريد الإلكتروني)$/i,
  role: /^(role|الدور)$/i,
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validated recipients and the rows that cannot be used, with their line numbers. */
export function recipientsFrom(
  rows: string[][],
  roles: readonly string[]
): ImportResult {
  const cells = rows.map((r) => r.map((c) => c.trim()));
  const head = cells[0] ?? [];
  const find = (k: keyof typeof HEADERS) =>
    head.findIndex((c) => HEADERS[k].test(c));
  const hasHeader = find("name") >= 0 || find("email") >= 0;
  const col = {
    name: hasHeader ? find("name") : 0,
    email: hasHeader ? find("email") : 1,
    role: hasHeader ? find("role") : -1,
  };
  const body = (hasHeader ? cells.slice(1) : cells)
    .map((r, i) => ({ r, line: i + (hasHeader ? 2 : 1) }))
    .filter(({ r }) => r.some(Boolean));
  const truncated = body.length > MAX_IMPORT_ROWS;
  const recipients: ImportedRecipient[] = [];
  const problems: ImportProblem[] = [];
  const seen = new Set<string>();
  for (const { r, line } of body.slice(0, MAX_IMPORT_ROWS)) {
    const name = (r[col.name] ?? "").replace(/\s+/g, " ");
    const email = (r[col.email] ?? "").toLowerCase();
    const role =
      col.role >= 0 ? (r[col.role] ?? "").toLowerCase() || null : null;
    if (!name) problems.push({ line, reason: "MISSING_NAME", value: email });
    else if (name.length > 200)
      problems.push({
        line,
        reason: "NAME_TOO_LONG",
        value: name.slice(0, 40),
      });
    else if (!EMAIL.test(email) || email.length > 254)
      problems.push({ line, reason: "INVALID_EMAIL", value: email || name });
    else if (role && !roles.includes(role))
      problems.push({ line, reason: "INVALID_ROLE", value: role });
    else if (seen.has(email))
      problems.push({ line, reason: "DUPLICATE", value: email });
    else {
      seen.add(email);
      recipients.push({ line, name, email, role });
    }
  }
  return { recipients, problems, total: body.length, truncated };
}

/** A recipient list file, by its type: CSV text or an .xlsx workbook. */
export async function readRecipientFile(
  file: File,
  roles: readonly string[]
): Promise<ImportResult> {
  if (!file.size || file.size > MAX_IMPORT_BYTES) throw new Error("TOO_LARGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const xlsx = bytes
    .subarray(0, 4)
    .equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (xlsx) return recipientsFrom(parseXlsx(bytes), roles);
  if (
    !/\.(csv|txt)$/i.test(file.name) &&
    !["text/csv", "text/plain", "application/vnd.ms-excel", ""].includes(
      file.type
    )
  )
    throw new Error("UNSUPPORTED");
  return recipientsFrom(
    parseCsv(new TextDecoder("utf-8", { fatal: false }).decode(bytes)),
    roles
  );
}
