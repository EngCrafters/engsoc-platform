import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  formRegister: vi.fn(),
  formPublic: vi.fn(),
  projectPublicForms: vi.fn(),
  formUploadBegin: vi.fn(),
  formUploadReady: vi.fn(),
  formMyRegistration: vi.fn(),
  formUpdateAnswers: vi.fn(),
  formWithdraw: vi.fn(),
  storeFormFile: vi.fn(),
  authenticate: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: state.getUser } }),
}));
vi.mock("@/lib/forms/server", () => ({
  formRegister: state.formRegister,
  formPublic: state.formPublic,
  projectPublicForms: state.projectPublicForms,
  formUploadBegin: state.formUploadBegin,
  formUploadReady: state.formUploadReady,
  formMyRegistration: state.formMyRegistration,
  formUpdateAnswers: state.formUpdateAnswers,
  formWithdraw: state.formWithdraw,
}));
vi.mock("@/lib/event-management/images", () => ({
  eventStorage: () => ({ bucket: "events-test" }),
}));
vi.mock("@/lib/email/dispatch", () => ({ scheduleEmailDispatch: vi.fn() }));
vi.mock("@/lib/client-ip/server", () => ({
  resolveClientIp: () => ({ ok: true, ip: "203.0.113.7" }),
}));
vi.mock("@/lib/api/auth", () => ({ authenticate: state.authenticate }));

vi.mock("@/lib/forms/uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/forms/uploads")>()),
  storeFormFile: state.storeFormFile,
  formFileBucket: () => "events-test",
}));
const uploads = await import("@/lib/forms/uploads");
const api = await import("@/lib/forms/api");
const {
  answerText,
  checkAnswers,
  newId,
  pages,
  repairConditions,
  structureProblems,
  structureValid,
  visibleItems,
} = await import("@/lib/forms/structure");
const { exportColumns, responseTable, responsesCsv, responsesXlsx } =
  await import("@/lib/forms/export");
type Structure = import("@/lib/forms/structure").Structure;

// ADR 0046: the registration form rules shared by the builder, the preview and Core, the
// responses export, file checks by content, and the public API's transport checks. The database
// side (and the parity of these rules with SQL) is tests/db/registration-forms.test.ts.

const FORM = "44444444-4444-4444-8444-444444444444";
const USER = "11111111-1111-4111-8111-111111111111";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl";
const opt = (id: string, en: string, ar = en) => ({ id, label: { en, ar } });

const S: Structure = {
  items: [
    {
      id: "q_role000001",
      type: "single_choice",
      required: true,
      label: { en: "Role", ar: "الدور" },
      options: [opt("o_stud", "Student", "طالب"), opt("o_staff", "Staff")],
    },
    {
      id: "q_major00001",
      type: "short_text",
      required: true,
      label: { en: "Major" },
      condition: { question: "q_role000001", op: "equals", value: "o_stud" },
    },
    { id: "q_page000001", type: "page_break" },
    {
      id: "q_team000001",
      type: "section",
      label: { en: "Team" },
      condition: { question: "$participation", op: "equals", value: "team" },
    },
    {
      id: "q_skill00001",
      type: "multiple_choice",
      label: { en: "Skills" },
      options: [opt("o_code", "Code"), opt("o_draw", "Draw")],
    },
  ],
};

describe("the form rules", () => {
  it("knows valid structures and what publishing still needs", () => {
    expect(structureValid(S)).toBe(true);
    expect(
      structureValid({ items: [{ id: "q_short", type: "short_text" }] })
    ).toBe(false);
    expect(
      structureProblems({
        items: [
          { id: "q_nolabel001", type: "short_text" },
          {
            id: "q_choice0001",
            type: "dropdown",
            label: { en: "Pick" },
            options: [],
          },
          { id: "q_text000001", type: "description" },
          {
            id: "q_optlab0001",
            type: "single_choice",
            label: { en: "X" },
            options: [{ id: "o_none" }],
          },
        ],
      })
    ).toEqual([
      "label:q_nolabel001",
      "options:q_choice0001",
      "text:q_text000001",
      "option_label:q_optlab0001",
    ]);
  });

  it("shows conditional questions and sections only when their answer holds", () => {
    expect([
      ...visibleItems(S, { q_role000001: "o_staff" }, "individual"),
    ]).toEqual(["q_role000001", "q_page000001"]);
    expect([...visibleItems(S, { q_role000001: "o_stud" }, "team")]).toEqual([
      "q_role000001",
      "q_major00001",
      "q_page000001",
      "q_team000001",
      "q_skill00001",
    ]);
    expect(
      checkAnswers(S, "individual", {
        q_role000001: "o_stud",
        q_skill00001: ["o_code"],
      })
    ).toEqual({
      problems: [{ question: "q_major00001", code: "required" }],
      answers: { q_role000001: "o_stud" },
    });
    expect(
      checkAnswers(S, "team", {
        q_role000001: "o_staff",
        q_skill00001: ["o_code", "o_nope"],
      }).problems
    ).toEqual([{ question: "q_skill00001", code: "unknown_option" }]);
  });

  it("splits pages, makes ids and reads answers as text in either language", () => {
    expect(pages(S).map((p) => p.map((i) => i.id))).toEqual([
      ["q_role000001", "q_major00001"],
      ["q_team000001", "q_skill00001"],
    ]);
    expect(
      pages({ items: [{ id: "q_pageonly01", type: "page_break" }] })
    ).toEqual([[]]);
    expect(newId("q")).toMatch(/^q_[a-z0-9]{12}$/);
    expect(newId("o")).toMatch(/^o_[a-z0-9]{12}$/);
    expect(answerText(S.items[0], "o_stud", "ar")).toBe("طالب");
    expect(answerText(S.items[0], "o_staff", "ar")).toBe("Staff");
    expect(answerText(S.items[4], ["o_code", "o_draw"])).toBe("Code, Draw");
    expect(
      answerText({ id: "q_yn00000001", type: "yes_no" }, false, "ar")
    ).toBe("لا");
    expect(
      answerText({ id: "q_file000001", type: "file" }, "abc", "en", {
        abc: "cv.pdf",
      })
    ).toBe("cv.pdf");
  });

  it("removes conditions an edit broke, and says which", () => {
    // The question a condition depends on moves after it…
    const moved = { items: [S.items[1], S.items[0]] };
    expect(repairConditions(moved)).toEqual({
      structure: {
        items: [{ ...S.items[1], condition: undefined }, S.items[0]].map((i) =>
          JSON.parse(JSON.stringify(i))
        ),
      },
      dropped: ["q_major00001"],
    });
    // …or loses the option it pointed at.
    const trimmed = {
      items: [
        { ...S.items[0], options: [opt("o_staff", "Staff")] },
        S.items[1],
      ],
    };
    expect(repairConditions(trimmed).dropped).toEqual(["q_major00001"]);
    // The built-in participation condition always stays.
    expect(repairConditions({ items: [S.items[3]] }).dropped).toEqual([]);
    expect(structureValid(repairConditions(moved).structure)).toBe(true);
  });
});

describe("the responses export", () => {
  const v1: Structure = {
    items: [
      { id: "q_old0000001", type: "short_text", label: { en: "Old" } },
      { id: "q_both000001", type: "yes_no", label: { en: "Old label" } },
    ],
  };
  const v2: Structure = {
    items: [
      { id: "q_both000001", type: "yes_no", label: { en: "New label" } },
      { id: "q_new0000001", type: "long_text", label: { en: "New" } },
    ],
  };
  const row = (over: Record<string, unknown>) =>
    ({
      id: "r",
      status: "confirmed",
      name: "A",
      email: "a@example.test",
      phone: null,
      member: false,
      registeredAt: "2026-12-01T08:00:00Z",
      reviewedAt: null,
      formVersion: 1,
      walkIn: false,
      attended: false,
      checkedInAt: null,
      answers: {},
      team: null,
      uploads: [],
      ...over,
    }) as never;

  it("keeps one column per question across versions, under its latest label", () => {
    expect(exportColumns({ "1": v1, "2": v2 }).map((c) => c.id)).toEqual([
      "q_both000001",
      "q_new0000001",
      "q_old0000001",
    ]);
    const table = responseTable(
      [
        row({
          attended: true,
          checkedInAt: "2026-12-02T08:00:00Z",
          completedAt: "2026-12-03T08:00:00Z",
          answers: { q_old0000001: "x", q_both000001: true },
        }),
        row({
          name: "=HYPERLINK(1)",
          formVersion: 2,
          answers: { q_both000001: false, q_new0000001: "y" },
          team: {
            name: "T",
            members: [{ name: "B", email: "b@example.test", member: true }],
          },
        }),
      ],
      { "1": v1, "2": v2 },
      { team: true }
    );
    expect(table[0]).toEqual([
      "Name",
      "Email",
      "Phone",
      "Member",
      "Status",
      "Submitted (Oman time)",
      "Reviewed (Oman time)",
      "Checked in (Oman time)",
      "Completed (Oman time)",
      "Form version",
      "Participation",
      "Team name",
      "Team member 2",
      "Team member 2 email",
      "New label",
      "New",
      "Old",
    ]);
    expect(table[1].slice(-3)).toEqual(["Yes", "", "x"]);
    expect(table[2].slice(10, 14)).toEqual([
      "Team",
      "T",
      "B",
      "b@example.test",
    ]);
    expect(table[1][5]).toBe("2026-12-01 12:00");
    expect(table[1].slice(7, 9)).toEqual([
      "2026-12-02 12:00",
      "2026-12-03 12:00",
    ]);
    expect(table[2].slice(7, 9)).toEqual(["", ""]);
    // Formulas never run: CSV cells are quoted and prefixed, Excel cells are text.
    expect(responsesCsv(table)).toContain(`"'=HYPERLINK(1)"`);
    expect(responsesCsv(table).charCodeAt(0)).toBe(0xfeff);
    expect(responsesXlsx(table).subarray(0, 2).toString()).toBe("PK");
  });
});

describe("file answers", () => {
  it("are recognised by their content, never their name", () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2,
    ]);
    expect(uploads.checkFormFile(png)).toMatchObject({
      ok: true,
      mediaType: "image/png",
    });
    expect(
      uploads.checkFormFile(
        new TextEncoder().encode("%PDF-1.7 /JavaScript (x)")
      )
    ).toEqual({ ok: false, code: "unsupported_type" });
    expect(uploads.checkFormFile(new TextEncoder().encode("GIF89a"))).toEqual({
      ok: false,
      code: "unsupported_type",
    });
    expect(uploads.checkFormFile(new Uint8Array(4 * 1024 * 1024 + 1))).toEqual({
      ok: false,
      code: "too_large",
    });
    expect(uploads.checkFormFile(new Uint8Array())).toEqual({
      ok: false,
      code: "required",
    });
    expect(uploads.cleanFileName("C:\\fakepath\\my\u0007 cv.pdf")).toBe(
      "my cv.pdf"
    );
  });
});

describe("the public form API", () => {
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {}
  ) =>
    new Request(`https://api.essqu.com/v1${path}`, {
      method: "POST",
      headers: {
        origin: "https://essqu.com",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic");
    state.getUser.mockResolvedValue({
      data: { user: { id: USER } },
      error: null,
    });
  });

  it("reads published forms and a project's forms with the website's key only", async () => {
    const get = (path: string) =>
      new Request(`https://api.essqu.com/v1${path}`, {
        headers: { authorization: "Bearer synthetic-key" },
      });
    state.authenticate.mockResolvedValue({ ok: true, client: { id: "c1" } });
    const asked = {
      id: "q_phone00002",
      type: "phone",
      label: { en: "2nd member's phone" },
    };
    const own = {
      id: "q_shirt00001",
      type: "short_text",
      label: { en: "T-shirt size" },
      teammate: true,
    };
    const leader = {
      id: "q_phone00001",
      type: "phone",
      label: { en: "Your phone" },
    };
    state.formPublic.mockResolvedValue({
      code: "SUCCESS",
      form: {
        id: FORM,
        participation: "team",
        structure: { items: [leader, asked, own] },
      },
    });
    const read = await api.getForm(get(`/forms/${FORM}`), FORM);
    expect(read.status).toBe(200);
    // ADR 0053: which questions are collected from teammates is a list of its own; the dashboard's
    // own setting stays in the dashboard, so every website version reads the questions as before.
    expect(await read.json()).toEqual({
      data: {
        id: FORM,
        participation: "team",
        structure: {
          items: [leader, asked, { ...own, teammate: undefined }].map((i) =>
            JSON.parse(JSON.stringify(i))
          ),
        },
        teammateQuestions: ["q_phone00002", "q_shirt00001"],
      },
    });
    state.formPublic.mockResolvedValue({ code: "NOT_FOUND" });
    expect((await api.getForm(get(`/forms/${FORM}`), FORM)).status).toBe(404);

    const PROJECT = "cccccccc-dddd-4eee-8fff-000000000000";
    state.projectPublicForms.mockResolvedValue({
      code: "SUCCESS",
      forms: [{ id: FORM, status: "published", open: true }],
    });
    const listed = await api.getProjectForms(
      get(`/projects/${PROJECT}/forms`),
      PROJECT
    );
    expect(listed.status).toBe(200);
    expect((await listed.json()).data).toEqual([
      { id: FORM, status: "published", open: true },
    ]);
    expect(state.projectPublicForms).toHaveBeenCalledWith(PROJECT);
    state.projectPublicForms.mockResolvedValue({ code: "NOT_FOUND" });
    expect(
      (await api.getProjectForms(get(`/projects/${PROJECT}/forms`), PROJECT))
        .status
    ).toBe(404);
    expect(
      (await api.getProjectForms(get("/projects/x/forms"), "x")).status
    ).toBe(404);
    state.authenticate.mockResolvedValue({ ok: false, reason: "unauthorized" });
    expect(
      (await api.getProjectForms(get(`/projects/${PROJECT}/forms`), PROJECT))
        .status
    ).toBe(401);
  });

  it("passes a guest's submission to the database and reports its status", async () => {
    state.formRegister.mockResolvedValue({
      code: "PENDING",
      status: "pending",
      registrationId: "r1",
    });
    const response = await api.registerGuest(
      post(`/forms/${FORM}/registrations`, {
        name: "A",
        email: "a@example.test",
        answers: { q_x: "1" },
      }),
      FORM
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      data: { status: "pending", registrationId: "r1" },
    });
    expect(state.formRegister).toHaveBeenCalledWith(FORM, null, "203.0.113.7", {
      name: "A",
      email: "a@example.test",
      answers: { q_x: "1" },
    });
  });

  it("refuses unexpected fields, foreign origins and malformed ids before the database", async () => {
    expect(
      (
        await api.registerGuest(
          post(`/forms/${FORM}/registrations`, {
            name: "A",
            email: "a@x.y",
            ipAddress: "1.2.3.4",
          }),
          FORM
        )
      ).status
    ).toBe(422);
    expect(
      (
        await api.registerGuest(
          post(
            `/forms/${FORM}/registrations`,
            { name: "A", email: "a@x.y" },
            { origin: "https://evil.example" }
          ),
          FORM
        )
      ).status
    ).toBe(403);
    expect(
      (await api.registerGuest(post(`/forms/nope/registrations`, {}), "nope"))
        .status
    ).toBe(404);
    expect(
      (
        await api.registerGuest(
          post(`/forms/${FORM}/registrations`, { email: "a@x.y" }),
          FORM
        )
      ).status
    ).toBe(422);
    expect(state.formRegister).not.toHaveBeenCalled();
  });

  it("maps the database's answers to problems the website understands", async () => {
    const cases: [Record<string, unknown>, number, string | undefined][] = [
      [{ code: "FULL", waitlist: true }, 409, "event-full"],
      [{ code: "FULL", waitlist: false }, 409, "waitlist-unavailable"],
      [{ code: "ALREADY_PENDING" }, 409, "already-pending"],
      [{ code: "ALREADY_IN_TEAM" }, 409, "already-in-team"],
      [{ code: "NOT_OPEN" }, 409, "not-open"],
      [{ code: "MEMBERS_ONLY" }, 409, "members-only"],
      [{ code: "FORM_NOT_FOUND" }, 404, undefined],
      [{ code: "RATE_LIMITED" }, 429, undefined],
      [{ code: "SOMETHING_ELSE" }, 503, undefined],
    ];
    for (const [result, status, reason] of cases) {
      state.formRegister.mockResolvedValueOnce(result);
      const response = await api.registerGuest(
        post(`/forms/${FORM}/registrations`, { name: "A", email: "a@x.y" }),
        FORM
      );
      expect(response.status, JSON.stringify(result)).toBe(status);
      expect((await response.json()).reason).toBe(reason);
    }
    state.formRegister.mockResolvedValueOnce({
      code: "VALIDATION_ERROR",
      problems: [{ question: "q_x", code: "required" }],
    });
    const invalid = await api.registerGuest(
      post(`/forms/${FORM}/registrations`, { name: "A", email: "a@x.y" }),
      FORM
    );
    expect((await invalid.json()).errors).toEqual([
      { field: "q_x", code: "required" },
    ]);
  });

  it("registers a signed-in member with the profile's identity only", async () => {
    const auth = { authorization: `Bearer ${JWT}` };
    expect(
      (
        await api.registerMember(
          post(`/me/forms/${FORM}/registrations`, { email: "other@x.y" }, auth),
          FORM
        )
      ).status
    ).toBe(422);
    state.formRegister.mockResolvedValue({
      code: "SUCCESS",
      status: "confirmed",
      registrationId: "r2",
    });
    const response = await api.registerMember(
      post(
        `/me/forms/${FORM}/registrations`,
        { participation: "individual" },
        auth
      ),
      FORM
    );
    expect(response.status).toBe(201);
    expect(state.formRegister).toHaveBeenCalledWith(FORM, USER, null, {
      participation: "individual",
    });
    expect(
      (
        await api.registerMember(
          post(`/me/forms/${FORM}/registrations`, {}),
          FORM
        )
      ).status
    ).toBe(401);
  });

  it("stores a file only after the database reserved it, and checks it by content", async () => {
    const form = (bytes: Uint8Array, name = "cv.pdf") => {
      const body = new FormData();
      body.set("questionId", "q_cv00000001");
      body.set(
        "file",
        new File([new Uint8Array(bytes)], name, { type: "application/pdf" })
      );
      return new Request(`https://api.essqu.com/v1/forms/${FORM}/uploads`, {
        method: "POST",
        headers: { origin: "https://essqu.com" },
        body,
      });
    };
    const fake = await api.uploadFile(
      form(new TextEncoder().encode("not a pdf")),
      FORM
    );
    expect(fake.status).toBe(422);
    expect(state.formUploadBegin).not.toHaveBeenCalled();
    state.formUploadBegin.mockResolvedValue({
      code: "SUCCESS",
      id: "u1",
      key: `form-uploads/${FORM}.pdf`,
    });
    state.formUploadReady.mockResolvedValue({ code: "SUCCESS" });
    state.storeFormFile.mockResolvedValue(undefined);
    const ok = await api.uploadFile(
      form(new TextEncoder().encode("%PDF-1.4 plain")),
      FORM
    );
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({
      data: {
        uploadId: "u1",
        mediaType: "application/pdf",
        fileName: "cv.pdf",
      },
    });
    expect(state.formUploadBegin).toHaveBeenCalledWith(
      FORM,
      null,
      "203.0.113.7",
      expect.objectContaining({
        questionId: "q_cv00000001",
        bucket: "events-test",
        byteSize: 14,
      })
    );
    expect(state.storeFormFile).toHaveBeenCalledOnce();
  });
});
