/**
 * Event descriptions are plain text (ADR 0020, 0053). This module reads that text for display: what
 * organizers already type becomes paragraphs, headings, numbered and bulleted lists, bold and
 * HTTP(S) links, and every line and phrase gets the direction it is written in. HTML is always text.
 *
 * ESWebsite's lib/event-description.ts holds the same rules, so both sites (and the dashboard's
 * preview) show a description alike. Both repositories test the same examples
 * (tests/fixtures/event-descriptions.json): change the two together.
 */

// ------------------------------------------------------------------------------- links

export type DescriptionToken = { text: string; href?: string };

const LINK =
  /\[([^\]\r\n]{1,500})\]\((https?:\/\/[^\s<>"()]+(?:\([^\s<>"()]*\)[^\s<>"()]*)*)\)|https?:\/\/[^\s<>"\u0000-\u001f]+/gi;

/**
 * Text with its links: bare URLs and `[label](https://...)`. Only absolute http/https URLs without
 * credentials become links; anything else stays exactly as typed.
 */
export function descriptionTokens(text: string): DescriptionToken[] {
  const tokens: DescriptionToken[] = [];
  let end = 0;
  for (const match of text.matchAll(LINK)) {
    const at = match.index!;
    if (at > end) tokens.push({ text: text.slice(end, at) });
    let href = match[2] ?? match[0];
    let suffix = "";
    if (!match[2]) {
      // Sentence punctuation and an unbalanced closing bracket end a bare URL.
      while (
        /[.,;:!?،؛]$/.test(href) ||
        (href.endsWith(")") &&
          (href.match(/\)/g)?.length ?? 0) > (href.match(/\(/g)?.length ?? 0))
      ) {
        suffix = href.slice(-1) + suffix;
        href = href.slice(0, -1);
      }
    }
    try {
      const url = new URL(href);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw new Error("unsafe");
      tokens.push({ text: match[1] ?? href, href: url.href });
      if (suffix) tokens.push({ text: suffix });
    } catch {
      tokens.push({ text: match[0] });
    }
    end = at + match[0].length;
  }
  if (end < text.length) tokens.push({ text: text.slice(end) });
  return tokens;
}

const BOLD = /\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g;

/** Card summaries: the text without its marks (links, bold, headings), never half a mark. */
export function plainDescription(text: string) {
  return descriptionTokens(text)
    .map((token) => token.text)
    .join("")
    .replace(BOLD, "$1")
    .replace(/^#{1,6} +/gm, "");
}

// ------------------------------------------------------------------------- language and letters

export type DescriptionLanguage = "en" | "ar";
export type Direction = "ltr" | "rtl";

// A link stands as one letter of its label's direction while phrases are found (see `runs`).
const LINK_LTR = "\ue000";
const LINK_RTL = "\ue001";
const LATIN =
  "A-Za-z\u00aa\u00b5\u00ba\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02b8\u0370-\u03ff\u0400-\u052f\u1e00-\u1fff" +
  LINK_LTR;
const ARABIC =
  "\u0620-\u064a\u066e\u066f\u0671-\u06d3\u06d5\u06e5\u06e6\u06ee\u06ef\u06fa-\u06ff\u0750-\u077f\u08a0-\u08c9\ufb50-\ufdfb\ufe70-\ufefc" +
  LINK_RTL;
const MARKS =
  "\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed";
const LATIN_LETTER = new RegExp(`[${LATIN}]`, "g");
const ARABIC_LETTER = new RegExp(`[${ARABIC}]`, "g");
const ANY_LETTER = new RegExp(`[${LATIN}${ARABIC}]`);

const letters = (text: string) => ({
  latin: text.match(LATIN_LETTER)?.length ?? 0,
  arabic: text.match(ARABIC_LETTER)?.length ?? 0,
});
/** Addresses say nothing about the language of the text around them. */
const ADDRESS = /https?:\/\/[^\s<>"]+/gi;

const directionOf = (language: DescriptionLanguage): Direction =>
  language === "ar" ? "rtl" : "ltr";
export const languageOf = (direction: Direction): DescriptionLanguage =>
  direction === "rtl" ? "ar" : "en";
const opposite = (direction: Direction): Direction =>
  direction === "rtl" ? "ltr" : "rtl";

/**
 * The language a text is in, starting from the field it was typed in: that language, unless hardly
 * any of its letters are (an Arabic text saved in the English field is still Arabic).
 */
export function textLanguage(
  text: string,
  typedIn: DescriptionLanguage
): DescriptionLanguage {
  const { latin, arabic } = letters(text.replace(ADDRESS, ""));
  const own = typedIn === "ar" ? arabic : latin;
  if (latin + arabic === 0 || own / (latin + arabic) >= 0.2) return typedIn;
  return typedIn === "ar" ? "en" : "ar";
}

/**
 * What a page in one language shows of a text written in English, Arabic or both: its own, otherwise
 * the other's, and the language that text is in. Null when neither was written.
 */
export function shownText(
  texts: { en?: string | null; ar?: string | null },
  language: DescriptionLanguage
): { text: string; language: DescriptionLanguage } | null {
  const other = language === "ar" ? "en" : "ar";
  const from = texts[language]?.trim()
    ? language
    : texts[other]?.trim()
      ? other
      : null;
  return from
    ? { text: texts[from]!, language: textLanguage(texts[from]!, from) }
    : null;
}

// --------------------------------------------------------------------------------- the shape

/** Text in one style. A link's label keeps its own direction. */
export type Piece = {
  text: string;
  bold?: true;
  href?: string;
  dir?: Direction;
};
/** Part of a line; with `dir`, a phrase in the other direction, isolated from the text around it. */
export type Run = { dir?: Direction; pieces: Piece[] };
/** A line; with `dir`, one written entirely in the other direction. */
export type Line = { dir?: Direction; runs: Run[] };
export type ListItem = { lines: Line[]; value?: number; nested?: ListBlock };
/** With `dir`, a block set in the other direction: a long passage in the other language. */
export type ListBlock = {
  kind: "list";
  dir?: Direction;
  ordered: boolean;
  /** Numbered with Arabic-Indic digits (١، ٢، ٣), as typed. */
  arabicDigits?: true;
  items: ListItem[];
};
export type Block =
  | { kind: "heading"; dir?: Direction; line: Line }
  | { kind: "paragraph"; dir?: Direction; lines: Line[] }
  | ListBlock;
export type Description = {
  language: DescriptionLanguage;
  dir: Direction;
  blocks: Block[];
};

// ----------------------------------------------------------------------- paragraphs and lists

type RawItem = { typed: number | null; lines: string[]; nested?: RawList };
type RawList = {
  kind: "list";
  ordered: boolean;
  arabicDigits: boolean;
  items: RawItem[];
};
type RawBlock =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; lines: string[] }
  | RawList;

// Direction controls (a stray one from a pasted text would turn what follows around; directions are
// set below instead) and control characters, with the two letters that stand for links.
const HIDDEN = new RegExp(
  `[\\u202a-\\u202e\\u2066-\\u2069\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f${LINK_LTR}${LINK_RTL}]`,
  "g"
);

const NUMBERED =
  /^(\(?)([0-9]{1,3}|[\u0660-\u0669]{1,3}|[\u06f0-\u06f9]{1,3})( ?[-–]|[.)])( *)(\S.*)$/;
const BULLET = /^(?:[•●▪◦‣·○■□➢➤] *|[-–*] +)(\S.*)$/;
const ARABIC_FIRST = new RegExp(`^[${ARABIC}]`);
/** «-النص»: a dash without a space is a bullet before an Arabic word only ("-5" is a number). */
const TIGHT_BULLET = new RegExp(`^[-–]([${ARABIC}].*)$`);

type Marker = {
  ordered: boolean;
  value: number;
  arabicDigits: boolean;
  rest: string;
};

const digitValue = (digits: string) =>
  Number(
    digits.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) =>
      String(d.charCodeAt(0) & 0xf)
    )
  );

/** A line typed as a list item: `1.`, `1)`, `(1)`, `1-` (also ١), `-`, `*` or `•`. */
function marker(line: string): Marker | null {
  const bullet = BULLET.exec(line) ?? TIGHT_BULLET.exec(line);
  if (bullet)
    return { ordered: false, value: 0, arabicDigits: false, rest: bullet[1] };
  const numbered = NUMBERED.exec(line);
  if (!numbered) return null;
  const [, open, digits, mark, space, rest] = numbered;
  if (open && mark !== ")") return null;
  // "3-day workshop", "5 - 7 pm" and "3.5 OMR" start with a number but are not list items.
  const item = /[-–]/.test(mark)
    ? space
      ? !/^[0-9\u0660-\u0669]/.test(rest)
      : ARABIC_FIRST.test(rest)
    : space || ANY_LETTER.test(rest.charAt(0));
  return item
    ? {
        ordered: true,
        value: digitValue(digits),
        arabicDigits: !/[0-9]/.test(digits),
        rest,
      }
    : null;
}

/** The longest line ending in a colon that still reads as a heading. */
const HEADING_MAX = 60;

/** Blocks of plain lines: what is a heading, a paragraph or a list item, and which lines belong together. */
function structure(text: string): RawBlock[] {
  const lines = text
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(HIDDEN, "")
    .split("\n")
    .map((raw) => ({
      text: raw.replace(/[\t\u00a0 ]+/g, " ").trim(),
      indented: /^(?: {2,}|\t)/.test(raw),
    }));
  const blocks: RawBlock[] = [];
  /** The list the next item may continue, and whether its items carry lines of their own below. */
  let list: RawList | null = null;
  let explained = false;
  /** The last number of a numbered list: a list interrupted by text goes on from it. */
  let last = 0;
  /** A blank line (or nothing) precedes the line. */
  let gap = true;

  const lastTyped = (of: RawList) => of.items.at(-1)?.typed ?? 0;
  const startsList = (m: Marker | null) =>
    Boolean(m && (!m.ordered || m.value <= 1));

  const heading = (index: number, afterList: boolean): string | null => {
    const line = lines[index].text;
    const marked = /^#{1,6} +(\S.*)$/.exec(line);
    if (marked) return marked[1];
    if (
      !/[:：]$/.test(line) ||
      line.length > HEADING_MAX ||
      line.split(" ").length > 9 ||
      /https?:\/\//i.test(line) ||
      /[.!?؟…] /.test(line) ||
      !lines.slice(index + 1).some((l) => l.text)
    )
      return null;
    const next = lines[index + 1]?.text;
    return gap || afterList || (next && startsList(marker(next))) ? line : null;
  };
  /** Whether the list goes on further down, before the next blank line. */
  const resumes = (index: number, of: RawList) => {
    for (const { text: line } of lines.slice(index + 1)) {
      if (!line) return false;
      const m = marker(line);
      if (m && m.ordered === of.ordered)
        return !m.ordered || m.value === lastTyped(of) + 1;
    }
    return false;
  };

  lines.forEach((line, index) => {
    if (!line.text) {
      gap = true;
      return;
    }
    const m = marker(line.text);
    const item = (): RawItem => ({
      typed: m!.ordered ? m!.value : null,
      lines: [m!.rest],
    });
    const open = list as RawList | null;
    if (m && open) {
      if (m.ordered === open.ordered) {
        const typed = lastTyped(open);
        // Every item typed "1." is numbered on; a list that starts over at 1 is a new one.
        const repeated =
          m.value === typed && open.items.every((i) => i.typed === typed);
        if (!m.ordered || m.value > typed || repeated) {
          open.items.push(item());
          if (m.ordered) last = m.value;
          gap = false;
          return;
        }
      } else if (!gap) {
        // Bullets right below a numbered item (or the other way round) belong to that item.
        const parent = open.items.at(-1)!;
        const nested = parent.nested;
        const follows =
          !m.ordered ||
          m.value <= 1 ||
          (nested?.ordered && m.value > lastTyped(nested));
        if (follows) {
          if (nested && nested.ordered === m.ordered) nested.items.push(item());
          else if (!nested)
            parent.nested = {
              kind: "list",
              ordered: m.ordered,
              arabicDigits: m.arabicDigits,
              items: [item()],
            };
          gap = false;
          return;
        }
      }
    }
    if (m && (!m.ordered || m.value <= 1 || m.value === last + 1)) {
      list = {
        kind: "list",
        ordered: m.ordered,
        arabicDigits: m.arabicDigits,
        items: [item()],
      };
      explained = false;
      if (m.ordered) last = m.value;
      blocks.push(list);
      gap = false;
      return;
    }
    if (
      open &&
      !gap &&
      !/^#{1,6} /.test(line.text) &&
      (line.indented || explained || resumes(index, open))
    ) {
      // A line below an item is part of it while the list goes on; otherwise it starts anew.
      const parent = open.items.at(-1)!;
      (parent.nested?.items.at(-1) ?? parent).lines.push(line.text);
      explained = true;
      return;
    }
    const title = heading(index, Boolean(open));
    const previous = blocks.at(-1);
    if (title !== null) blocks.push({ kind: "heading", text: title });
    else if (!gap && previous?.kind === "paragraph")
      previous.lines.push(line.text);
    else blocks.push({ kind: "paragraph", lines: [line.text] });
    list = null;
    gap = title !== null;
  });
  return blocks;
}

// ------------------------------------------------------------------------- directions in a line

// A word of Latin letters or Western digits, with the marks that belong to it: C++, #Sparkathon,
// 2027-01-25, student@example.test, 30%, 3D.
const LTR_WORD = new RegExp(
  `[+#@$€£~]?[${LATIN}0-9](?:[${LATIN}0-9]|[._/\\\\:&'’+*=#%,~^|×·@-]{1,3}(?=[${LATIN}0-9])|–(?=[${LATIN}]))*[+#%°™®©²³]*`,
  "g"
);
const LTR_BETWEEN = /^(?: | ?[&+/|–—-] ?|[,;:.!?] | \()$/;
// After a number, these make one phrase with it: 25 January, 10:30 AM, 5 OMR.
const WITH_NUMBER =
  /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|am|pm|omr|ro|usd|km|m|cm|mm|kg|g|kb|mb|gb|tb|hz|khz|mhz|ghz|v|w|a|seconds?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|people|students?|teams?|members?|participants?|seats?)$/i;
// Read correctly without help inside Arabic text: 2027, 3.5, 10:30, 25/1/2027, and 5-7 as a range.
const PLAIN_NUMBER = /^[0-9]+(?:[.,:/][0-9]+)*$|^[0-9]{1,3}[-–][0-9]{1,3}$/;

const RTL_WORD = new RegExp(
  `[#@]?[${ARABIC}](?:[${ARABIC}${MARKS}0-9\u0660-\u0669_]|[-–/.'’](?=[${ARABIC}]))*`,
  "g"
);
const RTL_BETWEEN = /^(?: | ?[&+/|–—-] ?|[،؛؟,;:.!] | \()$/;
const RTL_TAIL = new RegExp(
  `^ [0-9\u0660-\u0669]+(?![${LATIN}0-9\u0660-\u0669])`
);

type Range = { from: number; to: number };
type Word = Range & { text: string; letters: boolean };

/** The phrases of a line that run against its direction, so they can be isolated from it. */
function oppositeRanges(line: string, direction: Direction): Range[] {
  const ltr = direction === "rtl";
  const pattern = ltr ? LTR_WORD : RTL_WORD;
  const between = ltr ? LTR_BETWEEN : RTL_BETWEEN;
  const foreign = new RegExp(`[${ltr ? ARABIC : LATIN}]`);
  const letter = new RegExp(`[${ltr ? LATIN : ARABIC}]`);
  const words: Word[] = [...line.matchAll(pattern)].map((m) => ({
    from: m.index!,
    to: m.index! + m[0].length,
    text: m[0],
    letters: letter.test(m[0]),
  }));
  const joined: Word[] = [];
  for (const word of words) {
    const run = joined.at(-1);
    const gap = run && line.slice(run.to, word.from);
    let joins = Boolean(run && between.test(gap!));
    // A bracket joins only when it closes before the text turns back.
    if (joins && gap === " (") {
      const rest = line.slice(word.from);
      const close = rest.indexOf(")");
      joins = close > 0 && !foreign.test(rest.slice(0, close));
    }
    if (joins && ltr && !run!.letters)
      joins = word.letters
        ? gap === " " && WITH_NUMBER.test(word.text)
        : gap === " " &&
          (/^(?:\+|00)/.test(run!.text) ||
            (run!.text.length >= 3 && word.text.length >= 3));
    if (joins) {
      run!.to = word.to;
      run!.text = line.slice(run!.from, run!.to);
      run!.letters = run!.letters || word.letters;
    } else joined.push({ ...word });
    const current = joined.at(-1)!;
    const count = (c: string) => current.text.split(c).length - 1;
    if (line[current.to] === ")" && count("(") > count(")")) {
      current.to += 1;
      current.text += ")";
    }
  }
  return joined
    .map(({ from, to, text }) => {
      if (ltr) return { from, to, text };
      // «القاعة 3» and «لماذا؟»: the number and the question mark belong to the Arabic phrase.
      const tail = RTL_TAIL.exec(line.slice(to))?.[0].length ?? 0;
      const mark = /^[؟،؛]/.test(line.slice(to + tail)) ? 1 : 0;
      return { from, to: to + tail + mark, text };
    })
    .filter(({ text }) => !(ltr && PLAIN_NUMBER.test(text)))
    .map(({ from, to }) => ({ from, to }));
}

const FIRST_IS: Record<Direction, RegExp> = {
  ltr: new RegExp(`^[${LATIN}]`),
  rtl: new RegExp(`^[${ARABIC}]`),
};

/**
 * The direction of a short text among text of a direction: the same, unless it starts in the other
 * script and hardly any of its letters belong to this one.
 */
function settledDirection(text: string, around: Direction): Direction {
  const { latin, arabic } = letters(text);
  const own = around === "rtl" ? arabic : latin;
  const first = ANY_LETTER.exec(text)?.[0] ?? "";
  return FIRST_IS[opposite(around)].test(first) && own / (latin + arabic) < 0.25
    ? opposite(around)
    : around;
}

/** A line's text in pieces: bold, links and the rest. */
function piecesOf(text: string, around: Direction): Piece[] {
  const labels = [...text.matchAll(/\[[^\]\r\n]{1,500}\]\(https?:/gi)];
  const inLabel = (at: number) =>
    labels.some((l) => at > l.index! && at < l.index! + l[0].length);
  const out: Piece[] = [];
  const add = (part: string, bold: boolean) => {
    for (const { text: words, href } of descriptionTokens(part))
      out.push({
        text: href ? words.replace(BOLD, "$1") : words,
        ...(bold ? { bold: true as const } : {}),
        ...(href ? { href, dir: settledDirection(words, around) } : {}),
      });
  };
  let end = 0;
  for (const match of text.matchAll(BOLD)) {
    const at = match.index!;
    if (inLabel(at)) continue;
    add(text.slice(end, at), false);
    add(match[1], true);
    end = at + match[0].length;
  }
  add(text.slice(end), false);
  return out;
}

/** The pieces as one string, each link as one letter: a long address must not turn a line around. */
const flatten = (pieces: Piece[]) =>
  pieces
    .map((p) => (p.href ? (p.dir === "rtl" ? LINK_RTL : LINK_LTR) : p.text))
    .join("");

/**
 * One line (a title, a paragraph's line, a list item) among text of a direction: its own direction
 * when it is written in the other script, and its phrases in the opposite direction set apart.
 */
export function lineOf(text: string, around: Direction): Line {
  const direction = settledDirection(flatten(piecesOf(text, around)), around);
  const pieces = piecesOf(text, direction);
  const flat = flatten(pieces);
  const starts: number[] = [];
  pieces.reduce((at, p) => {
    starts.push(at);
    return at + (p.href ? 1 : p.text.length);
  }, 0);
  const cut = (from: number, to: number): Piece[] =>
    pieces.flatMap((p, i) => {
      const a = Math.max(from, starts[i]);
      const b = Math.min(to, starts[i] + (p.href ? 1 : p.text.length));
      if (a >= b) return [];
      return p.href
        ? [p]
        : [{ ...p, text: p.text.slice(a - starts[i], b - starts[i]) }];
    });
  const runs: Run[] = [];
  let end = 0;
  for (const { from, to } of oppositeRanges(flat, direction)) {
    if (from > end) runs.push({ pieces: cut(end, from) });
    runs.push({ dir: opposite(direction), pieces: cut(from, to) });
    end = to;
  }
  if (end < flat.length) runs.push({ pieces: cut(end, flat.length) });
  return { ...(direction === around ? {} : { dir: direction }), runs };
}

/** A line's words, without addresses written out: they say nothing about its language. */
const lineWords = (line: Line) =>
  line.runs
    .flatMap((r) => r.pieces)
    .map((p) => (p.href && /^https?:/i.test(p.text) ? "" : p.text))
    .join("");

/** A passage this long in the other language is set in its own direction, not only isolated. */
const PASSAGE_MIN = 80;

function settle(lines: string[], around: Direction) {
  const settled = lines.map((text) => lineOf(text, around));
  const { latin, arabic } = letters(settled.map(lineWords).join(""));
  const other = opposite(around);
  const turns =
    settled.every((l) => l.dir === other) && latin + arabic >= PASSAGE_MIN;
  return {
    turns,
    lines: turns ? lines.map((text) => lineOf(text, other)) : settled,
  };
}

function listOf(raw: RawList, around: Direction): ListBlock {
  const all = raw.items.flatMap((item) => [
    ...item.lines,
    ...(item.nested?.items.flatMap((i) => i.lines) ?? []),
  ]);
  // A list turns only when it is prose in the other language, not names or terms.
  const whole = settle(all, around);
  const { latin, arabic } = letters(all.join(""));
  const turns = whole.turns && (latin + arabic) / all.length >= 40;
  const dir = turns ? opposite(around) : around;
  const build = (list: RawList): ListBlock => {
    let previous = 0;
    return {
      kind: "list",
      ordered: list.ordered,
      ...(list.arabicDigits ? { arabicDigits: true as const } : {}),
      items: list.items.map((item) => {
        // Only a number that breaks the sequence is written down; repeated ones count on.
        const value = Math.max(item.typed ?? 0, previous + 1);
        const stated = list.ordered && value !== previous + 1 ? { value } : {};
        previous = value;
        return {
          lines: item.lines.map((text) => lineOf(text, dir)),
          ...stated,
          ...(item.nested ? { nested: build(item.nested) } : {}),
        };
      }),
    };
  };
  return { ...build(raw), ...(turns ? { dir } : {}) };
}

/** A description ready to show, from its text and the language whose field it was typed in. */
export function parseDescription(
  text: string,
  typedIn: DescriptionLanguage
): Description {
  const language = textLanguage(text, typedIn);
  const dir = directionOf(language);
  const blocks = structure(text).map((block): Block => {
    if (block.kind === "list") return listOf(block, dir);
    if (block.kind === "heading")
      return { kind: "heading", line: lineOf(block.text, dir) };
    const { turns, lines } = settle(block.lines, dir);
    return {
      kind: "paragraph",
      ...(turns ? { dir: opposite(dir) } : {}),
      lines,
    };
  });
  return { language, dir, blocks };
}
