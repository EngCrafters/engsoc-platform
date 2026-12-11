import { beforeEach, describe, expect, it, vi } from "vitest";

// ADR 0052: importing Google Forms. Links, text, the three readers, the shared normaliser (types,
// validation, "Other", grids, branching, languages, duplicates), composition with existing forms,
// the guarded network layer and the OAuth token handling. Hermetic: Google is replaced by fixtures
// shaped like the pages and API responses observed in December 2026.

const state = vi.hoisted(() => ({
  manager: vi.fn(),
  formImport: vi.fn(),
  formImportContext: vi.fn(),
  cookie: { value: undefined as string | undefined },
  deleted: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (state.cookie.value ? { value: state.cookie.value } : undefined),
    delete: (arg: unknown) => state.deleted.push(arg),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../lib/auth/manager", async () => {
  const { withAccess } = await import("./support/manager-fixture");
  return {
    getManagerContext: async (...args: unknown[]) =>
      withAccess(
        await (state.manager as (...a: unknown[]) => unknown)(...args)
      ),
  };
});
vi.mock("../lib/forms/server", () => ({
  formImport: state.formImport,
  formImportContext: state.formImportContext,
}));

import { composeImport, type ComposeInput } from "../lib/forms/import/compose";
import {
  fetchApiForm,
  fetchPublicPage,
  ImportFailure,
  loadFromJson,
  loadFromLink,
  readLimited,
  resolveShortLink,
} from "../lib/forms/import/fetch";
import { isApiForm, sourceFromApiForm } from "../lib/forms/import/google-api";
import {
  extractPublicData,
  sourceFromPublicData,
} from "../lib/forms/import/google-public";
import { normalize } from "../lib/forms/import/normalize";
import {
  authorizationUrl,
  exchangeCode,
  googleConfig,
  googleConnection,
  googleToken,
  GOOGLE_SCOPE,
  safeReturnPath,
  sameState,
  seal,
  tokenCookie,
  unseal,
} from "../lib/forms/import/oauth";
import {
  cleanText,
  importedOptionId,
  importedQuestionId,
  isImportedId,
  toLocalized,
} from "../lib/forms/import/text";
import { parseGoogleFormLink } from "../lib/forms/import/url";
import {
  checkAnswers,
  structureValid,
  visibleItems,
  type Item,
  type Structure,
} from "../lib/forms/structure";

// ------------------------------------------------------------------ fixtures

const PUBLIC_ID = "1FAIpQLSexamplePublicId0000000000000000000000000000000000";
const EDIT_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefgh";

/** A public form page carrying `items` in Google's embedded data. */
function page(
  items: unknown[],
  title = "Robotics Day",
  description = "Sign up."
) {
  const data: unknown[] = new Array(20).fill(null);
  data[1] = [description, items, null, null, null, null, null, null, title];
  data[2] = "/forms";
  data[3] = `${title} (file)`;
  data[14] = `e/${PUBLIC_ID}`;
  return `<!doctype html><html><head><title>${title}</title></head><body><script type="text/javascript" nonce="x">var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(data)};</script></body></html>`;
}

// Track (required, branching): Software → section A, Civil → section B, Other → submit.
// Section A ends by jumping to section C (stored on section B's item, as Google does).
const BRANCHING = [
  [1001, "Full name / الاسم الكامل", null, 0, [[5001, null, 1]]],
  [
    1002,
    "Your age",
    "Whole years",
    0,
    [[5002, null, 1, null, [[1, 7, ["16", "99"], "16–99"]]]],
  ],
  [1003, "Email", null, 0, [[5003, null, 1, null, [[2, 102, "An email"]]]]],
  [
    1004,
    "Track / المسار",
    null,
    2,
    [
      [
        5004,
        [
          ["Software", null, 1006, null, 0],
          ["Civil", null, 1008, null, 0],
          ["", null, -3, null, 1],
        ],
        1,
      ],
    ],
  ],
  [
    1005,
    "Why",
    null,
    1,
    [[5005, null, 0, null, [[6, 202, ["300"], "Too long"]]]],
  ],
  [1006, "Software", "For software only", 8, null, null],
  [
    1007,
    "Languages",
    null,
    4,
    [[5007, [["Python"], ["C++"]], 1, null, [[7, 200, ["1"], "Pick one"]]]],
  ],
  [1008, "Civil", null, 8, null, 1010],
  [
    1009,
    "Site visits",
    null,
    5,
    [[5009, [["1"], ["2"], ["3"], ["4"], ["5"]], 0, ["Never", "Often"]]],
  ],
  [1010, "Wrap-up", null, 8, null, -2],
  [1011, "Thanks", "See you\nنراكم", 6],
  [
    1012,
    "Rate",
    null,
    7,
    [
      [
        5012,
        [["Good"], ["Bad"]],
        1,
        ["Venue"],
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [0],
      ],
      [
        5013,
        [["Good"], ["Bad"]],
        0,
        ["Food"],
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [0],
      ],
    ],
  ],
  [1014, "Arrival", null, 9, [[5014, null, 0, null, null, null, null, [1, 0]]]],
  [1015, "Start", null, 10, [[5015, null, 0, null, null, null, [0]]]],
  [1016, "Map", null, 11],
  [1017, "Intro", null, 12],
  [1018, "CV", null, 13, [[5018, null, 0]]],
  [1019, "Mystery", null, 99, [[5019, null, 0]]],
];

const sourceOf = (html: string) =>
  sourceFromPublicData(extractPublicData(html)!, {
    publicId: PUBLIC_ID,
    formId: null,
  })!;

const API_FORM = {
  formId: EDIT_ID,
  info: { title: "تسجيل الورشة", description: "Line one\nالسطر الثاني" },
  settings: { quizSettings: { isQuiz: true }, emailCollectionType: "VERIFIED" },
  items: [
    {
      itemId: "0a1b2c3d",
      title: "Level / المستوى",
      questionItem: {
        question: {
          questionId: "aa",
          required: true,
          choiceQuestion: {
            type: "DROP_DOWN",
            options: [
              { value: "Beginner", goToSectionId: "0b000001" },
              { value: "Advanced", goToAction: "SUBMIT_FORM" },
            ],
          },
        },
      },
    },
    { itemId: "0b000001", title: "Beginners", pageBreakItem: {} },
    {
      itemId: "0c000001",
      title: "Stars",
      questionItem: {
        question: { ratingQuestion: { ratingScaleLevel: 5, iconType: "STAR" } },
      },
    },
    {
      itemId: "0d000001",
      title: "Matrix",
      questionGroupItem: {
        questions: [
          { questionId: "r1", required: true, rowQuestion: { title: "Row 1" } },
          { questionId: "r2", rowQuestion: { title: "Row 2" } },
        ],
        grid: {
          columns: {
            type: "CHECKBOX",
            options: [{ value: "A" }, { value: "B" }],
          },
        },
      },
    },
    {
      itemId: "0e000001",
      title: "Upload",
      questionItem: {
        question: {
          fileUploadQuestion: {
            folderId: "f",
            types: ["PDF", "DOCUMENT"],
            maxFiles: 3,
            maxFileSize: "10485760",
          },
        },
      },
    },
    {
      itemId: "0f000001",
      title: "Quiz question",
      questionItem: {
        question: {
          grading: {
            pointValue: 1,
            correctAnswers: { answers: [{ value: "x" }] },
          },
          textQuestion: { paragraph: false },
        },
      },
    },
    {
      itemId: "10000001",
      title: "Photo",
      imageItem: { image: { contentUri: "https://example.test/a" } },
    },
    {
      itemId: "11000001",
      title: "Clip",
      videoItem: {
        video: { youtubeUri: "https://youtube.test/x" },
        caption: "cap",
      },
    },
    { itemId: "12000001", title: "Odd", fancyItem: {} },
  ],
};

const questions = (items: Item[]) =>
  items.filter(
    (i) => !["section", "description", "page_break"].includes(i.type)
  );

// ------------------------------------------------------------------ links

describe("Google Forms links", () => {
  it("accepts edit, responder and short links, with or without a scheme", () => {
    expect(
      parseGoogleFormLink(`https://docs.google.com/forms/d/${EDIT_ID}/edit`)
    ).toEqual({ kind: "edit", formId: EDIT_ID });
    expect(
      parseGoogleFormLink(
        `docs.google.com/forms/u/1/d/${EDIT_ID}/edit#responses`
      )
    ).toEqual({ kind: "edit", formId: EDIT_ID });
    expect(
      parseGoogleFormLink(
        `https://docs.google.com/forms/d/e/${PUBLIC_ID}/viewform?usp=sf_link`
      )
    ).toEqual({
      kind: "published",
      publicId: PUBLIC_ID,
    });
    expect(parseGoogleFormLink("https://forms.gle/AbC123xyz")).toEqual({
      kind: "short",
      code: "AbC123xyz",
    });
    expect(parseGoogleFormLink("forms.gle/AbC123xyz")).toEqual({
      kind: "short",
      code: "AbC123xyz",
    });
  });

  it("refuses other hosts, credentials, ports, documents and malformed IDs", () => {
    for (const bad of [
      `https://docs.google.com.evil.test/forms/d/${EDIT_ID}/edit`,
      `https://evil.test/forms/d/${EDIT_ID}/edit`,
      `https://user:pw@docs.google.com/forms/d/${EDIT_ID}/edit`,
      `https://docs.google.com:8443/forms/d/${EDIT_ID}/edit`,
      `https://docs.google.com/document/d/${EDIT_ID}/edit`,
    ])
      expect(parseGoogleFormLink(bad)).toEqual({ error: "not_google_form" });
    for (const bad of [
      "",
      "not a link",
      "javascript:alert(1)",
      "https://docs.google.com/forms/d/short/edit",
      "https://forms.gle/a/b",
      `https://docs.google.com/forms/d/e/${PUBLIC_ID}<script>/viewform`,
    ])
      expect(parseGoogleFormLink(bad)).toEqual({ error: "invalid_link" });
  });
});

// ------------------------------------------------------------------ text

describe("imported text", () => {
  it("removes control and direction-override characters and HTML entities", () => {
    expect(cleanText("A\u0007B&amp;C&#39;s ‮evil‬", false)).toBe("AB&C's evil");
    expect(cleanText("one\r\n\n\n\ntwo  three", true)).toBe("one\n\ntwo three");
    expect(cleanText("one\ntwo", false)).toBe("one two");
    expect(cleanText(42, false)).toBe("");
  });

  it("puts Arabic in Arabic, English in English, and splits text that holds both", () => {
    expect(toLocalized("الاسم", "auto")).toEqual({ en: "", ar: "الاسم" });
    expect(toLocalized("Name", "auto")).toEqual({ en: "Name", ar: "" });
    expect(toLocalized("Full name / الاسم الكامل", "auto")).toEqual({
      en: "Full name",
      ar: "الاسم الكامل",
    });
    expect(toLocalized("Faculty (الكلية)", "auto")).toEqual({
      en: "Faculty",
      ar: "الكلية",
    });
    expect(toLocalized("Full name الاسم الكامل", "auto")).toEqual({
      en: "Full name",
      ar: "الاسم الكامل",
    });
    expect(toLocalized("Welcome!\nأهلًا بكم\nSee you", "auto", true)).toEqual({
      en: "Welcome!\nSee you",
      ar: "أهلًا بكم",
    });
    expect(toLocalized("Full name / الاسم الكامل", "en")).toEqual({
      en: "Full name / الاسم الكامل",
      ar: "",
    });
    expect(toLocalized("Name", "ar")).toEqual({ en: "", ar: "Name" });
  });

  it("makes repeatable, valid question and option IDs", () => {
    const a = importedQuestionId(EDIT_ID, "0a1b2c3d");
    expect(a).toBe(importedQuestionId(EDIT_ID, "0a1b2c3d"));
    expect(a).not.toBe(importedQuestionId(EDIT_ID, "0a1b2c3e"));
    expect(a).not.toBe(importedQuestionId(PUBLIC_ID, "0a1b2c3d"));
    expect(isImportedId(a)).toBe(true);
    expect(a).toMatch(/^q_[a-z0-9]{8,24}$/);
    expect(importedOptionId(EDIT_ID, "x", 0, "Yes")).toMatch(
      /^o_[a-z0-9]{4,24}$/
    );
  });
});

// ------------------------------------------------------------------ readers

describe("the public page reader", () => {
  it("finds the data by matching brackets, not by trusting the page", () => {
    const html = page([
      [1, "Tricky ]; </script> title", null, 0, [[2, null, 0]]],
    ]);
    const data = extractPublicData(html)!;
    expect(Array.isArray(data)).toBe(true);
    expect(sourceOf(html).items[0].title).toBe("Tricky ]; </script> title");
    expect(extractPublicData("<html>no data</html>")).toBeNull();
    expect(extractPublicData("var FB_PUBLIC_LOAD_DATA_ = [1, {")).toBeNull();
  });

  it("reads JavaScript array holes as nulls", () => {
    const html = `<script>var FB_PUBLIC_LOAD_DATA_ = [null,["d",[[7,"Q",,0,[[8,,1]]]],,,,,,,"T"],"/forms","F"];</script>`;
    const source = sourceFromPublicData(extractPublicData(html)!, {
      publicId: null,
      formId: EDIT_ID,
    })!;
    expect(source.title).toBe("T");
    expect(source.items[0]).toMatchObject({
      kind: "question",
      title: "Q",
      required: true,
    });
    expect(source.formKey).toBe(EDIT_ID);
  });

  it("reads every item type, validation and navigation", () => {
    const source = sourceOf(page(BRANCHING));
    expect(source.kind).toBe("google_public");
    expect(source.formKey).toBe(PUBLIC_ID);
    expect(source.sectionNavigationKnown).toBe(true);
    const byTitle = Object.fromEntries(source.items.map((i) => [i.title, i]));
    expect(byTitle["Your age"]).toMatchObject({
      validation: { kind: "number", op: "between", args: [16, 99] },
    });
    expect(byTitle.Email).toMatchObject({ validation: { kind: "email" } });
    const track = byTitle["Track / المسار"];
    expect(
      track.kind === "question" &&
        track.question.kind === "choice" &&
        track.question.options.map((o) => [o.isOther, o.goTo])
    ).toEqual([
      [false, { kind: "section", id: (1006).toString(16).padStart(8, "0") }],
      [false, { kind: "section", id: (1008).toString(16).padStart(8, "0") }],
      [true, { kind: "submit" }],
    ]);
    expect(byTitle.Civil).toMatchObject({
      kind: "section",
      previousGoTo: { kind: "section" },
    });
    expect(byTitle["Wrap-up"]).toMatchObject({
      kind: "section",
      previousGoTo: { kind: "next" },
    });
    expect(byTitle.Rate).toMatchObject({
      kind: "grid",
      multiple: false,
      columns: ["Good", "Bad"],
    });
    expect(byTitle.Arrival).toMatchObject({
      question: { kind: "date", includeTime: true, includeYear: false },
    });
    expect(byTitle.Mystery).toMatchObject({
      kind: "question",
      question: { kind: "unknown" },
    });
    expect(byTitle.Map.kind).toBe("image");
  });

  it("returns null for data of another shape", () => {
    expect(
      sourceFromPublicData([null, "x"], { publicId: null, formId: null })
    ).toBeNull();
  });
});

describe("the Forms API reader", () => {
  it("recognises a Form resource and maps every kind", () => {
    expect(isApiForm(API_FORM)).toBe(true);
    expect(isApiForm({ items: [] })).toBe(false);
    expect(isApiForm([1])).toBe(false);
    const source = sourceFromApiForm(API_FORM, "google_api");
    expect(source).toMatchObject({
      formKey: EDIT_ID,
      formId: EDIT_ID,
      quiz: true,
      collectsEmail: true,
      sectionNavigationKnown: false,
    });
    expect(source.items.map((i) => i.kind)).toEqual([
      "question",
      "section",
      "question",
      "grid",
      "question",
      "question",
      "image",
      "video",
      "unknown",
    ]);
    expect(source.items[3]).toMatchObject({
      multiple: true,
      rows: [{ required: true }, { required: false }],
    });
    expect(source.items[4]).toMatchObject({
      question: { kind: "file", types: ["PDF", "DOCUMENT"], maxFiles: 3 },
    });
    expect(source.items[5]).toMatchObject({ graded: true });
  });
});

// ------------------------------------------------------------------ normaliser

describe("the shared normaliser", () => {
  const draft = normalize(sourceOf(page(BRANCHING)), { language: "auto" });
  const entry = (title: string) => draft.report.find((e) => e.title === title)!;
  const item = (title: string) =>
    draft.items.find(
      (i) =>
        i.id ===
        entry(title).itemIds.find(
          (id) => draft.items.find((x) => x.id === id)?.type !== "page_break"
        )
    )!;

  it("never drops a question: each Google question gives at least one ESSQU question", () => {
    const source = sourceOf(page(BRANCHING));
    for (const s of source.items.filter(
      (i) => i.kind === "question" || i.kind === "grid"
    )) {
      const e = draft.report.find((r) => r.key === s.id)!;
      expect(
        questions(draft.items.filter((i) => e.itemIds.includes(i.id))).length
      ).toBeGreaterThan(0);
    }
    expect(draft.googleQuestions).toBe(13);
    expect(structureValid({ items: draft.items })).toBe(true);
  });

  it("maps types and the validation it can keep, and says what it can't", () => {
    expect(item("Your age")).toMatchObject({
      type: "number",
      validation: { min: 16, max: 99 },
      required: true,
    });
    expect(item("Email").type).toBe("email");
    expect(item("Why")).toMatchObject({
      type: "long_text",
      validation: { maxLength: 300 },
    });
    expect(item("Languages")).toMatchObject({
      type: "multiple_choice",
      validation: { minSelected: 1 },
    });
    expect(item("Site visits").options?.map((o) => o.label?.en)).toEqual([
      "1 — Never",
      "2",
      "3",
      "4",
      "5 — Often",
    ]);
    expect(entry("Site visits").support).toBe("partial");
    expect(item("Arrival").type).toBe("date");
    expect(entry("Arrival").notes.join(" ")).toMatch(/time of day[\s\S]*year/);
    expect(item("Start")).toMatchObject({
      type: "short_text",
      validation: { maxLength: 20 },
    });
    expect(item("CV").type).toBe("file");
    expect(item("Mystery").type).toBe("short_text");
    expect(entry("Mystery").support).toBe("partial");
    expect(entry("Map")).toMatchObject({
      support: "none",
      itemIds: [],
      include: false,
      reason: "nothing",
    });
    expect(entry("Intro").support).toBe("none");
  });

  it("turns Google's “Other” into an option and a follow-up shown when it is chosen", () => {
    const track = item("Track / المسار");
    const other = track.options![2];
    expect(other.label).toEqual({ en: "Other", ar: "أخرى" });
    const follow = draft.items.find((i) => i.condition?.value === other.id)!;
    expect(follow).toMatchObject({
      type: "short_text",
      required: true,
      condition: { question: track.id, op: "equals" },
    });
  });

  it("splits grids into one question per row", () => {
    const rows = entry("Rate").itemIds.map((id) =>
      draft.items.find((i) => i.id === id)!
    );
    expect(rows.map((r) => [r.type, r.label?.en, r.required])).toEqual([
      ["single_choice", "Rate — Venue", true],
      ["single_choice", "Rate — Food", false],
    ]);
  });

  it("leaves out questions every registration already asks", () => {
    expect(entry("Full name / الاسم الكامل")).toMatchObject({
      include: false,
      reason: "built_in",
    });
    expect(entry("Email")).toMatchObject({
      include: false,
      reason: "built_in",
    });
    expect(entry("Your age").include).toBe(true);
  });

  it("keeps both languages of bilingual text in their own fields", () => {
    expect(item("Track / المسار").label).toEqual({ en: "Track", ar: "المسار" });
    const thanks = draft.items.find((i) => i.type === "description")!;
    expect(thanks).toMatchObject({
      label: { en: "Thanks" },
      help: { en: "See you", ar: "نراكم" },
    });
    const english = normalize(sourceOf(page(BRANCHING)), { language: "en" });
    expect(
      english.items.find((i) => i.label?.en === "Track / المسار")?.label?.ar
    ).toBe("");
  });

  it("turns go-to-section into exact section conditions", () => {
    const track = item("Track / المسار");
    const [software, civil, other] = track.options!.map((o) => o.id);
    expect(item("Software").condition).toEqual({
      question: track.id,
      op: "equals",
      value: software,
    });
    expect(item("Civil").condition).toEqual({
      question: track.id,
      op: "equals",
      value: civil,
    });
    expect(item("Wrap-up").condition).toEqual({
      question: track.id,
      op: "not_equals",
      value: other,
    });
    // The ESSQU form shows the same sections Google did.
    const structure: Structure = { items: draft.items };
    const shown = (answer: string) =>
      visibleItems(structure, { [track.id]: answer }, "individual");
    expect(shown(software).has(item("Software").id)).toBe(true);
    expect(shown(software).has(item("Civil").id)).toBe(false);
    expect(shown(civil).has(item("Civil").id)).toBe(true);
    expect(shown(other).has(item("Wrap-up").id)).toBe(false);
    expect(shown(software).has(item("Wrap-up").id)).toBe(true);
  });

  it("works with the real answer rules: hidden sections' questions are not required", () => {
    const structure: Structure = { items: draft.items };
    const track = item("Track / المسار");
    const languages = item("Languages");
    const result = checkAnswers(structure, "individual", {
      [item("Your age").id]: 21,
      [track.id]: track.options![1].id,
      [item("Rate").id]: item("Rate").options![0].id,
    });
    expect(
      result.problems.find((p) => p.question === languages.id)
    ).toBeUndefined();
  });

  it("flags navigation it cannot express instead of guessing", () => {
    // Option 2 returns to the first section: a loop.
    const loop = [
      [
        1,
        "Q",
        null,
        2,
        [
          [
            2,
            [
              ["A", null, 3],
              ["B", null, 4],
            ],
            1,
          ],
        ],
      ],
      [3, "S1", null, 8, null, null],
      [
        5,
        "Back?",
        null,
        2,
        [
          [
            6,
            [
              ["Again", null, 3],
              ["Done", null, -2],
            ],
            1,
          ],
        ],
      ],
      [4, "S2", null, 8, null, -3],
    ];
    const looped = normalize(sourceOf(page(loop)), { language: "auto" });
    expect(looped.notes.join(" ")).toMatch(/goes back/);
    expect(looped.items.some((i) => i.condition)).toBe(false);
  });

  it("notes that the API doesn't report where sections go", () => {
    const api = normalize(sourceFromApiForm(API_FORM, "google_api"), {
      language: "auto",
    });
    expect(api.notes.join(" ")).toMatch(/API doesn't say where a section goes/);
    expect(api.notes.join(" ")).toMatch(/quiz/);
    expect(api.title).toEqual({ en: "", ar: "تسجيل الورشة" });
    expect(api.description).toEqual({ en: "Line one", ar: "السطر الثاني" });
    const grid = api.report.find((e) => e.title === "Matrix")!;
    expect(grid.itemIds).toHaveLength(2);
    const upload = api.items.find((i) => i.type === "file")!;
    expect(upload.validation).toEqual({ types: ["pdf"] });
    expect(
      api.report.find((e) => e.title === "Upload")!.notes.join(" ")
    ).toMatch(/document[\s\S]*3 files/);
    expect(structureValid({ items: api.items })).toBe(true);
  });

  it("recognises questions already in the form, and similar ones", () => {
    const first = normalize(sourceOf(page(BRANCHING)), { language: "auto" });
    const age = first.items.find((i) => i.label?.en === "Your age")!;
    const again = normalize(sourceOf(page(BRANCHING)), {
      language: "auto",
      existing: { items: [age] },
    });
    expect(again.report.find((e) => e.title === "Your age")).toMatchObject({
      include: false,
      reason: "duplicate",
    });
    const similar = normalize(sourceOf(page(BRANCHING)), {
      language: "auto",
      existing: { items: [{ ...age, id: "q_handmade01" }] },
    });
    expect(similar.report.find((e) => e.title === "Your age")).toMatchObject({
      include: false,
      reason: "similar",
    });
  });

  it("shortens long text with a note, and flags more than 50 options", () => {
    const long = "x".repeat(400);
    const many = Array.from({ length: 60 }, (_, n) => [`Option ${n}`]);
    const d = normalize(
      sourceOf(
        page([
          [1, long, null, 0, [[2, null, 0]]],
          [3, "Many", null, 2, [[4, many, 0]]],
        ])
      ),
      { language: "auto" }
    );
    expect(Array.from(d.items[0].label?.en ?? "").length).toBe(300);
    expect(d.report[0].notes.join(" ")).toMatch(/shortened to 300/);
    expect(d.report[1].notes.join(" ")).toMatch(/60 options/);
    expect(
      composeImport({
        existing: { items: [] },
        answered: {},
        imported: d.items,
        mode: "new",
        removeAnswered: false,
      }).problems
    ).toContain("invalid");
  });
});

// ------------------------------------------------------------------ composition

describe("composition with an existing form", () => {
  const q = (id: string, extra: Partial<Item> = {}): Item => ({
    id,
    type: "single_choice",
    label: { en: id, ar: "" },
    options: [
      { id: "o_aaaa", label: { en: "A", ar: "" } },
      { id: "o_bbbb", label: { en: "B", ar: "" } },
    ],
    ...extra,
  });
  const existing: Structure = {
    items: [
      q("q_answered01"),
      q("q_dependsxx1", {
        condition: { question: "q_answered01", op: "equals", value: "o_aaaa" },
      }),
      q("q_answered02", {
        condition: { question: "q_parentxx01", op: "equals", value: "o_aaaa" },
      }),
      q("q_plainxxxx1"),
    ],
  };
  existing.items.splice(2, 0, q("q_parentxx01"));
  const answered = { q_answered01: 3, q_answered02: 1, q_oldgone001: 2 };
  const imported = [
    q("q_imported01"),
    q("q_plainxxxx1"),
    q("q_oldgone001", { label: { en: "new", ar: "" } }),
  ];
  const run = (over: Partial<ComposeInput>) =>
    composeImport({
      existing,
      answered,
      imported,
      mode: "append",
      removeAnswered: false,
      ...over,
    });

  it("appends after everything already there and leaves duplicates out", () => {
    const r = run({});
    expect(r.structure.items.slice(0, existing.items.length)).toEqual(
      existing.items
    );
    expect(r.duplicates).toEqual(["q_plainxxxx1"]);
    expect(r.removed).toEqual([]);
    expect(r.problems).toEqual([]);
  });

  it("never reuses the ID of a question that had answers", () => {
    const r = run({});
    expect(r.renamed.q_oldgone001).toMatch(/^q_[a-z0-9]{18}$/);
    expect(r.structure.items.some((i) => i.id === "q_oldgone001")).toBe(false);
  });

  it("replacing keeps answered questions, unchanged, with the questions they depend on", () => {
    const r = run({ mode: "replace" });
    expect(r.kept.map((i) => i.id)).toEqual([
      "q_answered01",
      "q_parentxx01",
      "q_answered02",
    ]);
    expect(r.removed.map((i) => i.id)).toEqual([
      "q_dependsxx1",
      "q_plainxxxx1",
    ]);
    for (const k of r.kept)
      expect(r.structure.items.find((i) => i.id === k.id)).toEqual(k);
    expect(r.structure.items.map((i) => i.id)).toContain("q_plainxxxx1");
  });

  it("removes answered questions only when asked to", () => {
    const r = run({ mode: "replace", removeAnswered: true });
    expect(r.kept).toEqual([]);
    expect(r.removed).toHaveLength(existing.items.length);
    expect(r.renamed.q_oldgone001).toBeDefined();
  });

  it("refuses empty imports and too many questions", () => {
    expect(run({ imported: [] }).problems).toContain("empty");
    const many = Array.from({ length: 101 }, (_, n) =>
      q(`q_many${String(n).padStart(6, "0")}`)
    );
    expect(run({ imported: many, mode: "new" }).problems).toContain(
      "too_many_questions"
    );
  });
});

// ------------------------------------------------------------------ network

type Route = (init: RequestInit) => Response;
function fakeFetch(routes: Record<string, Route>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes[url];
    if (!route) throw new Error(`unexpected request to ${url}`);
    return route(init);
  }) as typeof fetch;
  return { fetcher, calls };
}
const html =
  (body: string, status = 200) =>
  () =>
    new Response(body, {
      status,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
const redirect = (location: string) => () =>
  new Response(null, { status: 302, headers: { location } });
const VIEW = `https://docs.google.com/forms/d/e/${PUBLIC_ID}/viewform`;

describe("the guarded network layer", () => {
  it("resolves forms.gle only to a Google form and reads its public page", async () => {
    const { fetcher, calls } = fakeFetch({
      "https://forms.gle/AbC123": redirect(`${VIEW}?usp=send_form`),
      [VIEW]: html(page(BRANCHING)),
    });
    const { source, method } = await loadFromLink(
      "https://forms.gle/AbC123",
      null,
      fetcher
    );
    expect(method).toBe("public");
    expect(source.title).toBe("Robotics Day");
    for (const c of calls) {
      expect(c.init.redirect).toBe("manual");
      expect(c.init.credentials).toBe("omit");
      expect(JSON.stringify(c.init.headers)).not.toMatch(
        /cookie|authorization/i
      );
    }
  });

  it("refuses short links that lead anywhere else", async () => {
    const { fetcher } = fakeFetch({
      "https://forms.gle/AbC123": redirect("http://169.254.169.254/latest"),
    });
    await expect(resolveShortLink("AbC123", fetcher)).rejects.toMatchObject({
      code: "not_google_form",
    });
  });

  it("follows redirects only between form pages, and recognises sign-in and closed forms", async () => {
    const edit = `https://docs.google.com/forms/d/${EDIT_ID}/viewform`;
    const signIn = fakeFetch({
      [edit]: redirect("https://accounts.google.com/v3/signin?continue=x"),
    });
    await expect(
      fetchPublicPage({ kind: "edit", formId: EDIT_ID }, signIn.fetcher)
    ).rejects.toMatchObject({ code: "sign_in_required" });
    const closed = fakeFetch({
      [edit]: redirect(
        `https://docs.google.com/forms/d/e/${PUBLIC_ID}/closedform`
      ),
    });
    await expect(
      fetchPublicPage({ kind: "edit", formId: EDIT_ID }, closed.fetcher)
    ).rejects.toMatchObject({ code: "closed" });
    const away = fakeFetch({ [edit]: redirect("https://evil.test/forms/x") });
    await expect(
      fetchPublicPage({ kind: "edit", formId: EDIT_ID }, away.fetcher)
    ).rejects.toMatchObject({ code: "unreadable" });
    const loop = fakeFetch({ [edit]: redirect(edit) });
    await expect(
      fetchPublicPage({ kind: "edit", formId: EDIT_ID }, loop.fetcher)
    ).rejects.toMatchObject({ code: "unreadable" });
    expect(loop.calls.length).toBe(4);
    const restricted = fakeFetch({ [VIEW]: html("<html>sign in</html>", 401) });
    await expect(
      fetchPublicPage(
        { kind: "published", publicId: PUBLIC_ID },
        restricted.fetcher
      )
    ).rejects.toMatchObject({ code: "sign_in_required" });
    const missing = fakeFetch({ [VIEW]: html("gone", 404) });
    await expect(
      fetchPublicPage(
        { kind: "published", publicId: PUBLIC_ID },
        missing.fetcher
      )
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("explains a page without form data", async () => {
    const { fetcher } = fakeFetch({
      [VIEW]: html("<html>This form is no longer accepting responses</html>"),
    });
    await expect(loadFromLink(VIEW, null, fetcher)).rejects.toMatchObject({
      code: "closed",
    });
    const other = fakeFetch({ [VIEW]: html("<html>Something else</html>") });
    await expect(loadFromLink(VIEW, null, other.fetcher)).rejects.toMatchObject(
      { code: "unreadable" }
    );
  });

  it("refuses oversized and non-HTML answers, and network failures", async () => {
    const big = new Response("x", {
      headers: { "content-length": String(10 * 1024 * 1024) },
    });
    await expect(readLimited(big, 1024)).rejects.toMatchObject({
      code: "too_large",
    });
    const stream = new Response("y".repeat(5000));
    await expect(readLimited(stream, 1000)).rejects.toMatchObject({
      code: "too_large",
    });
    const json = fakeFetch({
      [VIEW]: () =>
        new Response("{}", { headers: { "content-type": "application/json" } }),
    });
    await expect(
      fetchPublicPage({ kind: "published", publicId: PUBLIC_ID }, json.fetcher)
    ).rejects.toMatchObject({ code: "unreadable" });
    const down = (async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    await expect(
      fetchPublicPage({ kind: "published", publicId: PUBLIC_ID }, down)
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("uses the API for edit links when a Google account is connected", async () => {
    const api = `https://forms.googleapis.com/v1/forms/${EDIT_ID}`;
    const { fetcher, calls } = fakeFetch({
      [api]: () =>
        new Response(JSON.stringify(API_FORM), {
          headers: { "content-type": "application/json" },
        }),
    });
    const { source, method } = await loadFromLink(
      `https://docs.google.com/forms/d/${EDIT_ID}/edit`,
      "token-1",
      fetcher
    );
    expect(method).toBe("api");
    expect(source.kind).toBe("google_api");
    expect(
      (calls[0].init.headers as Record<string, string>).authorization
    ).toBe("Bearer token-1");
    for (const [status, code] of [
      [401, "google_reconnect"],
      [403, "google_forbidden"],
      [404, "not_found"],
      [429, "rate_limited"],
      [500, "unavailable"],
    ] as const) {
      const f = fakeFetch({ [api]: () => new Response("{}", { status }) });
      await expect(fetchApiForm(EDIT_ID, "t", f.fetcher)).rejects.toMatchObject(
        { code }
      );
    }
  });

  it("reads JSON exports and explains bad files", () => {
    expect(loadFromJson(JSON.stringify(API_FORM)).kind).toBe("json");
    expect(() => loadFromJson("{not json")).toThrow(ImportFailure);
    expect(() => loadFromJson(JSON.stringify({ hello: 1 }))).toThrowError(
      "not_a_form"
    );
    expect(() => loadFromJson(" ".repeat(1024 * 1024 + 1))).toThrowError(
      "too_large"
    );
  });
});

// ------------------------------------------------------------------ OAuth

describe("Google account connection", () => {
  const SECRET = "s".repeat(40);
  beforeEach(() => {
    vi.unstubAllEnvs();
    state.cookie.value = undefined;
  });

  it("is configured only with a client, a secret and a long cookie secret", () => {
    expect(googleConfig()).toBeNull();
    vi.stubEnv("GOOGLE_FORMS_CLIENT_ID", "123-abc.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_FORMS_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_FORMS_COOKIE_SECRET", "short");
    expect(googleConfig()).toBeNull();
    vi.stubEnv("GOOGLE_FORMS_COOKIE_SECRET", SECRET);
    expect(googleConfig()).toMatchObject({
      clientId: "123-abc.apps.googleusercontent.com",
    });
    vi.stubEnv("GOOGLE_FORMS_CLIENT_ID", "https://evil.test");
    expect(googleConfig()).toBeNull();
  });

  it("seals with authentication: changed, swapped or foreign values open to nothing", () => {
    const sealed = seal({ u: "a", t: "token" }, "token", SECRET);
    expect(sealed).not.toContain("token");
    expect(unseal(sealed, "token", SECRET)).toEqual({ u: "a", t: "token" });
    expect(unseal(sealed, "state", SECRET)).toBeNull();
    expect(unseal(sealed, "token", "t".repeat(40))).toBeNull();
    const flipped = Buffer.from(sealed, "base64url");
    flipped[flipped.length - 1] ^= 1;
    expect(unseal(flipped.toString("base64url"), "token", SECRET)).toBeNull();
    expect(unseal("", "token", SECRET)).toBeNull();
  });

  it("asks only for read-only access to forms, with PKCE and online access", () => {
    const url = new URL(
      authorizationUrl({
        clientId: "c.apps.googleusercontent.com",
        redirectUri: "https://admin.example.test/cb",
        state: "st",
        challenge: "ch",
      })
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_SCOPE);
    expect(GOOGLE_SCOPE).toBe(
      "https://www.googleapis.com/auth/forms.body.readonly"
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("online");
    expect(url.searchParams.get("include_granted_scopes")).toBe("false");
  });

  it("refuses a token without the forms scope", async () => {
    const config = {
      clientId: "c.apps.googleusercontent.com",
      clientSecret: "x",
      secret: SECRET,
    };
    const ok = fakeFetch({
      "https://oauth2.googleapis.com/token": () =>
        Response.json({
          access_token: "at",
          expires_in: 3599,
          scope: GOOGLE_SCOPE,
        }),
    });
    await expect(
      exchangeCode(
        { config, code: "c", verifier: "v", redirectUri: "r" },
        ok.fetcher
      )
    ).resolves.toEqual({ token: "at", expiresIn: 3599 });
    expect(String(ok.calls[0].init.body)).toContain("code_verifier=v");
    const narrow = fakeFetch({
      "https://oauth2.googleapis.com/token": () =>
        Response.json({
          access_token: "at",
          expires_in: 3599,
          scope: "openid",
        }),
    });
    await expect(
      exchangeCode(
        { config, code: "c", verifier: "v", redirectUri: "r" },
        narrow.fetcher
      )
    ).rejects.toMatchObject({ reason: "scope" });
    const refused = fakeFetch({
      "https://oauth2.googleapis.com/token": () =>
        new Response("{}", { status: 400 }),
    });
    await expect(
      exchangeCode(
        { config, code: "c", verifier: "v", redirectUri: "r" },
        refused.fetcher
      )
    ).rejects.toMatchObject({ reason: "exchange" });
  });

  it("gives the token only to the administrator it was issued for, while it lasts", async () => {
    vi.stubEnv("GOOGLE_FORMS_CLIENT_ID", "123-abc.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_FORMS_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_FORMS_COOKIE_SECRET", SECRET);
    const config = googleConfig()!;
    state.cookie.value = tokenCookie(config, "user-a", "at-1", 3600).value;
    expect(await googleToken("user-a")).toBe("at-1");
    expect(await googleToken("user-b")).toBeNull();
    expect(await googleConnection("user-a")).toMatchObject({
      configured: true,
      connected: true,
    });
    state.cookie.value = seal(
      { u: "user-a", t: "old", e: Math.floor(Date.now() / 1000) - 5 },
      "token",
      SECRET
    );
    expect(await googleToken("user-a")).toBeNull();
  });

  it("returns only to the import page and compares states in constant time", () => {
    expect(safeReturnPath("/admin/forms/import")).toBe("/admin/forms/import");
    expect(
      safeReturnPath(
        "/admin/forms/import?into=11111111-1111-4111-8111-111111111111"
      )
    ).toContain("into=");
    expect(safeReturnPath("https://evil.test")).toBe("/admin/forms/import");
    expect(safeReturnPath("//evil.test")).toBe("/admin/forms/import");
    expect(sameState("abc", "abc")).toBe(true);
    expect(sameState("abc", "abd")).toBe(false);
    expect(sameState("", "")).toBe(false);
  });
});

// ------------------------------------------------------------------ actions

const MANAGER = {
  kind: "manager" as const,
  userId: "11111111-1111-4111-8111-111111111111",
  accessLevel: "COMMITTEE_MANAGER" as const,
  committees: [{ id: "22222222-2222-4222-8222-222222222222", name: "Events" }],
};
const FORM = "33333333-3333-4333-8333-333333333333";

describe("import actions", () => {
  beforeEach(() => {
    state.manager.mockReset().mockResolvedValue(MANAGER);
    state.formImport
      .mockReset()
      .mockResolvedValue({ code: "SUCCESS", id: FORM });
    state.formImportContext.mockReset();
  });
  const imported = normalize(sourceOf(page(BRANCHING)), { language: "auto" });
  const included = imported.report
    .filter((e) => e.include)
    .flatMap((e) => e.itemIds);
  const items = imported.items.filter((i) => included.includes(i.id));
  const source = {
    kind: "google_public" as const,
    formId: null,
    title: "Robotics Day",
  };
  const summary = { leftOut: 2, partial: 4, unsupported: 2 };

  it("creates a new draft form with the composed questions", async () => {
    const { confirmImportAction } =
      await import("../app/admin/(protected)/forms/import/actions");
    const result = await confirmImportAction({
      target: {
        kind: "new",
        owner: MANAGER.committees[0].id,
        project: "",
        titleEn: "Robotics Day",
        titleAr: "",
        descriptionEn: "",
        descriptionAr: "",
      },
      items,
      source,
      summary,
    });
    expect(result).toMatchObject({ ok: true, formId: FORM });
    const [actor, form, revision, spec] = state.formImport.mock.calls[0];
    expect([actor, form, revision]).toEqual([MANAGER.userId, null, null]);
    expect(spec).toMatchObject({
      mode: "new",
      create: {
        committeeId: MANAGER.committees[0].id,
        titleEn: "Robotics Day",
      },
      source,
    });
    expect(structureValid(spec.draft)).toBe(true);
    expect(spec.summary.imported).toBe(questions(items).length);
  });

  it("composes from the form as the database has it, and refuses a stale revision", async () => {
    const { confirmImportAction } =
      await import("../app/admin/(protected)/forms/import/actions");
    const existing = { items: [items[0]] };
    state.formImportContext.mockResolvedValue({
      code: "SUCCESS",
      form: { revision: 4, draft: existing },
      answered: {},
    });
    const stale = await confirmImportAction({
      target: {
        kind: "existing",
        formId: FORM,
        revision: 3,
        mode: "append",
        removeAnswered: false,
        details: null,
      },
      items,
      source,
      summary,
    });
    expect(stale).toMatchObject({ ok: false, code: "STALE_REVISION" });
    expect(state.formImport).not.toHaveBeenCalled();
    await confirmImportAction({
      target: {
        kind: "existing",
        formId: FORM,
        revision: 4,
        mode: "append",
        removeAnswered: false,
        details: null,
      },
      items,
      source,
      summary,
    });
    const spec = state.formImport.mock.calls[0][3];
    expect(spec.draft.items[0]).toEqual(items[0]);
    expect(
      spec.draft.items.filter((i: Item) => i.id === items[0].id)
    ).toHaveLength(1);
    expect(spec.summary.duplicates).toBe(1);
  });

  it("explains answered questions the database refuses to remove", async () => {
    const { confirmImportAction } =
      await import("../app/admin/(protected)/forms/import/actions");
    state.formImportContext.mockResolvedValue({
      code: "SUCCESS",
      form: { revision: 1, draft: { items: [] } },
      answered: {},
    });
    state.formImport.mockResolvedValue({
      code: "ANSWERED_QUESTIONS",
      questions: ["q_abcdefgh"],
    });
    const result = await confirmImportAction({
      target: {
        kind: "existing",
        formId: FORM,
        revision: 1,
        mode: "replace",
        removeAnswered: false,
        details: null,
      },
      items,
      source,
      summary,
    });
    expect(result).toMatchObject({
      ok: false,
      code: "ANSWERED_QUESTIONS",
      questions: ["q_abcdefgh"],
    });
  });

  it("refuses invalid input before reaching the database", async () => {
    const { confirmImportAction } =
      await import("../app/admin/(protected)/forms/import/actions");
    const bad = await confirmImportAction({
      target: {
        kind: "new",
        owner: "",
        project: "",
        titleEn: "T",
        titleAr: "",
        descriptionEn: "",
        descriptionAr: "",
      },
      items: [{ id: "not-an-id", type: "short_text" } as Item],
      source,
      summary,
    });
    expect(bad).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    const untitled = await confirmImportAction({
      target: {
        kind: "new",
        owner: "",
        project: "",
        titleEn: " ",
        titleAr: "",
        descriptionEn: "",
        descriptionAr: "",
      },
      items,
      source,
      summary,
    });
    expect(untitled).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });
    state.manager.mockResolvedValue({ kind: "anonymous" });
    expect(
      await confirmImportAction({
        target: {
          kind: "new",
          owner: "",
          project: "",
          titleEn: "T",
          titleAr: "",
          descriptionEn: "",
          descriptionAr: "",
        },
        items,
        source,
        summary,
      })
    ).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(state.formImport).not.toHaveBeenCalled();
  });

  it("reads links only for people who create or edit forms, with Google's errors explained", async () => {
    const { loadLinkAction, loadJsonAction } =
      await import("../app/admin/(protected)/forms/import/actions");
    expect(await loadLinkAction("not a link")).toMatchObject({
      ok: false,
      code: "invalid_link",
    });
    expect(await loadJsonAction("{")).toMatchObject({
      ok: false,
      code: "invalid_json",
    });
    expect(await loadJsonAction(JSON.stringify(API_FORM))).toMatchObject({
      ok: true,
      method: "json",
    });
    state.manager.mockResolvedValue({ kind: "anonymous" });
    expect(await loadLinkAction("https://forms.gle/AbC123")).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
  });
});
