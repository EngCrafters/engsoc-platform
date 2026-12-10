import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminDb, close, createFixture, runtimeDb } from "./helpers";

// 0055 (ADR 0044): images from the shared pipeline are stored as WebP. Their keys are accepted
// beside every older JPEG or PNG key; the copies (card, thumbnail) are never recorded, so their keys
// are refused, as is anything else.
describe("image keys for the shared pipeline (0055, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));
  async function call(fn: string, values: unknown[]) {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result;
  }
  const rejected = (promise: Promise<unknown>) =>
    promise.then(
      () => false,
      (error: { code?: string }) => error.code === "23514"
    );

  it("saves an event with a WebP cover and refuses a copy's key", async () => {
    const f = await createFixture(admin);
    const save = (cover: string) =>
      call("save_event_details", [
        f.managerId,
        null,
        f.committeeId,
        null,
        "Synthetic cover event",
        "A complete test event description.",
        new Date(Date.now() + 86400_000),
        "Lab",
        10,
        cover,
        false,
      ]);
    const cover = `event-covers/${randomUUID()}.webp`;
    const created = await save(cover);
    expect(created.code).toBe("SUCCESS");
    expect(
      (
        await admin`SELECT cover_image_key FROM public.events WHERE id = ${created.eventId}`
      )[0].cover_image_key
    ).toBe(cover);
    for (const bad of [
      `event-covers/${randomUUID()}.card.webp`,
      `event-covers/${randomUUID()}.gif`,
      `project-images/${randomUUID()}.webp`,
    ])
      expect((await save(bad)).code).toBe("VALIDATION_ERROR");
    // An older cover stays valid.
    expect((await save(`event-covers/${randomUUID()}.png`)).code).toBe(
      "SUCCESS"
    );
    expect(
      await rejected(
        admin`UPDATE public.events SET cover_image_key = ${`event-covers/${randomUUID()}.thumb.webp`} WHERE id = ${f.eventId}`
      )
    ).toBe(true);
  });

  it("sets a member's WebP photo and refuses other shapes", async () => {
    const id = randomUUID();
    const studentId = String(
      10_000_000 + Math.floor(Math.random() * 89_999_999)
    );
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${`m${studentId}@squ.edu.om`},now())`;
    await admin`INSERT INTO public.members(id,full_name,email,university_id,year,major) VALUES(${id},'Synthetic Member',${`m${studentId}@squ.edu.om`},${studentId},2,'mechanical')`;
    const older = `member-photos/${randomUUID()}.jpg`;
    expect((await call("set_own_photo", [id, older])).code).toBe("SUCCESS");
    const photo = `member-photos/${randomUUID()}.webp`;
    expect(await call("set_own_photo", [id, photo])).toEqual({
      code: "SUCCESS",
      previousKey: older,
    });
    for (const bad of [
      `member-photos/${randomUUID()}.png`,
      `member-photos/${randomUUID()}.card.webp`,
      `event-covers/${randomUUID()}.webp`,
    ])
      expect((await call("set_own_photo", [id, bad])).code).toBe(
        "VALIDATION_ERROR"
      );
    expect(
      (await admin`SELECT photo_key FROM public.members WHERE id = ${id}`)[0]
        .photo_key
    ).toBe(photo);
  });

  it("records WebP project images, and queues WebP images of every kind for deletion", async () => {
    // The table's own check refuses a copy's key, whichever routine writes it (checks run before
    // the project reference is).
    expect(
      await rejected(
        admin`INSERT INTO private.project_media(project_id, object_key) VALUES (${randomUUID()}, ${`project-images/${randomUUID()}.card.webp`})`
      )
    ).toBe(true);
    const [check] = await admin`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'project_media_object_key_check'`;
    expect(check.def).toContain("webp");
    const [routine] = await admin`
      SELECT prosrc FROM pg_proc WHERE oid = 'private.project_media_change(uuid,uuid,text,uuid,text)'::regprocedure`;
    expect(routine.prosrc).toContain(
      String.raw`project-images/[0-9a-f-]{36}\.(jpg|png|webp)$`
    );

    for (const key of [
      `event-covers/${randomUUID()}.webp`,
      `project-images/${randomUUID()}.webp`,
      `member-photos/${randomUUID()}.webp`,
      `event-covers/${randomUUID()}.jpg`,
    ])
      await admin`INSERT INTO private.membership_storage_deletions (storage_bucket, storage_key, reason)
        VALUES ('private-test', ${key}, 'record_deleted')`;
    for (const key of [
      `event-covers/${randomUUID()}.card.webp`,
      `member-photos/${randomUUID()}.png`,
    ])
      expect(
        await rejected(
          admin`INSERT INTO private.membership_storage_deletions (storage_bucket, storage_key, reason)
            VALUES ('private-test', ${key}, 'record_deleted')`
        )
      ).toBe(true);
  });

  it("keeps each replaced routine's owner and grants", async () => {
    const rows = await admin`
      SELECT p.oid::regprocedure::text AS fn, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
        has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS runtime,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated
      FROM pg_proc p
      WHERE p.oid IN ('private.save_event_details(uuid,uuid,uuid,integer,text,text,timestamptz,text,integer,text,boolean)'::regprocedure,
        'private.project_media_change(uuid,uuid,text,uuid,text)'::regprocedure,
        'private.set_own_photo(uuid,text)'::regprocedure, 'private.public_leadership()'::regprocedure)`;
    expect(rows).toHaveLength(4);
    for (const row of rows)
      expect(row).toMatchObject({
        owner: "uc02_routine_owner",
        definer: true,
        runtime: true,
        anon: false,
        authenticated: false,
      });
    expect(
      (await admin`SELECT private.core_schema_version() AS v`)[0].v
    ).toBeGreaterThanOrEqual(55);
  });
});
