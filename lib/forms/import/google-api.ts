// A Google Forms API `Form` resource (forms.get, and JSON exports of it) as a SourceForm
// (ADR 0052). Untrusted input: every field is checked and text is cleaned. Pure.

import type {
  ChoiceKind,
  GoTo,
  SourceForm,
  SourceItem,
  SourceKind,
  SourceOption,
  SourceQuestion,
} from "./source";
import { cleanText } from "./text";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => cleanText(v, false);
const long = (v: unknown) => cleanText(v, true);
const int = (v: unknown, fallback: number) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : fallback;
};
const id = (v: unknown, fallback: string) =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : fallback;

/** Items beyond this are not read (Google allows fewer; this only bounds the work). */
const MAX_SOURCE_ITEMS = 600;

function goTo(option: Obj): GoTo | null {
  if (typeof option.goToSectionId === "string" && option.goToSectionId)
    return { kind: "section", id: id(option.goToSectionId, "") };
  switch (option.goToAction) {
    case "NEXT_SECTION":
      return { kind: "next" };
    case "SUBMIT_FORM":
      return { kind: "submit" };
    case "RESTART_FORM":
      return { kind: "restart" };
    default:
      return null;
  }
}

function choiceKind(v: unknown): ChoiceKind | null {
  return v === "RADIO" || v === "CHECKBOX" || v === "DROP_DOWN" ? v : null;
}

function question(q: Obj): SourceQuestion {
  if (isObj(q.choiceQuestion)) {
    const c = q.choiceQuestion;
    const type = choiceKind(c.type);
    if (type)
      return {
        kind: "choice",
        type,
        shuffle: c.shuffle === true,
        options: list(c.options).map((raw): SourceOption => {
          const o = obj(raw);
          return {
            value: text(o.value),
            isOther: o.isOther === true,
            goTo: goTo(o),
            hasImage: isObj(o.image),
          };
        }),
      };
    return { kind: "unknown", typeName: "choice question" };
  }
  if (isObj(q.textQuestion))
    return { kind: "text", paragraph: q.textQuestion.paragraph === true };
  if (isObj(q.scaleQuestion)) {
    const s = q.scaleQuestion;
    return {
      kind: "scale",
      low: int(s.low, 1),
      high: int(s.high, 5),
      lowLabel: text(s.lowLabel),
      highLabel: text(s.highLabel),
    };
  }
  if (isObj(q.ratingQuestion))
    return {
      kind: "rating",
      levels: int(q.ratingQuestion.ratingScaleLevel, 5),
    };
  if (isObj(q.dateQuestion))
    return {
      kind: "date",
      includeTime: q.dateQuestion.includeTime === true,
      includeYear: q.dateQuestion.includeYear !== false,
    };
  if (isObj(q.timeQuestion))
    return { kind: "time", duration: q.timeQuestion.duration === true };
  if (isObj(q.fileUploadQuestion)) {
    const f = q.fileUploadQuestion;
    return {
      kind: "file",
      types: list(f.types).filter((t): t is string => typeof t === "string"),
      maxFiles: f.maxFiles === undefined ? null : int(f.maxFiles, 1),
      maxBytes: f.maxFileSize === undefined ? null : int(f.maxFileSize, 0),
    };
  }
  const known = Object.keys(q).find((k) => k.endsWith("Question"));
  return { kind: "unknown", typeName: known ?? "question" };
}

function items(raw: unknown[]): SourceItem[] {
  const out: SourceItem[] = [];
  raw.slice(0, MAX_SOURCE_ITEMS).forEach((value, index) => {
    const item = obj(value);
    const base = {
      id: id(item.itemId, `item${index}`),
      title: text(item.title),
      description: long(item.description),
    };
    if (isObj(item.questionItem)) {
      const q = obj(item.questionItem.question);
      out.push({
        ...base,
        kind: "question",
        required: q.required === true,
        question: question(q),
        validation: null,
        hasImage: isObj(item.questionItem.image),
        graded: isObj(q.grading),
      });
    } else if (isObj(item.questionGroupItem)) {
      const group = item.questionGroupItem;
      const questions = list(group.questions).map(obj);
      if (isObj(group.grid)) {
        const columns = obj(group.grid.columns);
        out.push({
          ...base,
          kind: "grid",
          rows: questions.map((q, row) => ({
            id: id(q.questionId, `${base.id}r${row}`),
            title: text(obj(q.rowQuestion).title),
            required: q.required === true,
          })),
          columns: list(columns.options).map((o) => text(obj(o).value)),
          multiple: columns.type === "CHECKBOX",
          shuffle:
            group.grid.shuffleQuestions === true || columns.shuffle === true,
          validation: null,
          hasImage: isObj(group.image),
        });
      } else {
        // A group without a grid: each of its questions on its own.
        questions.forEach((q, n) =>
          out.push({
            id: id(q.questionId, `${base.id}q${n}`),
            title: n === 0 ? base.title : "",
            description: n === 0 ? base.description : "",
            kind: "question",
            required: q.required === true,
            question: question(q),
            validation: null,
            hasImage: false,
            graded: isObj(q.grading),
          })
        );
      }
    } else if (isObj(item.pageBreakItem)) {
      out.push({ ...base, kind: "section", previousGoTo: null });
    } else if (isObj(item.textItem)) {
      out.push({ ...base, kind: "text" });
    } else if (isObj(item.imageItem)) {
      out.push({ ...base, kind: "image" });
    } else if (isObj(item.videoItem)) {
      out.push({
        ...base,
        kind: "video",
        description: base.description || text(item.videoItem.caption),
      });
    } else {
      const known = Object.keys(item).find((k) => k.endsWith("Item"));
      out.push({ ...base, kind: "unknown", typeName: known ?? "item" });
    }
  });
  return out;
}

/** Whether a parsed JSON value looks like a Forms API form. */
export function isApiForm(value: unknown): boolean {
  return (
    isObj(value) &&
    isObj(value.info) &&
    (value.items === undefined || Array.isArray(value.items))
  );
}

/** The Form resource as a SourceForm. Call `isApiForm` first. */
export function sourceFromApiForm(
  value: unknown,
  kind: Extract<SourceKind, "google_api" | "json">
): SourceForm {
  const form = obj(value);
  const info = obj(form.info);
  const settings = obj(form.settings);
  const formId =
    typeof form.formId === "string" &&
    /^[A-Za-z0-9_-]{10,200}$/.test(form.formId)
      ? form.formId
      : null;
  const title = text(info.title) || text(info.documentTitle);
  return {
    kind,
    formKey: formId ?? `json:${title}`,
    formId,
    title,
    description: long(info.description),
    quiz: obj(settings.quizSettings).isQuiz === true,
    collectsEmail:
      settings.emailCollectionType === "VERIFIED" ||
      settings.emailCollectionType === "RESPONDER_INPUT",
    sectionNavigationKnown: false,
    items: items(list(form.items)),
  };
}
