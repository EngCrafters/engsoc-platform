// Shared types and fixed vocabularies for UC-01 membership applications
// (ADR 0017, docs/UC-01_Membership_Applications.md). The database routines
// enforce the same lists; tests/db/membership.test.ts proves they agree.

/** The website's seven disciplines (its `content/disciplines.ts` ids). */
export const MEMBERSHIP_DISCIPLINES = [
  "mechanical",
  "electrical",
  "civil",
  "petroleum",
  "chemical",
  "mechatronics",
  "industrial",
] as const;
export type MembershipDiscipline = (typeof MEMBERSHIP_DISCIPLINES)[number];

/** The website's interest options (its `SKILLS` ids). Optional; at most four. */
export const MEMBERSHIP_INTERESTS = [
  "cad",
  "simulation",
  "embedded",
  "robotics",
  "structures",
  "process",
  "data",
  "programming",
  "power",
  "reservoir",
  "quality",
  "management",
  "sustainability",
  "hse",
] as const;
export type MembershipInterest = (typeof MEMBERSHIP_INTERESTS)[number];
export const MAX_INTERESTS = 4;

/**
 * Consent wordings Core accepts. The text of each is in the data contract. 2026-11-v2 is the
 * current form (ADR 0025, no ID card); 2026-10-v1 is the previous website's, accepted during a
 * release.
 */
export const CONSENT_VERSIONS = ["2026-10-v1", "2026-11-v2"] as const;
export const CURRENT_CONSENT_VERSION = "2026-11-v2";

/** 4 MiB: inside Vercel's 4.5 MB request limit with room for the other fields. */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

export const DOCUMENT_MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;
export type DocumentMediaType = (typeof DOCUMENT_MEDIA_TYPES)[number];

export const APPLICATION_STATUSES = [
  "pending_review",
  "verified",
  "approved",
  "rejected",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** What an applicant may see: verification is an internal stage. */
export type ApplicantStatus = "pending_review" | "approved" | "rejected";

export type ApplicationField =
  | "fullName"
  | "email"
  | "category"
  | "institution"
  | "institutionName"
  | "academicYear"
  | "discipline"
  | "interests"
  | "consent"
  // ADR 0036: the committee (and team) chosen at registration, or neither for the Society only.
  | "committee"
  | "team";

/**
 * A field problem the public API reports in `errors[]`. `closed`: the committee or team stopped
 * accepting registrations (ADR 0036).
 */
export type FieldCode =
  | "required"
  | "invalid"
  | "too-long"
  | "too-large"
  | "unsupported-type"
  | "closed";

/**
 * A validated application (ADR 0025). Details a category does not collect are already dropped:
 * `institutionId` and `institutionName` are never both set, and `academicYear` is set only for a
 * category that asks for it.
 */
export type MembershipApplicationInput = {
  fullName: string;
  email: string;
  category: string;
  institutionId: string | null;
  institutionName: string | null;
  academicYear: number | null;
  /** Optional since ADR 0037: registration no longer asks for it; members set it in their profile. */
  discipline: MembershipDiscipline | null;
  interests: MembershipInterest[];
  consentVersion: string;
  /** ADR 0036: the committee to ask to join (null: the Society only) and optionally its team. */
  committeeId: string | null;
  teamId: string | null;
};

/** The registration form's choices, read from the database (`private.get_membership_options`). */
export type LocalizedText = { en: string; ar: string };
export type MembershipCategoryOption = {
  id: string;
  label: LocalizedText;
  institution: "required" | "optional" | "none";
  academicYear: boolean;
};
export type InstitutionOption = {
  id: string;
  name: LocalizedText;
  country: string;
};
export type MembershipOptions = {
  categories: MembershipCategoryOption[];
  institutions: InstitutionOption[];
  consentVersion: string;
  /**
   * Whether a valid registration is approved at once ('automatic', ADR 0029) or waits for a
   * reviewer ('review'). For the form's wording only; the database decides at submission.
   */
  approval: "automatic" | "review";
  /** How a registrant's account is created (ADR 0030); the submission decides, this is wording. */
  accountActivation: AccountActivation;
  /** ADR 0036: every live committee and its active teams, each open or closed for registration. */
  committees: RegistrationCommittee[];
};

/** Text that may exist in either language (an admin may have written only one). */
export type OptionalText = { en: string | null; ar: string | null };
export type RegistrationTeam = {
  id: string;
  name: { en: string; ar: string | null };
  description: OptionalText;
  open: boolean;
};
export type RegistrationCommittee = {
  id: string;
  slug: string;
  name: { en: string; ar: string | null };
  description: OptionalText;
  /** Open for a request to join the committee itself; each team decides for itself. */
  open: boolean;
  teams: RegistrationTeam[];
};

/** A registration's committee request, as the applicant sees it (ADR 0036). */
/**
 * A registration's committee choice. Since ADR 0038: `accepted` (joins the roster when the
 * membership starts), `joined` (on the roster), `not_on_roster` (left or changed it since) or
 * `cancelled` (the application was rejected). An application from before 0048 with only a
 * decided join request still shows it (`approved`, `declined`), with its request fields.
 */
export type Enrollment = {
  requestId?: string;
  committeeId: string;
  committee: { en: string; ar: string | null } | null;
  teamId: string | null;
  team: { en: string; ar: string | null } | null;
  status:
    | "accepted"
    | "joined"
    | "not_on_roster"
    | "cancelled"
    | "pending"
    | "approved"
    | "declined";
  createdAt?: string;
  decidedAt?: string | null;
  decidedByEmail?: string | null;
};

/**
 * ADR 0030: 'email_confirmation' (Supabase sign-up, confirmation email) or 'immediate' (Core
 * creates the account without email verification and signs the registering browser in once).
 */
export type AccountActivation = "email_confirmation" | "immediate";
export const ACCOUNT_ACTIVATIONS: readonly AccountActivation[] = [
  "email_confirmation",
  "immediate",
];

/** The wire value for "my university is not listed"; the name then comes from `institutionName`. */
export const OTHER_INSTITUTION = "other";

export type SubmitMembershipResult =
  | {
      ok: true;
      applicationId: string;
      statusToken: string;
      /** 'approved' when the automatic policy approved it at submission (ADR 0029). */
      status: "pending_review" | "approved";
      /** The account activation mode recorded with the application (ADR 0030). */
      accountActivation: AccountActivation;
      /** ADR 0038: the committee chosen, joined when the membership starts (no approval). */
      enrollment: {
        committeeId: string;
        teamId: string | null;
        status: "accepted";
      } | null;
    }
  | {
      ok: false;
      error:
        | "invalid_field"
        | "already_applied"
        | "already_member"
        | "rate_limited"
        | "invalid_ip"
        | "server_error";
      field?: ApplicationField;
      /** For a committee or team: `closed` when it stopped accepting registrations. */
      code?: FieldCode;
    };

export type ApplicationStatusResult =
  | {
      ok: true;
      status: ApplicantStatus;
      submittedAt: string;
      decidedAt: string | null;
      activated: boolean;
      /** How the account was activated (ADR 0030), so the page never says otherwise. */
      accountActivation: AccountActivation;
      enrollment: Enrollment | null;
    }
  | { ok: false; error: "not_found" | "server_error" };

/**
 * How the database describes a membership reviewer (ADR 0027): 'senior' can also give final
 * approval, 'reviewer' cannot. 'society_affairs' appears only in audit entries written before 0035.
 */
export type ReviewerKind = "senior" | "reviewer" | "society_affairs";
export type ApprovalPolicy = "two_step" | "single_step" | "automatic";
export type ReviewDecision = "verify" | "approve" | "reject";
