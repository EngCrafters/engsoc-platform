"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormBuilder } from "@/components/forms/form-builder";
import { FormPreview } from "@/components/forms/form-preview";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Language, Structure } from "@/lib/forms/structure";
import {
  TEMPLATE_CATEGORIES,
  type FormTemplate,
  type TemplateSettings,
} from "@/lib/forms/types";
import { saveTemplateAction, templateStatusAction } from "../../actions";

const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";

/** One template (ADR 0046): name, category, its registration settings and its questions. */
export function TemplateEditor({
  template: initial,
}: {
  template: FormTemplate;
}) {
  const [t, setT] = useState(initial);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [category, setCategory] = useState(initial.category);
  const [settings, setSettings] = useState<TemplateSettings>(initial.settings);
  const [structure, setStructure] = useState<Structure>(initial.structure);
  const [preview, setPreview] = useState<Language | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, start] = useTransition();
  const edit = t.abilities.edit && t.status !== "archived";
  const s = settings;
  const setS = (patch: TemplateSettings) => {
    setSettings((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  const participation = s.participation ?? "individual";

  function save() {
    const clean: TemplateSettings = { ...settings };
    if (participation === "individual") {
      delete clean.teamMin;
      delete clean.teamMax;
    } else {
      clean.teamMin = clean.teamMin ?? 2;
      clean.teamMax = clean.teamMax ?? 5;
    }
    start(async () => {
      const result = await saveTemplateAction(t.id, t.revision, {
        name,
        description,
        category,
        settings: clean,
        structure,
      });
      if (!result.ok) return void toast.error(result.message);
      setT(result.template);
      setStructure(result.template.structure);
      setDirty(false);
      toast.success(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {!t.abilities.edit ? (
        <Alert>
          <AlertDescription>
            {t.builtIn
              ? "Starter templates can't be edited. Duplicate this one to make your own."
              : "You can look at this template but not change it."}
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>About the template</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-name">Name</Label>
            <Input
              id="te-name"
              maxLength={120}
              disabled={!edit}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-category">Category</Label>
            <select
              id="te-category"
              className={select}
              disabled={!edit}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as typeof category);
                setDirty(true);
              }}
            >
              {TEMPLATE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-description">Description</Label>
            <Input
              id="te-description"
              maxLength={500}
              disabled={!edit}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
            />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Registration settings</CardTitle>
          <CardDescription>
            Copied into each form made from the template.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-capacity">Capacity (empty: no limit)</Label>
            <Input
              id="te-capacity"
              type="number"
              min={1}
              max={100000}
              disabled={!edit}
              value={s.capacity ?? ""}
              onChange={(e) =>
                setS({
                  capacity: e.target.value ? Number(e.target.value) : null,
                })
              }
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-acceptance">Acceptance</Label>
            <select
              id="te-acceptance"
              className={select}
              disabled={!edit}
              value={s.acceptance ?? "automatic"}
              onChange={(e) =>
                setS({ acceptance: e.target.value as "automatic" | "manual" })
              }
            >
              <option value="automatic">Automatic</option>
              <option value="manual">Reviewed by organizers</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-audience">Who may register</Label>
            <select
              id="te-audience"
              className={select}
              disabled={!edit}
              value={s.audience ?? "anyone"}
              onChange={(e) =>
                setS({ audience: e.target.value as "anyone" | "members" })
              }
            >
              <option value="anyone">Anyone</option>
              <option value="members">Society members only</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-participation">Individuals or teams</Label>
            <select
              id="te-participation"
              className={select}
              disabled={!edit}
              value={participation}
              onChange={(e) =>
                setS({
                  participation: e.target.value as
                    "individual" | "team" | "either",
                })
              }
            >
              <option value="individual">Individuals only</option>
              <option value="team">Teams only</option>
              <option value="either">Individuals or teams</option>
            </select>
          </div>
          {participation !== "individual" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="te-tmin">Smallest team</Label>
                <Input
                  id="te-tmin"
                  type="number"
                  min={2}
                  max={50}
                  disabled={!edit}
                  value={s.teamMin ?? 2}
                  onChange={(e) => setS({ teamMin: Number(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="te-tmax">Largest team</Label>
                <Input
                  id="te-tmax"
                  type="number"
                  min={2}
                  max={50}
                  disabled={!edit}
                  value={s.teamMax ?? 5}
                  onChange={(e) => setS({ teamMax: Number(e.target.value) })}
                />
              </div>
            </>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="te-phone">Phone number</Label>
            <select
              id="te-phone"
              className={select}
              disabled={!edit}
              value={s.phoneMode ?? "optional"}
              onChange={(e) =>
                setS({
                  phoneMode: e.target.value as
                    "hidden" | "optional" | "required",
                })
              }
            >
              <option value="hidden">Not asked</option>
              <option value="optional">Optional</option>
              <option value="required">Required</option>
            </select>
          </div>
          {(
            [
              ["waitlist", "Waitlist when full", true],
              ["allowEdit", "Members may edit answers", false],
              ["allowWithdraw", "Members may withdraw", false],
            ] as const
          ).map(([key, label, fallback]) => (
            <label
              key={key}
              className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"
            >
              {label}
              <Switch
                checked={s[key] ?? fallback}
                disabled={!edit}
                onCheckedChange={(c) => setS({ [key]: c })}
              />
            </label>
          ))}
          <div className="flex flex-col gap-1.5 md:col-span-3 md:grid md:grid-cols-2 md:gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="te-conf-en">Confirmation message (English)</Label>
              <Textarea
                id="te-conf-en"
                maxLength={2000}
                rows={2}
                disabled={!edit}
                value={s.confirmationEn ?? ""}
                onChange={(e) => setS({ confirmationEn: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="te-conf-ar">Confirmation message (Arabic)</Label>
              <Textarea
                id="te-conf-ar"
                dir="rtl"
                lang="ar"
                maxLength={2000}
                rows={2}
                disabled={!edit}
                value={s.confirmationAr ?? ""}
                onChange={(e) => setS({ confirmationAr: e.target.value })}
              />
            </div>
          </div>
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={preview ? "outline" : "secondary"}
          size="sm"
          onClick={() => setPreview(null)}
        >
          Questions
        </Button>
        <Button
          type="button"
          variant={preview === "en" ? "secondary" : "outline"}
          size="sm"
          onClick={() => setPreview("en")}
        >
          Preview (English)
        </Button>
        <Button
          type="button"
          variant={preview === "ar" ? "secondary" : "outline"}
          size="sm"
          onClick={() => setPreview("ar")}
        >
          Preview (العربية)
        </Button>
        <div className="ms-auto flex gap-2">
          {t.abilities.status && t.status === "draft" ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || dirty}
              onClick={() =>
                start(async () => {
                  const result = await templateStatusAction(t.id, "publish");
                  if (!result.ok) return void toast.error(result.message);
                  setT(result.template);
                  toast.success(result.message);
                })
              }
            >
              Publish
            </Button>
          ) : null}
          {edit ? (
            <Button type="button" disabled={busy || !dirty} onClick={save}>
              {dirty ? "Save template" : "Saved"}
            </Button>
          ) : null}
        </div>
      </div>
      {preview ? (
        <div className="mx-auto w-full max-w-3xl">
          <FormPreview
            key={preview}
            structure={structure}
            language={preview}
            title={name}
            description={{}}
            confirmation={{ en: s.confirmationEn, ar: s.confirmationAr }}
            participation={participation}
            teamMin={s.teamMin ?? 2}
            teamMax={s.teamMax ?? 5}
            teamMembers={s.teamMembers}
            phoneMode={s.phoneMode ?? "optional"}
            acceptance={s.acceptance}
            audience={s.audience}
          />
        </div>
      ) : (
        <FormBuilder
          structure={structure}
          participation={participation}
          readOnly={!edit}
          onRepair={(dropped) =>
            toast.warning(
              `${dropped.length} condition(s) removed: the question they depended on is no longer before them.`
            )
          }
          onChange={(next) => {
            setStructure(next);
            setDirty(true);
          }}
        />
      )}
    </div>
  );
}
