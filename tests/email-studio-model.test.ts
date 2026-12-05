import { describe, expect, it } from "vitest";
import { blankDesign, type Design, type Section } from "../lib/email/design";
import {
  duplicateBlock,
  fieldBlock,
  imageBlock,
  insertBlock,
  insertSection,
  locate,
  moveBlock,
  moveSection,
  newBlock,
  newSection,
  nudgeBlock,
  removeBlock,
} from "../app/admin/(protected)/communications/email/templates/[id]/model";

// ADR 0043: the Template Studio's editing model, shared by the canvas's drag and drop and the
// properties panel. Pure functions over the design document.

type Editable = Extract<Section, { blocks: unknown[] }>;
const blocksOf = (d: Design, sectionId: string) =>
  (d.sections.find((s) => s.id === sectionId) as Editable).blocks.map(
    (b) => b.id
  );

function setup() {
  const header = { ...newSection("header"), id: "h" } as Editable;
  const body = { ...newSection("body"), id: "b" } as Editable;
  const footer = { ...newSection("footer"), id: "f" } as Editable;
  let d: Design = { ...blankDesign(), sections: [header, body, footer] };
  for (const [section, id] of [
    ["h", "h1"],
    ["b", "b1"],
    ["b", "b2"],
    ["b", "b3"],
    ["f", "f1"],
  ] as const)
    d = insertBlock(d, section, 99, { ...newBlock("text"), id });
  return d;
}

describe("the Template Studio's editing model", () => {
  it("moves blocks within a section in both directions, and across sections", () => {
    let d = setup();
    expect(blocksOf(d, "b")).toEqual(["b1", "b2", "b3"]);
    d = moveBlock(d, "b1", "b", 3);
    expect(blocksOf(d, "b")).toEqual(["b2", "b3", "b1"]);
    d = moveBlock(d, "b1", "b", 0);
    expect(blocksOf(d, "b")).toEqual(["b1", "b2", "b3"]);
    d = moveBlock(d, "b2", "h", 0);
    expect(blocksOf(d, "h")).toEqual(["b2", "h1"]);
    expect(blocksOf(d, "b")).toEqual(["b1", "b3"]);
    // Dropping a block where it already is changes nothing.
    expect(moveBlock(d, "b1", "b", 0)).toBe(d);
    expect(moveBlock(d, "b1", "b", 1)).toBe(d);
  });

  it("nudges a block, crossing into the neighbouring section at the edges", () => {
    let d = setup();
    d = nudgeBlock(d, "b1", -1);
    expect(blocksOf(d, "h")).toEqual(["h1", "b1"]);
    d = nudgeBlock(d, "b3", 1);
    expect(blocksOf(d, "f")).toEqual(["b3", "f1"]);
    expect(nudgeBlock(d, "h1", -1)).toBe(d);
  });

  it("duplicates and removes blocks, and finds them", () => {
    let d = setup();
    const copy = duplicateBlock(d, "b2");
    d = copy.design;
    expect(blocksOf(d, "b")).toEqual(["b1", "b2", copy.id, "b3"]);
    expect(locate(d, copy.id!)?.index).toBe(2);
    d = removeBlock(d, "b2");
    expect(blocksOf(d, "b")).toEqual(["b1", copy.id, "b3"]);
    expect(locate(d, "missing")).toBeNull();
  });

  it("adds and reorders sections", () => {
    let d = setup();
    d = insertSection(d, 2, { ...newSection("body"), id: "b-2" });
    expect(d.sections.map((s) => s.id)).toEqual(["h", "b", "b-2", "f"]);
    d = moveSection(d, "b-2", 1);
    expect(d.sections.map((s) => s.id)).toEqual(["h", "b-2", "b", "f"]);
    d = moveSection(d, "h", 3);
    expect(d.sections.map((s) => s.id)).toEqual(["b-2", "b", "h", "f"]);
  });

  it("creates image blocks from the picker and text blocks from a field", () => {
    const logo = imageBlock({
      kind: "logo",
      id: "squ-horizontal",
      name: "SQU",
    });
    expect(logo.src).toEqual({ kind: "logo", logo: "squ-horizontal" });
    const asset = imageBlock({
      kind: "asset",
      asset: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Banner",
        category: "header",
        storage: "blob",
        mime: "image/png",
        sourceFormat: "png",
        width: 1200,
        height: 300,
        bytes: 1,
        altEn: "Banner",
        altAr: "شعار",
        url: "https://abc.public.blob.vercel-storage.com/media/x/original.png",
        webUrl: "https://abc.public.blob.vercel-storage.com/media/x/web.png",
        thumbUrl:
          "https://abc.public.blob.vercel-storage.com/media/x/thumb.webp",
        committeeId: null,
        committee: null,
        uploadedByEmail: null,
        createdAt: "2026-12-05T00:00:00Z",
        updatedAt: null,
        abilities: { edit: true, delete: true },
      },
    });
    expect(asset.src).toEqual({
      kind: "media",
      id: "11111111-1111-4111-8111-111111111111",
      url: "https://abc.public.blob.vercel-storage.com/media/x/web.png",
    });
    expect(asset.alt).toEqual({ en: "Banner", ar: "شعار" });
    const field = fieldBlock("eventName");
    expect(field).toMatchObject({
      type: "text",
      text: { en: "{{eventName}}", ar: "{{eventName}}" },
    });
  });
});
