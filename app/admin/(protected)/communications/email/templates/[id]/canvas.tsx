"use client";

import { useState } from "react";
import { GripVertical } from "lucide-react";
import { droppedImage } from "@/components/admin/media/media-picker";
import {
  renderBlockRow,
  type Block,
  type Design,
  type FieldValues,
  type Language,
  type Section,
} from "@/lib/email/design";
import { MEDIA_DRAG_TYPE } from "@/lib/media/types";
import {
  BLOCK_LABELS,
  ROLE_LABELS,
  STUDIO_DRAG_TYPE,
  fieldBlock,
  imageBlock,
  insertBlock,
  insertSection,
  moveBlock,
  moveSection,
  newBlock,
  newSection,
  readStudioDrag,
  startStudioDrag,
  studioDrag,
  type StudioDrag,
} from "./model";

// The Template Studio's canvas (ADR 0043): the email as it is sent (each block drawn by the same
// renderer as sending), grouped as the email is: headers, the body (in English, then Arabic when
// both are shown), footers. Blocks are selected by a click and dragged to reorder them, within or
// across sections; elements, fields, sections and images are dropped in from the side panels.
// Free positioning is deliberately absent: mail clients need structured layouts.

export type Selection =
  { kind: "block"; id: string } | { kind: "section"; id: string } | null;
type Drop = { sectionId: string; index: number } | null;
type SectionDrop = { index: number } | null;

const NEUTRAL = new Set<Block["type"]>(["image", "divider", "spacer"]);

const isBlockDrag = (d: StudioDrag | null) =>
  !d || d.kind === "new-block" || d.kind === "field" || d.kind === "move-block";

export function EmailCanvas({
  design,
  shared,
  sharedNames,
  view,
  device,
  values,
  valuesAr,
  selection,
  onSelect,
  onChange,
  canEdit,
}: {
  design: Design;
  shared: Record<string, Section[]>;
  sharedNames: Record<string, string>;
  view: Language | "both";
  device: "desktop" | "mobile";
  values: FieldValues;
  valuesAr: FieldValues;
  selection: Selection;
  onSelect: (selection: Selection) => void;
  onChange: (design: Design, select?: Selection) => void;
  canEdit: boolean;
}) {
  const [drop, setDrop] = useState<Drop>(null);
  const [sectionDrop, setSectionDrop] = useState<SectionDrop>(null);
  const theme = design.theme;
  const langs: Language[] = view === "both" ? ["en", "ar"] : [view];

  const accepts = (e: React.DragEvent) =>
    canEdit &&
    (e.dataTransfer.types.includes(STUDIO_DRAG_TYPE) ||
      e.dataTransfer.types.includes(MEDIA_DRAG_TYPE));

  /** Applies a block-level drop at the indicator. */
  const dropBlock = (e: React.DragEvent) => {
    // A section dropped over a block belongs to its section (bubbles up).
    if (!isBlockDrag(studioDrag.current)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = drop;
    setDrop(null);
    setSectionDrop(null);
    studioDrag.current = null;
    if (!target) return;
    const image = droppedImage(e);
    if (image) {
      const block = imageBlock(image);
      onChange(insertBlock(design, target.sectionId, target.index, block), {
        kind: "block",
        id: block.id,
      });
      return;
    }
    const payload = readStudioDrag(e);
    if (!payload) return;
    if (payload.kind === "move-block") {
      onChange(
        moveBlock(design, payload.blockId, target.sectionId, target.index),
        {
          kind: "block",
          id: payload.blockId,
        }
      );
    } else if (payload.kind === "new-block" || payload.kind === "field") {
      const block =
        payload.kind === "new-block"
          ? newBlock(payload.type)
          : fieldBlock(payload.field);
      onChange(insertBlock(design, target.sectionId, target.index, block), {
        kind: "block",
        id: block.id,
      });
    }
  };

  /** Applies a section-level drop (a new section, or one moved). */
  const dropSection = (e: React.DragEvent) => {
    const target = sectionDrop;
    const payload = readStudioDrag(e);
    if (
      !payload ||
      (payload.kind !== "new-section" && payload.kind !== "move-section")
    )
      return;
    e.preventDefault();
    setSectionDrop(null);
    setDrop(null);
    studioDrag.current = null;
    const index = target?.index ?? design.sections.length;
    if (payload.kind === "new-section") {
      const section = newSection(payload.role);
      onChange(insertSection(design, index, section), {
        kind: "section",
        id: section.id,
      });
    } else
      onChange(moveSection(design, payload.sectionId, index), {
        kind: "section",
        id: payload.sectionId,
      });
  };

  // Images, dividers and spacers have no language: once, even with both languages.
  const rows = (block: Block, list: Language[]) =>
    (NEUTRAL.has(block.type) ? list.slice(0, 1) : list)
      .map((lang) =>
        renderBlockRow(
          block,
          lang,
          theme,
          lang === "ar" ? valuesAr : values,
          ""
        )
      )
      .join("");

  const renderBlocks = (
    section: Extract<Section, { blocks: Block[] }>,
    list: Language[],
    copy: string
  ) => {
    const indicator = (index: number) =>
      drop && drop.sectionId === section.id && drop.index === index ? (
        <div
          aria-hidden="true"
          className="relative z-10 -my-px h-0.5 rounded bg-primary shadow-[0_0_0_2px_rgba(59,130,246,0.3)]"
        />
      ) : null;
    return (
      <div
        className="flex min-h-10 flex-col"
        onDragOver={(e) => {
          if (!accepts(e) || !isBlockDrag(studioDrag.current)) return;
          e.preventDefault();
          if (e.target === e.currentTarget)
            setDrop({ sectionId: section.id, index: section.blocks.length });
        }}
        onDrop={dropBlock}
      >
        {section.blocks.map((block, index) => {
          const html = rows(block, list);
          const selected =
            selection?.kind === "block" && selection.id === block.id;
          return (
            <div key={`${copy}-${block.id}`}>
              {indicator(index)}
              <div
                role="button"
                tabIndex={0}
                aria-label={`${BLOCK_LABELS[block.type]} block`}
                aria-pressed={selected}
                draggable={canEdit}
                onDragStart={(e) => {
                  e.stopPropagation();
                  const payload: StudioDrag = {
                    kind: "move-block",
                    blockId: block.id,
                  };
                  studioDrag.current = payload;
                  startStudioDrag(e, payload);
                }}
                onDragEnd={() => {
                  studioDrag.current = null;
                  setDrop(null);
                }}
                onDragOver={(e) => {
                  if (!accepts(e) || !isBlockDrag(studioDrag.current)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY > r.top + r.height / 2;
                  setDrop({
                    sectionId: section.id,
                    index: index + (after ? 1 : 0),
                  });
                }}
                onDrop={dropBlock}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect({ kind: "block", id: block.id });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect({ kind: "block", id: block.id });
                  }
                }}
                className={`group relative cursor-pointer rounded-sm outline-none ${
                  selected
                    ? "ring-2 ring-primary"
                    : "hover:ring-1 hover:ring-primary/50 focus-visible:ring-2 focus-visible:ring-primary/60"
                } ${canEdit ? "active:cursor-grabbing" : ""}`}
              >
                <span
                  className={`pointer-events-none absolute -top-2.5 left-1 z-10 rounded bg-primary px-1.5 text-[10px] font-medium text-primary-foreground ${
                    selected
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100"
                  }`}
                >
                  {canEdit ? (
                    <GripVertical
                      aria-hidden="true"
                      className="me-0.5 inline size-3"
                    />
                  ) : null}
                  {BLOCK_LABELS[block.type]}
                </span>
                {html ? (
                  <table
                    role="presentation"
                    width="100%"
                    cellSpacing={0}
                    cellPadding={0}
                    className="pointer-events-none"
                  >
                    {/* The email renderer's own escaped output (lib/email/design.ts). */}
                    <tbody dangerouslySetInnerHTML={{ __html: html }} />
                  </table>
                ) : (
                  <p className="pointer-events-none py-2 text-center text-xs text-muted-foreground italic">
                    Empty {BLOCK_LABELS[block.type].toLowerCase()} in this
                    language
                  </p>
                )}
              </div>
            </div>
          );
        })}
        {indicator(section.blocks.length)}
        {!section.blocks.length ? (
          <p className="pointer-events-none rounded border border-dashed py-3 text-center text-xs text-muted-foreground">
            Drag elements here
          </p>
        ) : null}
      </div>
    );
  };

  const renderSection = (section: Section, list: Language[], copy: string) => {
    const selected =
      selection?.kind === "section" && selection.id === section.id;
    const index = design.sections.findIndex((s) => s.id === section.id);
    const shell = (
      inner: React.ReactNode,
      background: string | undefined,
      padding: number
    ) => (
      <div key={`${copy}-${section.id}`}>
        {sectionDrop?.index === index ? (
          <div aria-hidden="true" className="h-1 rounded bg-primary" />
        ) : null}
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelect({ kind: "section", id: section.id });
          }}
          onDragOver={(e) => {
            const d = studioDrag.current;
            if (
              !canEdit ||
              !d ||
              (d.kind !== "new-section" && d.kind !== "move-section")
            )
              return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            setSectionDrop({
              index: e.clientY > r.top + r.height / 2 ? index + 1 : index,
            });
          }}
          onDrop={dropSection}
          className={`group/section relative ${selected ? "outline-2 outline-offset-[-2px] outline-primary outline-dashed" : "hover:outline-1 hover:outline-offset-[-1px] hover:outline-dashed hover:outline-primary/40"}`}
          style={{ background: background ?? theme.contentBackground, padding }}
        >
          <span
            draggable={canEdit}
            onDragStart={(e) => {
              const payload: StudioDrag = {
                kind: "move-section",
                sectionId: section.id,
              };
              studioDrag.current = payload;
              startStudioDrag(e, payload);
            }}
            onDragEnd={() => {
              studioDrag.current = null;
              setSectionDrop(null);
            }}
            className={`absolute top-0 right-0 z-10 flex items-center gap-0.5 rounded-bl bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground ${
              selected
                ? "opacity-100"
                : "opacity-0 group-hover/section:opacity-100"
            } ${canEdit ? "cursor-grab" : ""}`}
          >
            {canEdit ? (
              <GripVertical aria-hidden="true" className="size-3" />
            ) : null}
            {ROLE_LABELS[section.role]}
            {"shared" in section
              ? ` · ${sharedNames[section.shared] ?? "reusable"}`
              : ""}
            {section.role === "body" && view === "both"
              ? ` · ${list[0] === "ar" ? "العربية" : "English"}`
              : ""}
          </span>
          {inner}
        </div>
      </div>
    );
    if ("shared" in section) {
      const inner = (shared[section.shared] ?? []).filter(
        (s): s is Extract<Section, { blocks: Block[] }> => "blocks" in s
      );
      return shell(
        <div className="pointer-events-none">
          {inner.length ? (
            inner.map((s) => (
              <div
                key={s.id}
                style={{ background: s.background, padding: s.padding ?? 24 }}
              >
                {s.blocks.map((b) => {
                  const html = rows(b, list);
                  return html ? (
                    <table
                      key={b.id}
                      role="presentation"
                      width="100%"
                      cellSpacing={0}
                      cellPadding={0}
                    >
                      <tbody dangerouslySetInnerHTML={{ __html: html }} />
                    </table>
                  ) : null;
                })}
              </div>
            ))
          ) : (
            <p className="py-3 text-center text-xs text-muted-foreground">
              Reusable {section.role} not published or unavailable.
            </p>
          )}
        </div>,
        undefined,
        0
      );
    }
    return shell(
      renderBlocks(section, list, copy),
      section.background,
      section.padding ?? 24
    );
  };

  // Headers and footers in both languages show their blocks once, with text in each language.
  const renderSharedRole = (section: Section) =>
    renderSection(section, langs, "s");
  const headers = design.sections.filter((s) => s.role === "header");
  const bodies = design.sections.filter((s) => s.role === "body");
  const footers = design.sections.filter((s) => s.role === "footer");

  return (
    <div
      className="flex min-h-[640px] justify-center overflow-auto rounded-md border p-4"
      style={{ background: theme.background }}
      onClick={() => onSelect(null)}
      onDragOver={(e) => {
        const d = studioDrag.current;
        if (
          !canEdit ||
          !d ||
          (d.kind !== "new-section" && d.kind !== "move-section")
        )
          return;
        e.preventDefault();
        if (e.target === e.currentTarget)
          setSectionDrop({ index: design.sections.length });
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setDrop(null);
          setSectionDrop(null);
        }
      }}
      onDrop={dropSection}
    >
      <div
        data-testid="email-canvas"
        className="h-fit overflow-hidden rounded-lg shadow-sm transition-[width]"
        style={{
          width: device === "mobile" ? 375 : 600,
          background: theme.contentBackground,
        }}
        dir="ltr"
      >
        {headers.map(renderSharedRole)}
        {langs.map((lang, li) => (
          <div key={lang} dir={lang === "ar" ? "rtl" : "ltr"}>
            {li > 0 && bodies.length ? (
              <div
                className="px-6"
                style={{ background: theme.contentBackground }}
              >
                <div className="border-t border-slate-200" />
              </div>
            ) : null}
            {bodies.map((s) => renderSection(s, [lang], lang))}
          </div>
        ))}
        {footers.map(renderSharedRole)}
        {!design.sections.length ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            Drag a section, then elements, onto the email.
          </p>
        ) : null}
        {sectionDrop?.index === design.sections.length ? (
          <div aria-hidden="true" className="h-1 rounded bg-primary" />
        ) : null}
      </div>
    </div>
  );
}
