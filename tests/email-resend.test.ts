import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("../lib/email/limits", () => ({
  recordProviderEvent: state.record,
}));

import { ResendTransport } from "../lib/email/resend";
import {
  emailConfiguration,
  parseAllowedRecipients,
  recipientAllowed,
  validSender,
} from "../lib/email/transport";
import { parseResendEvent, verifyResendSignature } from "../lib/email/webhook";
import { POST as webhook } from "../app/v1/email/webhooks/resend/route";

// ADR 0040: Resend as the shared transport, its configuration, and its signed delivery events.
// No request leaves the test: fetch is a stub.

const SECRET = "s".repeat(40);
const KEY = "re_test_0123456789abcdef";
const base = {
  EMAIL_TRANSPORT: "resend",
  EMAIL_FROM: "Engineering Society <society@auth.essqu.com>",
  EMAIL_UNSUBSCRIBE_SECRET: SECRET,
  RESEND_API_KEY: KEY,
};

describe("Resend configuration", () => {
  it("sends in production with a valid key, sender and the default limits", () => {
    const config = emailConfiguration({ ...base, VERCEL_ENV: "production" });
    expect(config.sending).toBe(true);
    if (!config.sending) return;
    expect(config.provider).toBe("resend");
    expect(config.transport.name).toBe("resend");
    expect(config.from).toBe("Engineering Society <society@auth.essqu.com>");
    // The free plan's 100 a day, 30 kept for Supabase Auth's emails.
    expect(config.limits).toEqual({ daily: 100, authReserve: 30, budget: 70 });
    expect(config.allowedRecipients).toBeNull();
  });

  it("stays off without a valid key, sender or limits, naming what is missing", () => {
    const missingKey = emailConfiguration({
      ...base,
      RESEND_API_KEY: "",
      VERCEL_ENV: "production",
    });
    expect(missingKey.sending).toBe(false);
    expect(!missingKey.sending && missingKey.missing).toContain(
      "RESEND_API_KEY"
    );
    const badSender = emailConfiguration({
      ...base,
      EMAIL_FROM: "society@auth.essqu.com\r\nBcc: x@y.z",
      VERCEL_ENV: "production",
    });
    expect(!badSender.sending && badSender.missing).toContain("EMAIL_FROM");
    const reserveTooLarge = emailConfiguration({
      ...base,
      EMAIL_DAILY_LIMIT: "100",
      EMAIL_AUTH_RESERVE: "100",
      VERCEL_ENV: "production",
    });
    expect(!reserveTooLarge.sending && reserveTooLarge.missing).toContain(
      "EMAIL_AUTH_RESERVE"
    );
    const badLimit = emailConfiguration({
      ...base,
      EMAIL_DAILY_LIMIT: "lots",
      VERCEL_ENV: "production",
    });
    expect(!badLimit.sending && badLimit.missing).toContain(
      "EMAIL_DAILY_LIMIT"
    );
    expect(
      emailConfiguration({ ...base, EMAIL_TRANSPORT: "smtp" }).sending
    ).toBe(false);
  });

  it("outside production sends only to controlled test recipients", () => {
    for (const env of [
      {},
      { VERCEL_ENV: "preview" },
      { VERCEL_ENV: "development" },
    ]) {
      const off = emailConfiguration({ ...base, ...env });
      expect(off.sending).toBe(false);
      expect(!off.sending && off.missing).toContain("EMAIL_ALLOWED_RECIPIENTS");
    }
    const staging = emailConfiguration({
      ...base,
      VERCEL_ENV: "preview",
      EMAIL_ALLOWED_RECIPIENTS: "Tester@Example.org, @essqu.com",
    });
    expect(staging.sending).toBe(true);
    expect(staging.sending && staging.allowedRecipients).toEqual([
      "tester@example.org",
      "@essqu.com",
    ]);
    expect(
      emailConfiguration({
        ...base,
        VERCEL_ENV: "preview",
        EMAIL_ALLOWED_RECIPIENTS: "not an address",
      }).sending
    ).toBe(false);
  });

  it("matches allowed recipients by address or whole domain", () => {
    const allowed = parseAllowedRecipients("a@example.org,@essqu.com");
    expect(recipientAllowed(allowed, "A@Example.org")).toBe(true);
    expect(recipientAllowed(allowed, "someone@essqu.com")).toBe(true);
    expect(recipientAllowed(allowed, "someone@sub.essqu.com")).toBe(false);
    expect(recipientAllowed(allowed, "b@example.org")).toBe(false);
    expect(recipientAllowed(null, "anyone@example.org")).toBe(true);
    expect(validSender("Engineering Society <society@auth.essqu.com>")).toBe(
      true
    );
    expect(validSender("society@auth.essqu.com")).toBe(true);
    expect(validSender("Society <not-an-address>")).toBe(false);
  });

  it("keeps the test adapter unlimited unless a daily limit is set", () => {
    const test = emailConfiguration({
      EMAIL_TRANSPORT: "test",
      EMAIL_FROM: "a@b.co",
      EMAIL_UNSUBSCRIBE_SECRET: SECRET,
    });
    expect(test.sending && test.limits).toBeNull();
    const limited = emailConfiguration({
      EMAIL_TRANSPORT: "test",
      EMAIL_FROM: "a@b.co",
      EMAIL_UNSUBSCRIBE_SECRET: SECRET,
      EMAIL_DAILY_LIMIT: "10",
    });
    expect(limited.sending && limited.limits).toEqual({
      daily: 10,
      authReserve: 3,
      budget: 7,
    });
  });
});

describe("the Resend transport", () => {
  const email = {
    to: "member@example.org",
    from: "Engineering Society <society@auth.essqu.com>",
    subject: "News",
    html: "<p>Hello</p>",
    text: "Hello",
    headers: { "List-Unsubscribe": "<https://core.example/u>" },
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
  };
  const answer = (
    status: number,
    body: unknown,
    headers: Record<string, string> = {}
  ) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const transport = (fetcher: typeof fetch) =>
    new ResendTransport(KEY, {
      fetch: fetcher,
      minIntervalMs: 0,
      sleep: async () => undefined,
    });

  it("posts one message with the idempotency key and the unsubscribe headers", async () => {
    const fetcher = vi.fn(async () => answer(200, { id: "re-message-1" }));
    const outcome = await transport(fetcher as unknown as typeof fetch).send(
      email
    );
    expect(outcome).toEqual({
      kind: "accepted",
      providerMessageId: "re-message-1",
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers["Idempotency-Key"]).toBe(email.idempotencyKey);
    expect(JSON.parse(init.body as string)).toEqual({
      from: email.from,
      to: [email.to],
      subject: "News",
      html: "<p>Hello</p>",
      text: "Hello",
      headers: email.headers,
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps Resend's answers without ever echoing the key", async () => {
    const send = (response: Response | Error) =>
      transport((async () => {
        if (response instanceof Error) throw response;
        return response;
      }) as unknown as typeof fetch).send(email);

    expect(
      await send(
        answer(429, {
          name: "rate_limit_exceeded",
          message: "Too many requests",
        })
      )
    ).toEqual({ kind: "temporary", reason: "Resend: Too many requests" });

    const quota = await send(
      answer(
        429,
        { name: "daily_quota_exceeded", message: "Daily quota" },
        { "retry-after": "3600" }
      )
    );
    expect(quota.kind).toBe("temporary");
    expect(quota.kind === "temporary" && quota.halt?.reason).toMatch(
      /daily quota/
    );

    const key = await send(
      answer(403, {
        name: "validation_error",
        message: "The auth.essqu.com domain is not verified",
      })
    );
    expect(key.kind === "temporary" && key.halt?.reason).toMatch(
      /not verified/
    );

    expect(
      await send(
        answer(422, {
          name: "validation_error",
          message: "Invalid `to` field.",
        })
      )
    ).toMatchObject({ kind: "permanent", invalidAddress: true });
    expect(
      await send(
        answer(422, {
          name: "invalid_parameter",
          message: "Failed to parse the html",
        })
      )
    ).toMatchObject({ kind: "permanent", invalidAddress: false });
    expect(
      await send(answer(500, { name: "internal_server_error" }))
    ).toMatchObject({
      kind: "temporary",
    });
    expect(await send(answer(200, {}))).toMatchObject({ kind: "temporary" });

    const timeout = Object.assign(new Error("timed out"), {
      name: "TimeoutError",
    });
    expect(await send(timeout)).toEqual({
      kind: "temporary",
      reason: "Resend did not answer in time.",
    });
    expect(await send(new TypeError("fetch failed"))).toEqual({
      kind: "temporary",
      reason: "Resend could not be reached.",
    });
    for (const response of [
      answer(401, {
        name: "invalid_api_key",
        message: `API key ${KEY} is invalid`,
      }),
    ]) {
      const outcome = await send(response);
      // Resend's message is shown, but the configured key never is (it is only a header).
      expect(JSON.stringify(outcome)).not.toContain(KEY);
      expect(JSON.stringify(outcome)).toContain("[key]");
    }
  });

  it("spaces requests below Resend's per-second limit", async () => {
    let now = 1_000;
    const waits: number[] = [];
    const paced = new ResendTransport(KEY, {
      fetch: (async () => answer(200, { id: "x" })) as unknown as typeof fetch,
      minIntervalMs: 550,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });
    await Promise.all([
      paced.send(email),
      paced.send(email),
      paced.send(email),
    ]);
    expect(waits).toEqual([550, 550]);
  });
});

describe("Resend webhooks", () => {
  const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
  const sign = (id: string, timestamp: string, body: string, key = secret) =>
    `v1,${createHmac("sha256", Buffer.from(key.slice(6), "base64"))
      .update(`${id}.${timestamp}.${body}`)
      .digest("base64")}`;
  const now = Date.now();
  const ts = String(Math.floor(now / 1000));
  const body = JSON.stringify({
    type: "email.bounced",
    created_at: new Date(now).toISOString(),
    data: {
      email_id: "re-message-1",
      to: ["member@example.org"],
      bounce: {
        type: "Permanent",
        subType: "General",
        message: "Mailbox does not exist",
      },
    },
  });

  it("accepts only fresh bodies signed with the endpoint's secret", () => {
    const headers = {
      id: "msg_1",
      timestamp: ts,
      signature: sign("msg_1", ts, body),
    };
    expect(verifyResendSignature(secret, headers, body, now)).toBe(true);
    // Several signatures (secret rotation): any valid v1 one passes.
    expect(
      verifyResendSignature(
        secret,
        { ...headers, signature: `v1,AAAA ${headers.signature}` },
        body,
        now
      )
    ).toBe(true);
    expect(verifyResendSignature(secret, headers, `${body} `, now)).toBe(false);
    expect(
      verifyResendSignature(
        `whsec_${Buffer.from("another-secret-another-secret").toString("base64")}`,
        headers,
        body,
        now
      )
    ).toBe(false);
    expect(
      verifyResendSignature(secret, headers, body, now + 6 * 60 * 1000)
    ).toBe(false);
    expect(
      verifyResendSignature(secret, { ...headers, signature: null }, body, now)
    ).toBe(false);
    expect(verifyResendSignature("not-a-secret", headers, body, now)).toBe(
      false
    );
  });

  it("reads delivered, bounced and complained, and ignores the rest", () => {
    expect(parseResendEvent(JSON.parse(body))).toEqual({
      kind: "event",
      providerId: "re-message-1",
      event: "bounced",
      detail: "Permanent / General: Mailbox does not exist",
    });
    expect(
      parseResendEvent({ type: "email.delivered", data: { email_id: "a" } })
    ).toMatchObject({ kind: "event", event: "delivered", detail: null });
    expect(
      parseResendEvent({ type: "email.complained", data: { email_id: "a" } })
    ).toMatchObject({ event: "complained" });
    expect(
      parseResendEvent({ type: "email.opened", data: { email_id: "a" } })
    ).toEqual({
      kind: "ignored",
      type: "email.opened",
    });
    expect(parseResendEvent({ type: "email.delivered", data: {} })).toEqual({
      kind: "invalid",
    });
  });

  describe("the webhook route", () => {
    beforeEach(() => {
      state.record.mockReset().mockResolvedValue({ code: "SUCCESS" });
      vi.unstubAllEnvs();
    });
    const request = (payload: string, signature: string) =>
      new Request("https://core.example/v1/email/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": "msg_1",
          "svix-timestamp": ts,
          "svix-signature": signature,
        },
        body: payload,
      });

    it("refuses everything without its secret, and unsigned bodies with it", async () => {
      vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
      expect(
        (await webhook(request(body, sign("msg_1", ts, body)))).status
      ).toBe(503);
      vi.stubEnv("RESEND_WEBHOOK_SECRET", secret);
      expect((await webhook(request(body, "v1,forged"))).status).toBe(401);
      expect(state.record).not.toHaveBeenCalled();
    });

    it("records a verified event, ignores other types, and asks for a retry when the database fails", async () => {
      vi.stubEnv("RESEND_WEBHOOK_SECRET", secret);
      const ok = await webhook(request(body, sign("msg_1", ts, body)));
      expect(ok.status).toBe(200);
      expect(state.record).toHaveBeenCalledWith(
        "re-message-1",
        "bounced",
        "Permanent / General: Mailbox does not exist"
      );
      const opened = JSON.stringify({
        type: "email.opened",
        data: { email_id: "x" },
      });
      const ignored = await webhook(request(opened, sign("msg_1", ts, opened)));
      expect(await ignored.json()).toEqual({ ignored: "email.opened" });
      state.record.mockRejectedValueOnce(new Error("database down"));
      expect(
        (await webhook(request(body, sign("msg_1", ts, body)))).status
      ).toBe(500);
    });
  });
});
