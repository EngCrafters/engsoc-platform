import { beforeEach, describe, expect, it, vi } from "vitest";

// ADR 0049: organizers add the people who took part in an event that has already started. The
// action checks what was typed and explains each refusal; the routine checks permissions and state.
const state = vi.hoisted(() => ({
  manager: vi.fn(),
  addParticipant: vi.fn(),
  revalidatePath: vi.fn(),
  certificates: vi.fn(),
}));

vi.mock("../lib/auth/manager", async () => {
  const { withAccess } = await import("./support/manager-fixture");
  return {
    getManagerContext: async (...args: unknown[]) =>
      withAccess(
        await (state.manager as (...a: unknown[]) => unknown)(...args)
      ),
  };
});
vi.mock("../lib/admin-registrations/server", () => ({
  addParticipant: state.addParticipant,
  promoteWaitlist: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidatePath }));
vi.mock("@/lib/certificates/schedule", () => ({
  scheduleAutomaticCertificates: state.certificates,
}));
vi.mock("@/lib/email/dispatch", () => ({ scheduleEmailDispatch: vi.fn() }));

import { addParticipantAction } from "../app/admin/(protected)/events/[id]/registrations/actions";

const EVENT = "33333333-3333-4333-8333-333333333333";
const manager = {
  kind: "manager" as const,
  userId: "11111111-1111-4111-8111-111111111111",
  accessLevel: "COMMITTEE_MANAGER" as const,
  committees: [{ id: "22222222-2222-4222-8222-222222222222", name: "Events" }],
};

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("eventId", EVENT);
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("add participant action", () => {
  beforeEach(() => {
    state.manager.mockReset().mockResolvedValue(manager);
    state.addParticipant.mockReset().mockResolvedValue({
      code: "SUCCESS",
      registrationId: "44444444-4444-4444-8444-444444444444",
      memberLinked: true,
    });
    state.revalidatePath.mockReset();
    state.certificates.mockReset();
  });

  it("adds an attended participant and lets automatic certificates run", async () => {
    const result = await addParticipantAction(
      null,
      form({
        name: "  Salim Al Harthy ",
        email: " Salim@Example.com ",
        attended: "yes",
      })
    );
    expect(result).toEqual({ code: "SUCCESS", memberLinked: true });
    expect(state.addParticipant).toHaveBeenCalledWith(manager.userId, EVENT, {
      name: "Salim Al Harthy",
      email: "Salim@Example.com",
      attended: true,
    });
    expect(state.certificates).toHaveBeenCalledOnce();
  });

  it("names the field to correct before calling the routine", async () => {
    const result = await addParticipantAction(
      null,
      form({ name: "", email: "not-an-email" })
    );
    expect(result.code).toBe("VALIDATION_ERROR");
    expect(result.fields?.name).toMatch(/Enter the participant's name/);
    expect(result.fields?.email).toMatch(/valid email address/);
    expect(state.addParticipant).not.toHaveBeenCalled();
  });

  it("explains a duplicate, a full event and an event that has not started", async () => {
    state.addParticipant.mockResolvedValueOnce({
      code: "ALREADY_REGISTERED",
      field: "email",
    });
    expect(
      (await addParticipantAction(null, form({ name: "A", email: "a@b.co" })))
        .fields?.email
    ).toMatch(/already has a registration/);
    state.addParticipant.mockResolvedValueOnce({
      code: "EVENT_FULL",
      capacity: 30,
    });
    expect(
      (await addParticipantAction(null, form({ name: "A", email: "a@b.co" })))
        .message
    ).toMatch(/capacity of 30/);
    state.addParticipant.mockResolvedValueOnce({
      code: "INVALID_TRANSITION",
      reason: "not_started",
    });
    expect(
      (await addParticipantAction(null, form({ name: "A", email: "a@b.co" })))
        .message
    ).toMatch(/has not started yet/);
  });

  it("refuses a signed-out caller and a forged event id", async () => {
    state.manager.mockResolvedValueOnce({ kind: "unauthenticated" });
    expect(
      (await addParticipantAction(null, form({ name: "A", email: "a@b.co" })))
        .code
    ).toBe("AUTH_REQUIRED");
    const forged = form({ name: "A", email: "a@b.co" });
    forged.set("eventId", "not-a-uuid");
    expect((await addParticipantAction(null, forged)).code).toBe(
      "VALIDATION_ERROR"
    );
    expect(state.addParticipant).not.toHaveBeenCalled();
  });
});
