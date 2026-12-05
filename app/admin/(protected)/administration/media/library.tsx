"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { HardDrive, ImagePlus, Search, Trash2, Upload } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";
import {
  CATEGORY_LABELS,
  FORMAT_LABELS,
  MEDIA_CATEGORIES,
  USE_LABELS,
  formatBytes,
  type MediaAsset,
  type MediaCategory,
  type MediaFormat,
  type MediaOverview,
  type MediaUse,
} from "@/lib/media/types";
import {
  deleteMediaAction,
  getMediaAction,
  listMediaAction,
  saveMediaSettingsAction,
  updateMediaAction,
  uploadMediaAction,
} from "./actions";

const MB = 1024 * 1024;
const select = "h-9 rounded-md border bg-background px-2 text-sm";
const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(iso));

type StorageState =
  | { configured: true; kind: "blob" | "test" }
  | { configured: false; reason: string };

export function StorageDashboard({
  overview,
  storage,
}: {
  overview: MediaOverview;
  storage: StorageState;
}) {
  const { usage, settings, abilities } = overview;
  const owners = [
    ...(abilities.uploadSociety ? [{ value: "", label: "The Society" }] : []),
    ...abilities.uploadCommittees.map((c) => ({ value: c.id, label: c.name })),
  ];
  const canUpload =
    owners.length > 0 &&
    storage.configured &&
    settings.uploadsEnabled &&
    !usage.full;
  return (
    <div className="flex flex-col gap-6">
      {!storage.configured ? (
        <Alert variant="destructive">
          <HardDrive aria-hidden="true" />
          <AlertTitle>Uploads are not set up on this server</AlertTitle>
          <AlertDescription>
            {storage.reason} Existing images keep working; new ones cannot be
            added until a Vercel Blob store is connected to the project.
          </AlertDescription>
        </Alert>
      ) : storage.kind === "test" ? (
        <Alert>
          <AlertTitle>Test storage</AlertTitle>
          <AlertDescription>
            Files are kept on this computer for development and tests only
            (MEDIA_STORAGE=test).
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <UsageCard overview={overview} />
        {abilities.settings ? (
          <SettingsCard settings={settings} usedBytes={usage.usedBytes} />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>Limits</CardTitle>
              <CardDescription>
                Set by holders of “Storage settings”.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-1 text-sm">
              <p>Largest upload: {formatBytes(settings.maxUploadBytes)}</p>
              <p>
                Formats:{" "}
                {settings.allowedFormats
                  .map((f) => FORMAT_LABELS[f])
                  .join(", ")}
              </p>
              <p>Uploads: {settings.uploadsEnabled ? "on" : "off"}</p>
            </CardContent>
          </Card>
        )}
      </div>
      {owners.length ? (
        <UploadCard
          owners={owners}
          disabled={!canUpload}
          reason={
            !storage.configured
              ? "Uploads are not set up on this server."
              : !settings.uploadsEnabled
                ? "Uploads are turned off in the storage settings."
                : usage.full
                  ? "The storage limit is reached: delete unused images first."
                  : null
          }
          maxUploadBytes={settings.maxUploadBytes}
          formats={settings.allowedFormats}
        />
      ) : null}
      {/* Reloads its list when an upload or deletion changes the totals the server sends. */}
      <LibraryManager
        owners={owners}
        reloadKey={`${usage.files}:${usage.usedBytes}:${overview.recent[0]?.id ?? ""}`}
      />
    </div>
  );
}

function UsageCard({ overview }: { overview: MediaOverview }) {
  const { usage, settings, categories, largest, recent } = overview;
  const percent = Math.min(100, usage.percent);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Storage
          {usage.full ? (
            <Badge variant="destructive">Full</Badge>
          ) : usage.warning ? (
            <Badge variant="destructive">
              Above {settings.warningPercent}%
            </Badge>
          ) : (
            <Badge variant="secondary">OK</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {usage.files} image{usage.files === 1 ? "" : "s"}
          {usage.uploading ? ` · ${usage.uploading} uploading` : ""}. Each image
          is stored with a web copy and a thumbnail; the total counts all of
          them.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-2xl font-semibold tabular-nums">
            {formatBytes(usage.usedBytes)}{" "}
            <span className="text-base font-normal text-muted-foreground">
              / {formatBytes(settings.storageLimitBytes)} ({usage.percent}%)
            </span>
          </p>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Storage used"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full ${usage.warning ? "bg-destructive" : "bg-primary"}`}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
        {categories.length ? (
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {categories.map((c) => (
              <li key={c.category} className="flex justify-between gap-2">
                <span>{CATEGORY_LABELS[c.category]}</span>
                <span className="tabular-nums text-muted-foreground">
                  {c.files} · {formatBytes(c.bytes)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <FileList title="Largest files" assets={largest} />
          <FileList title="Recent uploads" assets={recent} />
        </div>
      </CardContent>
    </Card>
  );
}

function FileList({ title, assets }: { title: string; assets: MediaAsset[] }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {assets.length ? (
        <ul className="flex flex-col gap-1 text-sm">
          {assets.map((a) => (
            <li key={a.id} className="flex items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- library thumbnail */}
              <img
                src={a.thumbUrl}
                alt=""
                className="size-7 rounded border object-contain"
              />
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {a.name}
              </span>
              <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                {formatBytes(a.bytes)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">None yet.</p>
      )}
    </div>
  );
}

function SettingsCard({
  settings,
  usedBytes,
}: {
  settings: MediaOverview["settings"];
  usedBytes: number;
}) {
  const router = useRouter();
  const [limit, setLimit] = useState(
    String(Math.round(settings.storageLimitBytes / MB))
  );
  const [max, setMax] = useState(
    String(+(settings.maxUploadBytes / MB).toFixed(2))
  );
  const [warning, setWarning] = useState(String(settings.warningPercent));
  const [formats, setFormats] = useState<MediaFormat[]>(
    settings.allowedFormats
  );
  const [enabled, setEnabled] = useState(settings.uploadsEnabled);
  const [saving, start] = useTransition();
  const save = () =>
    start(async () => {
      const result = await saveMediaSettingsAction({
        storageLimitBytes: Math.round(Number(limit) * MB),
        maxUploadBytes: Math.round(Number(max) * MB),
        warningPercent: Math.round(Number(warning)),
        allowedFormats: formats,
        uploadsEnabled: enabled,
      });
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        router.refresh();
      } else toast.error(result.message);
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Storage settings</CardTitle>
        <CardDescription>
          The Society&apos;s own limits, kept below the provider&apos;s
          allowance. Reaching the limit only stops new uploads; existing images
          keep working.
          {settings.updatedAt
            ? ` Last changed ${when(settings.updatedAt)}${settings.updatedByEmail ? ` by ${settings.updatedByEmail}` : ""}.`
            : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1">
            <Label htmlFor="media-limit">Storage limit (MB)</Label>
            <Input
              id="media-limit"
              type="number"
              min={10}
              max={102400}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
            {Number(limit) * MB < usedBytes ? (
              <p className="text-xs text-destructive">
                Below what is already used: uploads stop until images are
                deleted.
              </p>
            ) : null}
          </div>
          <div className="grid gap-1">
            <Label htmlFor="media-max">Largest upload (MB)</Label>
            <Input
              id="media-max"
              type="number"
              min={0.1}
              max={3.5}
              step={0.1}
              value={max}
              onChange={(e) => setMax(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">At most 3.5 MB.</p>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="media-warning">Warn at (%)</Label>
            <Input
              id="media-warning"
              type="number"
              min={50}
              max={99}
              value={warning}
              onChange={(e) => setWarning(e.target.value)}
            />
          </div>
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">Allowed formats</legend>
          <div className="flex flex-wrap gap-3">
            {(Object.keys(FORMAT_LABELS) as MediaFormat[]).map((f) => (
              <label key={f} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={formats.includes(f)}
                  onChange={(e) =>
                    setFormats((list) =>
                      e.target.checked
                        ? [...list, f]
                        : list.filter((x) => x !== f)
                    )
                  }
                />
                {FORMAT_LABELS[f]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Uploads are on
        </label>
        <Button
          type="button"
          className="self-start"
          disabled={saving || !formats.length}
          onClick={save}
        >
          {saving ? <Spinner data-icon="inline-start" /> : null}
          Save settings
        </Button>
      </CardContent>
    </Card>
  );
}

function UploadCard({
  owners,
  disabled,
  reason,
  maxUploadBytes,
  formats,
}: {
  owners: { value: string; label: string }[];
  disabled: boolean;
  reason: string | null;
  maxUploadBytes: number;
  formats: MediaFormat[];
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<MediaCategory>("logo");
  const [owner, setOwner] = useState(owners[0]?.value ?? "");
  const [altEn, setAltEn] = useState("");
  const [altAr, setAltAr] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploading, start] = useTransition();
  const accept = formats
    .map((f) => (f === "svg" ? "image/svg+xml" : `image/${f}`))
    .join(",");
  const choose = (chosen: File | null) => {
    if (!chosen) return;
    if (chosen.size > maxUploadBytes) {
      toast.error(`That file is larger than ${formatBytes(maxUploadBytes)}.`);
      return;
    }
    setFile(chosen);
    if (!name) setName(chosen.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 120));
  };
  const upload = () =>
    start(async () => {
      if (!file) return;
      const form = new FormData();
      form.set("file", file);
      form.set("name", name);
      form.set("category", category);
      form.set("committeeId", owner);
      form.set("altEn", altEn);
      form.set("altAr", altAr);
      const result = await uploadMediaAction(form).catch(() => null);
      if (!result) {
        toast.error("The image could not be uploaded. Try again.");
        return;
      }
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        setFile(null);
        setName("");
        setAltEn("");
        setAltAr("");
        router.refresh();
      } else if (result.code === "DUPLICATE")
        toast.message(
          `${result.message} It is called “${result.asset?.name}”.`
        );
      else toast.error(result.message);
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ImagePlus aria-hidden="true" className="size-4" />
          Upload an image
        </CardTitle>
        <CardDescription>
          {reason ??
            `${formats.map((f) => FORMAT_LABELS[f]).join(", ")}, up to ${formatBytes(maxUploadBytes)}. Images are checked and re-encoded; SVGs become PNG.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          onDragOver={(e) => {
            if (disabled) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!disabled) choose(e.dataTransfer.files?.[0] ?? null);
          }}
          className={`flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed p-6 text-sm ${
            dragging ? "border-primary bg-primary/5" : ""
          } ${disabled ? "opacity-60" : ""}`}
        >
          <p>
            {file
              ? `${file.name} (${formatBytes(file.size)})`
              : "Drop an image here, or"}
          </p>
          <input
            ref={input}
            type="file"
            aria-label="Image file"
            accept={accept}
            className="hidden"
            onChange={(e) => {
              choose(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <Upload aria-hidden="true" data-icon="inline-start" />
            Choose a file
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1">
            <Label htmlFor="up-name">Name</Label>
            <Input
              id="up-name"
              value={name}
              maxLength={120}
              disabled={disabled}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="up-category">Category</Label>
            <select
              id="up-category"
              className={select}
              value={category}
              disabled={disabled}
              onChange={(e) => setCategory(e.target.value as MediaCategory)}
            >
              {MEDIA_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="up-owner">Owner</Label>
            <select
              id="up-owner"
              className={select}
              value={owner}
              disabled={disabled}
              onChange={(e) => setOwner(e.target.value)}
            >
              {owners.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="up-alt-en">Description (English, optional)</Label>
            <Input
              id="up-alt-en"
              value={altEn}
              maxLength={300}
              disabled={disabled}
              onChange={(e) => setAltEn(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="up-alt-ar">الوصف (اختياري)</Label>
            <Input
              id="up-alt-ar"
              dir="rtl"
              value={altAr}
              maxLength={300}
              disabled={disabled}
              onChange={(e) => setAltAr(e.target.value)}
            />
          </div>
        </div>
        <Button
          type="button"
          className="self-start"
          disabled={disabled || uploading || !file || !name.trim()}
          onClick={upload}
        >
          {uploading ? <Spinner data-icon="inline-start" /> : null}
          {uploading ? "Uploading…" : "Upload"}
        </Button>
      </CardContent>
    </Card>
  );
}

function LibraryManager({
  owners,
  reloadKey,
}: {
  owners: { value: string; label: string }[];
  reloadKey: string;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<MediaCategory | "">("");
  const [owner, setOwner] = useState("");
  const [sort, setSort] = useState<"recent" | "largest" | "name">("recent");
  const [assets, setAssets] = useState<(MediaAsset & { usageCount: number })[]>(
    []
  );
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [loading, start] = useTransition();
  const ticket = useRef(0);
  const load = useCallback(
    (offset: number) => {
      const mine = ++ticket.current;
      start(async () => {
        const result = await listMediaAction({
          search,
          category,
          owner: owner || undefined,
          sort,
          offset,
          limit: 36,
        });
        if (mine !== ticket.current) return;
        setTotal(result.total);
        setAssets((list) =>
          offset ? [...list, ...result.assets] : result.assets
        );
      });
    },
    [search, category, owner, sort]
  );
  useEffect(() => {
    const timer = window.setTimeout(() => load(0), search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [load, search, reloadKey]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Library</CardTitle>
        <CardDescription>
          {total} image{total === 1 ? "" : "s"}. Open one to rename it, change
          its category, see where it is used, or delete it when nothing uses it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-48 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Search the library"
              placeholder="Search by name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8"
            />
          </div>
          <select
            aria-label="Category"
            className={select}
            value={category}
            onChange={(e) => setCategory(e.target.value as MediaCategory | "")}
          >
            <option value="">Every category</option>
            {MEDIA_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          <select
            aria-label="Owner"
            className={select}
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            <option value="">Every owner</option>
            <option value="society">The Society</option>
            {owners
              .filter((o) => o.value)
              .map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
          </select>
          <select
            aria-label="Sort"
            className={select}
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
          >
            <option value="recent">Newest first</option>
            <option value="largest">Largest first</option>
            <option value="name">By name</option>
          </select>
        </div>
        <ul
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
          aria-label="Library"
        >
          {assets.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => setOpen(a.id)}
                className="flex w-full flex-col gap-1 rounded-md border p-2 text-start hover:border-foreground/40"
              >
                <span className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:12px_12px]">
                  {/* eslint-disable-next-line @next/next/no-img-element -- library thumbnail */}
                  <img
                    src={a.thumbUrl}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                  />
                </span>
                <span className="truncate text-sm" dir="auto">
                  {a.name}
                </span>
                <span className="text-xs text-muted-foreground">
                  {CATEGORY_LABELS[a.category]} · {formatBytes(a.bytes)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {a.usageCount
                    ? `Used in ${a.usageCount} place${a.usageCount === 1 ? "" : "s"}`
                    : "Not used"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {loading ? <Spinner aria-label="Loading" /> : null}
        {!loading && !assets.length ? (
          <p className="text-sm text-muted-foreground">No image matches.</p>
        ) : null}
        {assets.length < total && !loading ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() => load(assets.length)}
          >
            Show more
          </Button>
        ) : null}
      </CardContent>
      {open ? (
        <AssetDialog
          id={open}
          onClose={() => setOpen(null)}
          onChanged={() => load(0)}
        />
      ) : null}
    </Card>
  );
}

function AssetDialog({
  id,
  onClose,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const router = useRouter();
  const [asset, setAsset] = useState<MediaAsset | null>(null);
  const [usage, setUsage] = useState<MediaUse[]>([]);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<MediaCategory>("other");
  const [altEn, setAltEn] = useState("");
  const [altAr, setAltAr] = useState("");
  const [inUse, setInUse] = useState<string | null>(null);
  const [busy, start] = useTransition();
  useEffect(() => {
    let live = true;
    void getMediaAction(id).then((result) => {
      if (!live || result.code !== "SUCCESS" || !result.asset) return;
      setAsset(result.asset);
      setUsage(result.usage ?? []);
      setName(result.asset.name);
      setCategory(result.asset.category);
      setAltEn(result.asset.altEn ?? "");
      setAltAr(result.asset.altAr ?? "");
    });
    return () => {
      live = false;
    };
  }, [id]);
  const save = () =>
    start(async () => {
      const result = await updateMediaAction(id, {
        name,
        category,
        altEn,
        altAr,
      });
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        onChanged();
        onClose();
      } else toast.error(result.message);
    });
  const remove = () =>
    start(async () => {
      const result = await deleteMediaAction(id);
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        onChanged();
        router.refresh();
        onClose();
      } else if (result.code === "IN_USE") {
        setInUse(result.message);
        setUsage(result.usage ?? []);
      } else toast.error(result.message);
    });
  return (
    <Dialog open onOpenChange={(v) => (v ? null : onClose())}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{asset?.name ?? "Image"}</DialogTitle>
          <DialogDescription>
            {asset
              ? `${asset.width}×${asset.height} px · ${formatBytes(asset.bytes)} · ${asset.committee ?? "The Society"} · uploaded ${when(asset.createdAt)}${asset.uploadedByEmail ? ` by ${asset.uploadedByEmail}` : ""}`
              : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {asset ? (
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex items-center justify-center rounded-md border bg-[repeating-conic-gradient(#e5e7eb_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- the image itself */}
              <img
                src={asset.webUrl}
                alt=""
                className="max-h-80 max-w-full object-contain"
              />
            </div>
            <div className="flex flex-col gap-3">
              <div className="grid gap-1">
                <Label htmlFor="asset-name">Name</Label>
                <Input
                  id="asset-name"
                  value={name}
                  maxLength={120}
                  disabled={!asset.abilities.edit}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="asset-category">Category</Label>
                <select
                  id="asset-category"
                  className={select}
                  value={category}
                  disabled={!asset.abilities.edit}
                  onChange={(e) => setCategory(e.target.value as MediaCategory)}
                >
                  {MEDIA_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="asset-alt-en">Description (English)</Label>
                <Input
                  id="asset-alt-en"
                  value={altEn}
                  maxLength={300}
                  disabled={!asset.abilities.edit}
                  onChange={(e) => setAltEn(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="asset-alt-ar">الوصف</Label>
                <Input
                  id="asset-alt-ar"
                  dir="rtl"
                  value={altAr}
                  maxLength={300}
                  disabled={!asset.abilities.edit}
                  onChange={(e) => setAltAr(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium">Where it is used</p>
                {usage.length ? (
                  <ul className="flex flex-col gap-1 text-sm">
                    {usage.map((u) => (
                      <li key={`${u.kind}-${u.id}-${u.version ?? ""}`}>
                        <span className="text-muted-foreground">
                          {USE_LABELS[u.kind]}:{" "}
                        </span>
                        {u.kind === "email_template" ? (
                          <Link
                            className="underline underline-offset-4"
                            href={`/admin/communications/email/templates/${u.id}`}
                          >
                            {u.name}
                          </Link>
                        ) : u.kind === "certificate_template" ||
                          u.kind === "issued_certificates" ? (
                          <Link
                            className="underline underline-offset-4"
                            href={`/admin/certificates/templates/${u.id}`}
                          >
                            {u.name}
                            {u.version ? ` v${u.version}` : ""}
                          </Link>
                        ) : (
                          u.name
                        )}
                        {u.count ? ` (${u.count} certificates)` : ""}
                        {u.status ? ` · ${u.status}` : ""}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Nothing uses it.
                  </p>
                )}
              </div>
              {inUse ? (
                <Alert variant="destructive">
                  <AlertDescription>{inUse}</AlertDescription>
                </Alert>
              ) : null}
            </div>
          </div>
        ) : (
          <Spinner />
        )}
        <DialogFooter className="gap-2">
          {asset?.abilities.delete ? (
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={remove}
              className="me-auto"
            >
              <Trash2 aria-hidden="true" data-icon="inline-start" />
              Delete
            </Button>
          ) : null}
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
          {asset?.abilities.edit ? (
            <Button
              type="button"
              disabled={busy || !name.trim()}
              onClick={save}
            >
              Save
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
