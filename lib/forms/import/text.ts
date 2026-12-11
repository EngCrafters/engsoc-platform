// Text helpers for imports (ADR 0052): cleaning untrusted text, telling Arabic from English,
// splitting bilingual text into the two fields, shortening to ESSQU's limits, and repeatable IDs.
// Pure and isomorphic.

import type { Localized } from "../structure";

export type LanguageMode = "auto" | "en" | "ar";

// Control characters except newline and tab, and the bidirectional embedding, override and isolate
// controls (they can make text display differently from what it says). Marks (LRM, RLM) stay.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/g;
const LATIN = /[A-Za-zÀ-ɏ]/g;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
};

/** Plain text from an untrusted value: no HTML entities, no control characters, trimmed. */
export function cleanText(value: unknown, multiline: boolean): string {
  if (typeof value !== "string") return "";
  let s = value
    .replace(/\r\n?/g, "\n")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      const lower = name.toLowerCase();
      if (ENTITIES[lower] !== undefined) return ENTITIES[lower];
      if (lower.startsWith("#")) {
        const code = lower.startsWith("#x")
          ? Number.parseInt(lower.slice(2), 16)
          : Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code > 31 && code < 0x110000
          ? String.fromCodePoint(code)
          : "";
      }
      return whole;
    })
    .replace(/\t/g, " ")
    .replace(CONTROL, "");
  s = multiline
    ? s
        .split("\n")
        .map((line) => line.replace(/ {2,}/g, " ").trimEnd())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
    : s.replace(/\s*\n\s*/g, " ").replace(/ {2,}/g, " ");
  return s.trim();
}

function letters(s: string) {
  return {
    ar: (s.match(ARABIC) ?? []).length,
    la: (s.match(LATIN) ?? []).length,
  };
}

/** The script a piece of text is written in. */
export function scriptOf(s: string): "ar" | "en" | "none" | "mixed" {
  const { ar, la } = letters(s);
  if (!ar && !la) return "none";
  if (ar && la) {
    if (ar >= 4 * la) return "ar";
    if (la >= 4 * ar) return "en";
    return "mixed";
  }
  return ar ? "ar" : "en";
}

const pair = (a: string, b: string): Localized | null => {
  const sa = scriptOf(a);
  const sb = scriptOf(b);
  if (sa === "en" && sb === "ar") return { en: a.trim(), ar: b.trim() };
  if (sa === "ar" && sb === "en") return { en: b.trim(), ar: a.trim() };
  return null;
};

const SEPARATORS = [" / ", " | ", " - ", " – ", " — ", " :: ", "/", "|"];

/** Text that mixes English and Arabic, split into the two languages where it clearly can be. */
function splitMixed(text: string, multiline: boolean): Localized | null {
  if (multiline && text.includes("\n")) {
    const groups: { script: "en" | "ar"; lines: string[] }[] = [];
    let pending: string[] = [];
    for (const line of text.split("\n")) {
      const script = scriptOf(line);
      if (script === "mixed") return null;
      if (script === "none") {
        if (groups.length) groups[groups.length - 1].lines.push(line);
        else pending.push(line);
        continue;
      }
      const last = groups[groups.length - 1];
      if (last && last.script === script) last.lines.push(line);
      else {
        groups.push({ script, lines: [...pending, line] });
        pending = [];
      }
    }
    const en = groups.filter((g) => g.script === "en");
    const ar = groups.filter((g) => g.script === "ar");
    if (en.length && ar.length)
      return {
        en: en
          .flatMap((g) => g.lines)
          .join("\n")
          .trim(),
        ar: ar
          .flatMap((g) => g.lines)
          .join("\n")
          .trim(),
      };
  }
  for (const sep of SEPARATORS) {
    let at = text.indexOf(sep);
    while (at > 0) {
      const found = pair(text.slice(0, at), text.slice(at + sep.length));
      if (found) return found;
      at = text.indexOf(sep, at + 1);
    }
  }
  const parenthesised = text.match(/^(.*?)\s*[(（]([^()（）]+)[)）]\s*$/);
  if (parenthesised) {
    const found = pair(parenthesised[1], parenthesised[2]);
    if (found) return found;
  }
  // One run of English words and one of Arabic words: "Full name الاسم الكامل".
  const words = text.split(/\s+/);
  const scripts = words.map(scriptOf);
  if (!scripts.includes("mixed")) {
    const firstAr = scripts.indexOf("ar");
    const firstEn = scripts.indexOf("en");
    const lastAr = scripts.lastIndexOf("ar");
    const lastEn = scripts.lastIndexOf("en");
    if (lastEn < firstAr || lastAr < firstEn) {
      const cut = lastEn < firstAr ? firstAr : firstEn;
      const found = pair(
        words.slice(0, cut).join(" "),
        words.slice(cut).join(" ")
      );
      if (found) return found;
    }
  }
  return null;
}

/**
 * One Google text as the two ESSQU fields. `auto` puts Arabic in Arabic and other text in English,
 * and splits text that clearly holds both; `en` and `ar` keep everything in one language.
 */
export function toLocalized(
  text: string,
  mode: LanguageMode,
  multiline = false
): Localized {
  if (!text) return { en: "", ar: "" };
  if (mode === "en") return { en: text, ar: "" };
  if (mode === "ar") return { en: "", ar: text };
  const script = scriptOf(text);
  if (script === "ar") return { en: "", ar: text };
  if (script === "en" || script === "none") return { en: text, ar: "" };
  const split = splitMixed(text, multiline);
  if (split) return split;
  const { ar, la } = letters(text);
  return ar > la ? { en: "", ar: text } : { en: text, ar: "" };
}

/** Text shortened to `max` characters, and whether it had to be. */
export function fit(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, cut: false };
  return {
    text: `${chars
      .slice(0, max - 1)
      .join("")
      .trimEnd()}…`,
    cut: true,
  };
}

/** Both languages shortened to `max`; `cut` when either was. */
export function fitLocalized(
  value: Localized,
  max: number
): { value: Localized; cut: boolean } {
  const en = fit(value.en, max);
  const ar = fit(value.ar, max);
  return { value: { en: en.text, ar: ar.text }, cut: en.cut || ar.cut };
}

// cyrb53: a fast 53-bit string hash. Not cryptographic; it only has to make IDs repeatable.
function cyrb53(input: string, seed: number) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A repeatable lowercase base-36 digest of `input`, `length` characters long (at most 22). */
export function digest(input: string, length: number) {
  const a = cyrb53(input, 1).toString(36).padStart(11, "0");
  const b = cyrb53(input, 2).toString(36).padStart(11, "0");
  return `${a}${b}`.slice(0, length);
}

/** The ESSQU question ID for a Google item (and a part of it, such as a grid row). */
export const importedQuestionId = (formKey: string, ...parts: string[]) =>
  `q_g${digest([formKey, ...parts].join("\u0000"), 15)}`;

/** The ESSQU option ID for a Google option. */
export const importedOptionId = (
  formKey: string,
  question: string,
  index: number,
  label: string
) =>
  `o_${digest([formKey, question, String(index), label].join("\u0000"), 12)}`;

/** Whether an ID was made by the importer. */
export const isImportedId = (id: string) => /^q_g[a-z0-9]{15}$/.test(id);

/** A label reduced for comparison: lower case, no punctuation or extra spaces. */
export function comparable(text: string) {
  return text
    .toLowerCase()
    .replace(/[!-/:-@[-`{-~¡-¿،؛؟٪-٭۔‐-‧‰-⁞]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
