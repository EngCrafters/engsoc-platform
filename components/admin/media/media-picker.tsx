"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { ImagePlus, Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  listMediaAction,
  uploadMediaAction,
} from "@/app/admin/(protected)/administration/media/actions";
import {
  BUILT_IN_LOGOS,
  CATEGORY_LABELS,
  MEDIA_CATEGORIES,
  MEDIA_DRAG_TYPE,
  formatBytes,
  type MediaAsset,
  type MediaCategory,
  type PickedImage,
} from "@/lib/media/types";

// The visual image picker shared by the email and certificate studios (ADR 0043): thumbnails of
// the built-in logos and the media library by category, searchable, chosen by a click or dragged
// onto a studio's canvas. Nothing is identified by file name.

export type UploadOwner = { value: string; label: string };

const pickedId = (p: PickedImage) =>
  p.kind === "logo" ? `logo:${p.id}` : p.asset.id;
const thumbOf = (p: PickedImage) =>
  p.kind === "logo" ? `/certificates/logos/${p.id}.png` : p.asset.thumbUrl;
const nameOf = (p: PickedImage) => (p.kind === "logo" ? p.name : p.asset.name);

/** Starts a drag carrying the image (the canvases accept it). */
export function dragImage(event: React.DragEvent, image: PickedImage) {
  event.dataTransfer.setData(MEDIA_DRAG_TYPE, JSON.stringify(image));
  event.dataTransfer.effectAllowed = "copy";
}

/** The image a drop carries, if any. */
export function droppedImage(event: React.DragEvent): PickedImage | null {
  const raw = event.dataTransfer.getData(MEDIA_DRAG_TYPE);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as PickedImage;
    return value && (value.kind === "logo" || value.kind === "asset")
      ? value
      : null;
  } catch {
    return null;
  }
}

type Tab = "all" | "builtin" | MediaCategory;

/**
 * The grid itself. `compact` fits a studio's side panel; otherwise it fills a dialog.
 * `onPick` is called on a click; every tile can also be dragged.
 */
export function MediaGrid({
  onPick,
  selectedId,
  compact = false,
  owners = [],
  showBuiltIn = true,
  printable = false,
}: {
  onPick?: (image: PickedImage) => void;
  selectedId?: string | null;
  compact?: boolean;
  /** Where the viewer may upload ("" is the Society); empty hides the upload. */
  owners?: UploadOwner[];
  showBuiltIn?: boolean;
  /** Certificates: only library files (email images uploaded before the library cannot print). */
  printable?: boolean;
}) {
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const query = useRef(0);

  const load = useCallback(
    (offset: number) => {
      if (tab === "builtin") return;
      const ticket = ++query.current;
      start(async () => {
        const result = await listMediaAction({
          search,
          category: tab === "all" ? "" : tab,
          sort: "recent",
          offset,
          limit: compact ? 24 : 36,
        });
        if (ticket !== query.current) return;
        if (result.code !== "SUCCESS") {
          setError(
            result.code === "FORBIDDEN"
              ? "You need the “View media” permission to see the library."
              : "The library could not be loaded."
          );
          return;
        }
        setError(null);
        setTotal(result.total);
        setAssets((list) =>
          offset ? [...list, ...result.assets] : result.assets
        );
      });
    },
    [tab, search, compact]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => load(0), search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [load, search]);

  const builtIns: PickedImage[] =
    showBuiltIn && (tab === "all" || tab === "builtin" || tab === "logo")
      ? BUILT_IN_LOGOS.filter(
          (l) => !search || l.name.toLowerCase().includes(search.toLowerCase())
        ).map((l) => ({ kind: "logo" as const, id: l.id, name: l.name }))
      : [];
  const items: PickedImage[] = [
    ...builtIns,
    ...(tab === "builtin"
      ? []
      : assets
          .filter((asset) => !printable || asset.storage !== "supabase")
          .map((asset) => ({ kind: "asset" as const, asset }))),
  ];

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Search images"
          placeholder="Search images"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-9 pl-8"
        />
      </div>
      <div
        className="flex flex-wrap gap-1"
        role="tablist"
        aria-label="Image categories"
      >
        {(
          [
            ["all", "All"],
            ...(showBuiltIn ? ([["builtin", "Built-in logos"]] as const) : []),
            ...MEDIA_CATEGORIES.map((c) => [c, CATEGORY_LABELS[c]] as const),
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              tab === value
                ? "border-primary bg-primary text-primary-foreground"
                : "hover:bg-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <ul
        className={`grid gap-2 overflow-y-auto ${
          compact
            ? "max-h-[50vh] grid-cols-2"
            : "max-h-[55vh] grid-cols-3 sm:grid-cols-4"
        }`}
        aria-label="Images"
      >
        {items.map((image) => {
          const id = pickedId(image);
          const selected = selectedId === id;
          return (
            <li key={id}>
              <button
                type="button"
                draggable
                onDragStart={(e) => dragImage(e, image)}
                onClick={() => onPick?.(image)}
                aria-pressed={selected}
                title={nameOf(image)}
                className={`group flex w-full flex-col gap-1 rounded-md border p-1 text-start transition ${
                  selected
                    ? "border-primary ring-2 ring-primary/40"
                    : "hover:border-foreground/40"
                }`}
              >
                <span className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:12px_12px]">
                  {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails from the library */}
                  <img
                    src={thumbOf(image)}
                    alt=""
                    loading="lazy"
                    draggable={false}
                    className="max-h-full max-w-full object-contain"
                  />
                </span>
                <span className="truncate text-xs" dir="auto">
                  {nameOf(image)}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {image.kind === "logo"
                    ? "Built-in logo"
                    : `${image.asset.width}×${image.asset.height} · ${formatBytes(image.asset.bytes)}`}
                </span>
              </button>
            </li>
          );
        })}
        {!items.length && !loading ? (
          <li className="col-span-full py-6 text-center text-xs text-muted-foreground">
            No image matches.
          </li>
        ) : null}
      </ul>
      {loading ? <Spinner aria-label="Loading images" /> : null}
      {tab !== "builtin" && assets.length < total && !loading ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => load(assets.length)}
        >
          Show more ({total - assets.length})
        </Button>
      ) : null}
      {owners.length ? (
        <QuickUpload
          owners={owners}
          category={tab !== "all" && tab !== "builtin" ? tab : "other"}
          onUploaded={(asset) => {
            setAssets((list) => [
              asset,
              ...list.filter((a) => a.id !== asset.id),
            ]);
            setTotal((n) => n + 1);
            onPick?.({ kind: "asset", asset });
          }}
        />
      ) : null}
    </div>
  );
}

/** Upload a new image into the library from a picker. */
function QuickUpload({
  owners,
  category,
  onUploaded,
}: {
  owners: UploadOwner[];
  category: MediaCategory;
  onUploaded: (asset: MediaAsset) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [owner, setOwner] = useState(owners[0]?.value ?? "");
  const [uploading, start] = useTransition();
  const send = (chosen: File) =>
    start(async () => {
      const form = new FormData();
      form.set("file", chosen);
      form.set("category", category);
      form.set("committeeId", owner);
      const result = await uploadMediaAction(form).catch(() => null);
      if (!result) toast.error("The image could not be uploaded. Try again.");
      else if (
        (result.code === "SUCCESS" || result.code === "DUPLICATE") &&
        result.asset
      ) {
        toast.success(result.message);
        onUploaded(result.asset);
      } else toast.error(result.message);
    });
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-2">
      <div className="flex items-center gap-2 text-xs font-medium">
        <ImagePlus aria-hidden="true" className="size-4" />
        Add an image to the library
      </div>
      {owners.length > 1 ? (
        <div className="grid gap-1">
          <Label htmlFor="quick-owner" className="text-xs">
            Owner
          </Label>
          <select
            id="quick-owner"
            className="h-8 rounded-md border bg-background px-2 text-xs"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            {owners.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <input
        ref={file}
        type="file"
        aria-label="Upload an image to the library"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          e.target.value = "";
          if (chosen) send(chosen);
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={uploading}
        onClick={() => file.current?.click()}
      >
        {uploading ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <Upload aria-hidden="true" data-icon="inline-start" />
        )}
        {uploading ? "Uploading…" : "PNG, JPEG, WebP or SVG, up to 3.5 MB"}
      </Button>
    </div>
  );
}

/** The picker in a dialog, with a larger preview of the chosen image before inserting it. */
export function MediaPickerDialog({
  open,
  onClose,
  onInsert,
  title = "Choose an image",
  owners = [],
  showBuiltIn = true,
  initial = null,
  printable = false,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (image: PickedImage) => void;
  title?: string;
  owners?: UploadOwner[];
  showBuiltIn?: boolean;
  initial?: PickedImage | null;
  printable?: boolean;
}) {
  const [chosen, setChosen] = useState<PickedImage | null>(initial);
  return (
    <Dialog open={open} onOpenChange={(v) => (v ? null : onClose())}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            The built-in logos and the shared media library. Choose an image,
            check it in the preview, then insert it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
          <MediaGrid
            onPick={setChosen}
            selectedId={chosen ? pickedId(chosen) : null}
            owners={owners}
            showBuiltIn={showBuiltIn}
            printable={printable}
          />
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">Preview</p>
            {chosen ? (
              <>
                <div className="flex aspect-square items-center justify-center rounded-md border bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- the chosen image */}
                  <img
                    src={
                      chosen.kind === "logo"
                        ? `/certificates/logos/${chosen.id}.png`
                        : chosen.asset.webUrl
                    }
                    alt=""
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
                <p className="text-sm" dir="auto">
                  {nameOf(chosen)}
                </p>
                {chosen.kind === "asset" ? (
                  <p className="text-xs text-muted-foreground">
                    {chosen.asset.width}×{chosen.asset.height} px ·{" "}
                    {formatBytes(chosen.asset.bytes)} ·{" "}
                    {chosen.asset.committee ?? "The Society"}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Nothing chosen yet.
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!chosen}
            onClick={() => {
              if (chosen) onInsert(chosen);
              onClose();
            }}
          >
            Insert
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
