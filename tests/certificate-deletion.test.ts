import { beforeEach, describe, expect, it, vi } from "vitest";

// Permanent certificate deletion (ADR 0048) in the dashboard: the action refuses anyone without
// certificates.delete before reaching the database, sends exactly the chosen certificates or the
// list's filters, and the outcome names what was kept and why; an event's deletion blocker says
// how many certificates remain and links to them.

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  manager: vi.fn(),
  remove: vi.fn(),
  previewEvent: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("../lib/auth/manager", () => ({
  getManagerContext: () => state.manager(),
}));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("../lib/certificates/server", () => ({ remove: state.remove }));
vi.mock("../lib/certificates/process", () => ({
  dispatchCertificateEmails: vi.fn(),
  processCertificates: vi.fn(),
  websiteOrigin: vi.fn(),
}));
vi.mock("../lib/certificates/render", () => ({
  renderCertificatePng: vi.fn(),
}));
vi.mock("../lib/certificates/storage", () => ({ readBackground: vi.fn() }));
vi.mock("../lib/certificates/import", () => ({ readRecipientFile: vi.fn() }));
vi.mock("../lib/api/log", () => ({
  isSchemaMismatch: () => false,
  logServerError: vi.fn(),
}));
vi.mock("../lib/administration/server", () => ({
  previewEventDeletion: state.previewEvent,
}));
vi.mock("../lib/auth/admin", () => ({
  confirmOwnPassword: vi.fn(),
  deleteAuthUser: vi.fn(),
}));
vi.mock("../lib/membership/server", () => ({
  processMembershipStorageDeletions: vi.fn(),
}));

import { deleteCertificatesAction } from "../app/admin/(protected)/certificates/actions";
import { outcomeText } from "../app/admin/(protected)/certificates/issued/delete-dialog";
import { previewDeletionAction } from "../app/admin/(protected)/administration/deletion-actions";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const holder = (permissions: Record<string, unknown>) => ({
  kind: "manager",
  userId: ACTOR,
  access: { level: null, permissions, appointments: [] },
});

beforeEach(() => {
  vi.clearAllMocks();
  state.manager.mockResolvedValue(
    holder({ "certificates.delete": "all", "events.delete": "all" })
  );
  state.remove.mockResolvedValue({
    code: "SUCCESS",
    deleted: 1,
    numbers: ["ES-26-0001-ABCDE"],
    skipped: [],
  });
});

describe("deleteCertificatesAction", () => {
  it("refuses anyone without certificates.delete before reaching the database", async () => {
    state.manager.mockResolvedValue(holder({ "certificates.revoke": "all" }));
    expect((await deleteCertificatesAction({ ids: [ID] })).code).toBe(
      "FORBIDDEN"
    );
    state.manager.mockResolvedValue({ kind: "member" });
    expect((await deleteCertificatesAction({ ids: [ID] })).code).toBe(
      "FORBIDDEN"
    );
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("refuses malformed selections and filters", async () => {
    const filter = {
      status: "all",
      kind: "all",
      search: "",
      batch: null,
      event: null,
    };
    for (const bad of [
      { ids: [] },
      { ids: ["not-a-uuid"] },
      { ids: Array.from({ length: 1001 }, () => ID) },
      { filter, expected: 0 },
      { filter, expected: 1001 },
      { filter: { ...filter, kind: "everything" }, expected: 2 },
      { filter: { ...filter, event: "x" }, expected: 2 },
      { filter: { ...filter, search: "s".repeat(121) }, expected: 2 },
    ])
      expect(
        (await deleteCertificatesAction(bad as never)).code,
        JSON.stringify(bad).slice(0, 60)
      ).toBe("VALIDATION_ERROR");
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("sends exactly the chosen certificates, or the filters and the confirmed number", async () => {
    expect((await deleteCertificatesAction({ ids: [ID] })).code).toBe(
      "SUCCESS"
    );
    expect(state.remove).toHaveBeenLastCalledWith(ACTOR, { ids: [ID] });
    expect(state.revalidate).toHaveBeenCalledWith("/admin/certificates/issued");
    const filter = {
      status: "issued",
      kind: "form",
      search: "Hackathon",
      batch: null,
      event: EVENT,
      extra: "dropped",
    };
    await deleteCertificatesAction({ filter, expected: 12 } as never);
    expect(state.remove).toHaveBeenLastCalledWith(ACTOR, {
      filter: {
        status: "issued",
        kind: "form",
        search: "Hackathon",
        batch: null,
        event: EVENT,
      },
      expected: 12,
    });
  });

  it("passes the database's refusals through and revalidates nothing then", async () => {
    state.remove.mockResolvedValue({ code: "COUNT_CHANGED", count: 4 });
    expect(
      await deleteCertificatesAction({
        filter: {
          status: "all",
          kind: "all",
          search: "",
          batch: null,
          event: null,
        },
        expected: 3,
      })
    ).toEqual({ code: "COUNT_CHANGED", count: 4 });
    expect(state.revalidate).not.toHaveBeenCalled();
  });
});

describe("the outcome", () => {
  it("names what was deleted, kept and not found", () => {
    expect(
      outcomeText({
        deleted: 3,
        numbers: [],
        skipped: [
          { id: "a", reason: "FORBIDDEN" },
          { id: "b", reason: "NOT_FOUND" },
          { id: "c", reason: "NOT_FOUND" },
        ],
      })
    ).toBe(
      "3 certificates deleted permanently. 1 kept: you may not delete certificates of their committee or the Society. 2 not found: already deleted, or outside your access."
    );
    expect(outcomeText({ deleted: 1, numbers: [], skipped: [] })).toBe(
      "1 certificate deleted permanently."
    );
  });
});

describe("deleting an event with certificates", () => {
  const preview = {
    id: EVENT,
    title: "Synthetic workshop",
    confirmation: "Synthetic workshop",
    committee: "Media",
    status: "published",
    archived: true,
    eventDate: "2026-12-01T10:00:00Z",
    registrations: 4,
    confirmed: 4,
    waitlisted: 0,
    attended: 3,
    memberRegistrations: 4,
    checkinSessions: 1,
    coverImage: false,
    auditEntries: 9,
  };

  it("says how many certificates block it and links to them", async () => {
    state.previewEvent.mockResolvedValue({
      code: "SUCCESS",
      preview: {
        ...preview,
        certificates: 3,
        certificateBatches: 1,
        blockers: ["CERTIFICATES_EXIST"],
      },
    });
    const result = await previewDeletionAction("event", EVENT);
    expect(result.ok && result.preview.blockers).toEqual([
      {
        code: "CERTIFICATES_EXIST",
        message:
          "3 certificates were issued for this event. Delete them permanently first, then delete the event.",
        href: `/admin/certificates/issued?event=${EVENT}`,
        linkLabel: "Open the event's 3 certificates",
      },
    ]);
  });

  it("lists the empty certificate batches with what is deleted once the certificates are gone", async () => {
    state.previewEvent.mockResolvedValue({
      code: "SUCCESS",
      preview: {
        ...preview,
        certificates: 0,
        certificateBatches: 2,
        blockers: [],
      },
    });
    const result = await previewDeletionAction("event", EVENT);
    expect(result.ok && result.preview.blockers).toEqual([]);
    expect(result.ok && result.preview.removes).toContainEqual({
      label: "Certificate batches",
      detail: "2 issuing records whose certificates were already deleted",
    });
  });
});
