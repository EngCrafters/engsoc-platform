import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  manager: vi.fn(),
  writeAdminEvent: vi.fn(),
  writeLifecycleEvent: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
  getAdminEvent: vi.fn(),
  sendCommAction: vi.fn(),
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
vi.mock("../lib/admin-events/server", () => ({
  writeAdminEvent: state.writeAdminEvent,
  writeLifecycleEvent: state.writeLifecycleEvent,
  getAdminEvent: state.getAdminEvent,
}));
vi.mock("next/navigation", () => ({ redirect: state.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidatePath }));
vi.mock("../app/admin/(protected)/events/[id]/communications/actions", () => ({
  sendCommAction: state.sendCommAction,
}));

import {
  lifecycleEventAction,
  saveEventAction,
} from "../app/admin/(protected)/events/actions";

const manager = {
  kind: "manager" as const,
  userId: "11111111-1111-4111-8111-111111111111",
  accessLevel: "COMMITTEE_MANAGER" as const,
  committees: [{ id: "22222222-2222-4222-8222-222222222222", name: "Events" }],
};

function createForm() {
  const form = new FormData();
  form.set("committeeId", manager.committees[0].id);
  form.set("title", "Engineering workshop");
  form.set("description", "A practical session.");
  form.set("eventDate", "2027-02-14T09:30");
  form.set("location", "Innovation Lab");
  form.set("capacity", "24");
  return form;
}

describe("admin event actions", () => {
  beforeEach(() => {
    state.manager.mockReset().mockResolvedValue(manager);
    state.writeAdminEvent.mockReset().mockResolvedValue({
      code: "SUCCESS",
      eventId: "33333333-3333-4333-8333-333333333333",
    });
    state.writeLifecycleEvent
      .mockReset()
      .mockResolvedValue({ code: "SUCCESS", revision: 2 });
    state.redirect.mockReset().mockImplementation(() => {
      throw new Error("redirect");
    });
    state.revalidatePath.mockReset();
    state.getAdminEvent.mockReset().mockResolvedValue({
      id: EVENT,
      eventDate: "2027-02-10T05:30:00.000Z",
      location: "Innovation Lab",
      coverImageKey: null,
      phoneRequired: false,
    });
    state.sendCommAction.mockReset().mockResolvedValue({
      code: "SUCCESS",
      message: "",
      recipients: 5,
      excluded: 1,
    });
  });

  const EVENT = "33333333-3333-4333-8333-333333333333";
  function editForm(notify?: string) {
    const form = createForm();
    form.delete("committeeId");
    form.set("eventId", EVENT);
    form.set("revision", "3");
    if (notify !== undefined) form.set("notify", notify);
    return form;
  }
  const notice = JSON.stringify({
    kind: "date_changed",
    templateId: "0e000000-0000-4000-8000-000000000101",
    language: "both",
    recipients: "registered",
    requestKey: "44444444-4444-4444-8444-444444444444",
  });

  it("queues a change notice only after a successful save, and only when the organizer chose it (ADR 0042)", async () => {
    // Creating never notifies anyone.
    await expect(saveEventAction(createForm())).rejects.toThrow("redirect");
    expect(state.sendCommAction).not.toHaveBeenCalled();
    // A new date with a notice: saved first, then queued, and the result says so (no redirect).
    const saved = await saveEventAction(editForm(notice));
    expect(saved).toMatchObject({
      code: "SUCCESS",
      notification: { code: "SUCCESS", recipients: 5, excluded: 1 },
    });
    // Only the create above redirected.
    expect(state.redirect).toHaveBeenCalledTimes(1);
    expect(state.sendCommAction).toHaveBeenCalledWith(
      EVENT,
      expect.objectContaining({
        kind: "date_changed",
        draft: false,
        sendAfter: null,
      })
    );
    // Saved without a notice: nobody is emailed and the result says so.
    expect(await saveEventAction(editForm("skip"))).toMatchObject({
      notification: { code: "SKIPPED" },
    });
    expect(state.sendCommAction).toHaveBeenCalledTimes(1);
    // A failed save sends nothing.
    state.writeAdminEvent.mockResolvedValueOnce({ code: "CONFLICT" });
    expect(await saveEventAction(editForm(notice))).toEqual({
      code: "CONFLICT",
    });
    expect(state.sendCommAction).toHaveBeenCalledTimes(1);
    // A notice that cannot be queued is reported; the save stands.
    state.sendCommAction.mockResolvedValueOnce({
      code: "NO_RECIPIENTS",
      message: "Nobody to send to",
    });
    expect(await saveEventAction(editForm(notice))).toMatchObject({
      code: "SUCCESS",
      notification: { code: "NO_RECIPIENTS", message: "Nobody to send to" },
    });
    // Nothing moved: no notice, whatever the form says.
    state.getAdminEvent.mockResolvedValueOnce({
      id: EVENT,
      eventDate: "2027-02-14T05:30:00.000Z",
      location: "Innovation Lab",
      coverImageKey: null,
      phoneRequired: false,
    });
    expect(await saveEventAction(editForm(notice))).toMatchObject({
      code: "SUCCESS",
      notification: null,
    });
    // A location notice for a save that only moved the date is refused.
    expect(
      await saveEventAction(
        editForm(
          JSON.stringify({ ...JSON.parse(notice), kind: "location_changed" })
        )
      )
    ).toMatchObject({ notification: { code: "VALIDATION_ERROR" } });
    expect(state.sendCommAction).toHaveBeenCalledTimes(2);
  });

  it("denies a still-authenticated identity after its access is revoked", async () => {
    state.manager.mockResolvedValue({
      kind: "unassigned",
      userId: manager.userId,
      email: "retained@example.test",
    });
    const result = await saveEventAction(createForm());
    expect(result.code).not.toBe("SUCCESS");
    expect(state.writeAdminEvent).not.toHaveBeenCalled();
    expect(state.writeLifecycleEvent).not.toHaveBeenCalled();
  });

  it("creates through the fixed routine with an explicit Muscat offset", async () => {
    await expect(saveEventAction(createForm())).rejects.toThrow("redirect");
    expect(state.writeAdminEvent).toHaveBeenCalledWith("create_event", [
      manager.userId,
      manager.committees[0].id,
      "Engineering workshop",
      "A practical session.",
      "2027-02-14T09:30:00+04:00",
      "Innovation Lab",
      24,
      null,
      false,
    ]);
  });

  it("rejects duplicate event form keys before a routine is called", async () => {
    const form = createForm();
    form.append("title", "Forged title");
    await expect(saveEventAction(form)).resolves.toEqual({
      code: "VALIDATION_ERROR",
    });
    expect(state.writeAdminEvent).not.toHaveBeenCalled();
  });

  it("rejects malformed event and committee IDs before a routine is called", async () => {
    const malformedCreate = createForm();
    malformedCreate.set("committeeId", "not-a-uuid");
    await expect(saveEventAction(malformedCreate)).resolves.toEqual({
      code: "VALIDATION_ERROR",
    });

    const malformedEdit = createForm();
    malformedEdit.delete("committeeId");
    malformedEdit.set("eventId", "not-a-uuid");
    malformedEdit.set("revision", "1");
    await expect(saveEventAction(malformedEdit)).resolves.toEqual({
      code: "VALIDATION_ERROR",
    });

    const malformedLifecycle = new FormData();
    malformedLifecycle.set("operation", "publish_event");
    malformedLifecycle.set("eventId", "not-a-uuid");
    malformedLifecycle.set("revision", "1");
    await expect(
      lifecycleEventAction(null, malformedLifecycle)
    ).resolves.toEqual({ code: "VALIDATION_ERROR" });
    expect(state.writeAdminEvent).not.toHaveBeenCalled();
    expect(state.writeLifecycleEvent).not.toHaveBeenCalled();
  });

  it("returns a safe server result when the runtime routine throws", async () => {
    state.writeLifecycleEvent.mockRejectedValueOnce(
      new Error("database error")
    );
    const form = new FormData();
    form.set("operation", "publish_event");
    form.set("eventId", "33333333-3333-4333-8333-333333333333");
    form.set("revision", "1");
    await expect(lifecycleEventAction(null, form)).resolves.toEqual({
      code: "SERVER_ERROR",
    });
  });

  it("uses the authenticated actor for lifecycle commands and refreshes both views", async () => {
    const form = new FormData();
    form.set("operation", "publish_event");
    form.set("eventId", "33333333-3333-4333-8333-333333333333");
    form.set("revision", "1");
    await expect(lifecycleEventAction(null, form)).resolves.toEqual({
      code: "SUCCESS",
      revision: 2,
    });
    expect(state.writeLifecycleEvent).toHaveBeenCalledWith(
      "publish_event",
      manager.userId,
      "33333333-3333-4333-8333-333333333333",
      1
    );
    expect(state.revalidatePath).toHaveBeenCalledWith(
      "/admin/events/33333333-3333-4333-8333-333333333333"
    );
    expect(state.revalidatePath).toHaveBeenCalledWith("/admin/events");
  });

  it("rejects a forged lifecycle operation without reaching the runtime database", async () => {
    const form = new FormData();
    form.set("operation", "drop_everything");
    form.set("eventId", "33333333-3333-4333-8333-333333333333");
    form.set("revision", "1");
    await expect(lifecycleEventAction(null, form)).resolves.toEqual({
      code: "VALIDATION_ERROR",
    });
    expect(state.writeLifecycleEvent).not.toHaveBeenCalled();
  });

  it("requires Board or Technical access for review decisions", async () => {
    const form = new FormData();
    form.set("operation", "approve_event");
    form.set("eventId", "33333333-3333-4333-8333-333333333333");
    form.set("revision", "2");
    await expect(lifecycleEventAction(null, form)).resolves.toEqual({
      code: "GLOBAL_ACCESS_REQUIRED",
    });
    expect(state.writeLifecycleEvent).not.toHaveBeenCalled();
    state.manager.mockResolvedValueOnce({
      ...manager,
      accessLevel: "BOARD_ADMIN",
    });
    await expect(lifecycleEventAction(null, form)).resolves.toMatchObject({
      code: "SUCCESS",
    });
    expect(state.writeLifecycleEvent).toHaveBeenCalledWith(
      "approve_event",
      manager.userId,
      "33333333-3333-4333-8333-333333333333",
      2
    );
  });
});
