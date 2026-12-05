"use client";
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Trash2,
  Unlock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MediaGrid,
  MediaPickerDialog,
  type UploadOwner,
} from "@/components/admin/media/media-picker";
import type { PickedImage } from "@/lib/media/types";
import {
  FIELDS,
  FONTS,
  FONT_FAMILIES,
  LOGOS,
  LOGO_IDS,
  POLYGONS,
  type Background,
  type Design,
  type DesignElement,
  type FontFamily,
  type LogoId,
} from "@/lib/certificates/design";
import {
  PALETTE,
  fieldItem,
  type PaletteItem,
} from "@/lib/certificates/palette";

// The studio's sidebar (elements, fields, layers) and properties panel (ADR 0033).

const ITEM_MIME = "application/x-certificate-item";

function ItemPreview({ item }: { item: PaletteItem }) {
  const p = item.preview;
  if (p.kind === "logo")
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`/certificates/logos/${LOGOS[p.src].file}`}
        alt=""
        className="h-8 max-w-full object-contain"
      />
    );
  if (p.kind === "text")
    return (
      <span
        className="truncate"
        style={{
          fontFamily: `"${p.font}", "Noto Naskh Arabic"`,
          fontSize: p.size,
          fontWeight: p.bold ? 700 : 400,
        }}
      >
        {p.sample}
      </span>
    );
  if (p.kind === "field")
    return <code className="truncate text-xs">{`{{${p.key}}}`}</code>;
  if (p.kind === "frame")
    return (
      <span className="h-7 w-10 rounded-sm border-2 border-double border-amber-600" />
    );
  if (p.polygon) {
    const pts = POLYGONS[p.polygon].points;
    const d =
      pts.reduce(
        (acc, v, i) =>
          acc + (i % 2 ? `${v * 28} ` : `${i ? "L" : "M"}${v * 28},`),
        ""
      ) + (POLYGONS[p.polygon].closed ? "Z" : "");
    return (
      <svg width="28" height="28" viewBox="-2 -2 32 32" aria-hidden>
        <path
          d={d}
          fill={POLYGONS[p.polygon].closed ? "#b8860b" : "none"}
          stroke="#b8860b"
          strokeWidth="2"
        />
      </svg>
    );
  }
  if (p.shape === "line") return <span className="h-0.5 w-10 bg-foreground" />;
  return (
    <span
      className={`h-6 w-9 bg-indigo-200 ${p.shape === "ellipse" ? "rounded-full" : p.shape === "rounded" ? "rounded-md" : ""}`}
    />
  );
}

export function Palette({
  onAdd,
  disabled,
}: {
  onAdd: (item: PaletteItem) => void;
  disabled: boolean;
}) {
  const groups = [
    ...PALETTE,
    {
      id: "fields",
      label: "Dynamic fields",
      items: FIELDS.map(([key, label]) => fieldItem(key, label)),
    },
  ];
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">
        Drag an item onto the certificate, or click it to add it in the middle.
      </p>
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label} className="grid gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {group.label}
          </h3>
          <div
            className={
              group.id === "fields" || group.id === "text"
                ? "grid gap-1.5"
                : "grid grid-cols-3 gap-1.5"
            }
          >
            {group.items.map((item) => (
              <button
                key={item.id}
                type="button"
                draggable={!disabled}
                disabled={disabled}
                title={item.label}
                aria-label={`Add ${item.label}`}
                onDragStart={(ev) => {
                  ev.dataTransfer.setData(ITEM_MIME, item.id);
                  ev.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => onAdd(item)}
                className={`flex min-h-12 items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-left text-xs hover:border-primary hover:bg-muted disabled:opacity-50 ${
                  group.id === "fields" || group.id === "text"
                    ? "justify-between"
                    : "flex-col justify-center text-center"
                }`}
              >
                <ItemPreview item={item} />
                <span className="line-clamp-2 text-[11px] leading-tight text-muted-foreground">
                  {item.label}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function findPaletteItem(id: string): PaletteItem | null {
  for (const g of PALETTE) for (const i of g.items) if (i.id === id) return i;
  const field = FIELDS.find(([key]) => `field-${key}` === id);
  return field ? fieldItem(field[0], field[1]) : null;
}

export function elementLabel(e: DesignElement) {
  if (e.name) return e.name;
  if (e.type === "text") return e.text.slice(0, 40) || "Text";
  if (e.type === "image") return LOGOS[e.src].label;
  if (e.type === "media") return "Image";
  return {
    rect: "Rectangle",
    ellipse: "Ellipse",
    polygon: "Shape",
    line: "Line",
    qr: "Verification QR",
  }[e.type];
}

export function Layers({
  design,
  selectedId,
  onSelect,
  onPatch,
  onMove,
  disabled,
}: {
  design: Design;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPatch: (id: string, patch: Partial<DesignElement>) => void;
  onMove: (id: string, to: "up" | "down") => void;
  disabled: boolean;
}) {
  const items = [...design.elements].reverse();
  return (
    <div className="grid gap-1" role="list" aria-label="Layers, top first">
      {items.length === 0 && (
        <p className="text-xs text-muted-foreground">No elements yet.</p>
      )}
      {items.map((e) => (
        <div
          key={e.id}
          role="listitem"
          className={`flex items-center gap-1 rounded-md border px-1.5 py-1 text-xs ${e.id === selectedId ? "border-primary bg-primary/5" : ""}`}
        >
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left"
            onClick={() => onSelect(e.id)}
            dir="auto"
          >
            {elementLabel(e)}
          </button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6"
            disabled={disabled}
            aria-label={e.hidden ? "Show" : "Hide"}
            onClick={() => onPatch(e.id, { hidden: !e.hidden })}
          >
            {e.hidden ? (
              <EyeOff className="size-3.5" />
            ) : (
              <Eye className="size-3.5" />
            )}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6"
            disabled={disabled}
            aria-label={e.locked ? "Unlock" : "Lock"}
            onClick={() => onPatch(e.id, { locked: !e.locked })}
          >
            {e.locked ? (
              <Lock className="size-3.5" />
            ) : (
              <Unlock className="size-3.5" />
            )}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6"
            disabled={disabled}
            aria-label="Move up"
            onClick={() => onMove(e.id, "up")}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-6"
            disabled={disabled}
            aria-label="Move down"
            onClick={() => onMove(e.id, "down")}
          >
            <ArrowDown className="size-3.5" />
          </Button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
// Properties
// ------------------------------------------------------------------------------------------------
function Num({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        className="h-8"
        value={Number.isFinite(value) ? Math.round(value * 100) / 100 : 0}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v))
            onChange(
              min !== undefined
                ? Math.max(min, max !== undefined ? Math.min(max, v) : v)
                : v
            );
        }}
      />
    </div>
  );
}

function ColorField({
  id,
  label,
  value,
  onChange,
  allowNone,
  disabled,
}: {
  id: string;
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  allowNone?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <div className="flex items-center gap-1.5">
        <input
          id={id}
          type="color"
          className="h-8 w-10 cursor-pointer rounded border bg-background p-0.5"
          value={value ?? "#ffffff"}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="font-mono text-[11px] text-muted-foreground">
          {value ?? "none"}
        </span>
        {allowNone && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={disabled || value === null}
            onClick={() => onChange(null)}
          >
            None
          </Button>
        )}
      </div>
    </div>
  );
}

const SELECT = "h-8 w-full rounded-md border bg-background px-2 text-sm";

export function Properties({
  element,
  onPatch,
  onDuplicate,
  onDelete,
  onOrder,
  disabled,
  mediaOwners = [],
}: {
  element: DesignElement;
  onPatch: (patch: Partial<DesignElement>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onOrder: (to: "front" | "back" | "up" | "down") => void;
  disabled: boolean;
  mediaOwners?: UploadOwner[];
}) {
  const [replacing, setReplacing] = useState(false);
  const e = element;
  const p = (patch: Record<string, unknown>) =>
    onPatch(patch as Partial<DesignElement>);
  const d = disabled || Boolean(e.locked);
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <Label htmlFor="el-name" className="text-xs">
          Name
        </Label>
        <Input
          id="el-name"
          className="h-8"
          value={e.name ?? ""}
          placeholder={elementLabel(e)}
          maxLength={60}
          disabled={disabled}
          onChange={(ev) => p({ name: ev.target.value || undefined })}
        />
      </div>
      {e.type === "text" && (
        <>
          <div className="grid gap-1">
            <Label htmlFor="el-text" className="text-xs">
              Text
            </Label>
            <textarea
              id="el-text"
              dir="auto"
              rows={3}
              maxLength={2000}
              className="rounded-md border bg-background p-2 text-sm"
              value={e.text}
              disabled={d}
              onChange={(ev) => p({ text: ev.target.value })}
            />
            <select
              aria-label="Insert a field"
              className={SELECT}
              value=""
              disabled={d}
              onChange={(ev) => {
                if (ev.target.value)
                  p({
                    text: `${e.text}${e.text && !e.text.endsWith(" ") ? " " : ""}{{${ev.target.value}}}`,
                  });
              }}
            >
              <option value="">Insert a field…</option>
              {FIELDS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="el-font" className="text-xs">
              Font
            </Label>
            <select
              id="el-font"
              className={SELECT}
              value={e.fontFamily}
              disabled={d}
              onChange={(ev) =>
                p({ fontFamily: ev.target.value as FontFamily })
              }
            >
              {FONT_FAMILIES.map((f) => (
                <option key={f} value={f}>
                  {FONTS[f].label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Num
              id="el-size"
              label="Size"
              value={e.fontSize}
              min={4}
              max={300}
              onChange={(v) => p({ fontSize: v })}
              disabled={d}
            />
            <ColorField
              id="el-color"
              label="Colour"
              value={e.fill}
              onChange={(v) => p({ fill: v ?? "#111827" })}
              disabled={d}
            />
            <Num
              id="el-lh"
              label="Line height"
              value={e.lineHeight}
              min={0.8}
              max={3}
              step={0.05}
              onChange={(v) => p({ lineHeight: v })}
              disabled={d}
            />
            <Num
              id="el-ls"
              label="Letter spacing"
              value={e.letterSpacing}
              min={-5}
              max={40}
              step={0.5}
              onChange={(v) => p({ letterSpacing: v })}
              disabled={d || e.direction === "rtl"}
            />
          </div>
          {e.direction === "rtl" && (
            <p className="text-[11px] text-muted-foreground">
              Arabic letters stay joined: letter spacing applies to
              left-to-right text only.
            </p>
          )}
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Text style"
          >
            <Button
              type="button"
              size="sm"
              variant={e.bold ? "default" : "outline"}
              disabled={d}
              aria-pressed={e.bold}
              onClick={() => p({ bold: !e.bold })}
            >
              Bold
            </Button>
            <Button
              type="button"
              size="sm"
              variant={e.underline ? "default" : "outline"}
              disabled={d}
              aria-pressed={e.underline}
              onClick={() => p({ underline: !e.underline })}
            >
              Underline
            </Button>
            {(["left", "center", "right"] as const).map((a) => (
              <Button
                key={a}
                type="button"
                size="sm"
                variant={e.align === a ? "default" : "outline"}
                disabled={d}
                aria-pressed={e.align === a}
                onClick={() => p({ align: a })}
              >
                {a[0].toUpperCase() + a.slice(1)}
              </Button>
            ))}
          </div>
          <div className="flex gap-1.5" role="group" aria-label="Direction">
            <Button
              type="button"
              size="sm"
              variant={e.direction === "ltr" ? "default" : "outline"}
              disabled={d}
              onClick={() => p({ direction: "ltr" })}
            >
              Left to right
            </Button>
            <Button
              type="button"
              size="sm"
              variant={e.direction === "rtl" ? "default" : "outline"}
              disabled={d}
              onClick={() =>
                p({
                  direction: "rtl",
                  letterSpacing: 0,
                  ...(e.align === "left" ? { align: "right" } : {}),
                })
              }
            >
              Right to left
            </Button>
          </div>
        </>
      )}
      {e.type === "media" && (
        <div className="grid gap-1.5">
          <span className="text-xs font-medium">Library image</span>
          <div className="flex h-24 items-center justify-center rounded-md border bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:12px_12px] p-1">
            {/* eslint-disable-next-line @next/next/no-img-element -- the chosen image */}
            <img
              src={e.asset.url}
              alt=""
              className="max-h-full max-w-full object-contain"
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={d}
            onClick={() => setReplacing(true)}
          >
            Replace image
          </Button>
          <MediaPickerDialog
            open={replacing}
            onClose={() => setReplacing(false)}
            owners={mediaOwners}
            showBuiltIn={false}
            printable
            title="Replace the image"
            onInsert={(picked) => {
              if (picked.kind !== "asset") return;
              const a = picked.asset;
              p({
                asset: { id: a.id, url: a.url },
                height: (e.width * a.height) / a.width,
              });
            }}
          />
        </div>
      )}
      {e.type === "image" && (
        <div className="grid gap-1">
          <Label htmlFor="el-logo" className="text-xs">
            Logo
          </Label>
          <select
            id="el-logo"
            className={SELECT}
            value={e.src}
            disabled={d}
            onChange={(ev) => {
              const src = ev.target.value as LogoId;
              p({ src, height: e.width / LOGOS[src].ratio });
            }}
          >
            {LOGO_IDS.map((id) => (
              <option key={id} value={id}>
                {LOGOS[id].label}
              </option>
            ))}
          </select>
          {e.src === "college-of-engineering-emblem" && e.width > 120 && (
            <p className="text-[11px] text-amber-700">
              This emblem file is small (200 px); it may look soft above about
              120 points wide.
            </p>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Num
          id="el-x"
          label="X"
          value={e.x}
          onChange={(v) => p({ x: v })}
          disabled={d}
        />
        <Num
          id="el-y"
          label="Y"
          value={e.y}
          onChange={(v) => p({ y: v })}
          disabled={d}
        />
        {"width" in e && (
          <Num
            id="el-w"
            label={e.type === "line" ? "Length" : "Width"}
            value={e.width}
            min={1}
            max={3000}
            onChange={(v) =>
              p(
                e.type === "image"
                  ? { width: v, height: v / LOGOS[e.src].ratio }
                  : e.type === "media"
                    ? { width: v, height: (v * e.height) / e.width }
                    : { width: v }
              )
            }
            disabled={d}
          />
        )}
        {"height" in e && e.type !== "image" && (
          <Num
            id="el-h"
            label="Height"
            value={e.height}
            min={1}
            max={3000}
            onChange={(v) => p({ height: v })}
            disabled={d}
          />
        )}
        {e.type === "qr" && (
          <Num
            id="el-qs"
            label="Size"
            value={e.size}
            min={24}
            max={600}
            onChange={(v) => p({ size: v })}
            disabled={d}
          />
        )}
        <Num
          id="el-rot"
          label="Rotation"
          value={e.rotation}
          min={-360}
          max={360}
          onChange={(v) => p({ rotation: v })}
          disabled={d}
        />
        <Num
          id="el-op"
          label="Opacity %"
          value={Math.round(e.opacity * 100)}
          min={0}
          max={100}
          onChange={(v) => p({ opacity: v / 100 })}
          disabled={d}
        />
      </div>
      {(e.type === "rect" || e.type === "ellipse" || e.type === "polygon") && (
        <div className="grid grid-cols-2 gap-2">
          {(e.type !== "polygon" || e.closed) && (
            <ColorField
              id="el-fill"
              label="Fill"
              value={e.fill}
              allowNone
              onChange={(v) => p({ fill: v })}
              disabled={d}
            />
          )}
          <ColorField
            id="el-stroke"
            label="Border"
            value={e.stroke}
            allowNone
            onChange={(v) =>
              p({
                stroke: v,
                strokeWidth: v && !e.strokeWidth ? 1 : e.strokeWidth,
              })
            }
            disabled={d}
          />
          <Num
            id="el-sw"
            label="Border width"
            value={e.strokeWidth}
            min={0}
            max={60}
            step={0.25}
            onChange={(v) => p({ strokeWidth: v })}
            disabled={d}
          />
          {e.type === "rect" && (
            <Num
              id="el-cr"
              label="Corner radius"
              value={e.cornerRadius}
              min={0}
              max={500}
              onChange={(v) => p({ cornerRadius: v })}
              disabled={d}
            />
          )}
        </div>
      )}
      {(e.type === "rect" || e.type === "line") && (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={e.dash}
            disabled={d}
            onChange={(ev) => p({ dash: ev.target.checked })}
          />{" "}
          Dashed
        </label>
      )}
      {e.type === "line" && (
        <div className="grid grid-cols-2 gap-2">
          <ColorField
            id="el-lc"
            label="Colour"
            value={e.stroke}
            onChange={(v) => p({ stroke: v ?? "#1f2937" })}
            disabled={d}
          />
          <Num
            id="el-lw"
            label="Thickness"
            value={e.strokeWidth}
            min={0.25}
            max={60}
            step={0.25}
            onChange={(v) => p({ strokeWidth: v })}
            disabled={d}
          />
        </div>
      )}
      {e.type === "qr" && (
        <div className="grid grid-cols-2 gap-2">
          <ColorField
            id="el-qf"
            label="Colour"
            value={e.fill}
            onChange={(v) => p({ fill: v ?? "#111827" })}
            disabled={d}
          />
          <ColorField
            id="el-qb"
            label="Background"
            value={e.background}
            allowNone
            onChange={(v) => p({ background: v })}
            disabled={d}
          />
          <p className="col-span-2 text-[11px] text-muted-foreground">
            Opens the certificate&apos;s public verification page. Keep strong
            contrast so phones can scan it.
          </p>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onOrder("front")}
        >
          Bring to front
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onOrder("back")}
        >
          Send to back
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => p({ locked: !e.locked })}
        >
          {e.locked ? (
            <Unlock className="size-4" />
          ) : (
            <Lock className="size-4" />
          )}
          {e.locked ? "Unlock" : "Lock"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={onDuplicate}
        >
          <Copy className="size-4" /> Duplicate
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-destructive"
          disabled={disabled}
          onClick={onDelete}
        >
          <Trash2 className="size-4" /> Delete
        </Button>
      </div>
    </div>
  );
}

export function PageSettings({
  design,
  onPage,
  onBackground,
  disabled,
  mediaOwners = [],
}: {
  design: Design;
  onPage: (orientation: "landscape" | "portrait") => void;
  onBackground: (patch: Partial<Background>) => void;
  disabled: boolean;
  mediaOwners?: UploadOwner[];
}) {
  const [picking, setPicking] = useState(false);
  const bg = design.background;
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <span className="text-xs font-medium">Page (A4)</span>
        <div className="flex gap-1.5">
          {(["landscape", "portrait"] as const).map((o) => (
            <Button
              key={o}
              type="button"
              size="sm"
              variant={design.page.orientation === o ? "default" : "outline"}
              disabled={disabled}
              onClick={() => onPage(o)}
            >
              {o === "landscape" ? "Landscape" : "Portrait"}
            </Button>
          ))}
        </div>
      </div>
      <ColorField
        id="bg-color"
        label="Background colour"
        value={bg.color}
        onChange={(v) => onBackground({ color: v ?? "#ffffff" })}
        disabled={disabled}
      />
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={Boolean(bg.gradient)}
          disabled={disabled}
          onChange={(ev) =>
            onBackground({
              gradient: ev.target.checked
                ? { from: bg.color, to: "#e0e7ff", angle: 90 }
                : null,
            })
          }
        />
        Gradient
      </label>
      {bg.gradient && (
        <div className="grid grid-cols-2 gap-2">
          <ColorField
            id="bg-from"
            label="From"
            value={bg.gradient.from}
            onChange={(v) =>
              onBackground({
                gradient: { ...bg.gradient!, from: v ?? "#ffffff" },
              })
            }
            disabled={disabled}
          />
          <ColorField
            id="bg-to"
            label="To"
            value={bg.gradient.to}
            onChange={(v) =>
              onBackground({
                gradient: { ...bg.gradient!, to: v ?? "#ffffff" },
              })
            }
            disabled={disabled}
          />
          <Num
            id="bg-angle"
            label="Angle"
            value={bg.gradient.angle}
            min={0}
            max={360}
            onChange={(v) =>
              onBackground({ gradient: { ...bg.gradient!, angle: v } })
            }
            disabled={disabled}
          />
        </div>
      )}
      <div className="grid gap-1.5 rounded-md border p-2">
        <span className="text-xs font-medium">Background image</span>
        <p className="text-[11px] text-muted-foreground">
          Use a design made in Canva, PowerPoint or elsewhere: export it as PNG,
          JPEG or WebP, add it to the media library (in the picker), then place
          the fields on top.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => setPicking(true)}
        >
          {bg.imageKey || bg.imageAsset
            ? "Change background image"
            : "Choose a background image"}
        </Button>
        <MediaPickerDialog
          open={picking}
          onClose={() => setPicking(false)}
          owners={mediaOwners}
          showBuiltIn={false}
          printable
          title="Choose a background image"
          onInsert={(picked) => {
            if (picked.kind !== "asset") return;
            onBackground({
              imageKey: null,
              imageAsset: { id: picked.asset.id, url: picked.asset.url },
            });
          }}
        />
        {(bg.imageKey || bg.imageAsset) && (
          <>
            <select
              aria-label="Background fit"
              className={SELECT}
              value={bg.imageFit}
              disabled={disabled}
              onChange={(ev) =>
                onBackground({
                  imageFit: ev.target.value as Background["imageFit"],
                })
              }
            >
              <option value="cover">Fill the page (crop)</option>
              <option value="contain">Fit inside the page</option>
              <option value="stretch">Stretch to the page</option>
            </select>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onBackground({ imageKey: null, imageAsset: null })}
            >
              Remove background image
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** The media library in the studio's side panel: drag an image onto the certificate, or click it. */
export function MediaPalette({
  onAdd,
  owners,
  disabled,
}: {
  onAdd: (image: PickedImage) => void;
  owners: UploadOwner[];
  disabled: boolean;
}) {
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">
        Logos, photos, frames, signatures and graphics from the shared media
        library. Drag one onto the certificate, or click it to add it in the
        middle; then move, resize, rotate and layer it like any element.
      </p>
      <MediaGrid
        compact
        printable
        owners={disabled ? [] : owners}
        onPick={disabled ? undefined : onAdd}
      />
    </div>
  );
}
