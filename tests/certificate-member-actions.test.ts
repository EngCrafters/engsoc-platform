import { beforeEach, describe, expect, it, vi } from "vitest";

// The certificate Members method (ADR 0034): the member list loads with no search text, filters
// work on their own, and "Add all" uses the same request. A refusal names the real reason; the
// event form's wording ("use a future date, a valid capacity") never appears on this page.

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  manager: vi.fn(),
  memberAudience: vi.fn(),
  memberFilterOptions: vi.fn(),
}));
vi.mock("../lib/auth/manager", () => ({
  getManagerContext: () => state.manager(),
}));
vi.mock("../lib/certificates/server", () => ({
  memberAudience: state.memberAudience,
  memberFilterOptions: state.memberFilterOptions,
}));
vi.mock("../lib/certificates/process", () => ({
  dispatchCertificateEmails: vi.fn(),
  processCertificates: vi.fn(),
  websiteOrigin: vi.fn(),
}));
vi.mock("../lib/certificates/render", () => ({
  renderCertificatePng: vi.fn(),
}));
vi.mock("../lib/certificates/storage", () => ({
  prepareBackground: vi.fn(),
  readBackground: vi.fn(),
  uploadBackground: vi.fn(),
}));
vi.mock("../lib/certificates/import", () => ({
  readRecipientFile: vi.fn(),
}));
vi.mock("../lib/api/log", () => ({
  isSchemaMismatch: () => false,
  logServerError: vi.fn(),
}));

import {
  memberAudienceAction,
  memberFilterOptionsAction,
} from "../app/admin/(protected)/certificates/actions";
import {
  certificateErrorMessage,
  memberListErrorMessage,
} from "../lib/certificates/labels";

const ACTOR = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  state.manager.mockResolvedValue({ kind: "manager", userId: ACTOR });
  state.memberAudience.mockResolvedValue({
    code: "SUCCESS",
    matching: 2,
    members: [],
  });
  state.memberFilterOptions.mockResolvedValue({ code: "SUCCESS" });
});

describe("memberAudienceAction", () => {
  it("lists members with no search text and no filters", async () => {
    const result = await memberAudienceAction({}, "", 0, false);
    expect(result.code).toBe("SUCCESS");
    expect(state.memberAudience).toHaveBeenCalledWith(ACTOR, {}, "", 0, false);
  });

  it("applies filters without a search term, dropping empty ones", async () => {
    const result = await memberAudienceAction(
      { disciplines: ["civil"], years: [2, 3], categories: [] },
      "   ",
      25,
      false
    );
    expect(result.code).toBe("SUCCESS");
    expect(state.memberAudience).toHaveBeenCalledWith(
      ACTOR,
      { disciplines: ["civil"], years: ["2", "3"] },
      "",
      25,
      false
    );
  });

  it("adds every match of the filters when no search is entered", async () => {
    await memberAudienceAction({ categories: ["graduate"] }, "", 0, true);
    expect(state.memberAudience).toHaveBeenCalledWith(
      ACTOR,
      { categories: ["graduate"] },
      "",
      0,
      true
    );
  });

  it("combines a search with the filters", async () => {
    await memberAudienceAction({ statuses: ["member"] }, " Sara ", 0, false);
    expect(state.memberAudience).toHaveBeenCalledWith(
      ACTOR,
      { statuses: ["member"] },
      "Sara",
      0,
      false
    );
  });

  it("refuses an unknown filter, an over-long search or a bad page", async () => {
    for (const args of [
      [{ unknown: ["x"] }, "", 0, false],
      [{}, "x".repeat(101), 0, false],
      [{}, "", -1, false],
      [{ disciplines: "civil" }, "", 0, false],
    ] as const)
      expect(
        (
          await memberAudienceAction(
            args[0] as never,
            args[1],
            args[2],
            args[3]
          )
        ).code
      ).toBe("VALIDATION_ERROR");
    expect(state.memberAudience).not.toHaveBeenCalled();
  });

  it("reports an expired session as such, not as invalid input", async () => {
    state.manager.mockResolvedValue({ kind: "anonymous" });
    expect((await memberAudienceAction({}, "", 0, false)).code).toBe(
      "AUTH_REQUIRED"
    );
    expect((await memberFilterOptionsAction()).code).toBe("AUTH_REQUIRED");
  });
});

describe("certificate wording", () => {
  const EVENT_WORDING = /future date|valid capacity/;

  it("never uses the event form's validation message", () => {
    for (const code of ["VALIDATION_ERROR", "FORBIDDEN", "AUTH_REQUIRED"]) {
      expect(certificateErrorMessage(code)).not.toMatch(EVENT_WORDING);
      expect(memberListErrorMessage(code)).not.toMatch(EVENT_WORDING);
    }
  });

  it("explains why the member list could not load", () => {
    expect(memberListErrorMessage("FORBIDDEN")).toMatch(
      /Issue certificates permission/
    );
    expect(memberListErrorMessage("VALIDATION_ERROR")).toMatch(
      /Clear the filters/
    );
    expect(memberListErrorMessage("SCHEMA_OUTDATED")).toMatch(
      /database update/
    );
    expect(memberListErrorMessage("SERVER_ERROR")).toMatch(/unexpected/);
  });
});
