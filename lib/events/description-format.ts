// The description editor's buttons (ADR 0053): each writes the plain text that
// lib/events/description.ts reads back as a heading, a list, bold or a link. Pure, so it is tested.

const BULLET = /^\s*(?:[•●▪◦‣·○■□➢➤]\s*|[-–*]\s+)/;
const NUMBER = /^\s*\(?(?:[0-9]{1,3}|[\u0660-\u0669]{1,3})(?:\s?[-–]|[.)])\s+/;
const HEADING = /^\s*#{1,6}\s+/;
const bare = (line: string) =>
  line.replace(HEADING, "").replace(BULLET, "").replace(NUMBER, "");

/** Marks every written line, or takes the marks off when all of them have it already. */
function toggle(
  lines: string[],
  has: RegExp,
  mark: (text: string, position: number) => string
) {
  const written = lines.filter((line) => line.trim());
  if (written.length && written.every((line) => has.test(line)))
    return lines.map((line) => line.replace(has, ""));
  let position = 0;
  // On an empty line the mark itself is written, ready to type after it.
  return lines.map((line) =>
    line.trim() || lines.length === 1 ? mark(bare(line), ++position) : line
  );
}

export const toggleHeading = (lines: string[]) =>
  toggle(lines, HEADING, (text) => `# ${text}`);
export const toggleBullets = (lines: string[]) =>
  toggle(lines, BULLET, (text) => `- ${text}`);
export const toggleNumbers = (lines: string[]) =>
  toggle(lines, NUMBER, (text, position) => `${position}. ${text}`);

/** The whole lines a selection touches. */
export function selectedLines(value: string, start: number, end: number) {
  const from = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  // A selection that ends right after a line break does not include the next line.
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const next = value.indexOf("\n", last);
  const to = next === -1 ? value.length : next;
  return { from, to, lines: value.slice(from, to).split("\n") };
}

/** Bold around the selected words (or a word to replace); spaces stay outside the marks. */
export function bold(selected: string, sample: string) {
  const inner = selected.trim();
  if (/^\*\*[^*]+\*\*$/.test(inner))
    return { text: selected.replace(inner, inner.slice(2, -2)), select: null };
  const text = inner
    ? selected.replace(inner, `**${inner}**`)
    : `**${sample}**`;
  return {
    text,
    select: inner ? null : ([2, 2 + sample.length] as const),
  };
}

/** A labelled link, with the part still to write selected: the label or the address. */
export function link(selected: string, sample: string) {
  const inner = selected.trim();
  const address = /^https?:\/\/\S+$/i.test(inner);
  const label = address || !inner ? sample : inner;
  const url = address ? inner : "https://";
  const text = `[${label}](${url})`;
  return {
    text,
    select: address
      ? ([1, 1 + label.length] as const)
      : ([label.length + 3, label.length + 3 + url.length] as const),
  };
}
