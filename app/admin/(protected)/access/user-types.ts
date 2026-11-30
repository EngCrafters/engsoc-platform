import type { AccessLevel } from "@/lib/auth/manager";

export type Committee = { id: string; name: string };

/**
 * What the signed-in person may do on this page, from their permissions (ADR 0027): grant or remove
 * administrator levels (accounts.admin_levels), use account credentials (accounts.credentials) and
 * delete sign-in accounts (accounts.erase). Without them they manage Committee Manager access only.
 */
export type AccountRights = {
  adminLevels: boolean;
  credentials: boolean;
  erase: boolean;
};

/**
 * One Auth identity joined with its (optional) application access. The two are
 * deliberately separate: an account with `access === null` can sign in but sees
 * nothing in the dashboard.
 */
export type UserRecord = {
  userId: string;
  email: string;
  emailConfirmed: boolean;
  invited: boolean;
  createdAt: string;
  lastSignInAt: string | null;
  access: {
    level: AccessLevel;
    committeeId: string | null;
    committeeName: string | null;
    active: boolean;
    revocationKind?: "revoked" | "suspended" | null;
  } | null;
};

export function roleLabel(level: AccessLevel | undefined | null) {
  return level === "TECHNICAL"
    ? "Technical Team"
    : level === "BOARD_ADMIN"
      ? "Board Administration"
      : level === "COMMITTEE_MANAGER"
        ? "Committee Manager"
        : "None";
}

/** What the committee column shows for an account. */
export function scopeLabel(user: UserRecord) {
  const access = user.access;
  if (!access || !access.active) return "—";
  if (access.level === "COMMITTEE_MANAGER") {
    return access.committeeName ?? "Committee";
  }
  return "All Committees";
}

/** Only render the audited role/scope fields; never serialize arbitrary JSON. */
export function auditStateLabel(
  value: unknown,
  committees: ReadonlyArray<Committee>
) {
  if (!value || typeof value !== "object") return "None";
  const state = value as {
    accessLevel?: string;
    committeeId?: string;
    active?: boolean;
  };
  if (state.active === false) return "No access";
  if (state.active !== true) return "Unknown recorded state";
  const level = state.accessLevel;
  if (
    level !== "COMMITTEE_MANAGER" &&
    level !== "BOARD_ADMIN" &&
    level !== "TECHNICAL"
  )
    return "Unknown recorded role";
  const scope =
    level === "COMMITTEE_MANAGER"
      ? (committees.find((committee) => committee.id === state.committeeId)
          ?.name ??
        // History can name a committee that was since removed (ADR 0037).
        (state.committeeId ? "A removed committee" : "Unknown committee"))
      : "All Committees";
  return `${roleLabel(level)} · ${scope}`;
}

export function accessStatus(user: UserRecord) {
  if (!user.access) return "No access";
  if (user.access.active) return "Active";
  return user.access.revocationKind === "suspended" ? "Suspended" : "Revoked";
}

export function authStatus(user: UserRecord) {
  if (user.emailConfirmed) return "Confirmed";
  return user.invited ? "Invited" : "Unconfirmed";
}

export function formatWhen(value: string | null) {
  if (!value) return "Never";
  return new Date(value).toLocaleString("en-GB", {
    timeZone: "Asia/Muscat",
    dateStyle: "medium",
    timeStyle: "short",
  });
}
