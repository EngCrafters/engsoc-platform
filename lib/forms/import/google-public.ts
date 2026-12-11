// The form description Google embeds in a public form page (`FB_PUBLIC_LOAD_DATA_`) as a
// SourceForm (ADR 0052). The format is not documented: the positions below were observed on live
// pages in December 2026 and agree with the open-source python-gforms parser. Anything unexpected
// is reported, not guessed. The data is parsed as JSON, never evaluated. Pure.

import type {
  GoTo,
  SourceForm,
  SourceItem,
  SourceOption,
  SourceQuestion,
  SourceValidation,
} from "./source";
import { cleanText } from "./text";

const MARKER = "FB_PUBLIC_LOAD_DATA_";
const MAX_DATA_CHARS = 2_500_000;
const MAX_SOURCE_ITEMS = 600;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const at = (v: unknown, ...path: number[]): unknown => {
  let x = v;
  for (const i of path) {
    if (!Array.isArray(x)) return undefined;
    x = x[i];
  }
  return x;
};
const text = (v: unknown) => cleanText(v, false);
const long = (v: unknown) => cleanText(v, true);
const flag = (v: unknown) => v === 1 || v === true;
/** Item IDs in hexadecimal, as the Forms API writes them, so both routes give the same keys. */
const hex = (n: number) =>
  Math.trunc(Math.abs(n)).toString(16).padStart(8, "0");
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/**
 * The JSON text of the array assigned to FB_PUBLIC_LOAD_DATA_, found by matching brackets
 * outside strings (so a `];` inside a question cannot end it early). Null when absent.
 */
function dataText(html: string): string | null {
  const start = html.indexOf(MARKER);
  if (start < 0) return null;
  const open = html.indexOf("[", start);
  const eq = html.indexOf("=", start);
  if (open < 0 || eq < 0 || eq > open || open - start > 80) return null;
  let depth = 0;
  let inString = false;
  for (let i = open; i < html.length && i - open < MAX_DATA_CHARS; i++) {
    const ch = html[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return html.slice(open, i + 1);
  }
  return null;
}

/** JavaScript's sparse array holes (`[1,,2]`) as nulls, outside strings, so JSON can read it. */
function fillHoles(js: string): string {
  let out = "";
  let inString = false;
  let previous = "";
  for (let i = 0; i < js.length; i++) {
    const ch = js[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += js[i + 1] ?? "";
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (/\s/.test(ch)) {
      out += ch;
      continue;
    }
    if ((ch === "," || ch === "]") && (previous === "," || previous === "["))
      if (!(ch === "]" && previous === "[")) out += "null";
    if (ch === '"') inString = true;
    out += ch;
    previous = ch;
  }
  return out;
}

/** The embedded data of a public form page, or null when the page has none. */
export function extractPublicData(html: string): unknown[] | null {
  const raw = dataText(html);
  if (!raw) return null;
  for (const candidate of [raw, fillHoles(raw)]) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (Array.isArray(value)) return value;
    } catch {
      // try the next form
    }
  }
  return null;
}

function goTo(v: unknown): GoTo | null {
  const n = num(v);
  if (v === null || v === undefined || n === null) return null;
  if (n === -2) return { kind: "next" };
  if (n === -3) return { kind: "submit" };
  if (n === -1) return { kind: "restart" };
  return n > 0 ? { kind: "section", id: hex(n) } : null;
}

const NUMBER_OPS: Record<
  number,
  Extract<SourceValidation, { kind: "number" }>["op"]
> = {
  1: "gt",
  2: "ge",
  3: "lt",
  4: "le",
  5: "eq",
  6: "ne",
  7: "between",
  8: "not_between",
  9: "is_number",
  10: "whole",
};

/** One validation entry: [type, subtype, args or message, message]. */
function validation(v: unknown): SourceValidation | null {
  if (!Array.isArray(v)) return null;
  const type = num(v[0]);
  const sub = num(v[1]);
  const args = list(v[2]).map(num);
  const first = args[0];
  switch (type) {
    case 1: {
      const op = sub === null ? undefined : NUMBER_OPS[sub];
      if (!op) return { kind: "unknown" };
      const needed =
        op === "between" || op === "not_between"
          ? 2
          : op === "is_number" || op === "whole"
            ? 0
            : 1;
      const values = args.slice(0, needed);
      if (values.length < needed || values.some((x) => x === null))
        return { kind: "unknown" };
      return { kind: "number", op, args: values as number[] };
    }
    case 2:
      if (sub === 102) return { kind: "email" };
      if (sub === 103) return { kind: "url" };
      if (sub === 100) return { kind: "text", op: "contains" };
      if (sub === 101) return { kind: "text", op: "not_contains" };
      return { kind: "unknown" };
    case 4:
      return { kind: "regex" };
    case 6:
      if (
        (sub === 202 || sub === 203) &&
        first !== null &&
        first !== undefined &&
        first >= 0
      )
        return {
          kind: "length",
          op: sub === 202 ? "max" : "min",
          value: first,
        };
      return { kind: "unknown" };
    case 7:
      if (
        (sub === 200 || sub === 201 || sub === 204) &&
        first !== null &&
        first !== undefined &&
        first >= 0
      )
        return {
          kind: "checkbox",
          op: sub === 200 ? "at_least" : sub === 201 ? "at_most" : "exactly",
          value: first,
        };
      return { kind: "unknown" };
    case 8:
      return { kind: "grid_columns" };
    default:
      return { kind: "unknown" };
  }
}

function options(entry: unknown): SourceOption[] {
  return list(at(entry, 1)).map((o) => ({
    value: text(at(o, 0)),
    isOther: flag(at(o, 4)),
    goTo: goTo(at(o, 2)),
    hasImage: Array.isArray(at(o, 5)),
  }));
}

const TYPE_NAMES: Record<number, string> = {
  14: "item type 14",
  18: "rating",
};

function item(raw: unknown, index: number): SourceItem | null {
  if (!Array.isArray(raw)) return null;
  const id = num(raw[0]);
  const base = {
    id: id === null ? `item${index}` : hex(id),
    title: text(raw[1]),
    description: long(raw[2]),
  };
  const type = num(raw[3]);
  const entries = list(raw[4]);
  const entry = entries[0];
  const required = flag(at(entry, 2));
  const hasImage = Array.isArray(raw[9]);
  const question = (
    q: SourceQuestion,
    v: SourceValidation | null = null
  ): SourceItem => ({
    ...base,
    kind: "question",
    required,
    question: q,
    validation: v,
    hasImage,
    graded: false,
  });
  switch (type) {
    case 0:
    case 1:
      return question(
        { kind: "text", paragraph: type === 1 },
        validation(at(entry, 4, 0))
      );
    case 2:
    case 3:
    case 4:
      return question(
        {
          kind: "choice",
          type: type === 2 ? "RADIO" : type === 3 ? "DROP_DOWN" : "CHECKBOX",
          options: options(entry),
          shuffle: flag(at(entry, 8)),
        },
        type === 4 ? validation(at(entry, 4, 0)) : null
      );
    case 5: {
      const values = list(at(entry, 1))
        .map((o) => num(at(o, 0)))
        .filter((n): n is number => n !== null);
      return question({
        kind: "scale",
        low: values.length ? Math.min(...values) : 1,
        high: values.length ? Math.max(...values) : 5,
        lowLabel: text(at(entry, 3, 0)),
        highLabel: text(at(entry, 3, 1)),
      });
    }
    case 6:
      return { ...base, kind: "text" };
    case 7:
      return {
        ...base,
        kind: "grid",
        rows: entries.map((e, row) => ({
          id:
            num(at(e, 0)) === null
              ? `${base.id}r${row}`
              : hex(num(at(e, 0)) as number),
          title: text(at(e, 3, 0)),
          required: flag(at(e, 2)),
        })),
        columns: list(at(entry, 1)).map((c) => text(at(c, 0))),
        multiple: flag(at(entry, 11, 0)),
        shuffle: flag(raw[7]),
        validation: validation(at(raw, 8, 0)),
        hasImage,
      };
    case 8:
      return { ...base, kind: "section", previousGoTo: goTo(raw[5]) };
    case 9:
      return question({
        kind: "date",
        includeTime: flag(at(entry, 7, 0)),
        includeYear:
          at(entry, 7, 1) === undefined ? true : flag(at(entry, 7, 1)),
      });
    case 10:
      return question({ kind: "time", duration: flag(at(entry, 6, 0)) });
    case 11:
      return { ...base, kind: "image" };
    case 12:
      return { ...base, kind: "video" };
    case 13:
      return question({
        kind: "file",
        types: [],
        maxFiles: null,
        maxBytes: null,
      });
    default: {
      const typeName =
        (type !== null && TYPE_NAMES[type]) || `item type ${type ?? "?"}`;
      // Something answerable (it has an entry) is a question, never dropped.
      if (Array.isArray(entry) && num(at(entry, 0)) !== null) {
        const opts = options(entry);
        return opts.length && opts.every((o) => o.value)
          ? question({
              kind: "choice",
              type: "RADIO",
              options: opts,
              shuffle: false,
            })
          : question({ kind: "unknown", typeName });
      }
      return { ...base, kind: "unknown", typeName };
    }
  }
}

/** The embedded data as a SourceForm, or null when its shape is not the expected one. */
export function sourceFromPublicData(
  data: unknown[],
  ids: { publicId: string | null; formId: string | null }
): SourceForm | null {
  const body = data[1];
  if (!Array.isArray(body) || !Array.isArray(body[1])) return null;
  const published =
    typeof data[14] === "string" ? data[14].replace(/^e\//, "") : null;
  const publicId =
    ids.publicId ??
    (published && /^[A-Za-z0-9_-]{20,200}$/.test(published) ? published : null);
  const items = list(body[1])
    .slice(0, MAX_SOURCE_ITEMS)
    .map(item)
    .filter((i): i is SourceItem => i !== null);
  return {
    kind: "google_public",
    formKey:
      ids.formId ?? publicId ?? `public:${text(body[8]) || text(data[3])}`,
    formId: ids.formId,
    title: text(body[8]) || text(data[3]),
    description: long(body[0]),
    quiz: false,
    collectsEmail: false,
    sectionNavigationKnown: true,
    items,
  };
}
