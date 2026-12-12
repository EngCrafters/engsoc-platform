import { describe, expect, it } from "vitest";
import {
  bold,
  link,
  selectedLines,
  toggleBullets,
  toggleHeading,
  toggleNumbers,
} from "@/lib/events/description-format";
import { parseDescription } from "@/lib/events/description";

// The description editor's buttons (ADR 0053) write text that the description reader reads back as
// they meant: a heading, a list, bold or a link.

describe("the description editor's buttons", () => {
  it("numbers lines, replacing other list marks, and takes the numbers off again", () => {
    const numbered = toggleNumbers(["- Register", "", "• Build"]);
    expect(numbered).toEqual(["1. Register", "", "2. Build"]);
    expect(toggleNumbers(numbered)).toEqual(["Register", "", "Build"]);
    expect(toggleNumbers(["٣- التسجيل", "٤- البناء"])).toEqual([
      "التسجيل",
      "البناء",
    ]);
    expect(
      parseDescription(numbered.join("\n"), "en").blocks.map((b) => b.kind)
    ).toEqual(["list"]);
  });

  it("makes bullets and headings, and writes the mark on an empty line", () => {
    expect(toggleBullets(["1. One", "2. Two"])).toEqual(["- One", "- Two"]);
    expect(toggleBullets([""])).toEqual(["- "]);
    expect(toggleHeading(["المتطلبات:"])).toEqual(["# المتطلبات:"]);
    expect(toggleHeading(["# Rules"])).toEqual(["Rules"]);
    const parsed = parseDescription("# المتطلبات\n- لغة C++", "ar");
    expect(parsed.blocks.map((b) => b.kind)).toEqual(["heading", "list"]);
    expect(parsed.dir).toBe("rtl");
  });

  it("finds the whole lines a selection touches", () => {
    const text = "One\nTwo\nThree";
    expect(selectedLines(text, 5, 6)).toEqual({
      from: 4,
      to: 7,
      lines: ["Two"],
    });
    // Ending right after a line break leaves the next line out.
    expect(selectedLines(text, 0, 4).lines).toEqual(["One"]);
    expect(selectedLines(text, 2, 9).lines).toEqual(["One", "Two", "Three"]);
  });

  it("puts bold and links around the words, leaving spaces outside", () => {
    expect(bold(" deadline ", "bold text")).toEqual({
      text: " **deadline** ",
      select: null,
    });
    expect(bold("**deadline**", "x").text).toBe("deadline");
    expect(bold("", "bold text")).toEqual({
      text: "**bold text**",
      select: [2, 11],
    });
    expect(link("the rules", "link text")).toEqual({
      text: "[the rules](https://)",
      select: [12, 20],
    });
    expect(link("https://essqu.com/contact", "link text")).toEqual({
      text: "[link text](https://essqu.com/contact)",
      select: [1, 10],
    });
  });
});
