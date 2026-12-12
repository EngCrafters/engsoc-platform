import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BidiText, EventDescription } from "@/components/event-description";
import {
  descriptionTokens,
  parseDescription,
  plainDescription,
  shownText,
  textLanguage,
  type Description,
  type DescriptionLanguage,
  type Line,
  type ListBlock,
  type Piece,
} from "@/lib/events/description";

describe("event description links (Core's public pages)", () => {
  it("links bare URLs and labelled links, keeping surrounding text and punctuation", () => {
    expect(
      descriptionTokens(
        "See https://www.squ.edu.om. Or [Workshop details](https://example.com/a_(b))!"
      )
    ).toEqual([
      { text: "See " },
      { text: "https://www.squ.edu.om", href: "https://www.squ.edu.om/" },
      { text: "." },
      { text: " Or " },
      { text: "Workshop details", href: "https://example.com/a_(b)" },
      { text: "!" },
    ]);
  });

  it("never links unsafe protocols, credentials or HTML, and renders them as text", () => {
    const text =
      '[x](javascript:alert(1)) <img src=x onerror="alert(1)"> https://user:pass@evil.test data:text/html,<b>';
    expect(descriptionTokens(text).filter((t) => t.href)).toEqual([]);
    const html = renderToStaticMarkup(<EventDescription text={text} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("href");
    expect(html).toContain("&lt;img");
  });

  it("opens links safely and keeps line breaks", () => {
    const html = renderToStaticMarkup(
      <EventDescription text={"Line one\nhttps://www.squ.edu.om"} />
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain("Line one<br/>");
  });

  it("summarises cards without the marks of links, bold and headings", () => {
    expect(
      plainDescription(
        "# Guide\nRead [the guide](https://example.com) **first**"
      )
    ).toBe("Guide\nRead the guide first");
  });
});

// ESWebsite tests the same file against its own copy of these rules (ADR 0053).
type Example = {
  name: string;
  typedIn: DescriptionLanguage;
  text: string;
  language: DescriptionLanguage;
  blocks: string[];
};
const examples: Example[] = JSON.parse(
  readFileSync("tests/fixtures/event-descriptions.json", "utf8")
);

const piece = (p: Piece) =>
  p.href ? `<${p.dir} ${p.text} ${p.href}>` : p.bold ? `*${p.text}*` : p.text;
const line = (l: Line) => {
  const text = l.runs
    .map((r) => {
      const inner = r.pieces.map(piece).join("");
      return r.dir ? `{${r.dir} ${inner}}` : inner;
    })
    .join("");
  return l.dir ? `[${l.dir} ${text}]` : text;
};
const list = (b: ListBlock): string =>
  `${b.ordered ? "ol" : "ul"}${b.arabicDigits ? " arabic" : ""}(${b.items
    .map(
      (i) =>
        `${i.value ? `${i.value}. ` : ""}${i.lines.map(line).join(" / ")}${i.nested ? ` ${list(i.nested)}` : ""}`
    )
    .join(" | ")})`;
const outline = (d: Description) =>
  d.blocks.map(
    (b) =>
      (b.dir ? `${b.dir}: ` : "") +
      (b.kind === "list"
        ? list(b)
        : b.kind === "heading"
          ? `h(${line(b.line)})`
          : `p(${b.lines.map(line).join(" / ")})`)
  );

describe("how a description is read (ADR 0053)", () => {
  it.each(examples.map((e) => [e.name, e] as const))("%s", (_, example) => {
    const parsed = parseDescription(example.text, example.typedIn);
    expect(parsed.language).toBe(example.language);
    expect(parsed.dir).toBe(example.language === "ar" ? "rtl" : "ltr");
    expect(outline(parsed)).toEqual(example.blocks);
  });

  it("sets the language and direction, and isolates the other language's phrases", () => {
    const html = renderToStaticMarkup(
      <EventDescription
        typedIn="ar"
        text={
          "المتطلبات:\n1. لغة C++\n2. قاعة Block 6\n\nSumo Robot Competition."
        }
      />
    );
    expect(html).toMatch(/^<div lang="ar" dir="rtl"/);
    expect(html).toContain(">المتطلبات:</h3>");
    expect(html).toContain('<li>لغة <bdi dir="ltr" lang="en">C++</bdi></li>');
    expect(html).toContain(
      '<p><bdi dir="ltr" lang="en">Sumo Robot Competition.</bdi></p>'
    );
    // `dir="auto"` ignores text inside elements that set their own direction: never used here.
    expect(html).not.toContain("auto");
  });

  it("keeps a title's own direction in a page of the other language", () => {
    expect(
      renderToStaticMarkup(
        <BidiText around="rtl" text="Sparkathon 2027 (Finals)" />
      )
    ).toBe('<bdi dir="ltr" lang="en">Sparkathon 2027 (Finals)</bdi>');
    expect(renderToStaticMarkup(<BidiText text="Sparkathon 2027" />)).toBe(
      "Sparkathon 2027"
    );
  });

  it("shows the page's language, otherwise the other one and which it is", () => {
    const texts = { en: "An English text.", ar: "نص عربي." };
    expect(shownText(texts, "ar")).toEqual({
      text: "نص عربي.",
      language: "ar",
    });
    expect(shownText({ ...texts, ar: "  " }, "ar")).toEqual({
      text: "An English text.",
      language: "en",
    });
    expect(shownText({ en: null, ar: null }, "en")).toBeNull();
    // Saved in the English field, written in Arabic.
    expect(shownText({ en: "نص عربي.", ar: null }, "en")).toEqual({
      text: "نص عربي.",
      language: "ar",
    });
    expect(
      textLanguage("التسجيل: https://example.com/a/long/address", "ar")
    ).toBe("ar");
    expect(textLanguage("2027", "ar")).toBe("ar");
  });
});
