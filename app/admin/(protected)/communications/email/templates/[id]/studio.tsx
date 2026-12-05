"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Copy,
  Eye,
  Monitor,
  PencilRuler,
  Save,
  Smartphone,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { UploadOwner } from "@/components/admin/media/media-picker";
import {
  FIELDS,
  FIELD_KEYS,
  FONTS,
  SAMPLE_VALUES,
  blankDesign,
  designProblems,
  fieldsUsed,
  newId,
  parseDesign,
  renderDesign,
  unknownFields,
  type BlockType,
  type Design,
  type FieldKey,
  type FieldValues,
  type Section,
} from "@/lib/email/design";
import { renderMessage } from "@/lib/email/format";
import type {
  TemplateDetail,
  TemplatePurpose,
  TemplateVersionRow,
} from "@/lib/email/templates";
import type { PickedImage } from "@/lib/media/types";
import {
  archiveStudioTemplateAction,
  duplicateStudioTemplateAction,
  publishStudioTemplateAction,
  restoreStudioVersionAction,
  saveStudioTemplateAction,
  sharedSectionsAction,
} from "../actions";
import {
  PURPOSE_LABELS,
  TEMPLATE_STATUS_LABELS,
  type OwnerOption,
} from "../labels";
import { EmailCanvas, type Selection } from "./canvas";
import {
  duplicateBlock,
  fieldBlock,
  imageBlock,
  imageSource,
  insertBlock,
  insertSection,
  locate,
  newBlock,
  newSection,
  nudgeBlock,
  removeBlock,
  removeSection,
  updateBlock,
  updateSection,
} from "./model";
import { Palette } from "./palette";
import {
  BlockProperties,
  ColorField,
  LocalizedField,
  NumberField,
  SectionProperties,
  selectClass,
} from "./properties";

// The Template Studio (ADR 0041), redesigned as a visual editor (ADR 0043): elements and images on
// the left, the email itself in the middle (drag to add and reorder; click to select), the
// selected element's properties on the right. The design document and every save, publish and
// version rule are unchanged.

type Content = {
  name: string;
  description: string;
  purpose: TemplatePurpose;
  subjectEn: string;
  subjectAr: string;
  bodyEn: string;
  bodyAr: string;
  design: Design | null;
};

const AR_SAMPLES: FieldValues = {
  ...SAMPLE_VALUES,
  recipientName: "سارة البلوشية",
  committeeName: "اللجنة الإعلامية",
  teamName: "فريق التصميم",
  eventName: "الملتقى الهندسي",
  customText: "شكرًا لمشاركتك.",
};
const PLACEHOLDERS: FieldValues = Object.fromEntries(
  FIELD_KEYS.map((key) => [key, `{{${key}}}`])
) as FieldValues;

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, React.ReactNode, string][];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex rounded-md border p-0.5"
    >
      {options.map(([v, content, title]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          title={title}
          onClick={() => onChange(v)}
          className={`flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${
            value === v
              ? "bg-primary text-primary-foreground"
              : "hover:bg-muted"
          }`}
        >
          {content}
        </button>
      ))}
    </div>
  );
}

export function TemplateStudio({
  template,
  versions,
  sections,
  initialShared,
  owners,
  mediaOwners,
}: {
  template: TemplateDetail;
  versions: TemplateVersionRow[];
  sections: { id: string; name: string }[];
  initialShared: Record<string, Section[]>;
  owners: OwnerOption[];
  /** Where the viewer may upload images ("" is the Society). */
  mediaOwners: UploadOwner[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [revision, setRevision] = useState(template.revision);
  const [dirty, setDirty] = useState(false);
  const [content, setContent] = useState<Content>({
    name: template.name,
    description: template.description ?? "",
    purpose: template.purpose,
    subjectEn: template.subjectEn ?? "",
    subjectAr: template.subjectAr ?? "",
    bodyEn: template.bodyEn ?? "",
    bodyAr: template.bodyAr ?? "",
    design: template.design ? parseDesign(template.design) : null,
  });
  const [shared, setShared] = useState(initialShared);
  const [selection, setSelection] = useState<Selection>(null);
  const [panel, setPanel] = useState<"element" | "email" | "history">("email");
  const [mode, setMode] = useState<"design" | "preview">("design");
  const [lang, setLang] = useState<"en" | "ar" | "both">("en");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [samples, setSamples] = useState(false);
  const [copyOwner, setCopyOwner] = useState(owners[0]?.value ?? "");
  const [copyName, setCopyName] = useState(`${template.name} (copy)`);
  const canEdit = template.abilities.edit;
  const canPublish =
    template.abilities.publish && template.status !== "archived";
  const design = content.design;
  const isSection = content.purpose === "section";
  const sharedNames = Object.fromEntries(sections.map((s) => [s.id, s.name]));

  const update = (patch: Partial<Content>) => {
    setContent((c) => ({ ...c, ...patch }));
    setDirty(true);
  };
  const changeDesign = (next: Design, select?: Selection) => {
    update({ design: next });
    if (select !== undefined) choose(select);
  };
  const choose = (next: Selection) => {
    setSelection(next);
    setPanel(next ? "element" : "email");
  };

  const usedFields = useMemo(
    () =>
      fieldsUsed(design, [
        content.subjectEn,
        content.subjectAr,
        content.bodyEn,
        content.bodyAr,
      ]),
    [
      design,
      content.subjectEn,
      content.subjectAr,
      content.bodyEn,
      content.bodyAr,
    ]
  );
  const problems = useMemo(
    () => [
      ...(design ? designProblems(design) : []),
      ...unknownFields(usedFields).map((f) => `{{${f}}} is not a known field.`),
    ],
    [design, usedFields]
  );

  const preview = useMemo(() => {
    if (design)
      return renderDesign(design, {
        language: lang,
        subject:
          lang === "ar"
            ? content.subjectAr
            : content.subjectEn || content.subjectAr,
        values: SAMPLE_VALUES,
        valuesAr: AR_SAMPLES,
        assetOrigin: "",
        unsubscribeUrl: isSection ? null : "https://example.org/unsubscribe",
        shared,
      });
    return renderMessage(
      {
        language: lang,
        subjectEn: content.subjectEn || "Subject",
        subjectAr: content.subjectAr || "الموضوع",
        bodyEn: content.bodyEn || " ",
        bodyAr: content.bodyAr || " ",
      },
      {
        name: SAMPLE_VALUES.recipientName,
        unsubscribeUrl: "https://example.org/unsubscribe",
      }
    );
  }, [design, content, lang, shared, isSection]);

  const payload = () => ({
    name: content.name,
    description: content.description || null,
    purpose: content.purpose,
    subjectEn: content.subjectEn || null,
    subjectAr: content.subjectAr || null,
    bodyEn: design ? null : content.bodyEn || null,
    bodyAr: design ? null : content.bodyAr || null,
    design,
  });

  const save = () =>
    new Promise<number | null>((resolve) => {
      start(async () => {
        const result = await saveStudioTemplateAction(
          template.id,
          revision,
          payload()
        );
        if (result.code === "SUCCESS" && result.revision) {
          setRevision(result.revision);
          setDirty(false);
          toast.success(result.message);
          resolve(result.revision);
        } else {
          toast.error(result.message);
          resolve(null);
        }
      });
    });

  const publish = async () => {
    let at: number | null = revision;
    if (dirty) at = await save();
    if (at === null) return;
    start(async () => {
      const result = await publishStudioTemplateAction(template.id, at);
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        router.refresh();
      } else toast.error(result.message);
    });
  };

  // Where a clicked element goes: after the selected block, into the selected section, or at the
  // end of the first body section (created when there is none).
  const target = (
    d: Design
  ): { design: Design; sectionId: string; index: number } => {
    if (selection?.kind === "block") {
      const at = locate(d, selection.id);
      if (at)
        return { design: d, sectionId: at.section.id, index: at.index + 1 };
    }
    if (selection?.kind === "section") {
      const s = d.sections.find((x) => x.id === selection.id);
      if (s && "blocks" in s)
        return { design: d, sectionId: s.id, index: s.blocks.length };
    }
    const body = d.sections.find((s) => s.role === "body" && "blocks" in s);
    if (body && "blocks" in body)
      return { design: d, sectionId: body.id, index: body.blocks.length };
    const created = newSection("body");
    return {
      design: addSectionAt(d, created),
      sectionId: created.id,
      index: 0,
    };
  };
  const addSectionAt = (d: Design, section: Section) => {
    const last = (role: string) =>
      d.sections.map((s) => s.role).lastIndexOf(role as never);
    const index =
      section.role === "header"
        ? last("header") + 1
        : section.role === "body"
          ? Math.max(last("body"), last("header")) + 1
          : d.sections.length;
    return insertSection(d, index, section);
  };
  const addBlock = (type: BlockType) => {
    if (!design) return;
    const t = target(design);
    const block = newBlock(type);
    changeDesign(insertBlock(t.design, t.sectionId, t.index, block), {
      kind: "block",
      id: block.id,
    });
  };
  const addField = (field: FieldKey) => {
    if (!design) return;
    const at =
      selection?.kind === "block" ? locate(design, selection.id) : null;
    if (at && (at.block.type === "text" || at.block.type === "heading")) {
      const b = at.block;
      changeDesign(
        updateBlock(design, b.id, {
          ...b,
          text: {
            en: `${b.text.en} {{${field}}}`.trim(),
            ar: `${b.text.ar} {{${field}}}`.trim(),
          },
        })
      );
      return;
    }
    const t = target(design);
    const block = fieldBlock(field);
    changeDesign(insertBlock(t.design, t.sectionId, t.index, block), {
      kind: "block",
      id: block.id,
    });
  };
  const pickImage = (image: PickedImage) => {
    if (!design || !canEdit) return;
    const at =
      selection?.kind === "block" ? locate(design, selection.id) : null;
    if (at && at.block.type === "image") {
      changeDesign(
        updateBlock(design, at.block.id, { ...at.block, ...imageSource(image) })
      );
      return;
    }
    const t = target(design);
    const block = imageBlock(image);
    changeDesign(insertBlock(t.design, t.sectionId, t.index, block), {
      kind: "block",
      id: block.id,
    });
  };
  const addSection = (role: "header" | "body" | "footer") => {
    if (!design) return;
    const section = newSection(role);
    changeDesign(addSectionAt(design, section), {
      kind: "section",
      id: section.id,
    });
  };
  const addShared = (role: "header" | "footer", templateId: string) => {
    if (!design) return;
    const section: Section = { id: newId("s"), role, shared: templateId };
    changeDesign(
      role === "header"
        ? { ...design, sections: [section, ...design.sections] }
        : { ...design, sections: [...design.sections, section] },
      { kind: "section", id: section.id }
    );
    if (!shared[templateId])
      void sharedSectionsAction([templateId]).then((more) =>
        setShared((current) => ({ ...current, ...more }))
      );
  };

  const selectedBlock =
    design && selection?.kind === "block" ? locate(design, selection.id) : null;
  const selectedSection =
    design && selection?.kind === "section"
      ? (design.sections.find((s) => s.id === selection.id) ?? null)
      : null;
  const editable = design ? design.sections.filter((s) => "blocks" in s) : [];
  const firstEditable = editable[0]?.id;
  const lastEditable = editable[editable.length - 1]?.id;

  const statusBadge = (
    <div className="flex flex-wrap items-center gap-2">
      <Badge
        variant={template.status === "published" ? "default" : "secondary"}
      >
        {TEMPLATE_STATUS_LABELS[template.status]}
        {template.publishedVersion ? ` · v${template.publishedVersion}` : ""}
      </Badge>
      {template.changed || dirty ? (
        <Badge variant="outline">Unpublished changes</Badge>
      ) : null}
      {dirty ? <Badge variant="outline">Not saved</Badge> : null}
      <span className="text-sm text-muted-foreground">
        {template.committee
          ? template.team
            ? `${template.committee} → ${template.team}`
            : template.committee
          : "The Society"}
      </span>
    </div>
  );

  const detailsPanel = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="t-name">Name</Label>
        <Input
          id="t-name"
          value={content.name}
          maxLength={120}
          disabled={!canEdit}
          onChange={(e) => update({ name: e.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="t-purpose">Purpose</Label>
        <select
          id="t-purpose"
          className={selectClass}
          value={content.purpose}
          disabled={!canEdit}
          onChange={(e) =>
            update({ purpose: e.target.value as TemplatePurpose })
          }
        >
          {Object.entries(PURPOSE_LABELS)
            .filter(([value]) => value !== "section" || design)
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="t-description">Description (optional)</Label>
        <Input
          id="t-description"
          value={content.description}
          maxLength={300}
          disabled={!canEdit}
          onChange={(e) => update({ description: e.target.value })}
        />
      </div>
      {!isSection ? (
        <LocalizedField
          label="Subject"
          value={{ en: content.subjectEn, ar: content.subjectAr }}
          disabled={!canEdit}
          onChange={(v) => update({ subjectEn: v.en, subjectAr: v.ar })}
        />
      ) : null}
      {design ? (
        <div className="flex flex-col gap-3 border-t pt-3">
          <p className="text-sm font-semibold">Style</p>
          <div className="flex flex-col gap-1">
            <Label className="text-xs">Font</Label>
            <select
              className={selectClass}
              value={design.theme.font}
              disabled={!canEdit}
              onChange={(e) =>
                changeDesign({
                  ...design,
                  theme: {
                    ...design.theme,
                    font: e.target.value as keyof typeof FONTS,
                  },
                })
              }
            >
              <option value="system">Modern (system)</option>
              <option value="sans">Clean (Arial)</option>
              <option value="serif">Classic (Georgia)</option>
              <option value="arabic">Arabic-first (Tahoma)</option>
            </select>
            <p className="text-[11px] text-muted-foreground">
              Safe in every mail app; Arabic falls back to Tahoma.
            </p>
          </div>
          <NumberField
            label="Text size (px)"
            value={design.theme.fontSize}
            min={12}
            max={20}
            slider
            disabled={!canEdit}
            onChange={(fontSize) =>
              changeDesign({ ...design, theme: { ...design.theme, fontSize } })
            }
          />
          {(
            [
              ["textColor", "Text colour"],
              ["linkColor", "Link colour"],
              ["background", "Page background"],
              ["contentBackground", "Email background"],
            ] as const
          ).map(([key, label]) => (
            <ColorField
              key={key}
              label={label}
              value={design.theme[key]}
              disabled={!canEdit}
              onChange={(value) =>
                value &&
                changeDesign({
                  ...design,
                  theme: { ...design.theme, [key]: value },
                })
              }
            />
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-1 border-t pt-3">
        <p className="text-sm font-semibold">Fields in this template</p>
        {usedFields.length ? (
          <ul className="flex flex-wrap gap-1">
            {usedFields.map((f) => (
              <li key={f}>
                <Badge variant="secondary">
                  {FIELDS[f as FieldKey] ?? `{{${f}}}`}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">None.</p>
        )}
        <p className="text-[11px] text-muted-foreground">
          When an email cannot supply a field this template uses, sending is
          refused with a warning instead of a broken placeholder.
        </p>
      </div>
    </div>
  );

  const historyPanel = (
    <div className="flex flex-col gap-4">
      {owners.length ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold">Duplicate</p>
          <Input
            aria-label="Name of the copy"
            value={copyName}
            maxLength={120}
            onChange={(e) => setCopyName(e.target.value)}
          />
          <select
            aria-label="Owner of the copy"
            className={selectClass}
            value={copyOwner}
            onChange={(e) => setCopyOwner(e.target.value)}
          >
            {owners.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const result = await duplicateStudioTemplateAction(
                  template.id,
                  copyOwner,
                  copyName
                );
                if (result.code === "SUCCESS" && result.id) {
                  toast.success(result.message);
                  router.push(
                    `/admin/communications/email/templates/${result.id}`
                  );
                } else toast.error(result.message);
              })
            }
          >
            <Copy data-icon="inline-start" aria-hidden="true" />
            Duplicate
          </Button>
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold">Published versions</p>
        <p className="text-[11px] text-muted-foreground">
          Each publication is kept. Restoring one puts it back in the draft;
          emails already sent or waiting keep their version.
        </p>
        {versions.length ? (
          <ul className="flex flex-col gap-2">
            {versions.map((v) => (
              <li
                key={v.id}
                className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs"
              >
                <Badge
                  variant={
                    v.id === template.publishedVersionId
                      ? "default"
                      : "secondary"
                  }
                >
                  v{v.version}
                </Badge>
                <span>
                  {new Date(v.publishedAt).toLocaleString("en-GB", {
                    timeZone: "Asia/Muscat",
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                  {v.publishedByEmail ? ` · ${v.publishedByEmail}` : ""}
                </span>
                {canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ms-auto"
                    disabled={busy || dirty}
                    title={
                      dirty ? "Save or discard your changes first" : undefined
                    }
                    onClick={() =>
                      start(async () => {
                        const result = await restoreStudioVersionAction(
                          template.id,
                          revision,
                          v.id
                        );
                        if (result.code === "SUCCESS") {
                          toast.success(result.message);
                          router.refresh();
                        } else toast.error(result.message);
                      })
                    }
                  >
                    Restore
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">Not published yet.</p>
        )}
      </div>
    </div>
  );

  const previewFrame = (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Subject: <span dir="auto">{preview.subject}</span>
      </p>
      <div className="flex justify-center rounded-md border bg-muted/40 p-2">
        <iframe
          title="Email preview"
          srcDoc={preview.html}
          sandbox=""
          className="h-[760px] rounded border bg-white"
          style={{ width: device === "mobile" ? 375 : "100%" }}
        />
      </div>
    </div>
  );

  return (
    <section aria-labelledby="studio-title" className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex flex-col gap-2">
          <Link
            href="/admin/communications/email/templates"
            className="text-sm text-muted-foreground underline-offset-4 hover:underline"
          >
            ← Email templates
          </Link>
          <h1
            id="studio-title"
            className="text-2xl font-semibold tracking-tight"
          >
            {content.name || "Untitled template"}
          </h1>
          {statusBadge}
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || !dirty}
              onClick={() => void save()}
            >
              <Save data-icon="inline-start" aria-hidden="true" />
              Save draft
            </Button>
          ) : null}
          {canPublish ? (
            <Button
              type="button"
              disabled={busy || problems.length > 0}
              onClick={() => void publish()}
            >
              Publish
            </Button>
          ) : null}
          {template.abilities.publish ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const result = await archiveStudioTemplateAction(
                    template.id,
                    template.status !== "archived"
                  );
                  if (result.code === "SUCCESS") {
                    toast.success(result.message);
                    router.refresh();
                  } else toast.error(result.message);
                })
              }
            >
              {template.status === "archived" ? "Restore" : "Archive"}
            </Button>
          ) : null}
        </div>
      </div>

      {!canEdit ? (
        <Alert>
          <AlertTitle>View only</AlertTitle>
          <AlertDescription>
            {template.status === "archived"
              ? "This template is archived. Restore it to change it."
              : "You can see and copy this template, but not change it."}
          </AlertDescription>
        </Alert>
      ) : null}
      {problems.length ? (
        <Alert variant="destructive">
          <AlertTitle>Before publishing</AlertTitle>
          <AlertDescription>
            <ul className="list-disc ps-5">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
        {design ? (
          <Segmented
            label="Mode"
            value={mode}
            onChange={setMode}
            options={[
              [
                "design",
                <>
                  <PencilRuler aria-hidden="true" className="size-3.5" /> Design
                </>,
                "Edit the email",
              ],
              [
                "preview",
                <>
                  <Eye aria-hidden="true" className="size-3.5" /> Preview
                </>,
                "The email exactly as sent",
              ],
            ]}
          />
        ) : null}
        <Segmented
          label="Language"
          value={lang}
          onChange={setLang}
          options={[
            ["en", "English", "English only"],
            ["ar", "العربية", "Arabic only"],
            [
              "both",
              "Both",
              "Shared header, English body, Arabic body, shared footer",
            ],
          ]}
        />
        <Segmented
          label="Device"
          value={device}
          onChange={setDevice}
          options={[
            [
              "desktop",
              <Monitor key="d" aria-label="Desktop" className="size-3.5" />,
              "Desktop",
            ],
            [
              "mobile",
              <Smartphone key="m" aria-label="Phone" className="size-3.5" />,
              "Phone",
            ],
          ]}
        />
        {design && mode === "design" ? (
          <label className="ms-auto flex items-center gap-2 text-xs">
            <Switch
              checked={samples}
              onCheckedChange={setSamples}
              aria-label="Show sample values"
            />
            Sample values instead of fields
          </label>
        ) : null}
      </div>

      {design ? (
        <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)_20rem]">
          <aside className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto">
            <div className="rounded-lg border p-3">
              <Palette
                disabled={!canEdit}
                isSection={isSection}
                onAddBlock={addBlock}
                onAddField={addField}
                onAddSection={addSection}
                onAddShared={addShared}
                onPickImage={pickImage}
                sharedTemplates={sections}
                owners={mediaOwners}
              />
            </div>
          </aside>
          <div className="min-w-0">
            {mode === "design" ? (
              <EmailCanvas
                design={design}
                shared={shared}
                sharedNames={sharedNames}
                view={lang}
                device={device}
                values={samples ? SAMPLE_VALUES : PLACEHOLDERS}
                valuesAr={samples ? AR_SAMPLES : PLACEHOLDERS}
                selection={selection}
                onSelect={choose}
                onChange={changeDesign}
                canEdit={canEdit}
              />
            ) : (
              previewFrame
            )}
          </div>
          <aside className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto">
            <div className="flex flex-col gap-3 rounded-lg border p-3">
              <div
                className="grid grid-cols-3 rounded-md border p-0.5"
                role="tablist"
                aria-label="Properties"
              >
                {(
                  [
                    ["element", "Selected"],
                    ["email", "Email"],
                    ["history", "Versions"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={panel === value}
                    onClick={() => setPanel(value)}
                    className={`rounded px-2 py-1 text-xs font-medium ${panel === value ? "bg-primary text-primary-foreground" : ""}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {panel === "element" ? (
                selectedBlock ? (
                  <BlockProperties
                    key={selectedBlock.block.id}
                    block={selectedBlock.block}
                    disabled={!canEdit}
                    owners={mediaOwners}
                    canMoveUp={
                      selectedBlock.index > 0 ||
                      selectedBlock.section.id !== firstEditable
                    }
                    canMoveDown={
                      selectedBlock.index <
                        selectedBlock.section.blocks.length - 1 ||
                      selectedBlock.section.id !== lastEditable
                    }
                    onChange={(block) =>
                      changeDesign(updateBlock(design, block.id, block))
                    }
                    onMove={(delta) =>
                      changeDesign(
                        nudgeBlock(design, selectedBlock.block.id, delta)
                      )
                    }
                    onDuplicate={() => {
                      const result = duplicateBlock(
                        design,
                        selectedBlock.block.id
                      );
                      changeDesign(
                        result.design,
                        result.id ? { kind: "block", id: result.id } : undefined
                      );
                    }}
                    onRemove={() =>
                      changeDesign(
                        removeBlock(design, selectedBlock.block.id),
                        null
                      )
                    }
                  />
                ) : selectedSection ? (
                  <SectionProperties
                    key={selectedSection.id}
                    section={selectedSection}
                    sharedName={
                      "shared" in selectedSection
                        ? (sharedNames[selectedSection.shared] ?? null)
                        : null
                    }
                    disabled={!canEdit}
                    onChange={(next) =>
                      changeDesign(updateSection(design, next.id, () => next))
                    }
                    onRemove={() =>
                      changeDesign(
                        removeSection(design, selectedSection.id),
                        null
                      )
                    }
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Click an element or a section in the email to change it.
                    Drag elements from the left onto the email, and drag them
                    within it to reorder.
                  </p>
                )
              ) : panel === "email" ? (
                detailsPanel
              ) : (
                historyPanel
              )}
            </div>
          </aside>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_20rem]">
          <div className="flex flex-col gap-3 rounded-lg border p-4">
            <p className="text-sm font-semibold">Message</p>
            <p className="text-xs text-muted-foreground">
              A plain template: **bold**, *italic*, # headings, - lists,
              [links](https://…) and {"{{name}}"}.
            </p>
            {(["en", "ar"] as const).map((l) => (
              <div key={l} className="flex flex-col gap-1">
                <Label className="text-xs">
                  {l === "en" ? "English" : "العربية"}
                </Label>
                <Textarea
                  dir={l === "ar" ? "rtl" : "ltr"}
                  rows={10}
                  disabled={!canEdit}
                  value={l === "en" ? content.bodyEn : content.bodyAr}
                  onChange={(e) =>
                    update(
                      l === "en"
                        ? { bodyEn: e.target.value }
                        : { bodyAr: e.target.value }
                    )
                  }
                />
              </div>
            ))}
            {canEdit ? (
              <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() => {
                  const next = blankDesign();
                  const body = next.sections.find((s) => s.role === "body");
                  if (body && "blocks" in body)
                    body.blocks = [
                      {
                        id: newId("b"),
                        type: "text",
                        text: { en: content.bodyEn, ar: content.bodyAr },
                      },
                    ];
                  update({ design: next, bodyEn: "", bodyAr: "" });
                }}
              >
                Convert to a designed template
              </Button>
            ) : null}
          </div>
          {previewFrame}
          <aside className="flex flex-col gap-4 rounded-lg border p-3">
            {detailsPanel}
            {historyPanel}
          </aside>
        </div>
      )}
    </section>
  );
}
