// A registration form's structure and the rules for its answers (ADR 0046). The same rules as the
// database (private.form_structure_valid, form_structure_problems, form_condition_holds and
// form_answers in migration 0057), which stays the authority; this copy lets the builder, the
// preview and Core check before anything is sent. Pure and isomorphic: no I/O.

export type Language = "en" | "ar";
export type Localized = { en: string; ar: string };
type Text = Partial<Localized>;

export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "number",
  "date",
  "dropdown",
  "single_choice",
  "multiple_choice",
  "yes_no",
  "consent",
  "file",
] as const;
export const LAYOUT_TYPES = ["section", "description", "page_break"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export type LayoutType = (typeof LAYOUT_TYPES)[number];
export type ItemType = QuestionType | LayoutType;

export const CHOICE_TYPES = [
  "dropdown",
  "single_choice",
  "multiple_choice",
] as const;
export const isQuestion = (type: ItemType): type is QuestionType =>
  (QUESTION_TYPES as readonly string[]).includes(type);
export const hasOptions = (type: ItemType) =>
  (CHOICE_TYPES as readonly string[]).includes(type);

export type Option = { id: string; label?: Text };
export type ConditionOp = "equals" | "not_equals" | "includes";
/** Show the item when an earlier question's answer matches; `$participation` is built in. */
export type Condition = {
  question: string;
  op: ConditionOp;
  value: string | boolean;
};
export type FileKind = "pdf" | "image";
export type Validation = {
  maxLength?: number;
  min?: number | string;
  max?: number | string;
  integer?: boolean;
  minSelected?: number;
  maxSelected?: number;
  types?: FileKind[];
};
export type Item = {
  id: string;
  type: ItemType;
  label?: Text;
  help?: Text;
  required?: boolean;
  options?: Option[];
  validation?: Validation;
  condition?: Condition;
  /**
   * ADR 0053: whether a team leader collects this from teammates. Absent: worked out from the wording
   * (lib/forms/teammates.ts). Never sent to the website, whose copy of these rules rejects it.
   */
  teammate?: boolean;
};
export type Structure = { items: Item[] };

export type Participation = "individual" | "team";
export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;
export type AnswerCode =
  | "unknown"
  | "required"
  | "invalid"
  | "too_long"
  | "out_of_range"
  | "not_whole"
  | "unknown_option"
  | "too_few"
  | "too_many";
export type AnswerProblem = { question: string | null; code: AnswerCode };

export const PARTICIPATION_QUESTION = "$participation";
export const MAX_ITEMS = 150;
export const MAX_QUESTIONS = 100;
export const MAX_OPTIONS = 50;
export const TEXT_DEFAULT = { short_text: 200, long_text: 2000 } as const;
export const TEXT_MAX = { short_text: 500, long_text: 5000 } as const;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

const ID = /^q_[a-z0-9]{8,24}$/;
const OPTION_ID = /^o_[a-z0-9]{4,24}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE = /^\+[1-9][0-9]{6,14}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_KEEP_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).every((k) => keys.includes(k));
const isWhole = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n);

/** A real calendar date in YYYY-MM-DD. */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function textOk(v: unknown, max: number, multiline: boolean) {
  if (v === undefined) return true;
  if (!isObject(v) || !onlyKeys(v, ["en", "ar"])) return false;
  for (const lang of ["en", "ar"] as const) {
    const s = v[lang];
    if (s === undefined) continue;
    if (typeof s !== "string" || s.length > max) return false;
    if ((multiline ? CONTROL_KEEP_NEWLINE : CONTROL).test(s)) return false;
  }
  return true;
}

export const textPresent = (v: Text | undefined) =>
  Boolean(v && ((v.en ?? "").trim() || (v.ar ?? "").trim()));

/** The structural rules every saved working copy keeps (labels may still be empty). */
export function structureValid(s: unknown): s is Structure {
  if (!isObject(s) || !onlyKeys(s, ["items"]) || !Array.isArray(s.items))
    return false;
  if (s.items.length > MAX_ITEMS || JSON.stringify(s).length > 300_000)
    return false;
  const ids = new Set<string>();
  const refs = new Map<string, { type: ItemType; options: string[] }>();
  for (const raw of s.items) {
    if (
      !isObject(raw) ||
      !onlyKeys(raw, [
        "id",
        "type",
        "label",
        "help",
        "required",
        "options",
        "validation",
        "condition",
        "teammate",
      ])
    )
      return false;
    const { id, type } = raw;
    if (typeof id !== "string" || !ID.test(id) || ids.has(id)) return false;
    if (
      typeof type !== "string" ||
      ![...QUESTION_TYPES, ...LAYOUT_TYPES].includes(type as ItemType)
    )
      return false;
    const t = type as ItemType;
    if (!textOk(raw.label, 300, false) || !textOk(raw.help, 2000, true))
      return false;
    if (
      "required" in raw &&
      (typeof raw.required !== "boolean" || !isQuestion(t))
    )
      return false;
    if (
      "teammate" in raw &&
      (typeof raw.teammate !== "boolean" || !isQuestion(t))
    )
      return false;
    if (
      t === "page_break" &&
      ("label" in raw || "help" in raw || "condition" in raw)
    )
      return false;
    const options: string[] = [];
    if (hasOptions(t)) {
      if (!Array.isArray(raw.options) || raw.options.length > MAX_OPTIONS)
        return false;
      for (const o of raw.options) {
        if (
          !isObject(o) ||
          !onlyKeys(o, ["id", "label"]) ||
          typeof o.id !== "string" ||
          !OPTION_ID.test(o.id) ||
          options.includes(o.id) ||
          !textOk(o.label, 200, false)
        )
          return false;
        options.push(o.id);
      }
    } else if ("options" in raw) return false;
    if ("validation" in raw && !validationOk(t, raw.validation)) return false;
    if ("condition" in raw) {
      const c = raw.condition;
      if (
        !isObject(c) ||
        !onlyKeys(c, ["question", "op", "value"]) ||
        typeof c.question !== "string" ||
        !("value" in c)
      )
        return false;
      if (c.question === PARTICIPATION_QUESTION) {
        if (
          c.op !== "equals" ||
          (c.value !== "individual" && c.value !== "team")
        )
          return false;
      } else {
        const ref = refs.get(c.question);
        if (!ref) return false;
        if (ref.type === "yes_no") {
          if (c.op !== "equals" || typeof c.value !== "boolean") return false;
        } else if (ref.type === "multiple_choice") {
          if (
            c.op !== "includes" ||
            typeof c.value !== "string" ||
            !ref.options.includes(c.value)
          )
            return false;
        } else if (
          (c.op !== "equals" && c.op !== "not_equals") ||
          typeof c.value !== "string" ||
          !ref.options.includes(c.value)
        )
          return false;
      }
    }
    if (hasOptions(t)) refs.set(id, { type: t, options });
    else if (t === "yes_no") refs.set(id, { type: t, options: [] });
    ids.add(id);
  }
  return true;
}

function validationOk(type: ItemType, v: unknown) {
  if (!isObject(v)) return false;
  switch (type) {
    case "short_text":
    case "long_text":
      return (
        onlyKeys(v, ["maxLength"]) &&
        (!("maxLength" in v) ||
          (isWhole(v.maxLength) &&
            v.maxLength >= 1 &&
            v.maxLength <= TEXT_MAX[type]))
      );
    case "number":
      return (
        onlyKeys(v, ["min", "max", "integer"]) &&
        (!("min" in v) || typeof v.min === "number") &&
        (!("max" in v) || typeof v.max === "number") &&
        (!("integer" in v) || typeof v.integer === "boolean") &&
        !(
          typeof v.min === "number" &&
          typeof v.max === "number" &&
          v.min > v.max
        ) &&
        Math.abs(Number(v.min ?? 0)) <= 1e12 &&
        Math.abs(Number(v.max ?? 0)) <= 1e12
      );
    case "date":
      return (
        onlyKeys(v, ["min", "max"]) &&
        (!("min" in v) || isDate(v.min)) &&
        (!("max" in v) || isDate(v.max)) &&
        !(isDate(v.min) && isDate(v.max) && v.min > v.max)
      );
    case "multiple_choice":
      return (
        onlyKeys(v, ["minSelected", "maxSelected"]) &&
        (!("minSelected" in v) ||
          (isWhole(v.minSelected) &&
            v.minSelected >= 0 &&
            v.minSelected <= 50)) &&
        (!("maxSelected" in v) ||
          (isWhole(v.maxSelected) &&
            v.maxSelected >= 1 &&
            v.maxSelected <= 50)) &&
        !(
          isWhole(v.minSelected) &&
          isWhole(v.maxSelected) &&
          v.minSelected > v.maxSelected
        )
      );
    case "file":
      return (
        onlyKeys(v, ["types"]) &&
        (!("types" in v) ||
          (Array.isArray(v.types) &&
            v.types.length > 0 &&
            v.types.every((t) => t === "pdf" || t === "image") &&
            new Set(v.types).size === v.types.length))
      );
    default:
      return false;
  }
}

/** What publishing still needs, as the database names it (`label:<id>`, `options:<id>`…). */
export function structureProblems(s: Structure): string[] {
  const out: string[] = [];
  let questions = 0;
  for (const item of s.items) {
    if (!isQuestion(item.type)) {
      if (item.type === "description" && !textPresent(item.help))
        out.push(`text:${item.id}`);
      continue;
    }
    questions++;
    if (!textPresent(item.label)) out.push(`label:${item.id}`);
    if (hasOptions(item.type)) {
      if (!item.options?.length) out.push(`options:${item.id}`);
      if (item.options?.some((o) => !textPresent(o.label)))
        out.push(`option_label:${item.id}`);
    }
  }
  if (questions > MAX_QUESTIONS) out.push("too_many_questions");
  return out;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Whether an item's condition holds, given the visible answers before it. */
export function conditionHolds(
  condition: Condition | undefined,
  values: Answers,
  participation: Participation
) {
  if (!condition) return true;
  if (condition.question === PARTICIPATION_QUESTION)
    return participation === condition.value;
  const answer = values[condition.question];
  if (answer === undefined) return false;
  switch (condition.op) {
    case "equals":
      return same(answer, condition.value);
    case "not_equals":
      return !same(answer, condition.value);
    case "includes":
      return Array.isArray(answer) && answer.includes(String(condition.value));
    default:
      return false;
  }
}

const isEmpty = (v: unknown) =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0);

/**
 * Checks answers as the database does: only visible questions are kept (answers to hidden ones are
 * dropped), empty answers count as unanswered, and every visible required question needs one.
 */
export function checkAnswers(
  structure: Structure,
  participation: Participation,
  input: Record<string, unknown> | null | undefined
): { problems: AnswerProblem[]; answers: Answers } {
  const problems: AnswerProblem[] = [];
  const answers: Answers = {};
  const given = input ?? {};
  const answerable = new Set(
    structure.items.filter((i) => isQuestion(i.type)).map((i) => i.id)
  );
  for (const key of Object.keys(given))
    if (!answerable.has(key)) problems.push({ question: key, code: "unknown" });
  let sectionVisible = true;
  for (const item of structure.items) {
    if (item.type === "section") {
      sectionVisible = conditionHolds(item.condition, answers, participation);
      continue;
    }
    if (
      !isQuestion(item.type) ||
      !sectionVisible ||
      !conditionHolds(item.condition, answers, participation)
    )
      continue;
    const raw = given[item.id];
    if (isEmpty(raw)) {
      if (item.required) problems.push({ question: item.id, code: "required" });
      continue;
    }
    const checked = checkValue(item, raw);
    if ("code" in checked)
      problems.push({ question: item.id, code: checked.code });
    else answers[item.id] = checked.value;
  }
  return { problems, answers };
}

function checkValue(
  item: Item,
  raw: unknown
): { value: AnswerValue } | { code: AnswerCode } {
  const v = item.validation ?? {};
  switch (item.type) {
    case "short_text":
    case "long_text": {
      if (typeof raw !== "string") return { code: "invalid" };
      const text = raw.trim();
      if (text.length > (v.maxLength ?? TEXT_DEFAULT[item.type]))
        return { code: "too_long" };
      if (
        (item.type === "short_text" ? CONTROL : CONTROL_KEEP_NEWLINE).test(text)
      )
        return { code: "invalid" };
      return { value: text };
    }
    case "email": {
      const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (
        typeof raw !== "string" ||
        text.length > 254 ||
        !EMAIL.test(text) ||
        CONTROL.test(text)
      )
        return { code: "invalid" };
      return { value: text };
    }
    case "phone": {
      const text = typeof raw === "string" ? raw.trim() : "";
      return PHONE.test(text) ? { value: text } : { code: "invalid" };
    }
    case "number": {
      if (typeof raw !== "number" || !Number.isFinite(raw))
        return { code: "invalid" };
      if (v.integer && !Number.isInteger(raw)) return { code: "not_whole" };
      if (
        (typeof v.min === "number" && raw < v.min) ||
        (typeof v.max === "number" && raw > v.max) ||
        Math.abs(raw) > 1e12
      )
        return { code: "out_of_range" };
      return { value: raw };
    }
    case "date": {
      if (!isDate(raw)) return { code: "invalid" };
      if (
        (typeof v.min === "string" && raw < v.min) ||
        (typeof v.max === "string" && raw > v.max)
      )
        return { code: "out_of_range" };
      return { value: raw };
    }
    case "dropdown":
    case "single_choice":
      if (typeof raw !== "string") return { code: "invalid" };
      return item.options?.some((o) => o.id === raw)
        ? { value: raw }
        : { code: "unknown_option" };
    case "multiple_choice": {
      if (!Array.isArray(raw) || raw.some((a) => typeof a !== "string"))
        return { code: "invalid" };
      const picked = raw as string[];
      if (picked.some((a) => !item.options?.some((o) => o.id === a)))
        return { code: "unknown_option" };
      if (new Set(picked).size !== picked.length) return { code: "invalid" };
      if (picked.length < (v.minSelected ?? 0)) return { code: "too_few" };
      if (picked.length > (v.maxSelected ?? 50)) return { code: "too_many" };
      return { value: picked };
    }
    case "yes_no":
      return typeof raw === "boolean" ? { value: raw } : { code: "invalid" };
    case "consent":
      if (typeof raw !== "boolean") return { code: "invalid" };
      if (!raw && item.required) return { code: "required" };
      return { value: raw };
    case "file":
      return typeof raw === "string" && UUID.test(raw)
        ? { value: raw }
        : { code: "invalid" };
    default:
      return { code: "invalid" };
  }
}

/** The ids of the items shown for these answers (sections and layout included). */
export function visibleItems(
  structure: Structure,
  answers: Record<string, unknown>,
  participation: Participation
): Set<string> {
  const shown = new Set<string>();
  const values: Answers = {};
  let sectionVisible = true;
  for (const item of structure.items) {
    if (item.type === "section") {
      sectionVisible = conditionHolds(item.condition, values, participation);
      if (sectionVisible) shown.add(item.id);
      continue;
    }
    if (item.type === "page_break") {
      shown.add(item.id);
      continue;
    }
    if (
      !sectionVisible ||
      !conditionHolds(item.condition, values, participation)
    )
      continue;
    shown.add(item.id);
    if (isQuestion(item.type) && !isEmpty(answers[item.id])) {
      const checked = checkValue(item, answers[item.id]);
      if ("value" in checked) values[item.id] = checked.value;
    }
  }
  return shown;
}

/** The structure split into pages at page breaks (a page holds at least one item). */
export function pages(structure: Structure): Item[][] {
  const out: Item[][] = [[]];
  for (const item of structure.items) {
    if (item.type === "page_break") {
      if (out[out.length - 1].length) out.push([]);
    } else out[out.length - 1].push(item);
  }
  if (out.length > 1 && out[out.length - 1].length === 0) out.pop();
  return out;
}

/** A new random id: `q_` for items, `o_` for options. */
export function newId(prefix: "q" | "o") {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const body = Array.from(bytes, (b) => (b % 36).toString(36)).join("");
  return `${prefix}_${body}`;
}

/** Questions an item at `index` may depend on: earlier choice and yes/no questions. */
export function conditionSources(structure: Structure, index: number) {
  return structure.items
    .slice(0, index)
    .filter((i) => hasOptions(i.type) || i.type === "yes_no");
}

/**
 * Keeps a structure valid after an edit (a deleted, moved or retyped question, a removed option):
 * any condition that no longer points at an earlier question and one of its values is removed.
 * Returns the ids of the items whose condition was removed.
 */
export function repairConditions(structure: Structure): {
  structure: Structure;
  dropped: string[];
} {
  const dropped: string[] = [];
  const items = structure.items.map((item, index) => {
    const c = item.condition;
    if (!c || item.type === "page_break") {
      if (c) dropped.push(item.id);
      return c ? { ...item, condition: undefined } : item;
    }
    if (c.question === PARTICIPATION_QUESTION) return item;
    const source = conditionSources(structure, index).find(
      (s) => s.id === c.question
    );
    const ok =
      source &&
      (source.type === "yes_no"
        ? c.op === "equals" && typeof c.value === "boolean"
        : source.type === "multiple_choice"
          ? c.op === "includes" && source.options?.some((o) => o.id === c.value)
          : (c.op === "equals" || c.op === "not_equals") &&
            source.options?.some((o) => o.id === c.value));
    if (ok) return item;
    dropped.push(item.id);
    const { condition: _drop, ...rest } = item;
    void _drop;
    return rest;
  });
  return {
    structure: { items: items.map(stripUndefined) },
    dropped,
  };
}

/** JSON without undefined members, as the database stores it. */
export function stripUndefined<T extends object>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Text in the person's language, falling back to the other one. */
export function localized(text: Text | undefined, lang: Language) {
  const own = (text?.[lang] ?? "").trim();
  if (own) return own;
  return (text?.[lang === "en" ? "ar" : "en"] ?? "").trim();
}

/** An answer as readable text (exports, the responses table). */
export function answerText(
  item: Item | undefined,
  value: AnswerValue | undefined,
  lang: Language = "en",
  files: Record<string, string> = {}
): string {
  if (value === undefined || value === null) return "";
  if (!item) return Array.isArray(value) ? value.join(", ") : String(value);
  const option = (id: string) =>
    localized(item.options?.find((o) => o.id === id)?.label, lang) || id;
  switch (item.type) {
    case "dropdown":
    case "single_choice":
      return option(String(value));
    case "multiple_choice":
      return (Array.isArray(value) ? value : [String(value)])
        .map(option)
        .join(", ");
    case "yes_no":
      return value === true
        ? lang === "ar"
          ? "نعم"
          : "Yes"
        : lang === "ar"
          ? "لا"
          : "No";
    case "consent":
      return value === true
        ? lang === "ar"
          ? "موافق"
          : "Agreed"
        : lang === "ar"
          ? "غير موافق"
          : "Not agreed";
    case "file":
      return files[String(value)] ?? String(value);
    default:
      return Array.isArray(value) ? value.join(", ") : String(value);
  }
}

export const TYPE_LABELS: Record<ItemType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone",
  number: "Number",
  date: "Date",
  dropdown: "Dropdown",
  single_choice: "Single choice",
  multiple_choice: "Multiple choice (checkboxes)",
  yes_no: "Yes / No",
  consent: "Agreement / consent",
  file: "File upload",
  section: "Section title",
  description: "Description",
  page_break: "Page break",
};

export const ANSWER_MESSAGES: Record<
  | AnswerCode
  | "file"
  | "team_size"
  | "duplicate"
  | "not_member"
  | "already_registered"
  | "not_allowed",
  { en: string; ar: string }
> = {
  unknown: {
    en: "This question is not in the form.",
    ar: "هذا السؤال ليس في النموذج.",
  },
  required: { en: "This answer is required.", ar: "هذه الإجابة مطلوبة." },
  invalid: { en: "This answer is not valid.", ar: "هذه الإجابة غير صالحة." },
  too_long: { en: "This answer is too long.", ar: "هذه الإجابة طويلة جدًا." },
  out_of_range: {
    en: "This value is outside the allowed range.",
    ar: "هذه القيمة خارج النطاق المسموح.",
  },
  not_whole: { en: "Enter a whole number.", ar: "أدخل عددًا صحيحًا." },
  unknown_option: {
    en: "Choose one of the options.",
    ar: "اختر أحد الخيارات.",
  },
  too_few: { en: "Choose more options.", ar: "اختر عددًا أكبر من الخيارات." },
  too_many: { en: "Choose fewer options.", ar: "اختر عددًا أقل من الخيارات." },
  file: {
    en: "Upload a file of an accepted type again.",
    ar: "ارفع ملفًا من نوع مقبول مرة أخرى.",
  },
  team_size: {
    en: "The team does not have an allowed number of members.",
    ar: "عدد أعضاء الفريق غير مسموح.",
  },
  duplicate: {
    en: "This person is listed twice.",
    ar: "هذا الشخص مذكور مرتين.",
  },
  not_member: {
    en: "Every team member must be a Society member.",
    ar: "يجب أن يكون كل عضو في الفريق عضوًا في الجماعة.",
  },
  already_registered: {
    en: "This person is already registered for this form.",
    ar: "هذا الشخص مسجل بالفعل في هذا النموذج.",
  },
  not_allowed: {
    en: "This form does not take team entries.",
    ar: "هذا النموذج لا يقبل التسجيل كفريق.",
  },
};
