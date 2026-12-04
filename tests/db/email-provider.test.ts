import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0050 (ADR 0040) under the real restricted roles: the daily budget shared by every
// sender, settling and freeing slots, the provider pause, delivery events with their suppressions,
// and the Email Centre's provider status.
describe("email provider delivery (0050, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Result = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  async function call(fn: string, values: unknown[], db: Sql = runtime) {
    const rows = await db.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as Result;
  }
  async function reset() {
    await admin`DELETE FROM private.email_provider_sends`;
    await admin`UPDATE private.email_provider_state SET paused_until = NULL, pause_reason = NULL`;
  }
  const addresses: string[] = [];
  let board = "";

  beforeAll(async () => {
    board = randomUUID();
    await admin`INSERT INTO auth.users(id, email, email_confirmed_at) VALUES (${board}, ${`ep.${tag()}@example.org`}, now())`;
    await admin`INSERT INTO public.administrative_access(user_id, access_level, granted_by) VALUES (${board}, 'BOARD_ADMIN', ${board})`;
    await reset();
  });
  afterAll(async () => {
    await reset();
    for (const email of addresses)
      await admin`DELETE FROM private.email_suppressions WHERE email = ${email}`;
    await close();
  });

  it("keeps the ledger behind its routines", async () => {
    expect(
      (
        await admin`SELECT has_table_privilege('app_runtime', 'private.email_provider_sends', 'SELECT') AS ok`
      )[0].ok
    ).toBe(false);
    expect(
      (
        await admin`SELECT has_function_privilege('anon', 'private.email_reserve_sends(integer,integer)', 'EXECUTE') AS ok`
      )[0].ok
    ).toBe(false);
    expect(
      (await runtime`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(50);
  });

  it("grants no more than the budget in any 24 hours, and says when capacity frees", async () => {
    await reset();
    const first = await call("email_reserve_sends", [3, 5]);
    expect(first).toMatchObject({ code: "SUCCESS", used: 3, nextSlotAt: null });
    expect(first.slots).toHaveLength(3);
    const second = await call("email_reserve_sends", [5, 5]);
    expect(second.slots).toHaveLength(2);
    expect(second.nextSlotAt).not.toBeNull();
    const full = await call("email_reserve_sends", [1, 5]);
    expect(full).toMatchObject({ code: "LIMIT_REACHED", slots: [] });
    // Freed slots count no more.
    expect((await call("email_release_sends", [second.slots])).code).toBe(
      "SUCCESS"
    );
    expect((await call("email_reserve_sends", [5, 5])).slots).toHaveLength(2);
    // A day later the window has moved on.
    await admin`UPDATE private.email_provider_sends SET reserved_at = reserved_at - interval '25 hours'`;
    expect((await call("email_reserve_sends", [5, 5])).slots).toHaveLength(5);
    expect((await call("email_reserve_sends", [0, 5])).code).toBe(
      "VALIDATION_ERROR"
    );
    expect((await call("email_release_sends", [["not-a-uuid"]])).code).toBe(
      "VALIDATION_ERROR"
    );
  });

  it("records accepted messages once, and frees slots the provider did not accept", async () => {
    await reset();
    const { slots } = await call("email_reserve_sends", [3, 10]);
    const sourceId = randomUUID();
    const providerId = `re-${tag()}`;
    expect(
      (
        await call("email_settle_send", [
          slots[0],
          "notice",
          sourceId,
          " Person@Example.org ",
          providerId,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("email_settle_send", [
          slots[1],
          "notice",
          sourceId,
          "p@example.org",
          null,
        ])
      ).released
    ).toBe(true);
    // The provider recognised a repeat by its idempotency key: nothing new was sent.
    expect(
      (
        await call("email_settle_send", [
          slots[2],
          "notice",
          sourceId,
          "person@example.org",
          providerId,
        ])
      ).duplicate
    ).toBe(true);
    const rows =
      await admin`SELECT status, source, source_id, email, provider_message_id FROM private.email_provider_sends`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "accepted",
      source: "notice",
      source_id: sourceId,
      email: "person@example.org",
      provider_message_id: providerId,
    });
    expect(
      (
        await call("email_settle_send", [
          slots[0],
          "nobody",
          null,
          "a@b.co",
          "x",
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
  });

  it("pauses every sender until the pause ends, and never shortens a pause", async () => {
    await reset();
    expect(
      (
        await call("email_pause_sending", [
          new Date(Date.now() + 3_600_000).toISOString(),
          "Quota used up.",
        ])
      ).code
    ).toBe("SUCCESS");
    await call("email_pause_sending", [
      new Date(Date.now() + 60_000).toISOString(),
      "Shorter.",
    ]);
    const paused = await call("email_reserve_sends", [2, 10]);
    expect(paused).toMatchObject({
      code: "PAUSED",
      slots: [],
      pauseReason: "Quota used up.",
    });
    expect(new Date(paused.pausedUntil).getTime()).toBeGreaterThan(
      Date.now() + 3_000_000
    );
    expect(
      (
        await call("email_pause_sending", [
          new Date(Date.now() - 1000).toISOString(),
          "Past.",
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    await admin`UPDATE private.email_provider_state SET paused_until = now() - interval '1 second'`;
    expect((await call("email_reserve_sends", [2, 10])).code).toBe("SUCCESS");
  });

  it("records delivery events once, and suppresses bounced and complaining addresses for every sender", async () => {
    await reset();
    const { slots } = await call("email_reserve_sends", [2, 10]);
    const delivered = `re-${tag()}`;
    const bounced = `re-${tag()}`;
    const email = `bounce.${tag()}@example.org`;
    addresses.push(email);
    await call("email_settle_send", [
      slots[0],
      "certificate",
      randomUUID(),
      "ok@example.org",
      delivered,
    ]);
    await call("email_settle_send", [
      slots[1],
      "notice",
      randomUUID(),
      email,
      bounced,
    ]);

    expect(
      (
        await call("email_record_provider_event", [
          delivered,
          "delivered",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    expect(
      (
        await call("email_record_provider_event", [
          delivered,
          "delivered",
          null,
        ])
      ).repeated
    ).toBe(true);
    expect(
      (
        await call("email_record_provider_event", [
          bounced,
          "bounced",
          "Permanent / General: no mailbox",
        ])
      ).code
    ).toBe("SUCCESS");
    const [row] =
      await admin`SELECT delivered_at, bounced_at, event_detail FROM private.email_provider_sends
      WHERE provider_message_id = ${bounced}`;
    expect(row.bounced_at).not.toBeNull();
    expect(row.event_detail).toBe("Permanent / General: no mailbox");
    const [suppressed] =
      await admin`SELECT reason FROM private.email_suppressions WHERE email = ${email}`;
    expect(suppressed.reason).toBe("bounced");
    const [audit] =
      await admin`SELECT changes FROM private.uc02_audit WHERE action = 'email.suppressed'
      AND changes ->> 'source' = 'notice' ORDER BY occurred_at DESC LIMIT 1`;
    expect(audit.changes.reason).toBe("bounced");

    // A message Core did not send (Supabase Auth's SMTP shares the account): nothing to record.
    expect(
      (
        await call("email_record_provider_event", [
          `re-${tag()}`,
          "bounced",
          null,
        ])
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (await call("email_record_provider_event", [delivered, "opened", null]))
        .code
    ).toBe("VALIDATION_ERROR");
  });

  it("shows the provider status to Email Centre users only, as counts", async () => {
    const outsider = randomUUID();
    await admin`INSERT INTO auth.users(id, email, email_confirmed_at) VALUES (${outsider}, ${`out.${tag()}@example.org`}, now())`;
    expect((await call("email_provider_status", [outsider])).code).toBe(
      "FORBIDDEN"
    );
    const status = await call("email_provider_status", [board]);
    expect(status.code).toBe("SUCCESS");
    expect(status.used24h).toBeGreaterThanOrEqual(2);
    expect(status.last24h).toMatchObject({
      accepted: 2,
      delivered: 1,
      bounced: 1,
      complained: 0,
    });
    expect(Object.keys(status.queued).sort()).toEqual([
      "campaigns",
      "certificates",
      "notices",
    ]);
    expect(JSON.stringify(status)).not.toContain("@");
  });
});
