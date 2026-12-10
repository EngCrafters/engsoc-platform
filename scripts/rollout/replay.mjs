// Prepares a rehearsal: replays db/migrations up to and including one migration into an EMPTY
// loopback database (the same bootstrap as tests/db/global-setup.ts: the auth stub and the
// Supabase roles), then, with --sample, adds synthetic events and registrations so a following
// migration has rows to carry. Rehearsal databases only.
//
//   ROLLOUT_DATABASE_URL=postgres://postgres:<password>@127.0.0.1:5432/uc02_test_rehearsal \
//     node scripts/rollout/replay.mjs --environment rehearsal --through 0055 --sample
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, flag, option, redact } from "./connection.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
if (option("environment") !== "rehearsal")
  throw new Error(
    "--environment rehearsal: a replay never runs on a hosted project"
  );
const through = option("through") ?? "";
if (!/^\d{4}$/.test(through)) throw new Error("--through 0055");

const sql = connect("rehearsal");
try {
  const [{ used }] =
    await sql`SELECT to_regnamespace('private') IS NOT NULL AS used`;
  if (used) throw new Error("The rehearsal database is not empty.");
  await sql.unsafe(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text UNIQUE,
      email_confirmed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
      last_sign_in_at timestamptz, invited_at timestamptz);
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT COALESCE(
        NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', ''),
        NULLIF(current_setting('request.jwt.claim.sub', true), '')
      )::uuid
    $$;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;`);
  const directory = join(root, "db/migrations");
  const files = readdirSync(directory)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f) && f.slice(0, 4) <= through)
    .sort();
  for (const file of files)
    await sql.unsafe(readFileSync(join(directory, file), "utf8"));
  console.log(`replayed ${files.length} migrations, the last ${files.at(-1)}`);

  if (flag("sample")) {
    const [{ id: committee }] =
      await sql`SELECT id FROM public.committees ORDER BY name LIMIT 1`;
    const person = randomUUID();
    await sql`INSERT INTO auth.users (id, email, email_confirmed_at)
      VALUES (${person}, 'rehearsal-member@example.test', now())`;
    await sql`INSERT INTO public.members (id, full_name, email, university_id)
      VALUES (${person}, 'Rehearsal Member', 'rehearsal-member@example.test', ${person})`;
    const events = [];
    for (const [title, status, archived] of [
      ["Rehearsal workshop", "published", false],
      ["Rehearsal full talk", "full", false],
      ["Rehearsal past visit", "published", true],
    ]) {
      const [{ id }] = await sql`INSERT INTO public.events
        (title, description, event_date, committee_id, status, capacity, archived_at)
        VALUES (${title}, 'Synthetic rehearsal event.', now() + interval '10 days', ${committee},
          ${status}, 2, ${archived ? sql`now()` : null}) RETURNING id`;
      events.push(id);
    }
    await sql`INSERT INTO public.registrations (event_id, attendee_name, attendee_email, status)
      VALUES (${events[0]}, 'Rehearsal Guest', 'rehearsal-guest@example.test', 'confirmed'),
        (${events[1]}, 'Rehearsal Waiting', 'rehearsal-waiting@example.test', 'waitlisted'),
        (${events[2]}, 'Rehearsal Past', 'rehearsal-past@example.test', 'confirmed')`;
    await sql`INSERT INTO public.registrations (event_id, member_id, attendee_name, attendee_email, status)
      VALUES (${events[0]}, ${person}, 'Rehearsal Member', 'rehearsal-member@example.test', 'confirmed')`;
    console.log("added 3 synthetic events and 4 registrations");
  }
} catch (error) {
  console.log("replay FAILED:", error.code ?? "", redact(error.message));
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
