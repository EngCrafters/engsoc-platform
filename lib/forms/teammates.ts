// What a team leader collects from teammates (ADR 0053). Every team registration asks each teammate's
// name and email; some of the form's own questions are about teammates too ("2nd member's phone",
// "Student 3 ID"). A question's `teammate` setting says so explicitly; without one it is worked out
// from the wording here. The website lists these questions in the text a leader can copy. Pure and
// client-safe: the builder, the preview and the API use the same answer.
import {
  localized,
  isQuestion,
  PARTICIPATION_QUESTION,
  type Item,
  type Language,
  type Localized,
  type Structure,
} from "./structure";
import type { ParticipationMode, TeamMembers } from "./types";

const LEADER = /\b(leaders?|captains?)\b|قائد|رئيس الفريق|ممثل الفريق/i;
/** About how many people or the team's name, not about a person. */
const ABOUT_THE_TEAM =
  /\b(number|no\.?|count|size) of (the |your )?(team )?(members|team ?mates|participants|students|players|people)\b|\bhow many\b|\bteam size\b|\bteam('s)? name\b|\bname of (the |your )?team\b|عدد\s+(ال)?(أعضاء|اعضاء|زملاء|مشاركين|طلاب|لاعبين|أفراد|افراد)|حجم الفريق|^\s*اسم الفريق/i;
/** A teammate in general: "team member", "each member", "members' IDs", «عضو الفريق». */
const A_TEAMMATE =
  /\bteam[\s-]?mates?\b|\bteam\s+members?\b|\b(each|every|all|other|remaining)\s+(of the\s+)?(team\s+)?(members?|participants?|students?|players?)\b|\b(members|participants|players)['’]|زميل|زملا|(عضو|أعضاء|اعضاء)\s+(ال)?فريق|(كل|جميع|بقية|باقي)\s+(ال)?(عضو|أعضاء|اعضاء|مشارك|مشاركين|طالب|طلاب|لاعب|لاعبين)/i;
/** A numbered person: "2nd member", "student 3", «العضو الثاني», «طالب ٣». */
const A_NUMBERED_PERSON =
  /\b(\d{1,2}(st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(team\s+)?(member|participant|student|player|person)s?\b|\b(member|participant|student|player|person)s?\s*(no\.?|number|#)?\s*[(#]?\s*\d{1,2}\b|(عضو|مشارك|طالب|لاعب)ة?\s*(رقم\s*)?[(#]?\s*([0-9٠-٩]{1,2}(?![0-9٠-٩])|ال(أول|اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر))/i;

const texts = (item: Item) =>
  [item.label?.en, item.label?.ar].filter((t): t is string =>
    Boolean(t?.trim())
  );
const matches = (all: string[], rule: RegExp) => all.some((t) => rule.test(t));
const namesAPerson = (all: string[]) =>
  !matches(all, LEADER) &&
  !matches(all, ABOUT_THE_TEAM) &&
  (matches(all, A_TEAMMATE) || matches(all, A_NUMBERED_PERSON));

/** The longest description text that still reads as the heading of the questions after it. */
const HEADING_MAX = 120;

/**
 * The heading an item gives the questions after it: a section's title, or a description block's
 * title or single short line. Null for anything else.
 */
export function headingOf(item: Item): Localized | null {
  if (item.type !== "section" && item.type !== "description") return null;
  if (texts(item).length)
    return { en: item.label?.en ?? "", ar: item.label?.ar ?? "" };
  if (item.type === "section") return null;
  const lines = [item.help?.en ?? "", item.help?.ar ?? ""].map((t) => t.trim());
  if (lines.every((t) => !t)) return null;
  return lines.every((t) => t.length <= HEADING_MAX && !t.includes("\n"))
    ? { en: lines[0], ar: lines[1] }
    : null;
}

const individualOnly = (item: Item) =>
  item.condition?.question === PARTICIPATION_QUESTION &&
  item.condition.value === "individual";

/** Whether the wording alone makes this question a teammate's, under this heading. */
function wordingSaysTeammate(item: Item, heading: Localized | null) {
  // Agreeing to terms is the leader's own act, whatever it mentions.
  if (item.type === "consent") return false;
  const own = texts(item);
  if (matches(own, LEADER) || matches(own, ABOUT_THE_TEAM)) return false;
  if (namesAPerson(own)) return true;
  return Boolean(
    heading && namesAPerson([heading.en, heading.ar].filter(Boolean))
  );
}

export type TeammateQuestion = {
  item: Item;
  heading: Localized | null;
  /** The automatic answer, whatever the question's own setting says. */
  automatic: boolean;
  included: boolean;
};

/** Every question a team sees, whether it is collected from teammates, and the heading it is under. */
export function teammateOverview(structure: Structure): TeammateQuestion[] {
  const out: TeammateQuestion[] = [];
  let heading: Localized | null = null;
  let hidden = false;
  for (const item of structure.items) {
    if (item.type === "section") {
      heading = headingOf(item);
      hidden = individualOnly(item);
      continue;
    }
    if (item.type === "description") {
      heading = headingOf(item) ?? heading;
      continue;
    }
    if (!isQuestion(item.type) || hidden || individualOnly(item)) continue;
    const automatic = wordingSaysTeammate(item, heading);
    out.push({
      item,
      heading,
      automatic,
      included: item.teammate ?? automatic,
    });
  }
  return out;
}

/** The questions a leader collects from teammates, in form order; none when no team may register. */
export function teammateQuestions(
  structure: Structure,
  participation: ParticipationMode
): string[] {
  if (participation === "individual") return [];
  return teammateOverview(structure)
    .filter((q) => q.included)
    .map((q) => q.item.id);
}

/** The structure as published to readers: without the dashboard's own `teammate` setting. */
export function publicStructure(structure: Structure): Structure {
  return {
    items: structure.items.map((item) => {
      if (item.teammate === undefined) return item;
      const { teammate: _own, ...rest } = item;
      void _own;
      return rest;
    }),
  };
}

// ------------------------------------------------------------------------------- the text

type Words = {
  title: (name: string) => string;
  intro: string;
  size: (min: number, max: number) => string;
  each: string;
  name: string;
  email: string;
  memberEmail: string;
  other: string;
  optional: string;
  ifAsked: string;
  file: string;
  choose: (list: string) => string;
  comma: string;
  semicolon: string;
};
// The same words as the website's dictionaries (registration-forms), which show the button. Both
// repositories test the same example text.
const WORDS: Record<Language, Words> = {
  en: {
    title: (name) => `${name}: team registration details`,
    intro: "Please send me these details so I can register our team.",
    size: (min, max) =>
      `Team size: ${min === max ? min : `${min} to ${max}`} people, including me.`,
    each: "Every teammate",
    name: "Full name",
    email: "Email address",
    memberEmail: "Email address of your Society account",
    other: "Other details",
    optional: "optional",
    ifAsked: "only if the form asks for it",
    file: "file",
    choose: (list) => `choose: ${list}`,
    comma: ", ",
    semicolon: "; ",
  },
  ar: {
    title: (name) => `${name}: بيانات تسجيل الفريق`,
    intro: "يرجى إرسال البيانات التالية لأتمكن من تسجيل فريقنا.",
    size: (min, max) =>
      min === max
        ? `عدد أعضاء الفريق: ${min}، وأنا منهم.`
        : `عدد أعضاء الفريق: من ${min} إلى ${max}، وأنا منهم.`,
    each: "كل عضو في الفريق",
    name: "الاسم الكامل",
    email: "البريد الإلكتروني",
    memberEmail: "البريد الإلكتروني لحسابك في الجماعة",
    other: "بيانات أخرى",
    optional: "اختياري",
    ifAsked: "فقط إذا طلبه النموذج",
    file: "ملف",
    choose: (list) => `اختر: ${list}`,
    comma: "، ",
    semicolon: "؛ ",
  },
};

/** Choices are listed when they are few enough to answer in a message. */
const OPTIONS_LISTED = 8;
/** Help text that still reads as part of a label ("SQU ID"). */
const HINT_MAX = 60;
const trimLabel = (text: string) => text.trim().replace(/[\s:：*]+$/, "");

/**
 * The text a team leader copies: what to collect from teammates, with blank lines to fill in.
 * Labels only, in one language; never an answer or anything about a person. Plain text, so it reads
 * the same in WhatsApp, an SMS or an email.
 */
export function teammateText(input: {
  title: string;
  structure: Structure;
  /** The questions to include, as `teammateQuestions` lists them. */
  questions: readonly string[];
  teamMembers: TeamMembers;
  teamMin: number | null;
  teamMax: number | null;
  language: Language;
}): string {
  const { structure, questions, teamMembers, teamMin, teamMax, language } =
    input;
  const w = WORDS[language];
  const wanted = new Set(questions);
  type Line = { label: string; notes: string[]; optional: boolean };
  const groups: { heading: string; lines: Line[] }[] = [];
  let heading: Localized | null = null;
  let sectionAsks = false;
  for (const item of structure.items) {
    if (item.type === "section") {
      heading = headingOf(item);
      sectionAsks = Boolean(
        item.condition && item.condition.question !== PARTICIPATION_QUESTION
      );
      continue;
    }
    if (item.type === "description") {
      heading = headingOf(item) ?? heading;
      continue;
    }
    const label = trimLabel(localized(item.label, language));
    if (!wanted.has(item.id) || !label) continue;
    const under =
      trimLabel(localized(heading ?? undefined, language)) || w.other;
    if (groups.at(-1)?.heading !== under)
      groups.push({ heading: under, lines: [] });
    const asked =
      sectionAsks ||
      Boolean(
        item.condition && item.condition.question !== PARTICIPATION_QUESTION
      );
    const hint = localized(item.help, language);
    const choices = (item.options ?? [])
      .map((o) => localized(o.label, language))
      .filter(Boolean);
    groups.at(-1)!.lines.push({
      label,
      optional: !asked && !item.required,
      notes: [
        ...(hint && hint.length <= HINT_MAX && !hint.includes("\n")
          ? [trimLabel(hint)]
          : []),
        ...(choices.length && choices.length <= OPTIONS_LISTED
          ? [w.choose(choices.join(w.comma))]
          : []),
        ...(item.type === "file" ? [w.file] : []),
        ...(asked ? [w.ifAsked] : []),
      ],
    });
  }
  const line = (label: string, notes: string[]) =>
    `• ${label}${notes.length ? ` (${notes.join(w.semicolon)})` : ""}:`;
  return [
    w.title(input.title.trim()),
    "",
    w.intro,
    ...(teamMin && teamMax ? [w.size(teamMin, teamMax)] : []),
    "",
    w.each,
    line(w.name, []),
    line(teamMembers === "members" ? w.memberEmail : w.email, []),
    ...groups.flatMap((group) => {
      // A block that is optional as a whole says so once.
      const all = group.lines.every((l) => l.optional);
      return [
        "",
        all ? `${group.heading} (${w.optional})` : group.heading,
        ...group.lines.map((l) =>
          line(l.label, l.optional && !all ? [...l.notes, w.optional] : l.notes)
        ),
      ];
    }),
  ].join("\n");
}
