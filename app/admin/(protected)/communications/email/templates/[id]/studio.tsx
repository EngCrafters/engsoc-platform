"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  Monitor,
  Plus,
  Save,
  Smartphone,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { Textarea } from "@/components/ui/textarea";
import {
  FIELDS,
  FONTS,
  LOGOS,
  SAMPLE_VALUES,
  blankDesign,
  designProblems,
  fieldsUsed,
  newId,
  parseDesign,
  renderDesign,
  unknownFields,
  type Align,
  type Block,
  type BlockType,
  type Design,
  type FieldKey,
  type Localized,
  type LogoId,
  type Section,
} from "@/lib/email/design";
import { renderMessage } from "@/lib/email/format";
import type {
  TemplateDetail,
  TemplatePurpose,
  TemplateVersionRow,
} from "@/lib/email/templates";
import {
  archiveStudioTemplateAction,
  duplicateStudioTemplateAction,
  publishStudioTemplateAction,
  restoreStudioVersionAction,
  saveStudioTemplateAction,
  sharedSectionsAction,
  uploadStudioImageAction,
} from "../actions";
import {
  PURPOSE_LABELS,
  TEMPLATE_STATUS_LABELS,
  type OwnerOption,
} from "../labels";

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

const select =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm shadow-xs disabled:opacity-60";

const BLOCK_LABELS: Record<BlockType, string> = {
  heading: "Heading",
  text: "Text",
  button: "Button",
  image: "Image or logo",
  divider: "Divider",
  spacer: "Space",
};

const ALIGNS: [Align, string][] = [
  ["start", "Natural (left in English, right in Arabic)"],
  ["left", "Left"],
  ["center", "Centre"],
  ["right", "Right"],
];

function newBlock(type: BlockType): Block {
  const id = newId("b");
  switch (type) {
    case "heading":
      return { id, type, level: 2, text: { en: "Heading", ar: "عنوان" } };
    case "text":
      return { id, type, text: { en: "Your text.", ar: "نصّك." } };
    case "button":
      return {
        id,
        type,
        label: { en: "Learn more", ar: "اعرف المزيد" },
        url: "https://",
        background: "#1d4ed8",
        color: "#ffffff",
        align: "start",
        radius: 6,
      };
    case "image":
      return {
        id,
        type,
        src: { kind: "logo", logo: "engineering-society" },
        alt: { en: "Engineering Society", ar: "الجماعة الهندسية" },
        width: 30,
        align: "center",
      };
    case "divider":
      return { id, type, thickness: 1, spacing: 16, color: "#e2e8f0" };
    case "spacer":
      return { id, type, height: 16 };
  }
}

/** A colour input that can also be cleared back to the theme's colour. */
function ColorField({
  label,
  value,
  onChange,
  disabled,
  optional,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  disabled: boolean;
  optional?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label className="text-xs">{label}</Label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={label}
          value={value ?? "#000000"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-10 cursor-pointer rounded border border-input bg-background"
        />
        <span className="font-mono text-xs text-muted-foreground">
          {value ?? "theme"}
        </span>
        {optional && value ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(undefined)}
          >
            Reset
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label className="text-xs">{label}</Label>
      <Input
        type="number"
        min={min}
        max={max}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) =>
          onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))
        }
      />
    </div>
  );
}

/** English and Arabic side by side; Arabic right to left. */
function LocalizedField({
  label,
  value,
  onChange,
  disabled,
  multiline,
}: {
  label: string;
  value: Localized;
  onChange: (value: Localized) => void;
  disabled: boolean;
  multiline?: boolean;
}) {
  const Field = multiline ? Textarea : Input;
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {(["en", "ar"] as const).map((lang) => (
        <div key={lang} className="flex flex-col gap-1">
          <Label className="text-xs">
            {label} ({lang === "en" ? "English" : "العربية"})
          </Label>
          <Field
            dir={lang === "ar" ? "rtl" : "ltr"}
            lang={lang}
            value={value[lang]}
            disabled={disabled}
            rows={multiline ? 4 : undefined}
            onChange={(e) => onChange({ ...value, [lang]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );
}

function AlignField({
  value,
  onChange,
  disabled,
}: {
  value: Align | undefined;
  onChange: (value: Align) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label className="text-xs">Alignment</Label>
      <select
        className={select}
        value={value ?? "start"}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as Align)}
      >
        {ALIGNS.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

function BlockEditor({
  block,
  onChange,
  disabled,
  images,
  onUpload,
  uploading,
}: {
  block: Block;
  onChange: (block: Block) => void;
  disabled: boolean;
  images: { id: string; width: number; height: number }[];
  onUpload: (file: File) => Promise<string | null>;
  uploading: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  switch (block.type) {
    case "heading":
      return (
        <div className="flex flex-col gap-3">
          <LocalizedField
            label="Heading"
            value={block.text}
            disabled={disabled}
            onChange={(text) => onChange({ ...block, text })}
          />
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Level</Label>
              <select
                className={select}
                value={block.level}
                disabled={disabled}
                onChange={(e) =>
                  onChange({
                    ...block,
                    level: Number(e.target.value) as 1 | 2 | 3,
                  })
                }
              >
                <option value={1}>Large</option>
                <option value={2}>Medium</option>
                <option value={3}>Small</option>
              </select>
            </div>
            <NumberField
              label="Size (px, optional)"
              value={block.size}
              min={14}
              max={40}
              disabled={disabled}
              onChange={(size) => onChange({ ...block, size })}
            />
            <ColorField
              label="Colour"
              value={block.color}
              optional
              disabled={disabled}
              onChange={(color) => onChange({ ...block, color })}
            />
            <AlignField
              value={block.align}
              disabled={disabled}
              onChange={(align) => onChange({ ...block, align })}
            />
          </div>
        </div>
      );
    case "text":
      return (
        <div className="flex flex-col gap-3">
          <LocalizedField
            label="Text"
            multiline
            value={block.text}
            disabled={disabled}
            onChange={(text) => onChange({ ...block, text })}
          />
          <p className="text-xs text-muted-foreground">
            **bold**, *italic*, [link text](https://…), a new line for a line
            break, and fields such as {"{{recipientName}}"}.
          </p>
          <div className="grid gap-3 sm:grid-cols-4">
            <NumberField
              label="Size (px)"
              value={block.size}
              min={11}
              max={24}
              disabled={disabled}
              onChange={(size) => onChange({ ...block, size })}
            />
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Weight</Label>
              <select
                className={select}
                value={block.weight ?? 400}
                disabled={disabled}
                onChange={(e) =>
                  onChange({
                    ...block,
                    weight: Number(e.target.value) as 400 | 600 | 700,
                  })
                }
              >
                <option value={400}>Regular</option>
                <option value={600}>Semibold</option>
                <option value={700}>Bold</option>
              </select>
            </div>
            <ColorField
              label="Colour"
              value={block.color}
              optional
              disabled={disabled}
              onChange={(color) => onChange({ ...block, color })}
            />
            <AlignField
              value={block.align}
              disabled={disabled}
              onChange={(align) => onChange({ ...block, align })}
            />
          </div>
        </div>
      );
    case "button":
      return (
        <div className="flex flex-col gap-3">
          <LocalizedField
            label="Label"
            value={block.label}
            disabled={disabled}
            onChange={(label) => onChange({ ...block, label })}
          />
          <div className="flex flex-col gap-1">
            <Label className="text-xs">Link</Label>
            <Input
              value={block.url}
              disabled={disabled}
              placeholder="https://… or {{certificateLink}}"
              onChange={(e) => onChange({ ...block, url: e.target.value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <ColorField
              label="Button colour"
              value={block.background}
              disabled={disabled}
              onChange={(background) => onChange({ ...block, background })}
            />
            <ColorField
              label="Text colour"
              value={block.color}
              disabled={disabled}
              onChange={(color) => onChange({ ...block, color })}
            />
            <NumberField
              label="Rounded corners"
              value={block.radius}
              min={0}
              max={24}
              disabled={disabled}
              onChange={(radius) => onChange({ ...block, radius })}
            />
            <AlignField
              value={block.align}
              disabled={disabled}
              onChange={(align) => onChange({ ...block, align })}
            />
          </div>
        </div>
      );
    case "image": {
      const source =
        block.src.kind === "logo"
          ? `logo:${block.src.logo}`
          : `upload:${block.src.id}`;
      return (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Image</Label>
              <select
                className={select}
                value={source}
                disabled={disabled}
                onChange={(e) => {
                  const [kind, value] = e.target.value.split(":");
                  onChange({
                    ...block,
                    src:
                      kind === "logo"
                        ? { kind: "logo", logo: value as LogoId }
                        : { kind: "upload", id: value },
                  });
                }}
              >
                <optgroup label="Logos">
                  {Object.entries(LOGOS).map(([id, label]) => (
                    <option key={id} value={`logo:${id}`}>
                      {label}
                    </option>
                  ))}
                </optgroup>
                {images.length ? (
                  <optgroup label="Uploaded images">
                    {images.map((img, i) => (
                      <option key={img.id} value={`upload:${img.id}`}>
                        Image {images.length - i} ({img.width}×{img.height})
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Upload an image</Label>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  const id = await onUpload(file);
                  if (id) onChange({ ...block, src: { kind: "upload", id } });
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={disabled || uploading}
                onClick={() => fileRef.current?.click()}
              >
                <Upload data-icon="inline-start" aria-hidden="true" />
                {uploading ? "Uploading…" : "PNG or JPEG, up to 3.5 MB"}
              </Button>
            </div>
          </div>
          <LocalizedField
            label="Description for screen readers"
            value={block.alt}
            disabled={disabled}
            onChange={(alt) => onChange({ ...block, alt })}
          />
          <div className="grid gap-3 sm:grid-cols-3">
            <NumberField
              label="Width (% of the email)"
              value={block.width}
              min={10}
              max={100}
              disabled={disabled}
              onChange={(width) => onChange({ ...block, width })}
            />
            <AlignField
              value={block.align}
              disabled={disabled}
              onChange={(align) => onChange({ ...block, align })}
            />
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Link (optional)</Label>
              <Input
                value={block.url ?? ""}
                disabled={disabled}
                placeholder="https://…"
                onChange={(e) =>
                  onChange({ ...block, url: e.target.value || undefined })
                }
              />
            </div>
          </div>
        </div>
      );
    }
    case "divider":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <ColorField
            label="Colour"
            value={block.color}
            disabled={disabled}
            onChange={(color) => onChange({ ...block, color })}
          />
          <NumberField
            label="Thickness (px)"
            value={block.thickness}
            min={1}
            max={6}
            disabled={disabled}
            onChange={(thickness) => onChange({ ...block, thickness })}
          />
          <NumberField
            label="Space around (px)"
            value={block.spacing}
            min={0}
            max={48}
            disabled={disabled}
            onChange={(spacing) => onChange({ ...block, spacing })}
          />
        </div>
      );
    case "spacer":
      return (
        <NumberField
          label="Height (px)"
          value={block.height}
          min={4}
          max={96}
          disabled={disabled}
          onChange={(height) => onChange({ ...block, height })}
        />
      );
  }
}

const summary = (b: Block) =>
  b.type === "heading" || b.type === "text"
    ? b.text.en || b.text.ar
    : b.type === "button"
      ? b.label.en || b.label.ar
      : b.type === "image"
        ? b.src.kind === "logo"
          ? LOGOS[b.src.logo]
          : "Uploaded image"
        : "";

export function TemplateStudio({
  template,
  versions,
  sections,
  images: initialImages,
  initialShared,
  owners,
}: {
  template: TemplateDetail;
  versions: TemplateVersionRow[];
  sections: { id: string; name: string }[];
  images: { id: string; width: number; height: number }[];
  initialShared: Record<string, Section[]>;
  owners: OwnerOption[];
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [uploading, setUploading] = useState(false);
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
  const [images, setImages] = useState(initialImages);
  const [shared, setShared] = useState(initialShared);
  const [open, setOpen] = useState<string | null>(null);
  const [lang, setLang] = useState<"en" | "ar" | "both">("en");
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [copyOwner, setCopyOwner] = useState(owners[0]?.value ?? "");
  const [copyName, setCopyName] = useState(`${template.name} (copy)`);
  const canEdit = template.abilities.edit;
  const canPublish =
    template.abilities.publish && template.status !== "archived";
  const design = content.design;
  const isSection = content.purpose === "section";

  const update = (patch: Partial<Content>) => {
    setContent((c) => ({ ...c, ...patch }));
    setDirty(true);
  };
  const updateDesign = (change: (d: Design) => Design) => {
    if (!design) return;
    update({ design: change(design) });
  };
  const updateSection = (id: string, change: (s: Section) => Section) =>
    updateDesign((d) => ({
      ...d,
      sections: d.sections.map((s) => (s.id === id ? change(s) : s)),
    }));
  const moveSection = (index: number, delta: number) =>
    updateDesign((d) => {
      const next = [...d.sections];
      const [item] = next.splice(index, 1);
      next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item);
      return { ...d, sections: next };
    });
  const updateBlock = (
    sectionId: string,
    blockId: string,
    change: (b: Block) => Block | null
  ) =>
    updateSection(sectionId, (s) =>
      "blocks" in s
        ? {
            ...s,
            blocks: s.blocks.flatMap((b) => {
              if (b.id !== blockId) return [b];
              const next = change(b);
              return next ? [next] : [];
            }),
          }
        : s
    );
  const moveBlock = (sectionId: string, index: number, delta: number) =>
    updateSection(sectionId, (s) => {
      if (!("blocks" in s)) return s;
      const next = [...s.blocks];
      const [item] = next.splice(index, 1);
      next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, item);
      return { ...s, blocks: next };
    });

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
    const valuesAr = {
      ...SAMPLE_VALUES,
      recipientName: "سارة البلوشية",
      committeeName: "اللجنة الإعلامية",
    };
    if (design)
      return renderDesign(design, {
        language: lang,
        subject:
          lang === "ar"
            ? content.subjectAr
            : content.subjectEn || content.subjectAr,
        values: SAMPLE_VALUES,
        valuesAr,
        assetOrigin: "",
        unsubscribeUrl: isSection ? null : "https://example.org/unsubscribe",
        shared,
      }).html;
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
    ).html;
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

  const upload = async (file: File) => {
    // A server action accepts 4 MB; the server allows 3.5 MB (lib/email/images.ts).
    if (file.size > 3.5 * 1024 * 1024) {
      toast.error("Choose a PNG or JPEG image of at most 3.5 MB.");
      return null;
    }
    setUploading(true);
    const form = new FormData();
    form.set("image", file);
    const result = await uploadStudioImageAction(
      template.committeeId,
      form
    ).catch(() => null);
    setUploading(false);
    if (result?.code === "SUCCESS" && result.id) {
      setImages((list) => [{ id: result.id!, width: 0, height: 0 }, ...list]);
      toast.success(result.message);
      return result.id;
    }
    toast.error(
      result?.message ?? "The image could not be uploaded. Try again."
    );
    return null;
  };

  const addShared = (role: "header" | "footer", templateId: string) => {
    if (!templateId) return;
    updateDesign((d) => ({
      ...d,
      sections:
        role === "header"
          ? [{ id: newId("s"), role, shared: templateId }, ...d.sections]
          : [...d.sections, { id: newId("s"), role, shared: templateId }],
    }));
    if (!shared[templateId])
      void sharedSectionsAction([templateId]).then((more) =>
        setShared((current) => ({ ...current, ...more }))
      );
  };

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
      <span className="text-sm text-muted-foreground">
        {template.committee
          ? template.team
            ? `${template.committee} → ${template.team}`
            : template.committee
          : "The Society"}
      </span>
    </div>
  );

  return (
    <section aria-labelledby="studio-title" className="flex flex-col gap-6">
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

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,640px)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>
                The subject may use fields such as {"{{eventName}}"}.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-3 md:grid-cols-2">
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
                    className={select}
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
            </CardContent>
          </Card>

          {design ? (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>Style</CardTitle>
                  <CardDescription>
                    Fonts are safe for every mail app; Arabic always falls back
                    to Tahoma.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">Font</Label>
                    <select
                      className={select}
                      value={design.theme.font}
                      disabled={!canEdit}
                      onChange={(e) =>
                        updateDesign((d) => ({
                          ...d,
                          theme: {
                            ...d.theme,
                            font: e.target.value as keyof typeof FONTS,
                          },
                        }))
                      }
                    >
                      <option value="system">Modern (system)</option>
                      <option value="sans">Clean (Arial)</option>
                      <option value="serif">Classic (Georgia)</option>
                      <option value="arabic">Arabic-first (Tahoma)</option>
                    </select>
                  </div>
                  <NumberField
                    label="Text size (px)"
                    value={design.theme.fontSize}
                    min={12}
                    max={20}
                    disabled={!canEdit}
                    onChange={(fontSize) =>
                      updateDesign((d) => ({
                        ...d,
                        theme: { ...d.theme, fontSize },
                      }))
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
                        updateDesign((d) => ({
                          ...d,
                          theme: { ...d.theme, [key]: value },
                        }))
                      }
                    />
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Layout</CardTitle>
                  <CardDescription>
                    Headers and footers appear once; with both languages the
                    body appears in English, then Arabic.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {design.sections.map((s, si) => (
                    <div key={s.id} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="Section role"
                          className={`${select} w-auto`}
                          value={s.role}
                          disabled={!canEdit || "shared" in s}
                          onChange={(e) =>
                            updateSection(s.id, (x) => ({
                              ...x,
                              role: e.target.value as "header",
                            }))
                          }
                        >
                          <option value="header">Header</option>
                          <option value="body">Body</option>
                          <option value="footer">Footer</option>
                        </select>
                        {"shared" in s ? (
                          <Badge variant="outline">
                            Shared:{" "}
                            {sections.find((x) => x.id === s.shared)?.name ??
                              "unavailable"}
                          </Badge>
                        ) : null}
                        <div className="ms-auto flex gap-1">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label="Move section up"
                            disabled={!canEdit || si === 0}
                            onClick={() => moveSection(si, -1)}
                          >
                            <ArrowUp aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label="Move section down"
                            disabled={
                              !canEdit || si === design.sections.length - 1
                            }
                            onClick={() => moveSection(si, 1)}
                          >
                            <ArrowDown aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label="Remove section"
                            disabled={!canEdit}
                            onClick={() =>
                              updateDesign((d) => ({
                                ...d,
                                sections: d.sections.filter(
                                  (x) => x.id !== s.id
                                ),
                              }))
                            }
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                      {"blocks" in s ? (
                        <div className="mt-3 flex flex-col gap-3">
                          <div className="grid gap-3 sm:grid-cols-2">
                            <ColorField
                              label="Section background"
                              value={s.background}
                              optional
                              disabled={!canEdit}
                              onChange={(background) =>
                                updateSection(s.id, (x) => ({
                                  ...x,
                                  background,
                                }))
                              }
                            />
                            <NumberField
                              label="Padding (px)"
                              value={s.padding}
                              min={0}
                              max={64}
                              disabled={!canEdit}
                              onChange={(padding) =>
                                updateSection(s.id, (x) => ({ ...x, padding }))
                              }
                            />
                          </div>
                          {s.blocks.map((b, bi) => (
                            <div
                              key={b.id}
                              className="rounded-md border bg-muted/30"
                            >
                              <div className="flex items-center gap-2 p-2">
                                <button
                                  type="button"
                                  className="flex min-w-0 flex-1 items-center gap-2 text-start"
                                  aria-expanded={open === b.id}
                                  onClick={() =>
                                    setOpen(open === b.id ? null : b.id)
                                  }
                                >
                                  <Badge variant="secondary">
                                    {BLOCK_LABELS[b.type]}
                                  </Badge>
                                  <span className="truncate text-sm text-muted-foreground">
                                    {summary(b)}
                                  </span>
                                </button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  aria-label="Move block up"
                                  disabled={!canEdit || bi === 0}
                                  onClick={() => moveBlock(s.id, bi, -1)}
                                >
                                  <ArrowUp aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  aria-label="Move block down"
                                  disabled={
                                    !canEdit || bi === s.blocks.length - 1
                                  }
                                  onClick={() => moveBlock(s.id, bi, 1)}
                                >
                                  <ArrowDown aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  aria-label="Duplicate block"
                                  disabled={!canEdit}
                                  onClick={() =>
                                    updateSection(s.id, (x) =>
                                      "blocks" in x
                                        ? {
                                            ...x,
                                            blocks: [
                                              ...x.blocks.slice(0, bi + 1),
                                              { ...b, id: newId("b") },
                                              ...x.blocks.slice(bi + 1),
                                            ],
                                          }
                                        : x
                                    )
                                  }
                                >
                                  <Copy aria-hidden="true" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  aria-label="Remove block"
                                  disabled={!canEdit}
                                  onClick={() =>
                                    updateBlock(s.id, b.id, () => null)
                                  }
                                >
                                  <Trash2 aria-hidden="true" />
                                </Button>
                              </div>
                              {open === b.id ? (
                                <div className="border-t p-3">
                                  <BlockEditor
                                    block={b}
                                    disabled={!canEdit}
                                    images={images}
                                    uploading={uploading}
                                    onUpload={upload}
                                    onChange={(next) =>
                                      updateBlock(s.id, b.id, () => next)
                                    }
                                  />
                                </div>
                              ) : null}
                            </div>
                          ))}
                          {canEdit ? (
                            <div className="flex flex-wrap gap-2">
                              {(Object.keys(BLOCK_LABELS) as BlockType[]).map(
                                (type) => (
                                  <Button
                                    key={type}
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      const block = newBlock(type);
                                      updateSection(s.id, (x) =>
                                        "blocks" in x
                                          ? {
                                              ...x,
                                              blocks: [...x.blocks, block],
                                            }
                                          : x
                                      );
                                      setOpen(block.id);
                                    }}
                                  >
                                    <Plus
                                      data-icon="inline-start"
                                      aria-hidden="true"
                                    />
                                    {BLOCK_LABELS[type]}
                                  </Button>
                                )
                              )}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {canEdit ? (
                    <div className="flex flex-col gap-3 rounded-lg border border-dashed p-3">
                      <div className="flex flex-wrap gap-2">
                        {(["header", "body", "footer"] as const).map((role) => (
                          <Button
                            key={role}
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              updateDesign((d) => ({
                                ...d,
                                sections: [
                                  ...d.sections,
                                  {
                                    id: newId("s"),
                                    role,
                                    padding: 24,
                                    blocks: [],
                                  },
                                ],
                              }))
                            }
                          >
                            <Plus data-icon="inline-start" aria-hidden="true" />
                            {role === "header"
                              ? "Header"
                              : role === "body"
                                ? "Body section"
                                : "Footer"}
                          </Button>
                        ))}
                      </div>
                      {!isSection && sections.length ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                          {(["header", "footer"] as const).map((role) => (
                            <div key={role} className="flex flex-col gap-1">
                              <Label className="text-xs">
                                Reusable{" "}
                                {role === "header" ? "header" : "footer"}
                              </Label>
                              <select
                                className={select}
                                value=""
                                onChange={(e) =>
                                  addShared(role, e.target.value)
                                }
                              >
                                <option value="">
                                  Insert a published one…
                                </option>
                                {sections.map((x) => (
                                  <option key={x.id} value={x.id}>
                                    {x.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Message</CardTitle>
                <CardDescription>
                  A plain template: **bold**, *italic*, # headings, - lists,
                  [links](https://…) and {"{{name}}"}.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <LocalizedField
                  label="Message"
                  multiline
                  value={{ en: content.bodyEn, ar: content.bodyAr }}
                  disabled={!canEdit}
                  onChange={(v) => update({ bodyEn: v.en, bodyAr: v.ar })}
                />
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
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Dynamic fields</CardTitle>
              <CardDescription>
                Copy a field into any text. When a campaign or certificate
                cannot supply a field this template uses, sending is refused
                with a warning instead of showing a broken placeholder.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {(Object.keys(FIELDS) as FieldKey[]).map((key) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={usedFields.includes(key) ? "default" : "outline"}
                  title={FIELDS[key]}
                  onClick={() => {
                    void navigator.clipboard?.writeText(`{{${key}}}`);
                    toast.message(`Copied {{${key}}}`);
                  }}
                >
                  {`{{${key}}}`}
                </Button>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Copy and history</CardTitle>
              <CardDescription>
                Each publication is kept. Restoring one puts it back in the
                draft; emails already sent are never changed.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {owners.length ? (
                <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="copy-name">Name of the copy</Label>
                    <Input
                      id="copy-name"
                      value={copyName}
                      maxLength={120}
                      onChange={(e) => setCopyName(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="copy-owner">Owner</Label>
                    <select
                      id="copy-owner"
                      className={select}
                      value={copyOwner}
                      onChange={(e) => setCopyOwner(e.target.value)}
                    >
                      {owners.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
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
              {versions.length ? (
                <ul className="flex flex-col gap-2">
                  {versions.map((v) => (
                    <li
                      key={v.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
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
                            dirty
                              ? "Save or discard your changes first"
                              : undefined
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
                          Restore into the draft
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Not published yet.
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Eye aria-hidden="true" className="size-4" />
                Preview
              </CardTitle>
              <CardDescription>
                With sample values for the fields.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {(["en", "ar", "both"] as const).map((l) => (
                  <Button
                    key={l}
                    type="button"
                    size="sm"
                    variant={lang === l ? "default" : "outline"}
                    onClick={() => setLang(l)}
                  >
                    {l === "en" ? "English" : l === "ar" ? "العربية" : "Both"}
                  </Button>
                ))}
                <div className="ms-auto flex gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant={device === "desktop" ? "default" : "outline"}
                    aria-label="Desktop preview"
                    onClick={() => setDevice("desktop")}
                  >
                    <Monitor aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant={device === "mobile" ? "default" : "outline"}
                    aria-label="Phone preview"
                    onClick={() => setDevice("mobile")}
                  >
                    <Smartphone aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <div className="flex justify-center rounded-md border bg-muted/40 p-2">
                <iframe
                  title="Email preview"
                  srcDoc={preview}
                  sandbox=""
                  className="h-[720px] rounded border bg-white"
                  style={{ width: device === "mobile" ? 375 : "100%" }}
                />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  );
}
