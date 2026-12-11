// How imported items join a form (ADR 0052): a new form, appended to the working copy, or replacing
// its questions. Questions that already have answers stay unless the administrator removes them
// explicitly, and an ID that has answers is never given to a different question. The preview shows
// this result and the server computes it again from the form as it is; the database checks the
// same rules (private.form_import). Pure.

import {
  MAX_ITEMS,
  MAX_QUESTIONS,
  isQuestion,
  repairConditions,
  stripUndefined,
  structureValid,
  type Item,
  type Structure,
} from "../structure";
import { digest } from "./text";

export type ImportMode = "new" | "append" | "replace";

export type ComposeInput = {
  existing: Structure;
  /** Question ID → number of answers, for the form's registrations (every version). */
  answered: Record<string, number>;
  imported: Item[];
  mode: ImportMode;
  removeAnswered: boolean;
};

export type ComposeResult = {
  structure: Structure;
  /** Existing items the import removes (replace). */
  removed: Item[];
  /** Existing answered questions kept although replacing (removeAnswered off). */
  kept: Item[];
  /** Imported items left out because the same question is already in the form. */
  duplicates: string[];
  /** Imported IDs that had answers under an earlier question, given new IDs. */
  renamed: Record<string, string>;
  /** Items whose condition was removed because its question is no longer before them. */
  droppedConditions: string[];
  /** What stops the import: invalid structure, too many items or questions. */
  problems: string[];
};

export const COMPOSE_PROBLEMS: Record<string, string> = {
  invalid:
    "Something in the imported questions isn't valid (for example more than 50 options in a question). Fix or leave out the flagged items.",
  too_many_items: `A form can have at most ${MAX_ITEMS} items (questions, sections, descriptions and page breaks). Leave some out.`,
  too_many_questions: `A form can have at most ${MAX_QUESTIONS} questions. Leave some out.`,
  empty: "Choose at least one item to import.",
};

const fresh = (id: string) => `q_${digest(`${id}\u0000renamed`, 18)}`;

export function composeImport(input: ComposeInput): ComposeResult {
  const { existing, answered, mode, removeAnswered } = input;
  const answeredIds = new Set(Object.keys(answered));
  const removed: Item[] = [];
  const kept: Item[] = [];
  let base: Item[] = [];
  if (mode === "append") base = existing.items;
  else if (mode === "replace") {
    // Answered questions stay as they are, so the questions their conditions depend on stay too.
    const keep = new Set(
      removeAnswered
        ? []
        : existing.items.filter((i) => answeredIds.has(i.id)).map((i) => i.id)
    );
    for (let i = existing.items.length - 1; i >= 0; i--) {
      const item = existing.items[i];
      if (keep.has(item.id) && item.condition)
        keep.add(item.condition.question);
    }
    for (const item of existing.items) {
      if (keep.has(item.id)) {
        base.push(item);
        kept.push(item);
      } else removed.push(item);
    }
  }
  const baseIds = new Set(base.map((i) => i.id));

  const duplicates: string[] = [];
  const renamed: Record<string, string> = {};
  const imported: Item[] = [];
  for (const item of input.imported) {
    if (baseIds.has(item.id)) {
      duplicates.push(item.id);
      continue;
    }
    if (answeredIds.has(item.id)) {
      // Its answers belong to the question that had this ID before; this one starts afresh.
      renamed[item.id] = fresh(item.id);
      imported.push({ ...item, id: renamed[item.id] });
    } else imported.push(item);
  }
  const remap = (item: Item): Item =>
    item.condition && renamed[item.condition.question]
      ? {
          ...item,
          condition: {
            ...item.condition,
            question: renamed[item.condition.question],
          },
        }
      : item;

  const repaired = repairConditions({
    items: [...base, ...imported.map(remap)],
  });
  const structure = stripUndefined(repaired.structure);
  const problems: string[] = [];
  if (!input.imported.length) problems.push("empty");
  if (!structureValid(structure)) problems.push("invalid");
  if (structure.items.length > MAX_ITEMS) problems.push("too_many_items");
  if (structure.items.filter((i) => isQuestion(i.type)).length > MAX_QUESTIONS)
    problems.push("too_many_questions");
  return {
    structure,
    removed,
    kept,
    duplicates,
    renamed,
    droppedConditions: repaired.dropped,
    problems: Array.from(new Set(problems)),
  };
}
