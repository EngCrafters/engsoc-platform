"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CATEGORIES } from "@/lib/certificates/design";
import { createTemplateAction } from "../actions";
import { certificateErrorMessage } from "@/lib/certificates/labels";

const STARTERS = [
  ["classic", "Classic (gold frame, script name)"],
  ["modern", "Modern (side band)"],
  ["bilingual", "Bilingual (Arabic and English)"],
  ["blank", "Blank page"],
] as const;

export function NewTemplate({
  owners,
  teams,
}: {
  owners: { id: string; name: string }[];
  teams: { id: string; name: string; committeeId: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("attendance");
  const [owner, setOwner] = useState(owners[0]?.id ?? "");
  const [team, setTeam] = useState("");
  const [starter, setStarter] = useState("classic");
  const [orientation, setOrientation] = useState("landscape");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const ownerTeams = teams.filter((t) => t.committeeId === owner);
  if (!open)
    return (
      <div>
        <Button onClick={() => setOpen(true)}>New template</Button>
      </div>
    );
  return (
    <form
      className="grid gap-4 rounded-lg border p-5 md:grid-cols-2"
      aria-label="New template"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError("");
        const result = await createTemplateAction(
          name,
          category,
          owner || null,
          team || null,
          starter,
          orientation
        );
        setPending(false);
        if (result.code === "SUCCESS" && "id" in result)
          router.push(`/admin/certificates/templates/${result.id}`);
        else setError(certificateErrorMessage(result.code));
      }}
    >
      <div className="grid gap-1 md:col-span-2">
        <Label htmlFor="new-name">Name</Label>
        <Input
          id="new-name"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Workshop attendance 2026"
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="new-type">Type</Label>
        <select
          id="new-type"
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          {CATEGORIES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="new-owner">Belongs to</Label>
        <select
          id="new-owner"
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={owner}
          onChange={(e) => {
            setOwner(e.target.value);
            setTeam("");
          }}
        >
          {owners.map((o) => (
            <option key={o.id || "society"} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
      {ownerTeams.length > 0 && (
        <div className="grid gap-1">
          <Label htmlFor="new-team">Team (optional)</Label>
          <select
            id="new-team"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={team}
            onChange={(e) => setTeam(e.target.value)}
          >
            <option value="">The whole committee</option>
            {ownerTeams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid gap-1">
        <Label htmlFor="new-starter">Start from</Label>
        <select
          id="new-starter"
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={starter}
          onChange={(e) => setStarter(e.target.value)}
        >
          {STARTERS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <Label htmlFor="new-orientation">Page</Label>
        <select
          id="new-orientation"
          className="h-9 rounded-md border bg-background px-3 text-sm"
          value={orientation}
          onChange={(e) => setOrientation(e.target.value)}
        >
          <option value="landscape">A4 landscape</option>
          <option value="portrait">A4 portrait</option>
        </select>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive md:col-span-2">
          {error}
        </p>
      )}
      <div className="flex gap-2 md:col-span-2">
        <Button type="submit" disabled={pending || !name.trim()}>
          Create and open the studio
        </Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
