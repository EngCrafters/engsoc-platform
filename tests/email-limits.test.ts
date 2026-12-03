import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  execute: vi.fn(),
  claim: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("@/db", () => ({ db: { execute: state.execute } }));
vi.mock("../lib/email/server", () => ({
  claimDeliveries: state.claim,
  completeDelivery: state.complete,
}));

import { dispatchEmailBatch } from "../lib/email/dispatch";
import { SendWindow } from "../lib/email/limits";
import type {
  EmailConfiguration,
  EmailTransport,
  OutgoingEmail,
  SendOutcome,
} from "../lib/email/transport";

// ADR 0040: the shared send path. The database routines are stubbed by name; migration 0050's own
// test (tests/db/email-provider.test.ts) covers them under the real roles.

/** The private routine a drizzle query calls. */
const routine = (query: { queryChunks?: unknown[] }) =>
  /private\.(\w+)\(/.exec(JSON.stringify(query.queryChunks ?? []))?.[1] ?? "";

type Answers = Record<string, (args: unknown) => Record<string, unknown>>;
function database(answers: Answers) {
  const calls: string[] = [];
  state.execute.mockReset().mockImplementation(async (query) => {
    const name = routine(query);
    calls.push(name);
    const answer = answers[name];
    return [{ result: answer ? answer(query) : { code: "SUCCESS" } }];
  });
  return calls;
}

class Recording implements EmailTransport {
  readonly name = "recording";
  readonly sent: OutgoingEmail[] = [];
  constructor(private readonly answer: (to: string) => SendOutcome) {}
  async send(email: OutgoingEmail) {
    this.sent.push(email);
    return this.answer(email.to);
  }
}

const message = (to: string) => ({
  to,
  subject: "News",
  html: "<p>Hi</p>",
  text: "Hi",
  headers: {},
  idempotencyKey: `key-${to}`,
});
const accepted = (to: string): SendOutcome => ({
  kind: "accepted",
  providerMessageId: `re-${to}`,
});
const LIMITS = { daily: 100, authReserve: 30, budget: 70 };
const configure = (
  transport: EmailTransport,
  extra: Partial<Extract<EmailConfiguration, { sending: true }>> = {}
): EmailConfiguration => ({
  sending: true,
  transport,
  from: "Engineering Society <society@auth.essqu.com>",
  unsubscribeSecret: "s".repeat(40),
  provider: "resend",
  limits: LIMITS,
  allowedRecipients: null,
  ...extra,
});
const SLOT = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

describe("the send window", () => {
  beforeEach(() => {
    state.claim.mockReset();
    state.complete.mockReset().mockResolvedValue({ code: "SUCCESS" });
  });

  it("without limits sends as asked and records nothing", async () => {
    const calls = database({});
    const transport = new Recording(accepted);
    const window = await SendWindow.open(
      configure(transport, { limits: null }),
      3
    );
    expect(window?.size).toBe(3);
    expect(
      await window!.send(message("a@x.org"), "campaign", null)
    ).toMatchObject({
      kind: "accepted",
    });
    await window!.close();
    expect(calls).toEqual([]);
  });

  it("grants only the budget left, records accepted messages and frees the rest", async () => {
    const calls = database({
      email_reserve_sends: () => ({
        code: "SUCCESS",
        slots: [SLOT(1), SLOT(2), SLOT(3)],
        nextSlotAt: "2026-12-03T05:00:00Z",
      }),
    });
    const transport = new Recording((to) =>
      to.startsWith("bad")
        ? {
            kind: "permanent",
            reason: "Invalid `to` field.",
            invalidAddress: true,
          }
        : accepted(to)
    );
    const window = (await SendWindow.open(configure(transport), 5))!;
    expect(window.size).toBe(3);
    expect(window.limited).toEqual({
      reason: "daily_limit",
      until: "2026-12-03T05:00:00Z",
      detail: null,
    });
    await window.send(message("a@x.org"), "certificate", null);
    await window.send(message("bad@x.org"), "certificate", null);
    await window.close();
    // Reserve, one accepted (settled with its id), one refused (settled without, so freed), then
    // the unused third slot released.
    expect(calls).toEqual([
      "email_reserve_sends",
      "email_settle_send",
      "email_settle_send",
      "email_release_sends",
    ]);
    const releaseCall = state.execute.mock.calls[3][0];
    expect(JSON.stringify(releaseCall.queryChunks)).toContain(SLOT(3));
  });

  it("never hands a message outside the allowlist to the provider", async () => {
    database({
      email_reserve_sends: () => ({ code: "SUCCESS", slots: [SLOT(1)] }),
    });
    const transport = new Recording(accepted);
    const window = (await SendWindow.open(
      configure(transport, { allowedRecipients: ["tester@example.org"] }),
      1
    ))!;
    const refused = await window.send(
      message("member@example.org"),
      "campaign",
      "d1"
    );
    expect(refused).toMatchObject({ kind: "permanent", invalidAddress: false });
    expect(transport.sent).toHaveLength(0);
    expect(
      await window.send(message("Tester@example.org"), "campaign", "d2")
    ).toMatchObject({ kind: "accepted" });
  });

  it("pauses every sender when the provider halts, and sends nothing more in this window", async () => {
    const calls = database({
      email_reserve_sends: () => ({
        code: "SUCCESS",
        slots: [SLOT(1), SLOT(2)],
      }),
    });
    const transport = new Recording(() => ({
      kind: "temporary",
      reason: "Resend: Daily quota",
      halt: {
        until: new Date(Date.now() + 3_600_000),
        reason: "The provider's daily quota is used up.",
      },
    }));
    const window = (await SendWindow.open(configure(transport), 2))!;
    await window.send(message("a@x.org"), "notice", null);
    expect(window.halted).toBe(true);
    expect(await window.send(message("b@x.org"), "notice", null)).toEqual({
      kind: "temporary",
      reason: "Sending is paused.",
    });
    expect(transport.sent).toHaveLength(1);
    await window.close();
    expect(calls).toEqual([
      "email_reserve_sends",
      "email_settle_send",
      "email_pause_sending",
      "email_release_sends",
    ]);
  });

  it("reports a pause, and opens nothing while it lasts", async () => {
    database({
      email_reserve_sends: () => ({
        code: "PAUSED",
        slots: [],
        pausedUntil: "2026-12-02T12:00:00Z",
        pauseReason: "The provider's daily quota is used up.",
      }),
    });
    const window = (await SendWindow.open(
      configure(new Recording(accepted)),
      4
    ))!;
    expect(window.size).toBe(0);
    expect(window.limited).toEqual({
      reason: "paused",
      until: "2026-12-02T12:00:00Z",
      detail: "The provider's daily quota is used up.",
    });
  });

  it("claims only as many campaign deliveries as the budget allows; the rest stay queued", async () => {
    database({
      email_reserve_sends: () => ({
        code: "SUCCESS",
        slots: [SLOT(1), SLOT(2)],
      }),
    });
    const delivery = (id: string) => ({
      id,
      campaignId: "c",
      email: `${id}@example.org`,
      name: "Member",
      attempt: 1,
      language: "en" as const,
      subjectEn: "News",
      subjectAr: null,
      bodyEn: "Hello",
      bodyAr: null,
    });
    state.claim.mockResolvedValue({
      code: "SUCCESS",
      deliveries: [delivery("d1"), delivery("d2")],
    });
    const transport = new Recording(accepted);
    const result = await dispatchEmailBatch({ config: configure(transport) });
    expect(state.claim).toHaveBeenCalledWith(2, 120, null);
    expect(result).toMatchObject({
      claimed: 2,
      accepted: 2,
      limited: { reason: "daily_limit" },
    });
    expect(state.complete).toHaveBeenCalledWith(
      "d1",
      "accepted",
      "re-d1@example.org",
      null,
      false
    );
  });

  it("claims nothing when no capacity is left", async () => {
    database({
      email_reserve_sends: () => ({
        code: "LIMIT_REACHED",
        slots: [],
        nextSlotAt: null,
      }),
    });
    const result = await dispatchEmailBatch({
      config: configure(new Recording(accepted)),
    });
    expect(state.claim).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      claimed: 0,
      limited: { reason: "daily_limit" },
    });
  });
});
