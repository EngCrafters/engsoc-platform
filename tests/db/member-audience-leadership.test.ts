import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminDb, close, runtimeDb } from "./helpers";

// Migration 0043 (ADR 0034) under the real restricted roles: the member filters shared by the Email
// Centre and certificate issuing, and the public leadership tree. app_runtime calls the routines
// exactly as Core does; the admin connection only arranges fixtures and inspects results.
describe("member audience and public leadership (0043, real restricted roles)", () => {
  const admin = adminDb();
  const runtime = runtimeDb();
  afterAll(() => close(admin, runtime));

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type R = Record<string, any>;
  const tag = () => randomBytes(4).toString("hex");
  async function call(fn: string, values: unknown[]): Promise<R> {
    const rows = await runtime.unsafe(
      `SELECT private.${fn}(${values.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      values as never[]
    );
    return rows[0].result as R;
  }
  async function member(
    name: string,
    fields: { category?: string; major?: string; year?: number } = {}
  ) {
    const id = randomUUID();
    const email = `aud.${tag()}@example.test`;
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${id},${email},now())`;
    await admin`INSERT INTO public.members(id,full_name,email,category,major,year)
      VALUES(${id},${name},${email},${fields.category ?? null},${fields.major ?? null},${fields.year ?? null})`;
    return { id, email, name };
  }
  const people = { board: "", manager: "" };
  let media = "";
  beforeAll(async () => {
    people.board = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${people.board},${`b.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,access_level,granted_by) VALUES(${people.board},'BOARD_ADMIN',${people.board})`;
    [{ id: media }] =
      await admin`SELECT id FROM public.committees WHERE slug = 'media'`;
    people.manager = randomUUID();
    await admin`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES(${people.manager},${`m.${tag()}@example.test`},now())`;
    await admin`INSERT INTO public.administrative_access(user_id,committee_id,access_level,granted_by)
      VALUES(${people.manager},${media},'COMMITTEE_MANAGER',${people.board})`;
  });

  it("selects members with the Email Centre's filters, ignoring email preferences, for certificates.issue only", async () => {
    const t = tag();
    const fits = await member(`Aud ${t} Fits`, {
      category: "university_student",
      major: "mechanical",
      year: 2,
    });
    const unsubscribed = await member(`Aud ${t} Unsubscribed`, {
      category: "university_student",
      major: "mechanical",
    });
    const suppressed = await member(`Aud ${t} Suppressed`, {
      category: "university_student",
      major: "mechanical",
    });
    await member(`Aud ${t} Other discipline`, {
      category: "university_student",
      major: "civil",
    });
    await member(`Aud ${t} Other category`, {
      category: "academic",
      major: "mechanical",
    });
    expect(
      (await call("set_own_email_preferences", [unsubscribed.id, false])).code
    ).toBe("SUCCESS");
    await admin`INSERT INTO private.email_suppressions(email, reason) VALUES(${suppressed.email}, 'bounced')`;
    const filters = {
      categories: ["university_student"],
      disciplines: ["mechanical"],
    };

    // The Email Centre still leaves out the unsubscribed and suppressed members.
    const email = await call("email_audience_preview", [
      people.board,
      filters,
      t,
      0,
    ]);
    expect(email.code).toBe("SUCCESS");
    expect(email.recipients.map((r: R) => r.id)).toEqual([fits.id]);

    // Certificates see every member the filters select.
    const cert = await call("cert_member_audience", [
      people.board,
      filters,
      t,
      0,
      false,
    ]);
    expect(cert.code).toBe("SUCCESS");
    expect(cert.matching).toBe(3);
    expect(cert.members.map((m: R) => m.name)).toEqual([
      `Aud ${t} Fits`,
      `Aud ${t} Suppressed`,
      `Aud ${t} Unsubscribed`,
    ]);
    expect(cert.members[0]).toEqual({
      id: fits.id,
      name: fits.name,
      email: fits.email,
      category: "university_student",
      institution: null,
      year: 2,
      discipline: "mechanical",
      status: "member",
    });
    // Filters combine: academic year narrows to the one member who has it.
    expect(
      (
        await call("cert_member_audience", [
          people.board,
          { ...filters, years: ["2"] },
          t,
          0,
          false,
        ])
      ).members.map((m: R) => m.id)
    ).toEqual([fits.id]);
    // Search alone (no filters) finds by name or email.
    expect(
      (
        await call("cert_member_audience", [
          people.board,
          {},
          fits.email,
          0,
          false,
        ])
      ).members.map((m: R) => m.id)
    ).toEqual([fits.id]);

    // The same options as the Email Centre, without its email counts and (0044) its scopes.
    const options = await call("cert_member_filter_options", [people.board]);
    const emailOptions = await call("email_filter_options", [people.board]);
    expect(options.code).toBe("SUCCESS");
    const {
      unsubscribed: u,
      suppressed: s,
      composeSociety,
      composeCommittees,
      sendSociety,
      sendCommittees,
      ...shared
    } = emailOptions;
    expect(typeof u).toBe("number");
    expect(typeof s).toBe("number");
    expect([composeSociety, sendSociety]).toEqual([true, true]);
    expect(Array.isArray(composeCommittees)).toBe(true);
    expect(Array.isArray(sendCommittees)).toBe(true);
    expect(options).toEqual(shared);

    // Refused: individual include/exclude lists, unknown filters, and anyone without certificates.issue.
    for (const bad of [
      { include: [fits.id] },
      { exclude: [fits.id] },
      { favourite: ["x"] },
      { categories: ["nope"] },
    ])
      expect(
        (await call("cert_member_audience", [people.board, bad, "", 0, false]))
          .code
      ).toBe("VALIDATION_ERROR");
    expect(
      (
        await call("cert_member_audience", [
          people.board,
          filters,
          "x".repeat(101),
          0,
          false,
        ])
      ).code
    ).toBe("VALIDATION_ERROR");
    for (const actor of [people.manager, fits.id]) {
      expect(
        (await call("cert_member_audience", [actor, filters, "", 0, false]))
          .code
      ).toBe("FORBIDDEN");
      expect((await call("cert_member_filter_options", [actor])).code).toBe(
        "FORBIDDEN"
      );
    }
  });

  it("pages by 25, returns every match with p_all, and keeps graduates out unless asked", async () => {
    const t = tag();
    for (let i = 0; i < 27; i++)
      await member(`Page ${t} ${String(i).padStart(2, "0")}`);
    const graduate = await member(`Page ${t} Graduate`);
    await admin`UPDATE public.members SET status = 'graduate' WHERE id = ${graduate.id}`;
    const first = await call("cert_member_audience", [
      people.board,
      {},
      `Page ${t}`,
      0,
      false,
    ]);
    expect(first.matching).toBe(27);
    expect(first.members).toHaveLength(25);
    const second = await call("cert_member_audience", [
      people.board,
      {},
      `Page ${t}`,
      25,
      false,
    ]);
    expect(second.members.map((m: R) => m.name)).toEqual([
      `Page ${t} 25`,
      `Page ${t} 26`,
    ]);
    const all = await call("cert_member_audience", [
      people.board,
      {},
      `Page ${t}`,
      0,
      true,
    ]);
    expect(all.members).toHaveLength(27);
    const withGraduates = await call("cert_member_audience", [
      people.board,
      { statuses: ["member", "graduate"] },
      `Page ${t}`,
      0,
      true,
    ]);
    expect(withGraduates.matching).toBe(28);
  });

  it("publishes the current leadership tree: Board first, live committees and active teams, no ended appointments", async () => {
    const t = tag();
    let [board] =
      await admin`SELECT id FROM public.committees WHERE slug = 'board-administration'`;
    if (!board)
      [board] =
        await admin`INSERT INTO public.committees(name, slug) VALUES ('Board Administration', 'board-administration') RETURNING id`;
    const [committee] =
      await admin`INSERT INTO public.committees(name, slug, name_ar) VALUES (${`Zeta ${t} Committee`}, ${`zeta-${t}`}, 'لجنة زيتا') RETURNING id`;
    const [archived] =
      await admin`INSERT INTO public.committees(name, slug) VALUES (${`Archived ${t}`}, ${`archived-${t}`}) RETURNING id`;
    const [team] =
      await admin`INSERT INTO private.committee_teams(committee_id, name_en, name_ar) VALUES (${committee.id}, ${`Design ${t} Team`}, 'فريق التصميم') RETURNING id`;
    const [paused] =
      await admin`INSERT INTO private.committee_teams(committee_id, name_en) VALUES (${committee.id}, ${`Paused ${t} Team`}) RETURNING id`;
    const president = await member(`Lead ${t} President`);
    const vice = await member(`Lead ${t} Vice`);
    const chief = await member(`Lead ${t} Chief`);
    const teamLead = await member(`Lead ${t} Team`);
    const pausedLead = await member(`Lead ${t} Paused`);
    const archivedLead = await member(`Lead ${t} Archived`);
    const former = await member(`Lead ${t} Former`);
    const photo = `member-photos/${randomUUID()}.jpg`;
    await admin`UPDATE public.members SET photo_key = ${photo} WHERE id = ${president.id}`;
    const appoint = async (
      m: string,
      c: string,
      tm: string | null,
      position: string
    ) => {
      const r = await call("assign_leadership", [
        people.board,
        m,
        c,
        tm,
        position,
        null,
      ]);
      expect(r.code).toBe("SUCCESS");
      return r.appointmentId as string;
    };
    await appoint(president.id, board.id, null, "chief");
    await appoint(vice.id, board.id, null, "assistant_chief");
    await appoint(chief.id, committee.id, null, "chief");
    await appoint(teamLead.id, committee.id, team.id, "assistant_chief");
    await appoint(pausedLead.id, committee.id, paused.id, "chief");
    await appoint(archivedLead.id, archived.id, null, "chief");
    const ended = await appoint(
      former.id,
      committee.id,
      null,
      "assistant_chief"
    );
    const [{ revision }] =
      await admin`SELECT revision FROM private.leadership_appointments WHERE id = ${ended}`;
    expect(
      (
        await call("revoke_leadership_appointment", [
          people.board,
          ended,
          revision,
          "Term ended",
          null,
        ])
      ).code
    ).toBe("SUCCESS");
    await admin`UPDATE private.committee_teams SET status = 'inactive' WHERE id = ${paused.id}`;
    await admin`UPDATE public.committees SET archived_at = now() WHERE id = ${archived.id}`;

    const tree = await call("public_leadership", []);
    expect(tree.code).toBe("SUCCESS");
    expect(tree.positions).toEqual([
      { id: "chief", label: { en: "Chief", ar: "رئيس" } },
      {
        id: "assistant_chief",
        label: { en: "Assistant Chief", ar: "مساعد الرئيس" },
      },
    ]);
    expect(tree.committees[0]).toMatchObject({
      slug: "board-administration",
      board: true,
    });
    const top = tree.committees[0].leaders.filter((l: R) =>
      l.name.startsWith(`Lead ${t}`)
    );
    expect(top).toEqual([
      {
        memberId: president.id,
        name: president.name,
        position: "chief",
        photo: photo.slice(14, 50),
      },
      {
        memberId: vice.id,
        name: vice.name,
        position: "assistant_chief",
        photo: null,
      },
    ]);
    const mine = tree.committees.find((c: R) => c.id === committee.id);
    expect(mine).toMatchObject({
      slug: `zeta-${t}`,
      name: `Zeta ${t} Committee`,
      nameAr: "لجنة زيتا",
      board: false,
    });
    expect(mine.leaders).toEqual([
      { memberId: chief.id, name: chief.name, position: "chief", photo: null },
    ]);
    expect(mine.teams).toEqual([
      {
        id: team.id,
        name: { en: `Design ${t} Team`, ar: "فريق التصميم" },
        leaders: [
          {
            memberId: teamLead.id,
            name: teamLead.name,
            position: "assistant_chief",
            photo: null,
          },
        ],
      },
    ]);
    expect(tree.committees.some((c: R) => c.id === archived.id)).toBe(false);
    // ADR 0054: the names are the database's, so a rename in the dashboard shows at once, and a
    // committee without an Arabic name says so (null) instead of borrowing one.
    await admin`UPDATE public.committees SET name = ${`Zeta ${t} Renamed`}, name_ar = 'لجنة زيتا الجديدة' WHERE id = ${committee.id}`;
    await admin`UPDATE private.committee_teams SET name_ar = 'فريق التصميم الجديد' WHERE id = ${team.id}`;
    const renamed = (await call("public_leadership", [])).committees.find(
      (c: R) => c.id === committee.id
    );
    expect(renamed).toMatchObject({
      name: `Zeta ${t} Renamed`,
      nameAr: "لجنة زيتا الجديدة",
    });
    expect(renamed.teams[0].name).toEqual({
      en: `Design ${t} Team`,
      ar: "فريق التصميم الجديد",
    });
    await admin`UPDATE public.committees SET name_ar = NULL WHERE id = ${committee.id}`;
    expect(
      (await call("public_leadership", [])).committees.find(
        (c: R) => c.id === committee.id
      ).nameAr
    ).toBeNull();
    const text = JSON.stringify(tree);
    for (const hidden of [
      former.name,
      pausedLead.name,
      archivedLead.name,
      "@example.test",
      "member-photos/",
    ])
      expect(text).not.toContain(hidden);

    // Photos only while the appointment lasts, in a live committee and an active team.
    expect(await call("public_leader_photo_key", [president.id])).toBe(photo);
    for (const m of [vice, former, pausedLead, archivedLead]) {
      await admin`UPDATE public.members SET photo_key = ${`member-photos/${randomUUID()}.jpg`} WHERE id = ${m.id}`;
    }
    expect(await call("public_leader_photo_key", [vice.id])).not.toBeNull();
    for (const m of [former, pausedLead, archivedLead])
      expect(await call("public_leader_photo_key", [m.id])).toBeNull();
    expect(await call("public_leader_photo_key", [randomUUID()])).toBeNull();

    // A photo from the shared image pipeline (0055, ADR 0044) is a WebP; its version reads the same.
    const webp = randomUUID();
    await admin`UPDATE public.members SET photo_key = ${`member-photos/${webp}.webp`} WHERE id = ${president.id}`;
    const again = await call("public_leadership", []);
    expect(again.committees[0].leaders[0]).toMatchObject({
      memberId: president.id,
      photo: webp,
    });
  });

  it("grants only the entry points, and keeps the shared matcher internal", async () => {
    const [r] = await admin`SELECT
      has_function_privilege('app_runtime', 'private.public_leadership()', 'EXECUTE') AS tree,
      has_function_privilege('app_runtime', 'private.public_leader_photo_key(uuid)', 'EXECUTE') AS photo,
      has_function_privilege('app_runtime', 'private.cert_member_audience(uuid,jsonb,text,integer,boolean)', 'EXECUTE') AS audience,
      has_function_privilege('app_runtime', 'private.audience_member_ids(jsonb)', 'EXECUTE') AS matcher,
      has_function_privilege('app_runtime', 'private.email_audience_members(jsonb)', 'EXECUTE') AS email_matcher,
      has_function_privilege('anon', 'private.public_leadership()', 'EXECUTE') AS anon_tree,
      has_function_privilege('authenticated', 'private.public_leader_photo_key(uuid)', 'EXECUTE') AS browser_photo,
      private.core_schema_version() AS version`;
    expect(r).toEqual({
      tree: true,
      photo: true,
      audience: true,
      matcher: false,
      email_matcher: false,
      anon_tree: false,
      browser_photo: false,
      // 0043 introduced these grants; later migrations raise the version.
      version: expect.any(Number),
    });
    expect(r.version).toBeGreaterThanOrEqual(43);
  });
});
