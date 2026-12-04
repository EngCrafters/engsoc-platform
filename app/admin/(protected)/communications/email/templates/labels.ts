import type { TemplatePurpose } from "@/lib/email/templates";

export const PURPOSE_LABELS: Record<TemplatePurpose, string> = {
  general: "General announcement",
  event: "Event communication",
  membership: "Membership communication",
  project: "Project update",
  certificate: "Certificate delivery",
  other: "Other",
  section: "Reusable header or footer",
};

export const TEMPLATE_STATUS_LABELS = {
  draft: "Draft",
  published: "Published",
  archived: "Archived",
} as const;

export type OwnerOption = { value: string; label: string };

type CommitteeOption = {
  id: string;
  name: string;
  teams?: { id: string; name: string }[];
};

/**
 * Owners a person may create or copy templates into (ADR 0041): the Society with email.manage, and
 * each committee (and its teams) where they hold `scope` ("all", or the committee ids).
 */
export function ownerOptions(
  society: boolean,
  scope: "all" | readonly string[] | undefined,
  committees: CommitteeOption[]
): OwnerOption[] {
  const allowed =
    society || scope === "all"
      ? committees
      : committees.filter((c) => Array.isArray(scope) && scope.includes(c.id));
  return [
    ...(society
      ? [{ value: "society", label: "The Society (everyone can use it)" }]
      : []),
    ...allowed.flatMap((c) => [
      { value: `committee:${c.id}`, label: c.name },
      ...(c.teams ?? []).map((t) => ({
        value: `team:${c.id}:${t.id}`,
        label: `${c.name} → ${t.name}`,
      })),
    ]),
  ];
}
