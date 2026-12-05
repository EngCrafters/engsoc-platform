"use client";

import { useState } from "react";
import {
  Braces,
  Heading,
  Image as ImageIcon,
  LayoutPanelTop,
  Minus,
  MousePointerClick,
  MoveVertical,
  PanelBottom,
  PanelTop,
  Type,
} from "lucide-react";
import { Label } from "@/components/ui/label";
import {
  MediaGrid,
  type UploadOwner,
} from "@/components/admin/media/media-picker";
import { FIELDS, type BlockType, type FieldKey } from "@/lib/email/design";
import type { PickedImage } from "@/lib/media/types";
import {
  BLOCK_LABELS,
  startStudioDrag,
  studioDrag,
  type StudioDrag,
} from "./model";
import { selectClass } from "./properties";

// The Template Studio's left panel (ADR 0043): elements, sections and fields to drag onto the
// canvas (or click to add), and the media library.

const BLOCK_ICONS: Record<BlockType, typeof Type> = {
  heading: Heading,
  text: Type,
  button: MousePointerClick,
  image: ImageIcon,
  divider: Minus,
  spacer: MoveVertical,
};

function Tile({
  label,
  icon: Icon,
  payload,
  onAdd,
  disabled,
}: {
  label: string;
  icon: typeof Type;
  payload: StudioDrag;
  onAdd: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      draggable={!disabled}
      disabled={disabled}
      onDragStart={(e) => {
        studioDrag.current = payload;
        startStudioDrag(e, payload);
      }}
      onDragEnd={() => (studioDrag.current = null)}
      onClick={onAdd}
      title={`Drag onto the email, or click to add`}
      className="flex cursor-grab flex-col items-center gap-1 rounded-md border bg-background p-2 text-xs hover:border-primary hover:bg-primary/5 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon aria-hidden="true" className="size-4" />
      {label}
    </button>
  );
}

export function Palette({
  disabled,
  isSection,
  onAddBlock,
  onAddField,
  onAddSection,
  onAddShared,
  onPickImage,
  sharedTemplates,
  owners,
}: {
  disabled: boolean;
  isSection: boolean;
  onAddBlock: (type: BlockType) => void;
  onAddField: (field: FieldKey) => void;
  onAddSection: (role: "header" | "body" | "footer") => void;
  onAddShared: (role: "header" | "footer", templateId: string) => void;
  onPickImage: (image: PickedImage) => void;
  sharedTemplates: { id: string; name: string }[];
  owners: UploadOwner[];
}) {
  const [tab, setTab] = useState<"elements" | "media">("elements");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 rounded-md border p-0.5" role="tablist">
        {(["elements", "media"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded px-2 py-1 text-xs font-medium ${tab === t ? "bg-primary text-primary-foreground" : ""}`}
          >
            {t === "elements" ? "Elements" : "Images"}
          </button>
        ))}
      </div>
      {tab === "elements" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">Content</p>
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(BLOCK_LABELS) as BlockType[]).map((type) => (
                <Tile
                  key={type}
                  label={type === "image" ? "Image" : BLOCK_LABELS[type]}
                  icon={BLOCK_ICONS[type]}
                  payload={{ kind: "new-block", type }}
                  disabled={disabled}
                  onAdd={() => onAddBlock(type)}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              Sections
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              <Tile
                label="Header"
                icon={PanelTop}
                payload={{ kind: "new-section", role: "header" }}
                disabled={disabled}
                onAdd={() => onAddSection("header")}
              />
              <Tile
                label="Body"
                icon={LayoutPanelTop}
                payload={{ kind: "new-section", role: "body" }}
                disabled={disabled}
                onAdd={() => onAddSection("body")}
              />
              <Tile
                label="Footer"
                icon={PanelBottom}
                payload={{ kind: "new-section", role: "footer" }}
                disabled={disabled}
                onAdd={() => onAddSection("footer")}
              />
            </div>
            {!isSection && sharedTemplates.length ? (
              <div className="flex flex-col gap-1.5 pt-1">
                {(["header", "footer"] as const).map((role) => (
                  <div key={role} className="flex flex-col gap-1">
                    <Label className="text-xs">Reusable {role}</Label>
                    <select
                      className={selectClass}
                      value=""
                      disabled={disabled}
                      onChange={(e) =>
                        e.target.value && onAddShared(role, e.target.value)
                      }
                    >
                      <option value="">Insert a published one…</option>
                      {sharedTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <Braces aria-hidden="true" className="size-3.5" />
              Dynamic fields
            </p>
            <p className="text-[11px] text-muted-foreground">
              Drag onto the email for a new line, click to add it to the
              selected text, or use “Insert a field” beside any text.
            </p>
            <ul className="flex flex-wrap gap-1">
              {(Object.keys(FIELDS) as FieldKey[]).map((field) => (
                <li key={field}>
                  <button
                    type="button"
                    draggable={!disabled}
                    disabled={disabled}
                    onDragStart={(e) => {
                      const payload: StudioDrag = { kind: "field", field };
                      studioDrag.current = payload;
                      startStudioDrag(e, payload);
                    }}
                    onDragEnd={() => (studioDrag.current = null)}
                    onClick={() => onAddField(field)}
                    title={`{{${field}}}`}
                    className="cursor-grab rounded-full border bg-background px-2 py-0.5 text-[11px] hover:border-primary disabled:opacity-50"
                  >
                    {FIELDS[field]}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-1.5">
          <p className="text-[11px] text-muted-foreground">
            Drag an image onto the email, or click it to replace the selected
            image (or add one).
          </p>
          <MediaGrid compact owners={owners} onPick={onPickImage} />
        </div>
      )}
    </div>
  );
}
