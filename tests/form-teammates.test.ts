import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  publicStructure,
  teammateOverview,
  teammateQuestions,
  teammateText,
} from "@/lib/forms/teammates";
import { structureValid, type Structure } from "@/lib/forms/structure";
import type { Language } from "@/lib/forms/structure";
import type { TeamMembers } from "@/lib/forms/types";

// What a team leader collects from teammates (ADR 0053). ESWebsite tests the same file against its
// own copy of the text (tests/forms/teammates.test.ts there): change the two together.

type Example = {
  name: string;
  participation: "team" | "either";
  teamMembers: TeamMembers;
  teamMin: number;
  teamMax: number;
  title: Record<Language, string>;
  structure: Structure;
  questions: string[];
  text: Record<Language, string>;
};
const examples: Example[] = JSON.parse(
  readFileSync("tests/fixtures/teammate-message.json", "utf8")
);

const q = (id: string, en: string, ar = "", extra: object = {}) => ({
  id,
  type: "short_text" as const,
  label: { en, ar },
  ...extra,
});

describe("the message for teammates", () => {
  it.each(examples.map((e) => [e.name, e] as const))("%s", (_, example) => {
    expect(structureValid(example.structure)).toBe(true);
    expect(teammateQuestions(example.structure, example.participation)).toEqual(
      example.questions
    );
    for (const language of ["en", "ar"] as const)
      expect(
        teammateText({
          ...example,
          title: example.title[language],
          language,
        })
      ).toBe(example.text[language]);
  });

  it("finds teammates' questions from their wording, in English and Arabic", () => {
    const structure: Structure = {
      items: [
        q("q_aaaaaaaa", "Team leader's phone"),
        q("q_bbbbbbbb", "Number of team members"),
        q("q_cccccccc", "Team name"),
        q("q_dddddddd", "Each member's university ID"),
        q("q_eeeeeeee", "Student 3 ID"),
        q("q_ffffffff", "", "اسم الزميل الثاني"),
        q("q_gggggggg", "", "رقم هاتف العضو الثالث"),
        q("q_hhhhhhhh", "", "عدد أعضاء الفريق"),
        q("q_iiiiiiii", "Your major"),
        {
          id: "q_jjjjjjjj",
          type: "consent" as const,
          label: { en: "All teammates accept the rules" },
        },
      ],
    };
    expect(teammateQuestions(structure, "team")).toEqual([
      "q_dddddddd",
      "q_eeeeeeee",
      "q_ffffffff",
      "q_gggggggg",
    ]);
    // Nobody registers as a team: no teammates.
    expect(teammateQuestions(structure, "individual")).toEqual([]);
  });

  it("follows a question's own setting over its wording, and a section's heading", () => {
    const structure: Structure = {
      items: [
        { id: "q_section1", type: "section", label: { en: "Second member" } },
        q("q_aaaaaaaa", "Phone"),
        q("q_bbbbbbbb", "Phone of the 2nd member", "", { teammate: false }),
        { id: "q_section2", type: "section", label: { en: "About you" } },
        q("q_cccccccc", "T-shirt size", "", { teammate: true }),
        q("q_dddddddd", "Major"),
        {
          id: "q_section3",
          type: "section",
          label: { en: "Third member" },
          condition: {
            question: "$participation",
            op: "equals",
            value: "individual",
          },
        },
        q("q_eeeeeeee", "Phone"),
      ],
    };
    const overview = teammateOverview(structure);
    expect(overview.map((x) => [x.item.id, x.automatic, x.included])).toEqual([
      ["q_aaaaaaaa", true, true],
      ["q_bbbbbbbb", true, false],
      ["q_cccccccc", false, true],
      ["q_dddddddd", false, false],
    ]);
  });

  it("publishes the questions without the dashboard's own setting", () => {
    const structure: Structure = {
      items: [q("q_aaaaaaaa", "Phone", "", { teammate: true })],
    };
    expect(publicStructure(structure)).toEqual({
      items: [q("q_aaaaaaaa", "Phone")],
    });
    // The saved structure is not changed.
    expect(structure.items[0].teammate).toBe(true);
  });
});
