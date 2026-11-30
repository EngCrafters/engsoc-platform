import { logServerError } from "@/lib/api/log";
import {
  memberPreflight,
  memberRequest,
  memberResult,
} from "@/lib/event-management/api";
import { problem, readJsonBody } from "@/lib/api/http";
import { ownCommittees, setOwnCommittee } from "@/lib/members/committees";
export const dynamic = "force-dynamic";
export const OPTIONS = memberPreflight;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = ["from", "committee", "team"];
const id = (value: unknown) =>
  value === null
    ? null
    : typeof value === "string" && UUID.test(value)
      ? value
      : undefined;

/**
 * The signed-in member's committee and team (ADR 0038): `memberships` (each roster place, its team
 * and whether the member leads there) and `committees` (the live committees with their open
 * settings and active teams, as on the registration page).
 */
export async function GET(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    return memberResult(
      await ownCommittees(auth.actor!),
      auth.requestId!,
      auth.cors!
    );
  } catch (error) {
    logServerError("member_committees_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}

/**
 * `{from, committee, team}`, each a committee or team id or null: join (`from` null), change or
 * leave the team (`committee` = `from`), move (another `committee`) or leave (`committee` null).
 * No approval; the database re-checks the choice and refuses while the member leads there (409
 * `LEADERSHIP_HELD`), for a closed choice (409 `CLOSED`) or a second place (409
 * `ALREADY_ON_COMMITTEE`). Answers with the new state.
 */
export async function PATCH(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  const body = await readJsonBody(request);
  if (!body.ok)
    return problem(body.reason, auth.requestId!, { headers: auth.cors });
  const value = body.value as Record<string, unknown> | null;
  const invalid = (field: string) =>
    memberResult(
      { code: "VALIDATION_ERROR", field },
      auth.requestId!,
      auth.cors!
    );
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== KEYS.length ||
    !KEYS.every((key) => key in value)
  )
    return invalid("committee");
  const from = id(value.from);
  const committee = id(value.committee);
  const team = id(value.team);
  if (from === undefined || committee === undefined)
    return invalid("committee");
  if (team === undefined || (team !== null && committee === null))
    return invalid("team");
  try {
    return memberResult(
      await setOwnCommittee(auth.actor!, { from, committee, team }),
      auth.requestId!,
      auth.cors!
    );
  } catch (error) {
    logServerError("member_committees_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
