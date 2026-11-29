"use client";

import { Button } from "@/components/ui/button";

// The member filters shared by the Email Centre (ADR 0028) and certificate issuing (ADR 0034). The
// database applies them (private.audience_member_ids): different filters narrow together, several
// values in one filter match any of them.

export type AudienceFilterOptions = {
  categories: {
    id: string;
    label: { en: string; ar: string };
    academicYear: boolean;
  }[];
  institutions: { id: string; name: { en: string; ar: string } }[];
  disciplines: string[];
  interests: string[];
  committees: {
    id: string;
    name: string;
    teams: { id: string; name: string }[];
  }[];
  positions: { id: string; label: { en: string; ar: string } }[];
};

export type AudienceFilterValue = Partial<{
  categories: string[];
  institutions: string[];
  years: number[];
  disciplines: string[];
  interests: string[];
  statuses: ("member" | "graduate")[];
  squ: ("verified" | "pending" | "not_verified")[];
  leadership: ("chief" | "assistant_chief" | "any")[];
  committees: string[];
  teams: string[];
}>;
export type AudienceFilterKey = keyof AudienceFilterValue;

export const DISCIPLINE_LABELS: Record<string, string> = {
  mechanical: "Mechanical",
  electrical: "Electrical",
  civil: "Civil",
  petroleum: "Petroleum",
  chemical: "Chemical",
  mechatronics: "Mechatronics",
  industrial: "Industrial",
};
export const INTEREST_LABELS: Record<string, string> = {
  cad: "CAD",
  simulation: "Simulation",
  embedded: "Embedded systems",
  robotics: "Robotics",
  structures: "Structures",
  process: "Process engineering",
  data: "Data",
  programming: "Programming",
  power: "Power",
  reservoir: "Reservoir",
  quality: "Quality",
  management: "Management",
  sustainability: "Sustainability",
  hse: "Health, safety and environment",
};

/**
 * A filter change: empty filters are removed, and teams stay within the chosen committees.
 */
export function applyAudienceFilter<T extends AudienceFilterValue>(
  current: T,
  key: AudienceFilterKey,
  value: AudienceFilterValue[AudienceFilterKey],
  options: AudienceFilterOptions
): T {
  const next = { ...current, [key]: value } as T;
  if (Array.isArray(value) && value.length === 0) delete next[key];
  if (key === "committees") {
    const allowed = new Set(
      options.committees
        .filter((c) => ((value ?? []) as string[]).includes(c.id))
        .flatMap((c) => c.teams.map((t) => t.id))
    );
    const teams = (next.teams ?? []).filter((t) => allowed.has(t));
    if (teams.length) next.teams = teams;
    else delete next.teams;
  }
  return next;
}

/** A labelled group of toggle chips: several values in one filter match any of them. */
export function Chips<T extends string | number>({
  label,
  hint,
  options,
  selected,
  onChange,
}: {
  label: string;
  hint?: string;
  options: { value: T; label: string }[];
  selected: T[];
  onChange: (next: T[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{label}</legend>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const on = selected.includes(option.value);
          return (
            <Button
              key={String(option.value)}
              type="button"
              size="sm"
              variant={on ? "default" : "outline"}
              aria-pressed={on}
              onClick={() =>
                onChange(
                  on
                    ? selected.filter((v) => v !== option.value)
                    : [...selected, option.value]
                )
              }
            >
              {option.label}
            </Button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Every member filter: status, category, institution, year, discipline, interests, SQU, committees, teams, leadership. */
export function AudienceFilterFields({
  options,
  value,
  onChange,
}: {
  options: AudienceFilterOptions;
  value: AudienceFilterValue;
  onChange: (
    key: AudienceFilterKey,
    next: AudienceFilterValue[AudienceFilterKey]
  ) => void;
}) {
  return (
    <>
      <Chips
        label="Membership status"
        hint="None selected: active members only (status Member)."
        options={[
          { value: "member" as const, label: "Member" },
          { value: "graduate" as const, label: "Graduate" },
        ]}
        selected={value.statuses ?? []}
        onChange={(v) => onChange("statuses", v)}
      />
      <Chips
        label="Member category"
        options={options.categories.map((c) => ({
          value: c.id,
          label: c.label.en,
        }))}
        selected={value.categories ?? []}
        onChange={(v) => onChange("categories", v)}
      />
      <Chips
        label="University or institution"
        hint="What members reported when applying. It is not SQU verification."
        options={options.institutions.map((i) => ({
          value: i.id,
          label: i.name.en,
        }))}
        selected={value.institutions ?? []}
        onChange={(v) => onChange("institutions", v)}
      />
      <Chips
        label="Academic year"
        hint="Only University Students have an academic year: choosing a year leaves out every other category."
        options={[1, 2, 3, 4, 5, 6, 7].map((y) => ({
          value: y,
          label: `Year ${y}`,
        }))}
        selected={value.years ?? []}
        onChange={(v) => onChange("years", v)}
      />
      <Chips
        label="Discipline"
        options={options.disciplines.map((d) => ({
          value: d,
          label: DISCIPLINE_LABELS[d] ?? d,
        }))}
        selected={value.disciplines ?? []}
        onChange={(v) => onChange("disciplines", v)}
      />
      <Chips
        label="Interests"
        options={options.interests.map((i) => ({
          value: i,
          label: INTEREST_LABELS[i] ?? i,
        }))}
        selected={value.interests ?? []}
        onChange={(v) => onChange("interests", v)}
      />
      <Chips
        label="SQU verification"
        hint="Verified by a reviewer, separate from the self-reported institution."
        options={[
          { value: "verified" as const, label: "Verified" },
          { value: "pending" as const, label: "Pending review" },
          { value: "not_verified" as const, label: "Not verified" },
        ]}
        selected={value.squ ?? []}
        onChange={(v) => onChange("squ", v)}
      />
      <Chips
        label="Committee"
        hint="Roster members and leaders of the committee (committee level or any of its teams)."
        options={options.committees.map((c) => ({
          value: c.id,
          label: c.name,
        }))}
        selected={value.committees ?? []}
        onChange={(v) => onChange("committees", v)}
      />
      {(value.committees ?? []).length ? (
        <Chips
          label="Team (optional)"
          hint="Leaders of these teams."
          options={options.committees
            .filter((c) => value.committees!.includes(c.id))
            .flatMap((c) =>
              c.teams.map((t) => ({
                value: t.id,
                label: `${t.name} (${c.name})`,
              }))
            )}
          selected={value.teams ?? []}
          onChange={(v) => onChange("teams", v)}
        />
      ) : null}
      <Chips
        label="Leadership"
        hint="Active appointments; with a committee or team chosen, in that committee or team."
        options={[
          ...options.positions.map((p) => ({
            value: p.id as "chief" | "assistant_chief",
            label: p.label.en,
          })),
          { value: "any" as const, label: "All active leaders" },
        ]}
        selected={value.leadership ?? []}
        onChange={(v) => onChange("leadership", v)}
      />
    </>
  );
}
