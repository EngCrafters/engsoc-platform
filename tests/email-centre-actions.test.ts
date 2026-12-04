import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardAccess } from "../lib/auth/permissions";

// The Email Centre's actions (ADR 0035): each asks for its own permission before any routine runs,
// and a test message is sent only after the database confirms the person composes for the draft's
// scope. The routines enforce the same rules again (tests/db/reschedule-and-email-permissions).

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  manager: vi.fn(),
  saveCampaign: vi.fn(),
  queueCampaign: vi.fn(),
  cancelCampaign: vi.fn(),
  getCampaign: vi.fn(),
  saveTemplate: vi.fn(),
  archiveTemplate: vi.fn(),
  audiencePreview: vi.fn(),
  searchMembers: vi.fn(),
  recordTest: vi.fn(),
  send: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("../lib/auth/manager", () => ({
  getManagerContext: () => state.manager(),
}));
vi.mock("../lib/email/server", () => ({
  EMAIL_MESSAGES: { FORBIDDEN: "forbidden", SERVER_ERROR: "error" },
  EMAIL_PERMISSIONS: [
    "email.view",
    "email.compose",
    "email.send",
    "email.manage",
  ],
  saveCampaign: state.saveCampaign,
  queueCampaign: state.queueCampaign,
  cancelCampaign: state.cancelCampaign,
  getCampaign: state.getCampaign,
  saveTemplate: state.saveTemplate,
  archiveTemplate: state.archiveTemplate,
  audiencePreview: state.audiencePreview,
  searchMembers: state.searchMembers,
  recordTest: state.recordTest,
  memberNames: vi.fn(),
}));
vi.mock("../lib/email/transport", () => ({
  recipientAllowed: () => true,
  emailConfiguration: () => ({
    sending: true,
    transport: { name: "test", send: state.send },
    from: "office@example.org",
    unsubscribeSecret: "s".repeat(40),
  }),
}));
vi.mock("../lib/email/dispatch", () => ({ dispatchEmailBatch: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: state.redirect }));

import {
  archiveTemplateAction,
  cancelCampaignAction,
  createDraftAction,
  previewAudienceAction,
  queueCampaignAction,
  saveDraftAction,
  saveTemplateAction,
  searchMembersAction,
  sendTestAction,
} from "../app/admin/(protected)/communications/email/actions";

const ID = "44444444-4444-4444-8444-444444444444";
const COMMITTEE = "55555555-5555-4555-8555-555555555555";
const who = (permissions: DashboardAccess["permissions"]) => ({
  kind: "manager" as const,
  userId: "11111111-1111-4111-8111-111111111111",
  email: "me@example.org",
  accessLevel: null,
  committees: [],
  allCommittees: [{ id: COMMITTEE, name: "Media" }],
  access: {
    level: null,
    levelCommitteeId: null,
    permissions,
    appointments: [],
  },
});
const content = {
  language: "en",
  subjectEn: "News",
  subjectAr: null,
  bodyEn: "Hello",
  bodyAr: null,
  audience: {},
};

describe("Email Centre actions", () => {
  beforeEach(() => {
    for (const fn of Object.values(state)) fn.mockReset();
    state.redirect.mockImplementation((to: string) => {
      throw new Error(`redirect ${to}`);
    });
    state.saveCampaign.mockResolvedValue({
      code: "SUCCESS",
      id: ID,
      revision: 2,
    });
    state.queueCampaign.mockResolvedValue({ code: "SUCCESS", recipients: 3 });
    state.saveTemplate.mockResolvedValue({ code: "SUCCESS" });
    state.audiencePreview.mockResolvedValue({ code: "SUCCESS", count: 0 });
    state.send.mockResolvedValue({ kind: "accepted", providerMessageId: "p" });
    state.recordTest.mockResolvedValue({ code: "SUCCESS" });
  });

  it("lets a viewer preview but not write, queue or keep templates", async () => {
    state.manager.mockResolvedValue(who({ "email.view": "all" }));
    expect((await previewAudienceAction({}, "", 0, null)).code).toBe("SUCCESS");
    expect((await saveDraftAction(ID, 1, content)).code).toBe("FORBIDDEN");
    expect((await queueCampaignAction(ID, 1, 3)).code).toBe("FORBIDDEN");
    expect((await cancelCampaignAction(ID)).code).toBe("FORBIDDEN");
    expect((await saveTemplateAction({ ...content, name: "T" })).code).toBe(
      "FORBIDDEN"
    );
    expect((await archiveTemplateAction(ID)).code).toBe("FORBIDDEN");
    expect(await searchMembersAction("Sara")).toEqual([]);
    expect(state.saveCampaign).not.toHaveBeenCalled();
    expect(state.queueCampaign).not.toHaveBeenCalled();
    expect(state.searchMembers).not.toHaveBeenCalled();
  });

  it("lets a composer save drafts, but sending needs email.send and templates email.manage", async () => {
    state.manager.mockResolvedValue(who({ "email.compose": "all" }));
    expect((await saveDraftAction(ID, 1, content)).code).toBe("SUCCESS");
    expect((await queueCampaignAction(ID, 1, 3)).code).toBe("FORBIDDEN");
    expect((await saveTemplateAction({ ...content, name: "T" })).code).toBe(
      "FORBIDDEN"
    );
    state.manager.mockResolvedValue(who({ "email.send": "all" }));
    expect((await queueCampaignAction(ID, 1, 3)).code).toBe("SUCCESS");
    expect((await saveDraftAction(ID, 1, content)).code).toBe("FORBIDDEN");
    // Templates need email.manage society-wide.
    state.manager.mockResolvedValue(who({ "email.manage": "all" }));
    expect((await saveTemplateAction({ ...content, name: "T" })).code).toBe(
      "SUCCESS"
    );
  });

  it("starts a committee composer's draft in their committee, and a society composer's in the Society", async () => {
    state.manager.mockResolvedValue(who({ "email.compose": [COMMITTEE] }));
    await expect(createDraftAction()).rejects.toThrow(
      `redirect /admin/communications/email/${ID}`
    );
    expect(state.saveCampaign.mock.calls[0][3]).toMatchObject({
      committeeId: COMMITTEE,
    });
    // ADR 0041: a Society draft also needs Society-wide recipients.
    state.manager.mockResolvedValue(
      who({ "email.compose": "all", "email.audience_society": "all" })
    );
    await expect(createDraftAction()).rejects.toThrow("redirect");
    expect(state.saveCampaign.mock.calls[1][3]).toMatchObject({
      committeeId: null,
    });
    state.manager.mockResolvedValue(who({ "email.compose": "all" }));
    await expect(createDraftAction()).rejects.toThrow("redirect");
    expect(state.saveCampaign.mock.calls[2][3]).toMatchObject({
      committeeId: COMMITTEE,
    });
  });

  it("refuses a malformed scope, and passes a chosen one to the routines", async () => {
    state.manager.mockResolvedValue(who({ "email.compose": "all" }));
    expect(
      (await saveDraftAction(ID, 1, { ...content, committeeId: "not-a-uuid" }))
        .code
    ).toBe("VALIDATION_ERROR");
    expect(
      (await previewAudienceAction({}, "", 0, "x" as unknown as null)).code
    ).toBe("VALIDATION_ERROR");
    await saveDraftAction(ID, 1, { ...content, committeeId: COMMITTEE });
    expect(state.saveCampaign.mock.calls[0][3]).toMatchObject({
      committeeId: COMMITTEE,
    });
    // Without a scope in the payload the draft keeps its own (the key is not sent).
    await saveDraftAction(ID, 2, content);
    expect("committeeId" in state.saveCampaign.mock.calls[1][3]).toBe(false);
    await previewAudienceAction({}, "", 0, COMMITTEE);
    expect(state.audiencePreview.mock.calls[0][4]).toBe(COMMITTEE);
  });

  it("sends a test only after the database confirms the person composes for the draft's scope", async () => {
    state.manager.mockResolvedValue(who({ "email.compose": [COMMITTEE] }));
    state.getCampaign.mockResolvedValue({
      code: "SUCCESS",
      abilities: { edit: false, send: false, cancel: false, templates: false },
    });
    expect((await sendTestAction(ID, content)).code).toBe("FORBIDDEN");
    expect(state.send).not.toHaveBeenCalled();
    state.getCampaign.mockResolvedValue({ code: "NOT_FOUND" });
    expect((await sendTestAction(ID, content)).code).toBe("NOT_FOUND");
    expect(state.send).not.toHaveBeenCalled();
    state.getCampaign.mockResolvedValue({
      code: "SUCCESS",
      abilities: { edit: true, send: false, cancel: false, templates: false },
    });
    expect((await sendTestAction(ID, content)).code).toBe("SUCCESS");
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0][0].to).toBe("me@example.org");
  });
});
