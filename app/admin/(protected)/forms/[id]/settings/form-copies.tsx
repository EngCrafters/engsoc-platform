"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { EditorSection } from "@/components/admin/editor-section";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { TEMPLATE_CATEGORIES, type AdminForm } from "@/lib/forms/types";
import {
  deleteFormAction,
  duplicateFormAction,
  formStatusAction,
  saveAsTemplateAction,
} from "../../actions";

export type Owner = { value: string; label: string };

const SELECT =
  "h-10 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/** A copy of the form as a new draft, or its questions and settings as a template. */
export function FormCopies({
  form,
  templateOwners: owners,
}: {
  form: AdminForm;
  templateOwners: Owner[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("general");
  const [owner, setOwner] = useState(owners[0]?.value ?? "");
  const [publish, setPublish] = useState(true);
  if (!form.abilities.create && !owners.length) return null;
  return (
    <EditorSection
      title="Copies and templates"
      description="Use this form's questions and settings again. Responses are never copied."
    >
      {form.abilities.create ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const result = await duplicateFormAction(form.id);
                if (!result.ok) return void toast.error(result.message);
                toast.success(result.message);
                router.push(`/admin/forms/${result.id}/build`);
              })
            }
          >
            Duplicate as a new form
          </Button>
          <p className="text-xs text-muted-foreground">
            A separate draft form, not linked to an event.
          </p>
        </div>
      ) : null}
      {owners.length ? (
        <form
          className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2"
          onSubmit={(submit) => {
            submit.preventDefault();
            start(async () => {
              const result = await saveAsTemplateAction(form.id, {
                name,
                description,
                category,
                committeeId: owner || null,
                publish,
              });
              if (!result.ok) return void toast.error(result.message);
              toast.success(result.message);
              setName("");
              setDescription("");
            });
          }}
        >
          <div className="sm:col-span-2">
            <p className="text-sm font-medium">Save as a template</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              New forms can then start from it. The dates are not part of it.
            </p>
          </div>
          <FormField htmlFor="t-name" label="Template name">
            <Input
              id="t-name"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10"
            />
          </FormField>
          <FormField htmlFor="t-description" label="Description (optional)">
            <Input
              id="t-description"
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="h-10"
            />
          </FormField>
          <FormField htmlFor="t-category" label="Category">
            <select
              id="t-category"
              className={SELECT}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {TEMPLATE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField htmlFor="t-owner" label="Owner">
            <select
              id="t-owner"
              className={SELECT}
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            >
              {owners.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={publish} onCheckedChange={setPublish} />
            Publish it now
          </label>
          <Button
            type="submit"
            variant="outline"
            disabled={busy || !name.trim()}
            className="sm:justify-self-end"
          >
            Save template
          </Button>
        </form>
      ) : null}
    </EditorSection>
  );
}

/** Archiving, restoring and deleting a form without an event; an event's form goes with its event. */
export function FormRemoval({
  form,
  onChanged,
}: {
  form: AdminForm;
  onChanged: () => void;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const archived = form.status === "archived";
  const deletable = !form.hasRegistrations && form.abilities.edit;
  if (!form.abilities.publish && !deletable) return null;
  return (
    <EditorSection
      title="Archive or delete"
      description={
        archived
          ? "The form is archived: it is not on the website or in the list of active forms. Its responses are kept."
          : "Archiving takes the form off the website and the list of active forms, and keeps its responses. You can restore it."
      }
    >
      <div className="flex flex-wrap gap-2">
        {form.abilities.publish ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const result = await formStatusAction(
                  form.id,
                  archived ? "restore" : "archive"
                );
                if (!result.ok) return void toast.error(result.message);
                toast.success(result.message);
                onChanged();
              })
            }
          >
            {archived ? "Restore" : "Archive"}
          </Button>
        ) : null}
        {deletable ? (
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (!window.confirm("Delete this form? This can't be undone."))
                return;
              start(async () => {
                const result = await deleteFormAction(form.id);
                if (!result.ok) return void toast.error(result.message);
                toast.success(result.message);
                router.push("/admin/forms");
              });
            }}
          >
            Delete form
          </Button>
        ) : null}
      </div>
      {form.hasRegistrations ? (
        <p className="text-xs text-muted-foreground">
          People have registered with this form, so it can be archived but not
          deleted.
        </p>
      ) : null}
    </EditorSection>
  );
}
