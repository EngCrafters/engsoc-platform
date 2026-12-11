// The shared normaliser (ADR 0052): a SourceForm, from any import method, as ESSQU items and an
// import report. Every Google question becomes at least one ESSQU question; what changes or is not
// imported is written in the report next to its item. Pure and isomorphic: the preview runs it again
// when the administrator changes the language mapping, and the server validates the result.

import {
  MAX_OPTIONS,
  TEXT_MAX,
  isQuestion,
  localized,
  type Condition,
  type FileKind,
  type Item,
  type Localized,
  type Option,
  type QuestionType,
  type Structure,
  type Validation,
} from "../structure";
import type {
  SourceForm,
  SourceItem,
  SourceOption,
  SourceValidation,
} from "./source";
import {
  comparable,
  fitLocalized,
  importedOptionId,
  importedQuestionId,
  toLocalized,
  type LanguageMode,
} from "./text";

export type Support = "full" | "partial" | "none";
/** Why an entry is left out by default: already in the form, looks like an existing question,
 * duplicates a field every registration asks, or has nothing to import. */
export type LeaveOutReason = "duplicate" | "similar" | "built_in" | "nothing";

export type ReportEntry = {
  key: string;
  title: string;
  googleType: string;
  /** What it became, in words ("Single choice", "3 questions"…). */
  result: string;
  support: Support;
  notes: string[];
  /** The ESSQU items it produced, in order (none when nothing is imported). */
  itemIds: string[];
  include: boolean;
  reason: LeaveOutReason | null;
};

export type ImportDraft = {
  title: Localized;
  description: Localized;
  items: Item[];
  report: ReportEntry[];
  /** Notes about the whole form (quiz settings, branching, email collection…). */
  notes: string[];
  googleQuestions: number;
};

export type NormalizeOptions = {
  language: LanguageMode;
  /** The form being imported into: its questions are recognised as duplicates. */
  existing?: Structure | null;
};

export const SUPPORT_LABELS: Record<Support, string> = {
  full: "Supported",
  partial: "Partly supported",
  none: "Not imported",
};

const TYPE_RESULT: Record<QuestionType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone",
  number: "Number",
  date: "Date",
  dropdown: "Dropdown",
  single_choice: "Single choice",
  multiple_choice: "Multiple choice",
  yes_no: "Yes / No",
  consent: "Agreement",
  file: "File upload",
};

function googleType(item: SourceItem): string {
  switch (item.kind) {
    case "question": {
      const q = item.question;
      switch (q.kind) {
        case "text":
          return q.paragraph ? "Paragraph" : "Short answer";
        case "choice":
          return q.type === "RADIO"
            ? "Multiple choice"
            : q.type === "CHECKBOX"
              ? "Checkboxes"
              : "Dropdown";
        case "scale":
          return "Linear scale";
        case "rating":
          return "Rating";
        case "date":
          return "Date";
        case "time":
          return "Time";
        case "file":
          return "File upload";
        default:
          return `Unknown question (${q.typeName})`;
      }
    }
    case "grid":
      return item.multiple ? "Checkbox grid" : "Multiple choice grid";
    case "section":
      return "Section";
    case "text":
      return "Title and description";
    case "image":
      return "Image";
    case "video":
      return "Video";
    default:
      return `Unknown item (${item.typeName})`;
  }
}

// Questions every registration already asks (name, email, phone), in English and Arabic.
const BUILT_IN = [
  /^(your |student |student full |your full )?(full |first |last |family |middle |sur)?name( in (english|arabic))?$/,
  /^(your )?e ?mail( address)?( mandatory| required)?$/,
  /^(your )?(phone|mobile|whatsapp|telephone|contact)( number| no)?( mandatory| required)?$/,
  /^(ال)?اسم( ال(كامل|ثلاثي|رباعي|اول|أول|عائلة))?$|^اسم العائلة$|^اسمك( الكامل)?$/,
  /^(ال)?بريد (ال)?(إ|ا)لكتروني$|^(ال)?(إ|ا)يميل$/,
  /^(رقم )?(ال)?(هاتف|جوال|واتساب|تواصل)$/,
];

function isBuiltIn(title: string) {
  if (Array.from(title).length > 120) return false;
  const parts = toLocalized(title, "auto");
  // A note in brackets ("Phone (used only to reach you)") doesn't change what is asked.
  return [title, parts.en, parts.ar]
    .map((t) => comparable(t.replace(/\s*[(（][^()（）]*[)）]\s*$/, "")))
    .filter(Boolean)
    .some((t) => BUILT_IN.some((re) => re.test(t)));
}

const OTHER: Localized = { en: "Other", ar: "أخرى" };
const OTHER_DETAIL: Localized = {
  en: "Other (please specify)",
  ar: "أخرى (يرجى التحديد)",
};
const TIME_HINT: Localized = {
  en: "Time of day, for example 14:30",
  ar: "الوقت، مثل 14:30",
};
const DURATION_HINT: Localized = {
  en: "Duration as hours:minutes:seconds, for example 1:30:00",
  ar: "المدة بالساعات والدقائق والثواني، مثل 1:30:00",
};

/** Fixed bilingual text, kept to the languages the administrator chose. */
const fixed = (text: Localized, mode: LanguageMode): Localized =>
  mode === "en"
    ? { en: text.en, ar: "" }
    : mode === "ar"
      ? { en: "", ar: text.ar }
      : { ...text };

const join = (a: string, b: string) => [a, b].filter(Boolean).join("\n");

export function normalize(
  source: SourceForm,
  options: NormalizeOptions
): ImportDraft {
  const mode = options.language;
  const existing = options.existing?.items ?? [];
  const existingIds = new Set(existing.map((i) => i.id));
  const existingLabels = new Map<string, Set<string>>();
  for (const i of existing) {
    if (!isQuestion(i.type)) continue;
    for (const lang of ["en", "ar"] as const) {
      const key = comparable(i.label?.[lang] ?? "");
      if (!key) continue;
      if (!existingLabels.has(key)) existingLabels.set(key, new Set());
      existingLabels.get(key)!.add(i.type);
    }
  }

  const items: Item[] = [];
  const report: ReportEntry[] = [];
  const notes: string[] = [];
  /** Google question ID → ESSQU question ID and option IDs (for conditions). */
  const choiceIds = new Map<string, { id: string; options: string[] }>();
  /** Google section ID → ESSQU section item ID. */
  const sectionIds = new Map<string, string>();
  const key = source.formKey;

  const label = (text: string, n: string[], what = "text") => {
    const { value, cut } = fitLocalized(toLocalized(text, mode), 300);
    if (cut) n.push(`The ${what} was shortened to 300 characters.`);
    return value;
  };
  const help = (text: string, n: string[]) => {
    if (!text) return undefined;
    const { value, cut } = fitLocalized(toLocalized(text, mode, true), 2000);
    if (cut) n.push("The description was shortened to 2,000 characters.");
    return value;
  };
  const optionLabel = (text: string, n: string[]) => {
    const { value, cut } = fitLocalized(toLocalized(text, mode), 200);
    if (cut) n.push("An option was shortened to 200 characters.");
    return value;
  };

  function choiceOptions(
    gid: string,
    opts: SourceOption[],
    n: string[]
  ): { options: Option[]; other: string | null; ids: string[] } {
    const out: Option[] = [];
    const ids: string[] = [];
    let other: string | null = null;
    let empty = 0;
    opts.forEach((o, index) => {
      if (o.isOther) {
        const id = importedOptionId(key, gid, index, "\u0000other");
        out.push({ id, label: fixed(OTHER, mode) });
        ids.push(id);
        other = id;
        return;
      }
      const id = importedOptionId(key, gid, index, o.value);
      if (!o.value) empty++;
      out.push({ id, label: optionLabel(o.value, n) });
      ids.push(id);
    });
    // Two options with the same text would get the same ID only if their positions matched too,
    // which cannot happen; still, keep IDs unique.
    const seen = new Set<string>();
    out.forEach((o, i) => {
      if (seen.has(o.id)) {
        o.id = importedOptionId(key, gid, i, `${o.id}#${i}`);
        ids[i] = o.id;
      }
      seen.add(o.id);
    });
    if (empty)
      n.push(
        `${empty} option${empty === 1 ? " has" : "s have"} no text; add it before publishing.`
      );
    if (opts.some((o) => o.hasImage)) n.push("Option images aren't imported.");
    if (out.length > MAX_OPTIONS)
      n.push(
        `It has ${out.length} options; ESSQU allows ${MAX_OPTIONS}. Remove some before importing, or leave it out.`
      );
    return { options: out, other, ids };
  }

  function textValidation(
    v: SourceValidation | null,
    paragraph: boolean,
    n: string[]
  ): { type: QuestionType; validation?: Validation; partial: boolean } {
    const base: QuestionType = paragraph ? "long_text" : "short_text";
    if (!v) return { type: base, partial: false };
    switch (v.kind) {
      case "email":
        if (paragraph) break;
        n.push(
          "Google checked for an email address, so it became an Email question."
        );
        return { type: "email", partial: false };
      case "number": {
        if (paragraph) break;
        const ok = v.args.every((a) => Math.abs(a) <= 1e12);
        if (!ok) {
          n.push(
            "The number limits are too large to keep; any number is accepted."
          );
          return { type: "number", partial: true };
        }
        const [a, b] = v.args;
        switch (v.op) {
          case "between":
            n.push(`Numbers from ${Math.min(a, b)} to ${Math.max(a, b)}.`);
            return {
              type: "number",
              validation: { min: Math.min(a, b), max: Math.max(a, b) },
              partial: false,
            };
          case "ge":
            n.push(`Numbers of at least ${a}.`);
            return { type: "number", validation: { min: a }, partial: false };
          case "le":
            n.push(`Numbers of at most ${a}.`);
            return { type: "number", validation: { max: a }, partial: false };
          case "gt":
            n.push(
              `Google asked for a number greater than ${a}; ESSQU accepts ${a} too.`
            );
            return { type: "number", validation: { min: a }, partial: true };
          case "lt":
            n.push(
              `Google asked for a number less than ${a}; ESSQU accepts ${a} too.`
            );
            return { type: "number", validation: { max: a }, partial: true };
          case "eq":
            n.push(`Only the number ${a}.`);
            return {
              type: "number",
              validation: { min: a, max: a },
              partial: false,
            };
          case "whole":
            n.push("Whole numbers only.");
            return {
              type: "number",
              validation: { integer: true },
              partial: false,
            };
          case "is_number":
            return { type: "number", partial: false };
          default:
            n.push(
              "Google's rule excluding some numbers isn't supported; any number is accepted."
            );
            return { type: "number", partial: true };
        }
      }
      case "length": {
        if (v.op === "min") {
          n.push(
            `Google asked for at least ${v.value} characters; a minimum length isn't supported.`
          );
          return { type: base, partial: true };
        }
        const max = TEXT_MAX[base];
        if (v.value < 1) return { type: base, partial: false };
        if (v.value > max) {
          n.push(
            `Google allowed ${v.value} characters; ESSQU allows at most ${max}.`
          );
          return { type: base, validation: { maxLength: max }, partial: true };
        }
        n.push(`At most ${v.value} characters.`);
        return {
          type: base,
          validation: { maxLength: v.value },
          partial: false,
        };
      }
      default:
        break;
    }
    n.push(
      v.kind === "url"
        ? "Google checked for a web address; that check isn't supported, so any text is accepted."
        : v.kind === "regex"
          ? "Google's pattern (regular expression) check isn't supported; any text is accepted."
          : v.kind === "text"
            ? "Google's “contains” check isn't supported; any text is accepted."
            : "A Google validation rule wasn't recognised and wasn't imported."
    );
    return { type: base, partial: true };
  }

  function checkboxLimits(
    v: SourceValidation | null,
    count: number,
    n: string[]
  ): Validation | undefined {
    if (!v) return undefined;
    if (v.kind !== "checkbox") {
      n.push("A Google validation rule wasn't recognised and wasn't imported.");
      return undefined;
    }
    const value = Math.min(
      Math.max(0, Math.trunc(v.value)),
      Math.min(count, 50)
    );
    if (v.op === "at_least") {
      n.push(`At least ${value} choice${value === 1 ? "" : "s"}.`);
      return value > 0 ? { minSelected: value } : undefined;
    }
    if (v.op === "at_most") {
      n.push(`At most ${Math.max(1, value)} choice${value === 1 ? "" : "s"}.`);
      return { maxSelected: Math.max(1, value) };
    }
    n.push(`Exactly ${Math.max(1, value)} choice${value === 1 ? "" : "s"}.`);
    return { minSelected: Math.max(1, value), maxSelected: Math.max(1, value) };
  }

  function add(
    entry: Omit<ReportEntry, "include" | "reason" | "itemIds">,
    produced: Item[],
    builtIn = false
  ) {
    let reason: LeaveOutReason | null = null;
    const questions = produced.filter((i) => isQuestion(i.type));
    if (!produced.length) reason = "nothing";
    else if (produced.some((i) => existingIds.has(i.id))) reason = "duplicate";
    else if (
      questions.length &&
      questions.every((q) => {
        const keys = [q.label?.en ?? "", q.label?.ar ?? ""]
          .map(comparable)
          .filter(Boolean);
        return keys.some((k) => existingLabels.get(k)?.has(q.type));
      })
    )
      reason = "similar";
    else if (builtIn) reason = "built_in";
    if (reason === "duplicate")
      entry.notes.unshift("Already in this form from an earlier import.");
    if (reason === "similar")
      entry.notes.unshift(
        "The form already has a question with this text and type."
      );
    if (reason === "built_in")
      entry.notes.unshift(
        "Every registration already asks for name, email and phone, so this is left out unless you add it."
      );
    items.push(...produced);
    report.push({
      ...entry,
      itemIds: produced.map((i) => i.id),
      include: reason === null,
      reason,
    });
  }

  let googleQuestions = 0;
  for (const s of source.items) {
    const n: string[] = [];
    const base = {
      key: s.id,
      title: s.title || s.description.split("\n")[0] || "",
      googleType: googleType(s),
    };
    switch (s.kind) {
      case "question": {
        googleQuestions++;
        const id = importedQuestionId(key, s.id);
        const q = s.question;
        const item: Item = {
          id,
          type: "short_text",
          label: label(s.title, n, "question"),
          required: s.required,
        };
        const h = help(s.description, n);
        if (h) item.help = h;
        if (!s.title)
          n.push(
            "The question has no text in Google; add it before publishing."
          );
        if (s.hasImage) n.push("The question's image isn't imported.");
        if (s.graded) n.push("Quiz points and answer keys aren't imported.");
        let support: Support = "full";
        const extra: Item[] = [];
        switch (q.kind) {
          case "text": {
            const mapped = textValidation(s.validation, q.paragraph, n);
            item.type = mapped.type;
            if (mapped.validation) item.validation = mapped.validation;
            if (mapped.partial) support = "partial";
            break;
          }
          case "choice": {
            item.type =
              q.type === "RADIO"
                ? "single_choice"
                : q.type === "CHECKBOX"
                  ? "multiple_choice"
                  : "dropdown";
            const made = choiceOptions(s.id, q.options, n);
            item.options = made.options;
            choiceIds.set(s.id, { id, options: made.ids });
            if (q.shuffle) {
              n.push(
                "Google shuffled the options; ESSQU shows them in this order."
              );
              support = "partial";
            }
            if (
              q.options.some((o) => o.hasImage) ||
              made.options.length > MAX_OPTIONS
            )
              support = "partial";
            if (q.type === "CHECKBOX") {
              const limits = checkboxLimits(
                s.validation,
                made.options.length,
                n
              );
              if (limits) item.validation = limits;
            }
            if (made.other) {
              support = "partial";
              n.push(
                "Google's “Other” answer became an “Other” option and a follow-up question for the details, shown when it is chosen."
              );
              const condition: Condition = {
                question: id,
                op: item.type === "multiple_choice" ? "includes" : "equals",
                value: made.other,
              };
              extra.push({
                id: importedQuestionId(key, s.id, "other"),
                type: "short_text",
                label: fixed(OTHER_DETAIL, mode),
                required: true,
                condition,
              });
            }
            break;
          }
          case "scale":
          case "rating": {
            item.type = "single_choice";
            support = "partial";
            const low =
              q.kind === "scale" ? Math.max(0, Math.min(q.low, 1)) : 1;
            const high =
              q.kind === "scale"
                ? Math.min(Math.max(q.high, low + 1), 10)
                : Math.min(Math.max(q.levels, 3), 10);
            const lowText =
              q.kind === "scale"
                ? toLocalized(q.lowLabel, mode)
                : { en: "", ar: "" };
            const highText =
              q.kind === "scale"
                ? toLocalized(q.highLabel, mode)
                : { en: "", ar: "" };
            const ids: string[] = [];
            item.options = [];
            for (let v = low; v <= high; v++) {
              const end = v === low ? lowText : v === high ? highText : null;
              const text = (lang: "en" | "ar") => {
                const word = end?.[lang] ?? "";
                return word ? `${v} — ${word}` : String(v);
              };
              const oid = importedOptionId(key, s.id, v, `scale${v}`);
              ids.push(oid);
              item.options.push({
                id: oid,
                label: fitLocalized(
                  mode === "ar"
                    ? { en: "", ar: text("ar") }
                    : mode === "en"
                      ? { en: text("en"), ar: "" }
                      : { en: text("en"), ar: text("ar") },
                  200
                ).value,
              });
            }
            n.push(
              q.kind === "scale"
                ? `The linear scale became a single choice from ${low} to ${high}, with its end labels.`
                : `The ${q.levels}-level rating became a single choice from 1 to ${high}.`
            );
            break;
          }
          case "date":
            item.type = "date";
            if (q.includeTime) {
              n.push(
                "Google also asked for a time of day; only the date is asked."
              );
              support = "partial";
            }
            if (!q.includeYear) {
              n.push(
                "Google didn't ask for the year; ESSQU asks for a full date."
              );
              support = "partial";
            }
            break;
          case "time": {
            item.type = "short_text";
            item.validation = { maxLength: 20 };
            const hint = fixed(q.duration ? DURATION_HINT : TIME_HINT, mode);
            item.help = {
              en: join(item.help?.en ?? "", hint.en),
              ar: join(item.help?.ar ?? "", hint.ar),
            };
            n.push(
              `ESSQU has no ${q.duration ? "duration" : "time"} question, so it became short text with a format hint.`
            );
            support = "partial";
            break;
          }
          case "file": {
            item.type = "file";
            support = "partial";
            const kinds = new Set<FileKind>();
            const other: string[] = [];
            for (const t of q.types) {
              if (t === "PDF") kinds.add("pdf");
              else if (t === "IMAGE") kinds.add("image");
              else if (t !== "ANY" && t !== "FILE_TYPE_UNSPECIFIED")
                other.push(t.toLowerCase());
            }
            if (kinds.size) item.validation = { types: Array.from(kinds) };
            n.push(
              `ESSQU accepts one PDF or image file up to 4 MB${other.length ? `; Google also allowed ${other.join(", ")}` : ""}.`
            );
            if (q.maxFiles && q.maxFiles > 1)
              n.push(
                `Google allowed up to ${q.maxFiles} files; ESSQU takes one.`
              );
            if (!q.types.length && source.kind === "google_public")
              n.push("The public page doesn't show Google's file settings.");
            break;
          }
          default:
            item.type = "short_text";
            support = "partial";
            n.push(
              `Google's “${q.typeName}” question isn't known, so it became short text. Check it.`
            );
        }
        const builtIn =
          ["short_text", "long_text", "email", "phone"].includes(item.type) &&
          isBuiltIn(s.title);
        add(
          {
            ...base,
            result: extra.length
              ? `${TYPE_RESULT[item.type as QuestionType]} + follow-up`
              : TYPE_RESULT[item.type as QuestionType],
            support,
            notes: n,
          },
          [item, ...extra],
          builtIn
        );
        break;
      }
      case "grid": {
        googleQuestions += s.rows.length;
        const title = toLocalized(s.title, mode);
        const produced: Item[] = s.rows.map((row, index) => {
          const rowText = toLocalized(row.title, mode);
          const combined = (lang: "en" | "ar"): string => {
            const other = lang === "en" ? "ar" : "en";
            const t = title[lang] || (rowText[lang] ? title[other] : "");
            const r = rowText[lang] || (title[lang] ? rowText[other] : "");
            return [t, r].filter(Boolean).join(" — ");
          };
          const qid = importedQuestionId(key, s.id, `row${index}`);
          const item: Item = {
            id: qid,
            type: s.multiple ? "multiple_choice" : "single_choice",
            label: fitLocalized({ en: combined("en"), ar: combined("ar") }, 300)
              .value,
            required: row.required,
            options: s.columns.map((c, col) => ({
              id: importedOptionId(key, qid, col, c),
              label: optionLabel(c, n),
            })),
          };
          if (index === 0) {
            const h = help(s.description, n);
            if (h) item.help = h;
          }
          return item;
        });
        n.push(
          `The grid became one ${s.multiple ? "multiple-choice" : "single-choice"} question per row (${s.rows.length}).`
        );
        if (s.validation?.kind === "grid_columns")
          n.push("Google's “one answer per column” rule isn't supported.");
        if (s.shuffle)
          n.push("Google shuffled the rows; ESSQU shows them in this order.");
        if (s.hasImage) n.push("The grid's image isn't imported.");
        if (!s.rows.length)
          n.push("The grid has no rows, so there is nothing to import.");
        if (s.columns.length > MAX_OPTIONS)
          n.push(
            `It has ${s.columns.length} columns; ESSQU allows ${MAX_OPTIONS} options.`
          );
        add(
          {
            ...base,
            result: `${s.rows.length} ${s.multiple ? "multiple-choice" : "single-choice"} question${s.rows.length === 1 ? "" : "s"}`,
            support: s.rows.length ? "partial" : "none",
            notes: n,
          },
          produced
        );
        break;
      }
      case "section": {
        const id = importedQuestionId(key, s.id);
        sectionIds.set(s.id, id);
        const section: Item = {
          id,
          type: "section",
          label: label(s.title, n, "section title"),
        };
        const h = help(s.description, n);
        if (h) section.help = h;
        add(
          {
            ...base,
            title: s.title || "Untitled section",
            result: "New page and section",
            support: "full",
            notes: n,
          },
          [
            { id: importedQuestionId(key, s.id, "page"), type: "page_break" },
            section,
          ]
        );
        break;
      }
      case "text": {
        const produced: Item[] = [];
        if (s.title || s.description) {
          const item: Item = {
            id: importedQuestionId(key, s.id),
            type: "description",
          };
          if (s.description) {
            if (s.title) item.label = label(s.title, n, "title");
            item.help = help(s.description, n);
          } else item.help = help(s.title, n);
          produced.push(item);
        } else n.push("The block is empty.");
        add(
          {
            ...base,
            result: produced.length ? "Description" : "Nothing",
            support: produced.length ? "full" : "none",
            notes: n,
          },
          produced
        );
        break;
      }
      case "image":
      case "video":
        n.push(
          s.kind === "image"
            ? "Images aren't imported. Add it in the builder's description text if it matters."
            : "Videos aren't imported. Add a link in a description if it matters."
        );
        add(
          {
            ...base,
            title: s.title || (s.kind === "image" ? "Image" : "Video"),
            result: "Nothing",
            support: "none",
            notes: n,
          },
          []
        );
        break;
      default:
        n.push(
          `Google's “${s.typeName}” item isn't known and has nothing to answer, so it isn't imported.`
        );
        add({ ...base, result: "Nothing", support: "none", notes: n }, []);
    }
  }

  // A page break before anything else would make an empty first page.
  if (items[0]?.type === "page_break") {
    const first = items.shift()!;
    const entry = report.find((e) => e.itemIds.includes(first.id));
    if (entry) entry.itemIds = entry.itemIds.filter((i) => i !== first.id);
  }

  const branching = branchConditions(source, choiceIds, sectionIds);
  notes.push(...branching.notes);
  for (const [sectionId, outcome] of branching.sections) {
    const entry = report.find((e) => e.itemIds.includes(sectionId));
    const item = items.find((i) => i.id === sectionId);
    if (!entry || !item) continue;
    if (outcome.condition) {
      item.condition = outcome.condition;
      const question = items.find((i) => i.id === outcome.condition!.question);
      const option = question?.options?.find(
        (o) => o.id === outcome.condition!.value
      );
      entry.notes.push(
        `Shown only when “${localized(question?.label, "en") || localized(question?.label, "ar")}” ${outcome.condition.op === "equals" ? "is" : "is not"} “${localized(option?.label, "en") || localized(option?.label, "ar")}”, as Google's go-to-section did.`
      );
      entry.result = "New page and conditional section";
    } else if (outcome.note) {
      entry.notes.push(outcome.note);
      entry.support = "partial";
    }
  }

  if (source.quiz)
    notes.push(
      "This is a quiz in Google. Points, answer keys and feedback aren't imported."
    );
  if (source.collectsEmail)
    notes.push(
      "Google collected respondents' email addresses. ESSQU registrations always ask for name and email, so nothing is lost."
    );

  return {
    title: fitLocalized(toLocalized(source.title, mode), 200).value,
    description: fitLocalized(toLocalized(source.description, mode, true), 5000)
      .value,
    items,
    report,
    notes,
    googleQuestions,
  };
}

// --------------------------------------------------------------------------------------------
// Branching: Google's go-to-section navigation as section conditions, where that is exact.
// --------------------------------------------------------------------------------------------

type Outcome = { condition: Condition | null; note: string | null };
const MAX_PATHS = 4096;

/**
 * Follows every path through the form (each combination of answers to the questions that branch,
 * plus "not answered" for optional ones) and gives a section a condition only when one earlier
 * question's answer decides exactly whether Google shows it.
 */
export function branchConditions(
  source: SourceForm,
  choiceIds: Map<string, { id: string; options: string[] }>,
  sectionIds: Map<string, string>
): { sections: Map<string, Outcome>; notes: string[] } {
  const sections = new Map<string, Outcome>();
  const notes: string[] = [];
  type Branch = {
    gid: string;
    page: number;
    options: SourceOption[];
    required: boolean;
  };
  type Page = {
    section: string | null;
    branch: Branch | null;
    branches: number;
  };
  const pages: Page[] = [{ section: null, branch: null, branches: 0 }];
  const ends: (SourceItem & { kind: "section" })[] = [];
  for (const item of source.items) {
    if (item.kind === "section") {
      pages.push({ section: item.id, branch: null, branches: 0 });
      ends.push(item);
    } else if (
      item.kind === "question" &&
      item.question.kind === "choice" &&
      item.question.type !== "CHECKBOX" &&
      item.question.options.some((o) => o.goTo !== null)
    ) {
      const page = pages[pages.length - 1];
      page.branch = {
        gid: item.id,
        page: pages.length - 1,
        options: item.question.options,
        required: item.required,
      };
      page.branches++;
    }
  }
  // Where each page goes when it ends without a branching answer: the next page's section says.
  const exits = pages.map(
    (_, p) =>
      (source.sectionNavigationKnown ? ends[p]?.previousGoTo : null) ?? {
        kind: "next" as const,
      }
  );
  const branches = pages
    .map((p) => p.branch)
    .filter((b): b is Branch => b !== null);
  const jumps = exits.some((e) => e.kind !== "next");
  if (!branches.length && !jumps) return { sections, notes };
  if (pages.some((p) => p.branches > 1))
    notes.push(
      "A section has more than one question that branches; as in Google, the last one decides where the respondent goes."
    );
  if (!source.sectionNavigationKnown && branches.length)
    notes.push(
      "The Google Forms API doesn't say where a section goes when it ends, so the conditions assume each section continues to the next one. Check the conditional sections."
    );

  const sizes = branches.map((b) => b.options.length + (b.required ? 0 : 1));
  const total = sizes.reduce((a, b) => a * b, 1);
  if (total > MAX_PATHS) {
    notes.push(
      "The form branches in too many ways to work out conditions; sections were imported without conditions. Add them in the builder."
    );
    return { sections, notes };
  }
  const pageIndex = new Map(pages.map((p, i) => [p.section, i]));
  const paths: { choice: number[]; seen: Set<number> }[] = [];
  let loops = false;
  for (let n = 0; n < total; n++) {
    const choice: number[] = [];
    let rest = n;
    for (const size of sizes) {
      choice.push(rest % size);
      rest = Math.floor(rest / size);
    }
    // Index `options.length` stands for "not answered".
    const seen = new Set<number>();
    let pos = 0;
    let loop = false;
    while (pos < pages.length) {
      if (seen.has(pos)) {
        loop = true;
        break;
      }
      seen.add(pos);
      const branch = pages[pos].branch;
      const b = branch ? branches.indexOf(branch) : -1;
      const picked =
        b >= 0 && choice[b] < branch!.options.length
          ? branch!.options[choice[b]]
          : null;
      const target = picked
        ? (picked.goTo ?? { kind: "next" as const })
        : exits[pos];
      if (target.kind === "submit") break;
      if (target.kind === "restart") {
        loop = true;
        break;
      }
      pos =
        target.kind === "section"
          ? (pageIndex.get(target.id) ?? pos + 1)
          : pos + 1;
    }
    if (loop) loops = true;
    paths.push({ choice, seen });
  }
  if (loops) {
    notes.push(
      "Google's navigation goes back to an earlier section or restarts the form; ESSQU forms only go forward, so sections were imported without conditions."
    );
    return { sections, notes };
  }

  pages.forEach((page, p) => {
    if (!page.section) return;
    const sid = sectionIds.get(page.section);
    if (!sid) return;
    const shown = paths.filter((x) => x.seen.has(p)).length;
    if (shown === paths.length) return;
    if (shown === 0) {
      sections.set(sid, {
        condition: null,
        note: "Google never shows this section (no answer leads to it); it is imported without a condition.",
      });
      return;
    }
    for (let b = branches.length - 1; b >= 0; b--) {
      const branch = branches[b];
      if (branch.page >= p) continue;
      const ids = choiceIds.get(branch.gid);
      if (!ids) continue;
      const values = new Set<number>();
      for (const x of paths)
        if (
          x.seen.has(p) &&
          x.seen.has(branch.page) &&
          x.choice[b] < branch.options.length
        )
          values.add(x.choice[b]);
      if (!values.size) continue;
      const exact = paths.every(
        (x) =>
          x.seen.has(p) ===
          (x.seen.has(branch.page) &&
            x.choice[b] < branch.options.length &&
            values.has(x.choice[b]))
      );
      if (!exact) continue;
      if (values.size === 1) {
        sections.set(sid, {
          condition: {
            question: ids.id,
            op: "equals",
            value: ids.options[[...values][0]],
          },
          note: null,
        });
        return;
      }
      if (values.size === branch.options.length - 1) {
        const missing = branch.options.findIndex((_, i) => !values.has(i));
        sections.set(sid, {
          condition: {
            question: ids.id,
            op: "not_equals",
            value: ids.options[missing],
          },
          note: null,
        });
        return;
      }
    }
    sections.set(sid, {
      condition: null,
      note: "Google shows this section only for some answers, which one ESSQU condition can't express; it is imported without a condition. Add one in the builder if needed.",
    });
  });
  return { sections, notes };
}
