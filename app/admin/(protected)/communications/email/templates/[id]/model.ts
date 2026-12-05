// The Template Studio's editing model (ADR 0041, redesigned by ADR 0043): pure functions over the
// design document, so the canvas's drag and drop and the properties panel change it the same way.

import {
  newId,
  type Block,
  type BlockType,
  type Design,
  type FieldKey,
  type Section,
} from "@/lib/email/design";
import type { PickedImage } from "@/lib/media/types";

export const BLOCK_LABELS: Record<BlockType, string> = {
  heading: "Heading",
  text: "Text",
  button: "Button",
  image: "Image or logo",
  divider: "Divider",
  spacer: "Spacer",
};

export const ROLE_LABELS = {
  header: "Header",
  body: "Body",
  footer: "Footer",
} as const;

export function newBlock(type: BlockType): Block {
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

/** An image block for a picked logo or library image (the web copy; Core checks it on save). */
export function imageBlock(
  image: PickedImage
): Extract<Block, { type: "image" }> {
  return {
    id: newId("b"),
    type: "image",
    ...imageSource(image),
    width: image.kind === "logo" ? 30 : 60,
    align: "center",
  };
}

export function imageSource(image: PickedImage): {
  src: Extract<Block, { type: "image" }>["src"];
  alt: { en: string; ar: string };
} {
  if (image.kind === "logo")
    return {
      src: { kind: "logo", logo: image.id as never },
      alt: { en: image.name, ar: image.name },
    };
  const a = image.asset;
  return {
    src:
      a.storage === "supabase"
        ? { kind: "upload", id: a.id }
        : { kind: "media", id: a.id, url: a.webUrl },
    alt: { en: a.altEn ?? a.name, ar: a.altAr ?? a.altEn ?? a.name },
  };
}

export function fieldBlock(field: FieldKey): Block {
  return {
    id: newId("b"),
    type: "text",
    text: { en: `{{${field}}}`, ar: `{{${field}}}` },
  };
}

export function newSection(role: "header" | "body" | "footer"): Section {
  return { id: newId("s"), role, padding: 24, blocks: [] };
}

const withBlocks = (
  d: Design,
  sectionId: string,
  change: (blocks: Block[]) => Block[]
): Design => ({
  ...d,
  sections: d.sections.map((s) =>
    s.id === sectionId && "blocks" in s ? { ...s, blocks: change(s.blocks) } : s
  ),
});

export function insertBlock(
  d: Design,
  sectionId: string,
  index: number,
  block: Block
): Design {
  return withBlocks(d, sectionId, (blocks) => [
    ...blocks.slice(0, index),
    block,
    ...blocks.slice(index),
  ]);
}

/** Where a block is: its section and index. */
export function locate(d: Design, blockId: string) {
  for (const s of d.sections)
    if ("blocks" in s) {
      const index = s.blocks.findIndex((b) => b.id === blockId);
      if (index >= 0) return { section: s, index, block: s.blocks[index] };
    }
  return null;
}

/** Moves a block to a section and index (within or across sections). */
export function moveBlock(
  d: Design,
  blockId: string,
  toSection: string,
  toIndex: number
): Design {
  const from = locate(d, blockId);
  if (!from) return d;
  let index = toIndex;
  if (from.section.id === toSection && from.index < toIndex) index -= 1;
  if (from.section.id === toSection && from.index === index) return d;
  const removed = withBlocks(d, from.section.id, (blocks) =>
    blocks.filter((b) => b.id !== blockId)
  );
  return insertBlock(removed, toSection, index, from.block);
}

export function updateBlock(d: Design, blockId: string, block: Block): Design {
  const at = locate(d, blockId);
  if (!at) return d;
  return withBlocks(d, at.section.id, (blocks) =>
    blocks.map((b) => (b.id === blockId ? block : b))
  );
}

export function removeBlock(d: Design, blockId: string): Design {
  const at = locate(d, blockId);
  if (!at) return d;
  return withBlocks(d, at.section.id, (blocks) =>
    blocks.filter((b) => b.id !== blockId)
  );
}

export function duplicateBlock(
  d: Design,
  blockId: string
): { design: Design; id: string | null } {
  const at = locate(d, blockId);
  if (!at) return { design: d, id: null };
  const copy = { ...structuredClone(at.block), id: newId("b") } as Block;
  return {
    design: insertBlock(d, at.section.id, at.index + 1, copy),
    id: copy.id,
  };
}

/** Moves a block one place up or down, into the neighbouring section at the edges. */
export function nudgeBlock(d: Design, blockId: string, delta: -1 | 1): Design {
  const at = locate(d, blockId);
  if (!at) return d;
  const next = at.index + delta;
  if (next >= 0 && next < at.section.blocks.length)
    return moveBlock(d, blockId, at.section.id, delta > 0 ? next + 1 : next);
  const editable = d.sections.filter((s) => "blocks" in s);
  const si = editable.findIndex((s) => s.id === at.section.id);
  const neighbour = editable[si + delta];
  if (!neighbour || !("blocks" in neighbour)) return d;
  return moveBlock(
    d,
    blockId,
    neighbour.id,
    delta > 0 ? 0 : neighbour.blocks.length
  );
}

export function insertSection(
  d: Design,
  index: number,
  section: Section
): Design {
  return {
    ...d,
    sections: [
      ...d.sections.slice(0, index),
      section,
      ...d.sections.slice(index),
    ],
  };
}

export function moveSection(
  d: Design,
  sectionId: string,
  toIndex: number
): Design {
  const from = d.sections.findIndex((s) => s.id === sectionId);
  if (from < 0) return d;
  let index = toIndex;
  if (from < toIndex) index -= 1;
  if (from === index) return d;
  const rest = d.sections.filter((s) => s.id !== sectionId);
  return {
    ...d,
    sections: [...rest.slice(0, index), d.sections[from], ...rest.slice(index)],
  };
}

export function updateSection(
  d: Design,
  sectionId: string,
  change: (s: Section) => Section
): Design {
  return {
    ...d,
    sections: d.sections.map((s) => (s.id === sectionId ? change(s) : s)),
  };
}

export function removeSection(d: Design, sectionId: string): Design {
  return { ...d, sections: d.sections.filter((s) => s.id !== sectionId) };
}

/** What is being dragged inside the studio (the media pickers use their own type). */
export type StudioDrag =
  | { kind: "new-block"; type: BlockType }
  | { kind: "field"; field: FieldKey }
  | { kind: "move-block"; blockId: string }
  | { kind: "new-section"; role: "header" | "body" | "footer" }
  | { kind: "move-section"; sectionId: string };

export const STUDIO_DRAG_TYPE = "application/x-essqu-email-studio";

/**
 * What is being dragged right now (dragover events cannot read the payload, only its type). One
 * studio is open at a time, so this lives outside React: it is read in event handlers only.
 */
export const studioDrag: { current: StudioDrag | null } = { current: null };

export function startStudioDrag(event: React.DragEvent, payload: StudioDrag) {
  event.dataTransfer.setData(STUDIO_DRAG_TYPE, JSON.stringify(payload));
  event.dataTransfer.effectAllowed = payload.kind.startsWith("move")
    ? "move"
    : "copy";
}

export function readStudioDrag(event: React.DragEvent): StudioDrag | null {
  const raw = event.dataTransfer.getData(STUDIO_DRAG_TYPE);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StudioDrag;
  } catch {
    return null;
  }
}
