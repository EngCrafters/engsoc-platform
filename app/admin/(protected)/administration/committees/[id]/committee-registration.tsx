"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { CommitteeEnrollment } from "@/lib/administration/enrollment";
import { setRegistrationOpenAction } from "./enrollment-actions";

/**
 * Whether the committee and each of its teams accept new registrants (ADR 0036), and what the
 * registration page shows about them. Each switch applies at once to new registrations and to
 * members' own changes from their profile (ADR 0038); nobody already on the roster is removed. A
 * closed committee keeps its teams' own settings.
 */
export function CommitteeRegistration({
  committeeId,
  committeeName,
  archived,
  enrollment,
  canManageCommittee,
  canManageTeams,
}: {
  committeeId: string;
  committeeName: string;
  archived: boolean;
  enrollment: CommitteeEnrollment;
  canManageCommittee: boolean;
  canManageTeams: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const { settings, teams } = enrollment;
  const activeTeams = teams.filter((t) => t.status === "active");

  const change = (kind: "committee" | "team", id: string, open: boolean) => {
    setPendingId(id);
    start(async () => {
      const result = await setRegistrationOpenAction(
        committeeId,
        kind,
        id,
        open
      );
      setPendingId(null);
      if (result.code === "SUCCESS") toast.success(result.message);
      else toast.error(result.message);
      router.refresh();
    });
  };

  const openTeams = activeTeams.filter((t) => t.open).length;
  const summary = archived
    ? "Archived committees are not offered at registration."
    : settings.open
      ? openTeams
        ? `Registrants and members can join the committee${activeTeams.length ? ` or ${openTeams === 1 ? "one of its open teams" : `one of its ${openTeams} open teams`}` : ""}.`
        : activeTeams.length
          ? "Registrants and members can join the committee itself; none of its teams is open."
          : "Registrants and members can join the committee."
      : openTeams
        ? `The committee itself is closed; registrants and members can still choose ${openTeams === 1 ? "its open team" : `one of its ${openTeams} open teams`}.`
        : "Closed: registrants cannot choose this committee or its teams.";

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {summary}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor="registration-committee" className="font-medium">
            {committeeName}
          </Label>
          <span className="text-xs text-muted-foreground">
            Joining the committee itself, without a team
          </span>
        </div>
        {canManageCommittee && !archived ? (
          <div className="flex items-center gap-2">
            <span className="text-sm">{settings.open ? "Open" : "Closed"}</span>
            <Switch
              id="registration-committee"
              checked={settings.open}
              disabled={busy && pendingId === committeeId}
              onCheckedChange={(open) => change("committee", committeeId, open)}
              aria-label={`${committeeName}: open for registration`}
            />
          </div>
        ) : (
          <Badge variant={settings.open ? "secondary" : "outline"}>
            {settings.open
              ? "Open for registration"
              : "Closed for registration"}
          </Badge>
        )}
      </div>

      {activeTeams.length ? (
        <ul className="flex flex-col divide-y rounded-md border">
          {activeTeams.map((team) => (
            <li
              key={team.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <Label
                  htmlFor={`registration-${team.id}`}
                  className="font-medium"
                >
                  {team.name}
                </Label>
                {team.nameAr ? (
                  <span
                    className="text-xs text-muted-foreground"
                    dir="rtl"
                    lang="ar"
                  >
                    {team.nameAr}
                  </span>
                ) : null}
              </div>
              {canManageTeams && !archived ? (
                <div className="flex items-center gap-2">
                  <span className="text-sm">
                    {team.open ? "Open" : "Closed"}
                  </span>
                  <Switch
                    id={`registration-${team.id}`}
                    checked={team.open}
                    disabled={busy && pendingId === team.id}
                    onCheckedChange={(open) => change("team", team.id, open)}
                    aria-label={`${team.name}: open for registration`}
                  />
                </div>
              ) : (
                <Badge variant={team.open ? "secondary" : "outline"}>
                  {team.open ? "Open" : "Closed"}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {teams.some((t) => t.status === "inactive") ? (
        <p className="text-xs text-muted-foreground">
          Inactive teams are never offered at registration, whatever their
          setting.
        </p>
      ) : null}

      <dl className="grid gap-3 text-sm @3xl/main:grid-cols-2">
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Shown in English</dt>
          <dd>{settings.description ?? "No English description yet."}</dd>
        </div>
        <div className="flex flex-col gap-1" lang="ar" dir="rtl">
          <dt className="text-muted-foreground">
            بالعربية{settings.nameAr ? ` · ${settings.nameAr}` : ""}
          </dt>
          <dd>{settings.descriptionAr ?? "لا يوجد وصف بالعربية بعد."}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        {canManageCommittee
          ? "Change the committee's names and descriptions with Edit details; each team's are in its own edit dialog below."
          : "Committee details are changed by holders of Manage committees."}
      </p>
    </div>
  );
}
