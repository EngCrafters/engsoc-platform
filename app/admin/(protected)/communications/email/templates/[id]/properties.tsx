"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, ImageIcon, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  MediaPickerDialog,
  type UploadOwner,
} from "@/components/admin/media/media-picker";
import {
  FIELDS,
  LOGOS,
  imageUrl,
  type Align,
  type Block,
  type FieldKey,
  type Localized,
  type Section,
} from "@/lib/email/design";
import { BLOCK_LABELS, ROLE_LABELS, imageSource } from "./model";

// The Template Studio's properties panel (ADR 0043): the selected element's settings, one column.

export const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm shadow-xs disabled:opacity-60";

const ALIGNS: [Align, string][] = [
  ["start", "Natural (left in English, right in Arabic)"],
  ["left", "Left"],
  ["center", "Centre"],
  ["right", "Right"],
];

export function ColorField({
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

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
  slider,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  onChange: (value: number) => void;
  disabled: boolean;
  slider?: boolean;
}) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <div className="flex flex-col gap-1">
      <Label className="text-xs">{label}</Label>
      <div className="flex items-center gap-2">
        {slider ? (
          <input
            type="range"
            aria-label={label}
            min={min}
            max={max}
            value={value ?? min}
            disabled={disabled}
            onChange={(e) => onChange(clamp(Number(e.target.value)))}
            className="min-w-0 flex-1"
          />
        ) : null}
        <Input
          type="number"
          min={min}
          max={max}
          value={value ?? ""}
          disabled={disabled}
          aria-label={slider ? `${label} (number)` : label}
          className={slider ? "h-8 w-20" : undefined}
          onChange={(e) => onChange(clamp(Number(e.target.value) || min))}
        />
      </div>
    </div>
  );
}

export function AlignField({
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
        className={selectClass}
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

/** A list of the fields; choosing one inserts it where the cursor was. */
export function FieldMenu({
  onInsert,
  disabled,
  available,
}: {
  onInsert: (field: FieldKey) => void;
  disabled?: boolean;
  /** Fields worth offering first (all are listed). */
  available?: FieldKey[];
}) {
  const keys = Object.keys(FIELDS) as FieldKey[];
  const ordered = available
    ? [...available, ...keys.filter((k) => !available.includes(k))]
    : keys;
  return (
    <select
      aria-label="Insert a field"
      className="h-7 rounded-md border bg-background px-1.5 text-xs"
      value=""
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value) onInsert(e.target.value as FieldKey);
      }}
    >
      <option value="">Insert a field…</option>
      {ordered.map((key) => (
        <option key={key} value={key}>
          {FIELDS[key]}
        </option>
      ))}
    </select>
  );
}

/**
 * English and Arabic, stacked; Arabic right to left. A field is inserted at the cursor of the
 * language last edited.
 */
export function LocalizedField({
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
  const refs = {
    en: useRef<HTMLInputElement & HTMLTextAreaElement>(null),
    ar: useRef<HTMLInputElement & HTMLTextAreaElement>(null),
  };
  const [last, setLast] = useState<"en" | "ar">("en");
  const Field = multiline ? Textarea : Input;
  const insert = (field: FieldKey) => {
    const element = refs[last].current;
    const text = value[last];
    const at = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? at;
    const token = `{{${field}}}`;
    onChange({ ...value, [last]: text.slice(0, at) + token + text.slice(end) });
    window.requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        <FieldMenu onInsert={insert} disabled={disabled} />
      </div>
      {(["en", "ar"] as const).map((lang) => (
        <Field
          key={lang}
          ref={refs[lang]}
          aria-label={`${label} (${lang === "en" ? "English" : "Arabic"})`}
          placeholder={lang === "en" ? "English" : "العربية"}
          dir={lang === "ar" ? "rtl" : "ltr"}
          lang={lang}
          value={value[lang]}
          disabled={disabled}
          rows={multiline ? 4 : undefined}
          onFocus={() => setLast(lang)}
          onChange={(e) => onChange({ ...value, [lang]: e.target.value })}
        />
      ))}
    </div>
  );
}

/** The current image of an image block, as a thumbnail. */
function ImagePreview({ block }: { block: Extract<Block, { type: "image" }> }) {
  const src = imageUrl(block.src, "");
  return (
    <div className="flex h-24 items-center justify-center rounded-md border bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:12px_12px] p-2">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- the chosen image
        <img
          src={src}
          alt=""
          className="max-h-full max-w-full object-contain"
        />
      ) : (
        <ImageIcon
          aria-hidden="true"
          className="size-6 text-muted-foreground"
        />
      )}
    </div>
  );
}

const imageName = (b: Extract<Block, { type: "image" }>) =>
  b.src.kind === "logo"
    ? LOGOS[b.src.logo]
    : b.src.kind === "upload"
      ? "Uploaded image"
      : "Library image";

export function BlockProperties({
  block,
  onChange,
  onMove,
  onDuplicate,
  onRemove,
  disabled,
  owners,
  canMoveUp,
  canMoveDown,
}: {
  block: Block;
  onChange: (block: Block) => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  disabled: boolean;
  owners: UploadOwner[];
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{BLOCK_LABELS[block.type]}</p>
        <div className="flex gap-0.5">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Move up"
            disabled={disabled || !canMoveUp}
            onClick={() => onMove(-1)}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Move down"
            disabled={disabled || !canMoveDown}
            onClick={() => onMove(1)}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Duplicate"
            disabled={disabled}
            onClick={onDuplicate}
          >
            <Copy aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Remove"
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </div>
      {block.type === "heading" ? (
        <>
          <LocalizedField
            label="Heading"
            value={block.text}
            disabled={disabled}
            onChange={(text) => onChange({ ...block, text })}
          />
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Level</Label>
              <select
                className={selectClass}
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
              label="Size (px)"
              value={block.size}
              min={14}
              max={40}
              disabled={disabled}
              onChange={(size) => onChange({ ...block, size })}
            />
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
        </>
      ) : block.type === "text" ? (
        <>
          <LocalizedField
            label="Text"
            multiline
            value={block.text}
            disabled={disabled}
            onChange={(text) => onChange({ ...block, text })}
          />
          <p className="text-xs text-muted-foreground">
            **bold**, *italic*, [link text](https://…) and a new line for a line
            break.
          </p>
          <div className="grid grid-cols-2 gap-3">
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
                className={selectClass}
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
        </>
      ) : block.type === "button" ? (
        <>
          <LocalizedField
            label="Label"
            value={block.label}
            disabled={disabled}
            onChange={(label) => onChange({ ...block, label })}
          />
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs" htmlFor={`url-${block.id}`}>
                Link
              </Label>
              <FieldMenu
                disabled={disabled}
                available={["eventLink", "certificateLink", "verificationLink"]}
                onInsert={(f) => onChange({ ...block, url: `{{${f}}}` })}
              />
            </div>
            <Input
              id={`url-${block.id}`}
              value={block.url}
              disabled={disabled}
              placeholder="https://… or a link field"
              onChange={(e) => onChange({ ...block, url: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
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
          </div>
          <NumberField
            label="Rounded corners (px)"
            value={block.radius}
            min={0}
            max={24}
            slider
            disabled={disabled}
            onChange={(radius) => onChange({ ...block, radius })}
          />
          <AlignField
            value={block.align}
            disabled={disabled}
            onChange={(align) => onChange({ ...block, align })}
          />
        </>
      ) : block.type === "image" ? (
        <>
          <ImagePreview block={block} />
          <p className="truncate text-xs text-muted-foreground">
            {imageName(block)}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => setPicking(true)}
          >
            <ImageIcon aria-hidden="true" data-icon="inline-start" />
            Choose image
          </Button>
          <MediaPickerDialog
            open={picking}
            onClose={() => setPicking(false)}
            owners={owners}
            onInsert={(image) => onChange({ ...block, ...imageSource(image) })}
          />
          <NumberField
            label="Width (% of the email)"
            value={block.width}
            min={10}
            max={100}
            slider
            disabled={disabled}
            onChange={(width) => onChange({ ...block, width })}
          />
          <AlignField
            value={block.align}
            disabled={disabled}
            onChange={(align) => onChange({ ...block, align })}
          />
          <LocalizedField
            label="Description for screen readers"
            value={block.alt}
            disabled={disabled}
            onChange={(alt) => onChange({ ...block, alt })}
          />
          <div className="flex flex-col gap-1">
            <Label className="text-xs" htmlFor={`img-url-${block.id}`}>
              Link (optional)
            </Label>
            <Input
              id={`img-url-${block.id}`}
              value={block.url ?? ""}
              disabled={disabled}
              placeholder="https://…"
              onChange={(e) =>
                onChange({ ...block, url: e.target.value || undefined })
              }
            />
          </div>
        </>
      ) : block.type === "divider" ? (
        <>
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
            slider
            disabled={disabled}
            onChange={(thickness) => onChange({ ...block, thickness })}
          />
          <NumberField
            label="Space around (px)"
            value={block.spacing}
            min={0}
            max={48}
            slider
            disabled={disabled}
            onChange={(spacing) => onChange({ ...block, spacing })}
          />
        </>
      ) : (
        <NumberField
          label="Height (px)"
          value={block.height}
          min={4}
          max={96}
          slider
          disabled={disabled}
          onChange={(height) => onChange({ ...block, height })}
        />
      )}
    </div>
  );
}

export function SectionProperties({
  section,
  sharedName,
  onChange,
  onRemove,
  disabled,
}: {
  section: Section;
  sharedName: string | null;
  onChange: (section: Section) => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">
          {ROLE_LABELS[section.role]} section
        </p>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Remove section"
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      {"shared" in section ? (
        <p className="text-sm text-muted-foreground">
          A reusable {section.role}: {sharedName ?? "unavailable"}. Change it in
          its own template; every template using it shows the published version.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <Label className="text-xs">Role</Label>
            <select
              className={selectClass}
              value={section.role}
              disabled={disabled}
              onChange={(e) =>
                onChange({ ...section, role: e.target.value as "header" })
              }
            >
              <option value="header">Header (once, in both languages)</option>
              <option value="body">Body (once per language)</option>
              <option value="footer">Footer (once, in both languages)</option>
            </select>
          </div>
          <ColorField
            label="Background"
            value={section.background}
            optional
            disabled={disabled}
            onChange={(background) => onChange({ ...section, background })}
          />
          <NumberField
            label="Padding (px)"
            value={section.padding}
            min={0}
            max={64}
            slider
            disabled={disabled}
            onChange={(padding) => onChange({ ...section, padding })}
          />
        </>
      )}
    </div>
  );
}
