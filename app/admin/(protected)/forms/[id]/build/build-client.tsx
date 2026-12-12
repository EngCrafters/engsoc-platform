"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Eye, FileInput, PencilRuler, Save, Send } from "lucide-react";
import { FormBuilder } from "@/components/forms/form-builder";
import { useUnsavedWarning } from "@/components/admin/save-bar";
import { FormPreview } from "@/components/forms/form-preview";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formHeading } from "@/lib/forms/settings";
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

  useUnsavedWarning(dirty);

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
        <SegmentedControl
          label="Mode"
          value={mode}
          onChange={setMode}
          options={[
            {
              value: "edit",
              content: (
                <>
                  <PencilRuler aria-hidden="true" data-icon="inline-start" />
                  Build
                </>
              ),
            },
            {
              value: "preview",
              content: (
                <>
                  <Eye aria-hidden="true" data-icon="inline-start" />
                  Preview
                </>
              ),
            },
          ]}
        />
        {mode === "preview" ? (
          <>
            <SegmentedControl
              label="Screen"
              value={device}
              onChange={setDevice}
              options={[
                { value: "desktop", content: "Desktop" },
                { value: "phone", content: "Phone" },
              ]}
            />
            <SegmentedControl
              label="Language"
              value={lang}
              onChange={setLang}
              options={[
                { value: "en", content: "English" },
                { value: "ar", content: <span lang="ar">العربية</span> },
              ]}
            />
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
              <Link href={`/admin/forms/import?into=${form.id}`}>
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
            title={formHeading(form, form.context, lang)}
            description={{ en: form.descriptionEn, ar: form.descriptionAr }}
            confirmation={{ en: form.confirmationEn, ar: form.confirmationAr }}
            participation={form.participation}
            teamMin={form.teamMin}
            teamMax={form.teamMax}
            teamMembers={form.teamMembers}
            phoneMode={form.state.phoneMode}
            acceptance={form.acceptance}
            audience={form.audience}
            name={localized(
              form.context.kind === "event" ? form.context.title : form.title,
              lang
            )}
          />
        </div>
      )}
    </div>
  );
}
