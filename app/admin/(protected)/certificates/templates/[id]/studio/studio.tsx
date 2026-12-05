"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Minus, Plus, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  CATEGORIES,
  FONTS,
  LOGOS,
  PAGE,
  SAMPLE_VALUES,
  newId,
  parseDesign,
  unknownTokens,
  usedFields,
  type Background,
  type Design,
  type DesignElement,
  type LogoId,
} from "@/lib/certificates/design";
import type { UploadOwner } from "@/components/admin/media/media-picker";
import type { PickedImage } from "@/lib/media/types";
import type { PaletteItem } from "@/lib/certificates/palette";
import {
  archiveTemplateAction,
  duplicateTemplateAction,
  loadVersionAction,
  publishTemplateAction,
  saveTemplateAction,
} from "../../../actions";
import { StudioCanvas } from "./canvas";
import {
  Layers,
  MediaPalette,
  PageSettings,
  Palette,
  Properties,
  findPaletteItem,
} from "./panels";
import { certificateErrorMessage } from "@/lib/certificates/labels";

// The certificate Template Studio (ADR 0033): a no-code React Konva designer. Undo and redo keep a
// history of whole designs; Save stores the draft (refused if someone else saved first); Publish
// freezes the saved draft as a new version, which issuance uses. Issued certificates keep the
// version they were issued with.

export type StudioTemplate = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  status: "draft" | "published" | "archived";
  revision: number;
  publishedVersion: number | null;
  draftChanged: boolean;
  committee: string | null;
  team: string | null;
  canDesign: boolean;
  canPublish: boolean;
};
export type StudioVersion = {
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  certificates: number;
};

const HISTORY = 100;
type History = { past: Design[]; design: Design; future: Design[] };
const SAMPLE_QR = "https://essqu.com/certificates/verify/ES-26-0142-K7QDX";

export function TemplateStudio({
  template,
  initialDesign,
  versions,
  committees,
  mediaOwners = [],
}: {
  template: StudioTemplate;
  initialDesign: unknown;
  versions: StudioVersion[];
  committees: { id: string; name: string }[];
  /** Where images may be uploaded from the pickers ("" is the Society), ADR 0043. */
  mediaOwners?: UploadOwner[];
}) {
  const router = useRouter();
  // One state value for the design and its undo history, changed only by pure updaters (React may
  // run an updater twice in development).
  const [history, setHistory] = useState<History>(() => ({
    past: [],
    future: [],
    design:
      parseDesign(initialDesign) ??
      parseDesign({
        version: 1,
        page: { orientation: "landscape" },
        elements: [],
      })!,
  }));
  const { design, past, future } = history;
  // The draft as last saved (or loaded): the design has unsaved changes while it differs.
  const [savedDesign, setSavedDesign] = useState(history.design);
  const [detailsChanged, setDetailsChanged] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description ?? "");
  const [category, setCategory] = useState(template.category);
  const [revision, setRevision] = useState(template.revision);
  const [status, setStatus] = useState(template.status);
  const dirty = detailsChanged || design !== savedDesign;
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{
    tone: "error" | "info";
    text: string;
  } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [showTokens, setShowTokens] = useState(false);
  const [fontsVersion, setFontsVersion] = useState(0);
  const [tab, setTab] = useState("elements");
  const viewport = useRef<HTMLDivElement>(null);
  const readOnly = !template.canDesign || status === "archived";
  const selected = design.elements.find((e) => e.id === selectedId) ?? null;
  const { width: W, height: H } = PAGE[design.page.orientation];

  // Bundled fonts, so the canvas measures text exactly as the PDF does.
  useEffect(() => {
    let cancelled = false;
    const faces = Object.entries(FONTS).flatMap(([family, f]) =>
      (["regular", "bold"] as const).map(
        (w) =>
          new FontFace(family, `url(/certificates/fonts/${f.files[w]})`, {
            weight: w === "bold" ? "700" : "400",
          })
      )
    );
    Promise.allSettled(
      faces.map((face) =>
        face.load().then((loaded) => document.fonts.add(loaded))
      )
    ).then(() => {
      if (!cancelled) setFontsVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Fit the page to the canvas area on first load and when the orientation changes.
  const fit = useCallback(() => {
    const box = viewport.current;
    if (!box) return;
    setZoom(
      Math.max(
        0.3,
        Math.min(2, Math.floor(((box.clientWidth - 32) / W) * 20) / 20)
      )
    );
  }, [W]);
  useEffect(() => {
    const id = setTimeout(fit, 0);
    return () => clearTimeout(id);
  }, [fit]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const commit = useCallback(
    (next: Design | ((d: Design) => Design)) =>
      setHistory((h) => {
        const value = typeof next === "function" ? next(h.design) : next;
        return value === h.design
          ? h
          : {
              past: [...h.past.slice(-HISTORY + 1), h.design],
              design: value,
              future: [],
            };
      }),
    []
  );
  const undo = useCallback(
    () =>
      setHistory((h) =>
        h.past.length
          ? {
              past: h.past.slice(0, -1),
              design: h.past[h.past.length - 1],
              future: [h.design, ...h.future],
            }
          : h
      ),
    []
  );
  const redo = useCallback(
    () =>
      setHistory((h) =>
        h.future.length
          ? {
              past: [...h.past, h.design],
              design: h.future[0],
              future: h.future.slice(1),
            }
          : h
      ),
    []
  );

  const patch = useCallback(
    (id: string, change: Partial<DesignElement>) =>
      commit((d) => ({
        ...d,
        elements: d.elements.map((e) =>
          e.id === id ? ({ ...e, ...change } as DesignElement) : e
        ),
      })),
    [commit]
  );
  const add = useCallback(
    (item: PaletteItem, x = W / 2, y = H / 2) => {
      if (readOnly) return;
      const added = item.build(x, y, design.page.orientation);
      commit((d) => ({ ...d, elements: [...d.elements, ...added] }));
      setSelectedId(added[added.length - 1]?.id ?? null);
      setTab("elements");
    },
    [commit, design.page.orientation, readOnly, W, H]
  );
  // A logo or a media library image (ADR 0043), dropped at (x, y) or added in the middle.
  const addImage = useCallback(
    (image: PickedImage, x = W / 2, y = H / 2) => {
      if (readOnly) return;
      let element: DesignElement;
      if (image.kind === "logo") {
        const src = image.id as LogoId;
        const width = 160;
        const height = width / LOGOS[src].ratio;
        element = {
          id: newId(),
          type: "image",
          src,
          x: x - width / 2,
          y: y - height / 2,
          width,
          height,
          rotation: 0,
          opacity: 1,
        };
      } else {
        const a = image.asset;
        const width = Math.min(240, Math.max(24, a.width));
        const height = (width * a.height) / a.width;
        element = {
          id: newId(),
          type: "media",
          asset: { id: a.id, url: a.url },
          x: x - width / 2,
          y: y - height / 2,
          width,
          height,
          rotation: 0,
          opacity: 1,
        };
      }
      commit((d) => ({ ...d, elements: [...d.elements, element] }));
      setSelectedId(element.id);
    },
    [commit, readOnly, W, H]
  );
  const remove = useCallback(
    (id: string) => {
      commit((d) => ({
        ...d,
        elements: d.elements.filter((e) => e.id !== id),
      }));
      setSelectedId(null);
    },
    [commit]
  );
  const duplicate = useCallback(
    (id: string) => {
      const source = design.elements.find((e) => e.id === id);
      if (!source) return;
      const copy = {
        ...structuredClone(source),
        id: newId(),
        x: source.x + 12,
        y: source.y + 12,
        locked: undefined,
      } as DesignElement;
      commit((d) => ({ ...d, elements: [...d.elements, copy] }));
      setSelectedId(copy.id);
    },
    [commit, design.elements]
  );
  const order = useCallback(
    (id: string, to: "front" | "back" | "up" | "down") =>
      commit((d) => {
        const list = [...d.elements];
        const i = list.findIndex((e) => e.id === id);
        if (i < 0) return d;
        const [el] = list.splice(i, 1);
        const j =
          to === "front"
            ? list.length
            : to === "back"
              ? 0
              : to === "up"
                ? Math.min(list.length, i + 1)
                : Math.max(0, i - 1);
        list.splice(j, 0, el);
        return { ...d, elements: list };
      }),
    [commit]
  );

  // Keyboard: delete, duplicate, undo/redo, nudge, deselect (not while typing in a field).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable=true]"))
        return;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (ev.shiftKey) redo();
        else undo();
      } else if (mod && ev.key.toLowerCase() === "y") {
        ev.preventDefault();
        redo();
      } else if (readOnly || !selected) return;
      else if (ev.key === "Delete" || ev.key === "Backspace") {
        ev.preventDefault();
        if (!selected.locked) remove(selected.id);
      } else if (mod && ev.key.toLowerCase() === "d") {
        ev.preventDefault();
        duplicate(selected.id);
      } else if (ev.key === "Escape") setSelectedId(null);
      else if (ev.key.startsWith("Arrow") && !selected.locked) {
        ev.preventDefault();
        const step = ev.shiftKey ? 10 : 1;
        const dx =
          ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0;
        const dy =
          ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0;
        patch(selected.id, { x: selected.x + dx, y: selected.y + dy });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, readOnly, undo, redo, remove, duplicate, patch]);

  const run = async (
    work: () => Promise<{ code: string; [k: string]: unknown }>,
    success?: string
  ) => {
    setPending(true);
    setMessage(null);
    try {
      const result = await work();
      if (result.code !== "SUCCESS") {
        setMessage({
          tone: "error",
          text:
            result.code === "STALE_REVISION"
              ? "Someone saved this template in another window. Copy anything you need, then reload to get their version."
              : result.code === "VALIDATION_ERROR" && result.field === "design"
                ? "The design could not be saved: check that it has at least one element."
                : certificateErrorMessage(result.code),
        });
        return null;
      }
      if (success) setMessage({ tone: "info", text: success });
      return result;
    } finally {
      setPending(false);
    }
  };

  const save = async () => {
    // Changes made while the save is in flight stay unsaved.
    const sent = design;
    const result = await run(
      () =>
        saveTemplateAction(
          template.id,
          revision,
          name,
          description || null,
          category,
          sent
        ),
      "Draft saved."
    );
    if (result) {
      setRevision(result.revision as number);
      setSavedDesign(sent);
      setDetailsChanged(false);
    }
    return result;
  };
  const publish = async () => {
    let current = revision;
    if (dirty) {
      const saved = await save();
      if (!saved) return;
      current = saved.revision as number;
    }
    const result = await run(
      () => publishTemplateAction(template.id, current),
      "Published: new certificates use this version. Certificates already issued keep theirs."
    );
    if (result) {
      if (typeof result.revision === "number") setRevision(result.revision);
      setStatus("published");
      router.refresh();
    }
  };
  const previewPdf = async () => {
    setMessage(null);
    const response = await fetch("/admin/certificates/templates/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ design }),
    });
    if (!response.ok) {
      setMessage({
        tone: "error",
        text: "The PDF preview could not be produced. Check the background image and try again.",
      });
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  const unknown = useMemo(() => unknownTokens(design), [design]);
  const fields = useMemo(() => usedFields(design), [design]);
  const backgroundUrl = design.background.imageAsset
    ? design.background.imageAsset.url
    : design.background.imageKey
      ? `/admin/certificates/backgrounds?key=${encodeURIComponent(design.background.imageKey)}`
      : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border p-4">
        <div className="grid min-w-56 flex-1 gap-1">
          <Label htmlFor="tpl-name">Template name</Label>
          <Input
            id="tpl-name"
            value={name}
            maxLength={120}
            disabled={readOnly}
            onChange={(e) => {
              setName(e.target.value);
              setDetailsChanged(true);
            }}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="tpl-category">Type</Label>
          <select
            id="tpl-category"
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={category}
            disabled={readOnly}
            onChange={(e) => {
              setCategory(e.target.value);
              setDetailsChanged(true);
            }}
          >
            {CATEGORIES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => void previewPdf()}
          >
            Preview PDF
          </Button>
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              disabled={pending || !dirty}
              onClick={() => void save()}
            >
              {dirty ? "Save draft" : "Saved"}
            </Button>
          )}
          {template.canPublish && status !== "archived" && (
            <Button
              type="button"
              disabled={
                pending ||
                (!dirty && status === "published" && !template.draftChanged)
              }
              onClick={() => void publish()}
            >
              Publish
            </Button>
          )}
        </div>
        <div className="grid w-full gap-1">
          <Label htmlFor="tpl-description">Description (optional)</Label>
          <Input
            id="tpl-description"
            value={description}
            maxLength={500}
            disabled={readOnly}
            placeholder="When to use this template"
            onChange={(e) => {
              setDescription(e.target.value);
              setDetailsChanged(true);
            }}
          />
        </div>
        <p className="w-full text-xs text-muted-foreground" role="status">
          {status === "archived"
            ? "Archived: restore it to edit or issue."
            : status === "published"
              ? `Published as version ${template.publishedVersion}${dirty || template.draftChanged ? " · the draft has unpublished changes" : ""}.`
              : "Draft: publish it to issue certificates."}{" "}
          {template.committee
            ? `Belongs to ${template.committee}${template.team ? ` · ${template.team}` : ""}.`
            : "Society template."}
        </p>
      </div>
      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`rounded-lg border p-3 text-sm ${message.tone === "error" ? "border-destructive text-destructive" : ""}`}
        >
          {message.text}
        </p>
      )}
      {unknown.length > 0 && (
        <p
          role="alert"
          className="rounded-lg border border-amber-500 p-3 text-sm text-amber-800 dark:text-amber-300"
        >
          Unknown fields will print as written:{" "}
          {unknown.map((u) => `{{${u}}}`).join(", ")}. Use the field list to
          insert valid ones.
        </p>
      )}
      <div className="grid gap-4 xl:grid-cols-[17rem_minmax(0,1fr)_18rem]">
        <aside className="max-h-[78vh] overflow-y-auto rounded-lg border p-3">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="w-full">
              <TabsTrigger value="elements">Elements</TabsTrigger>
              <TabsTrigger value="images">Images</TabsTrigger>
              <TabsTrigger value="layers">Layers</TabsTrigger>
            </TabsList>
            <TabsContent value="elements" className="pt-3">
              <Palette disabled={readOnly} onAdd={(item) => add(item)} />
            </TabsContent>
            <TabsContent value="images" className="pt-3">
              <MediaPalette
                disabled={readOnly}
                owners={mediaOwners}
                onAdd={(image) => addImage(image)}
              />
            </TabsContent>
            <TabsContent value="layers" className="pt-3">
              <Layers
                design={design}
                selectedId={selectedId}
                disabled={readOnly}
                onSelect={setSelectedId}
                onPatch={patch}
                onMove={(id, to) => order(id, to)}
              />
            </TabsContent>
          </Tabs>
        </aside>
        <section
          aria-label="Certificate canvas"
          className="flex min-w-0 flex-col gap-2"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Undo"
              disabled={!past.length || readOnly}
              onClick={undo}
            >
              <Undo2 className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Redo"
              disabled={!future.length || readOnly}
              onClick={redo}
            >
              <Redo2 className="size-4" />
            </Button>
            <span className="mx-1 h-5 w-px bg-border" />
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Zoom out"
              onClick={() =>
                setZoom((z) => Math.max(0.3, Math.round((z - 0.1) * 10) / 10))
              }
            >
              <Minus className="size-4" />
            </Button>
            <span
              className="w-12 text-center text-xs tabular-nums"
              aria-live="polite"
            >
              {Math.round(zoom * 100)}%
            </span>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Zoom in"
              onClick={() =>
                setZoom((z) => Math.min(3, Math.round((z + 0.1) * 10) / 10))
              }
            >
              <Plus className="size-4" />
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={fit}>
              Fit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setZoom(1)}
            >
              100%
            </Button>
            <label className="ml-auto flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={showTokens}
                onChange={(e) => setShowTokens(e.target.checked)}
              />{" "}
              Show field names
            </label>
          </div>
          <div
            ref={viewport}
            className="max-h-[74vh] overflow-auto rounded-lg border bg-muted/40 p-4"
            data-testid="studio-viewport"
          >
            <StudioCanvas
              design={design}
              values={SAMPLE_VALUES}
              showTokens={showTokens}
              zoom={zoom}
              selectedId={selectedId}
              backgroundUrl={backgroundUrl}
              fontsVersion={fontsVersion}
              qrUrl={SAMPLE_QR}
              readOnly={readOnly}
              onSelect={setSelectedId}
              onChange={patch}
              onDropItem={(itemId, x, y) => {
                const item = findPaletteItem(itemId);
                if (item) add(item, x, y);
              }}
              onDropImage={(image, x, y) => addImage(image, x, y)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Sample values are shown; each certificate prints its
            recipient&apos;s own. Fields used:{" "}
            {fields.length ? fields.join(", ") : "none yet"}. Arrow keys nudge
            (Shift: 10 pt), Delete removes, Ctrl+D duplicates, Ctrl+Z / Ctrl+Y
            undo and redo.
          </p>
        </section>
        <aside
          className="max-h-[78vh] overflow-y-auto rounded-lg border p-3"
          aria-label="Properties"
        >
          <h2 className="mb-3 text-sm font-semibold">
            {selected ? "Selected element" : "Page and background"}
          </h2>
          {selected ? (
            <Properties
              element={selected}
              disabled={readOnly}
              onPatch={(change) => patch(selected.id, change)}
              onDuplicate={() => duplicate(selected.id)}
              onDelete={() => remove(selected.id)}
              onOrder={(to) => order(selected.id, to)}
              mediaOwners={mediaOwners}
            />
          ) : (
            <PageSettings
              design={design}
              disabled={readOnly}
              mediaOwners={mediaOwners}
              onBackground={(change: Partial<Background>) =>
                commit((d) => ({
                  ...d,
                  background: { ...d.background, ...change },
                }))
              }
              onPage={(orientation) =>
                commit((d) => {
                  if (d.page.orientation === orientation) return d;
                  // Keep elements in proportion when the page turns.
                  const from = PAGE[d.page.orientation];
                  const to = PAGE[orientation];
                  const sx = to.width / from.width;
                  const sy = to.height / from.height;
                  return {
                    ...d,
                    page: { ...d.page, orientation },
                    elements: d.elements.map((e) => ({
                      ...e,
                      x: e.x * sx,
                      y: e.y * sy,
                    })),
                  };
                })
              }
            />
          )}
          <VersionPanel
            versions={versions}
            canDesign={!readOnly}
            canPublish={template.canPublish}
            status={status}
            pending={pending}
            committees={committees}
            onLoad={async (version) => {
              if (
                dirty &&
                !window.confirm("Replace the unsaved draft with this version?")
              )
                return;
              const result = await run(
                () => loadVersionAction(template.id, version, revision),
                `Version ${version} loaded into the draft.`
              );
              if (result) {
                // The database's draft is now that version: show it (undo returns to the
                // previous design) and continue from the new revision.
                const loaded = parseDesign(result.design);
                if (typeof result.revision === "number")
                  setRevision(result.revision);
                if (loaded) {
                  commit(loaded);
                  setSavedDesign(loaded);
                  setSelectedId(null);
                }
                router.refresh();
              }
            }}
            onDuplicate={async (newName, committee) => {
              const result = await run(() =>
                duplicateTemplateAction(template.id, newName, committee)
              );
              if (result?.id)
                router.push(`/admin/certificates/templates/${result.id}`);
            }}
            onArchive={async (archive) => {
              const result = await run(
                () => archiveTemplateAction(template.id, archive),
                archive ? "Archived." : "Restored."
              );
              if (result) {
                setStatus(result.status as StudioTemplate["status"]);
                router.refresh();
              }
            }}
          />
        </aside>
      </div>
    </div>
  );
}

function VersionPanel({
  versions,
  canDesign,
  canPublish,
  status,
  pending,
  committees,
  onLoad,
  onDuplicate,
  onArchive,
}: {
  versions: StudioVersion[];
  canDesign: boolean;
  canPublish: boolean;
  status: string;
  pending: boolean;
  committees: { id: string; name: string }[];
  onLoad: (version: number) => void;
  onDuplicate: (name: string, committee: string | null) => void;
  onArchive: (archive: boolean) => void;
}) {
  const [copyName, setCopyName] = useState("");
  const [copyCommittee, setCopyCommittee] = useState(committees[0]?.id ?? "");
  return (
    <div className="mt-6 grid gap-3 border-t pt-4">
      <h2 className="text-sm font-semibold">Version history</h2>
      {versions.length === 0 ? (
        <p className="text-xs text-muted-foreground">Not published yet.</p>
      ) : (
        <ol className="grid gap-1.5 text-xs">
          {versions.map((v) => (
            <li
              key={v.version}
              className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5"
            >
              <span>
                <span className="font-medium">Version {v.version}</span>
                <span className="block text-muted-foreground">
                  {new Intl.DateTimeFormat("en-GB", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Asia/Muscat",
                  }).format(new Date(v.publishedAt))}
                  {v.publishedBy ? ` · ${v.publishedBy}` : ""} ·{" "}
                  {v.certificates} issued
                </span>
              </span>
              {canDesign && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => onLoad(v.version)}
                >
                  Load
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="copy-name" className="text-xs">
          Duplicate as
        </Label>
        <Input
          id="copy-name"
          className="h-8"
          value={copyName}
          maxLength={120}
          placeholder="Name of the copy"
          onChange={(e) => setCopyName(e.target.value)}
        />
        <select
          aria-label="Committee of the copy"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={copyCommittee}
          onChange={(e) => setCopyCommittee(e.target.value)}
        >
          {committees.map((c) => (
            <option key={c.id || "society"} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || !copyName.trim() || !committees.length}
          onClick={() => onDuplicate(copyName.trim(), copyCommittee || null)}
        >
          Duplicate template
        </Button>
      </div>
      {canPublish && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => onArchive(status !== "archived")}
        >
          {status === "archived" ? "Restore template" : "Archive template"}
        </Button>
      )}
    </div>
  );
}
