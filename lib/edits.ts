// What an editor holds while someone types, next to what is saved (the event editor, a form's
// settings). Pure and client-safe, so what counts as a change is unit tested.

/** Text that differs only by outer spaces is the same: saving trims them. */
const same = (a: unknown, b: unknown) =>
  typeof a === "string" && typeof b === "string"
    ? a.trim() === b.trim()
    : a === b;

/** The fields that differ between two versions. */
export const changedKeys = <T extends object>(draft: T, saved: T) =>
  (Object.keys(saved) as (keyof T)[]).filter(
    (key) => !same(draft[key], saved[key])
  );

/**
 * A newer saved version under someone's edits: fields they have not touched take the new value, and
 * every edit stays. Text that differs only by outer spaces stays as typed, so a save never takes a
 * word's space from under the cursor.
 */
export const mergeEdits = <T extends object>(
  draft: T,
  before: T,
  after: T
): T =>
  Object.fromEntries(
    (Object.keys(after) as (keyof T)[]).map((key) => [
      key,
      same(draft[key], before[key]) && !same(draft[key], after[key])
        ? after[key]
        : draft[key],
    ])
  ) as T;
