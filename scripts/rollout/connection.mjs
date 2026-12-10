// The database a rollout script works on. Read from ROLLOUT_DATABASE_URL only, never printed,
// never committed. Two environments:
//
//   rehearsal  a loopback PostgreSQL database whose name contains `uc02_test` or `rehearsal`
//   staging    the Supabase project named by ROLLOUT_EXPECTED_PROJECT_REF (never the one named by
//              ROLLOUT_PRODUCTION_PROJECT_REF), over the session pooler or a direct connection
//
// Production is deliberately not an environment here: its rollout needs its own plan and approval.
import postgres from "postgres";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const REF = /^[a-z0-9]{20}$/;

/** Removes any connection string from a message before it is printed. */
export function redact(text) {
  return String(text ?? "").replace(/postgres(?:ql)?:\/\/\S+/g, "<url>");
}

/** `--name value` from the command line, or undefined. */
export function option(name) {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : undefined;
}

/** `--name` given on the command line. */
export const flag = (name) => process.argv.includes(`--${name}`);

/** The project reference a Supabase connection string points at (pooler or direct), or null. */
export function projectRef(url) {
  const fromUser = url.username.includes(".")
    ? url.username.split(".")[1]
    : null;
  const fromHost = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname)?.[1];
  return fromUser ?? fromHost ?? null;
}

/**
 * Checks ROLLOUT_DATABASE_URL against the environment and returns a client for it. Throws, without
 * the URL in the message, when the target is not what the environment requires.
 */
export function connect(environment) {
  const raw = process.env.ROLLOUT_DATABASE_URL;
  if (!raw) throw new Error("Set ROLLOUT_DATABASE_URL (never commit it).");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("ROLLOUT_DATABASE_URL is not a URL.");
  }
  if (!/^postgres(ql)?:$/.test(url.protocol))
    throw new Error("ROLLOUT_DATABASE_URL is not a PostgreSQL URL.");
  const common = { prepare: false, max: 1, onnotice: () => {} };

  if (environment === "rehearsal") {
    if (
      !LOOPBACK.has(url.hostname) ||
      !/(uc02_test|rehearsal)/.test(url.pathname)
    )
      throw new Error(
        "A rehearsal runs on a loopback database whose name contains uc02_test or rehearsal."
      );
    return postgres(raw, { ...common, connect_timeout: 30 });
  }

  if (environment === "staging") {
    const expected = process.env.ROLLOUT_EXPECTED_PROJECT_REF ?? "";
    const production = process.env.ROLLOUT_PRODUCTION_PROJECT_REF ?? "";
    if (!REF.test(expected))
      throw new Error(
        "Set ROLLOUT_EXPECTED_PROJECT_REF to the staging project's reference."
      );
    if (production && production === expected)
      throw new Error("Refusing: the expected project is production.");
    if (LOOPBACK.has(url.hostname))
      throw new Error("Refusing: a staging run needs the staging project.");
    if (projectRef(url) !== expected)
      throw new Error(
        "Refusing: ROLLOUT_DATABASE_URL is not the expected project."
      );
    if (url.port === "6543")
      throw new Error(
        "Use the session pooler (port 5432) or a direct connection: transaction mode can't hold a migration's transaction."
      );
    return postgres(raw, { ...common, ssl: "require", connect_timeout: 60 });
  }

  throw new Error("--environment must be rehearsal or staging.");
}
