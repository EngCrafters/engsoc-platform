// Registration forms (ADR 0046): the shapes Core's routines return. Client-safe.
import type { RegistrationMethod } from "@/lib/events/registration";
import type { Answers, Localized, Structure } from "./structure";

export type FormStatus = "draft" | "published" | "closed" | "archived";
export type Acceptance = "automatic" | "manual";
export type ParticipationMode = "individual" | "team" | "either";
export type Audience = "anyone" | "members";
export type PhoneMode = "hidden" | "optional" | "required";
export type TeamMembers = "anyone" | "members";
export type RegistrationStatus =
  | "pending"
  | "confirmed"
  | "waitlisted"
  | "rejected"
  | "withdrawn"
  | "superseded";

export type FormContext =
  | {
      kind: "event";
      eventId: string;
      title: Localized;
      date: string;
      location: string | null;
      eventStatus?: string;
      archived?: boolean;
    }
  | { kind: "project"; projectId: string; title: Partial<Localized> }
  | { kind: "standalone" };

export type FormState = {
  capacity: number | null;
  phoneMode: PhoneMode;
  opensAt: string | null;
  closesAt: string | null;
  open: boolean;
  /**
   * Why registration is not open: draft, closed, archived, event_unavailable, method (the event
   * registers elsewhere, ADR 0053), not_open, ended.
   */
  reason: string | null;
  full: boolean;
  waitlistAvailable: boolean;
  confirmed: number;
  waitlisted: number;
  pending: number;
  /** ADR 0053: an event's registration method; internal for every other form. */
  method?: RegistrationMethod;
};

/** The settings a form owns (an event's form takes capacity and phone from its event). */
export type FormSettings = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  opensAt: string | null;
  closesAt: string | null;
  capacity: number | null;
  waitlist: boolean;
  acceptance: Acceptance;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  teamMembers: TeamMembers;
  audience: Audience;
  phoneMode: PhoneMode | null;
  allowEdit: boolean;
  allowWithdraw: boolean;
  confirmationEn: string;
  confirmationAr: string;
};

export type FormAbilities = {
  edit: boolean;
  publish: boolean;
  responses: boolean;
  export: boolean;
  review: boolean;
  templates: boolean;
  create: boolean;
  /** ADR 0047: attendance.view, events.comms_view and certificates.view in the committee. */
  attendance: boolean;
  communications: boolean;
  certificates: boolean;
};

/**
 * When and where a form's activity takes place (ADR 0047): a form without an event sets it; an
 * event's form takes the event's date (an event has no end) and location.
 */
export type FormActivity = {
  startsAt: string | null;
  endsAt: string | null;
  location: string | null;
};

export type AdminForm = FormSettings & {
  id: string;
  committeeId: string | null;
  committee: string | null;
  status: FormStatus;
  context: FormContext;
  title: Localized;
  draft: Structure;
  revision: number;
  publishedVersion: number | null;
  published: Structure | null;
  state: FormState;
  createdAt: string;
  updatedAt: string | null;
  hasRegistrations: boolean;
  abilities: FormAbilities;
  /** A form without an event: its own activity and whether it takes attendance (ADR 0047). */
  activityStartsAt: string | null;
  activityEndsAt: string | null;
  activityLocation: string | null;
  attendanceEnabled: boolean;
  activity: FormActivity & { title: string | null };
};

export type FormSummary = {
  id: string;
  status: FormStatus;
  title: Localized;
  context: FormContext;
  committeeId: string | null;
  committee: string | null;
  acceptance: Acceptance;
  participation: ParticipationMode;
  publishedVersion: number | null;
  changed: boolean;
  state: FormState;
  createdAt: string;
  updatedAt: string | null;
};

export type TemplateCategory =
  | "general"
  | "workshop"
  | "competition"
  | "conference"
  | "training"
  | "volunteering"
  | "recruitment"
  | "project"
  | "other";
export const TEMPLATE_CATEGORIES: { value: TemplateCategory; label: string }[] =
  [
    { value: "general", label: "General" },
    { value: "workshop", label: "Workshop" },
    { value: "competition", label: "Competition" },
    { value: "conference", label: "Conference" },
    { value: "training", label: "Training" },
    { value: "volunteering", label: "Volunteering" },
    { value: "recruitment", label: "Recruitment" },
    { value: "project", label: "Project" },
    { value: "other", label: "Other" },
  ];

/** What a template stores besides its questions; every key optional. */
export type TemplateSettings = Partial<{
  capacity: number | null;
  waitlist: boolean;
  acceptance: Acceptance;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  teamMembers: TeamMembers;
  audience: Audience;
  phoneMode: PhoneMode;
  allowEdit: boolean;
  allowWithdraw: boolean;
  confirmationEn: string;
  confirmationAr: string;
}>;

export type FormTemplate = {
  id: string;
  committeeId: string | null;
  committee: string | null;
  name: string;
  description: string;
  category: TemplateCategory;
  status: "draft" | "published" | "archived";
  structure: Structure;
  settings: TemplateSettings;
  builtIn: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string | null;
  abilities: { edit: boolean; status: boolean };
};

export type TeamMember = {
  name: string;
  email: string;
  member: boolean;
  memberName?: string | null;
};
export type Upload = {
  id: string;
  questionId: string;
  fileName: string;
  mediaType: "application/pdf" | "image/jpeg" | "image/png";
  byteSize: number;
};
export type FormResponse = {
  id: string;
  status: RegistrationStatus;
  name: string;
  email: string;
  phone: string | null;
  memberId?: string | null;
  member: boolean;
  registeredAt: string;
  reviewedAt: string | null;
  formVersion: number;
  walkIn: boolean;
  attended: boolean;
  checkedInAt: string | null;
  /** The organizers' completion mark (ADR 0047); never changes the status. */
  completedAt: string | null;
  answers: Answers;
  team: { name: string; members: TeamMember[] } | null;
  uploads: Upload[];
};

export type ResponseCounts = Record<
  | "pending"
  | "confirmed"
  | "waitlisted"
  | "rejected"
  | "withdrawn"
  | "superseded"
  | "all"
  | "completed",
  number
>;

/** What organizers decide about responses; the completion mark never changes a status (ADR 0047). */
export type ReviewDecision = "approve" | "reject" | "complete" | "uncomplete";

/** The first person on the waitlist: the only one who can be promoted (ADR 0047). */
export type WaitlistHead = { id: string; name: string; registeredAt: string };

/** A published form as anyone may see it. */
export type PublicForm = {
  id: string;
  title: Localized;
  description: Localized;
  context: FormContext;
  status: "published" | "closed";
  acceptance: Acceptance;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  teamMembers: TeamMembers;
  audience: Audience;
  allowEdit: boolean;
  allowWithdraw: boolean;
  confirmation: Localized;
  state: Pick<
    FormState,
    | "open"
    | "reason"
    | "full"
    | "waitlistAvailable"
    | "opensAt"
    | "closesAt"
    | "phoneMode"
  >;
  version: number;
  structure: Structure;
  /** ADR 0047: when and where, and whether it takes attendance. */
  activity?: FormActivity;
  attendance?: boolean;
  /** ADR 0053: the questions a team leader collects from teammates (forms that accept teams). */
  teammateQuestions?: string[];
};

export const STATUS_LABELS: Record<RegistrationStatus, string> = {
  pending: "Pending review",
  confirmed: "Accepted",
  waitlisted: "Waitlisted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  superseded: "Replaced",
};

export const FORM_STATUS_LABELS: Record<FormStatus, string> = {
  draft: "Draft",
  published: "Published",
  closed: "Closed",
  archived: "Archived",
};
