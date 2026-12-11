"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Eye, FileInput, PencilRuler, Save, Send } from "lucide-react";
import { FormBuilder } from "@/components/forms/form-builder";
import { FormPreview } from "@/components/forms/form-preview";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  localized,
  type Language,
  type Structure,
} from "@/lib/forms/structure";
import type { AdminForm } from "@/lib/forms/types";
import { publishFormAction, saveFormAction } from "../../actions";

/** The builder for one form: edit the working copy, save it, preview it, publish it. */
export function BuildClient({ form: initial }: { form: AdminForm }) {
  const [form, setForm] = useState(initial);
  const [structure, setStructure] = useState<Structure>(initial.draft);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const [lang, setLang] = useState<Language>("en");
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, start] = useTransition();
  const canEdit = form.abilities.edit && form.status !== "archived";
  const unpublished =
    JSON.stringify(structure) !== JSON.stringify(form.published);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save(): Promise<number | null> {
    const result = await saveFormAction(form.id, form.revision, {
      draft: structure,
    });
    if (!result.ok) {
      toast.error(result.message);
      return null;
    }
    setForm(result.form);
    setStructure(result.form.draft);
    setDirty(false);
    if (result.repaired.length)
      toast.warning(
        `${result.repaired.length} condition${result.repaired.length === 1 ? " was" : "s were"} removed because the question ${result.repaired.length === 1 ? "it" : "they"} depended on moved or was deleted.`
      );
    return result.form.revision;
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && canEdit) {
        e.preventDefault();
        start(async () => {
          if (await save()) toast.success("Saved.");
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="radiogroup"
          aria-label="Mode"
          className="flex rounded-md border p-0.5"
        >
          {(["edit", "preview"] as const).map((m) => (
            <Button
              key={m}
              type="button"
              size="sm"
              role="radio"
              aria-checked={mode === m}
              variant={mode === m ? "secondary" : "ghost"}
              onClick={() => setMode(m)}
            >
              {m === "edit" ? (
                <PencilRuler aria-hidden="true" data-icon="inline-start" />
              ) : (
                <Eye aria-hidden="true" data-icon="inline-start" />
              )}
              {m === "edit" ? "Build" : "Preview"}
            </Button>
          ))}
        </div>
        {mode === "preview" ? (
          <>
            <div
              role="radiogroup"
              aria-label="Screen"
              className="flex rounded-md border p-0.5"
            >
              {(["desktop", "phone"] as const).map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  role="radio"
                  aria-checked={device === d}
                  variant={device === d ? "secondary" : "ghost"}
                  onClick={() => setDevice(d)}
                >
                  {d === "desktop" ? "Desktop" : "Phone"}
                </Button>
              ))}
            </div>
            <div
              role="radiogroup"
              aria-label="Language"
              className="flex rounded-md border p-0.5"
            >
              {(["en", "ar"] as const).map((l) => (
                <Button
                  key={l}
                  type="button"
                  size="sm"
                  role="radio"
                  aria-checked={lang === l}
                  variant={lang === l ? "secondary" : "ghost"}
                  onClick={() => setLang(l)}
                >
                  {l === "en" ? "English" : "العربية"}
                </Button>
              ))}
            </div>
          </>
        ) : null}
        <div className="ms-auto flex items-center gap-2">
          {dirty ? (
            <Badge variant="outline">Unsaved changes</Badge>
          ) : unpublished ? (
            <Badge variant="outline">Not published yet</Badge>
          ) : null}
          {canEdit ? (
            <Button asChild variant="outline">
              <Link
                href={`/admin/forms/import?into=${form.id}`}
                onClick={(e) => {
                  if (!dirty) return;
                  e.preventDefault();
                  toast.warning("Save your changes before importing.");
                }}
              >
                <FileInput aria-hidden="true" data-icon="inline-start" />
                Import from Google Forms
              </Link>
            </Button>
          ) : null}
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || !dirty}
              onClick={() =>
                start(async () => {
                  if (await save()) toast.success("Saved.");
                })
              }
            >
              <Save aria-hidden="true" data-icon="inline-start" />
              {dirty ? "Save" : "Saved"}
            </Button>
          ) : null}
          {form.abilities.publish && form.status !== "archived" ? (
            <Button
              type="button"
              disabled={
                busy || (!dirty && !unpublished && form.status !== "draft")
              }
              onClick={() =>
                start(async () => {
                  const revision = dirty ? await save() : form.revision;
                  if (revision === null) return;
                  const result = await publishFormAction(form.id, revision);
                  if (!result.ok) {
                    setProblems(result.problems ?? []);
                    toast.error(result.message);
                    return;
                  }
                  setProblems([]);
                  setForm(result.form);
                  toast.success(result.message);
                })
              }
            >
              <Send aria-hidden="true" data-icon="inline-start" />
              {form.status === "draft" ? "Publish" : "Publish changes"}
            </Button>
          ) : null}
        </div>
      </div>
      {!canEdit ? (
        <Alert>
          <AlertDescription>
            {form.status === "archived"
              ? "This form is archived. Restore it in Settings to edit it."
              : "You can look at this form's questions but not change them."}
          </AlertDescription>
        </Alert>
      ) : null}
      {form.hasRegistrations && unpublished ? (
        <Alert>
          <AlertDescription>
            People have already registered. Publishing creates a new version:
            earlier responses keep the questions they answered, and new
            registrations answer the new ones.
          </AlertDescription>
        </Alert>
      ) : null}
      {mode === "edit" ? (
        <FormBuilder
          structure={structure}
          participation={form.participation}
          problems={problems}
          readOnly={!canEdit}
          onRepair={(dropped) =>
            toast.warning(
              `${dropped.length} condition${dropped.length === 1 ? " was" : "s were"} removed because the question ${dropped.length === 1 ? "it" : "they"} depended on is no longer before ${dropped.length === 1 ? "it" : "them"}.`
            )
          }
          onChange={(next) => {
            setStructure(next);
            setDirty(true);
          }}
        />
      ) : (
        <div
          className={
            device === "phone"
              ? "mx-auto w-[375px] max-w-full"
              : "mx-auto w-full max-w-3xl"
          }
        >
          <FormPreview
            key={`${lang}-${device}`}
            structure={structure}
            language={lang}
            title={localized(form.title, lang)}
            description={
              lang === "ar"
                ? form.descriptionAr || form.descriptionEn
                : form.descriptionEn || form.descriptionAr
            }
            participation={form.participation}
            teamMin={form.teamMin}
            teamMax={form.teamMax}
            phoneMode={form.state.phoneMode}
          />
        </div>
      )}
    </div>
  );
}
