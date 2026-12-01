"use client";

import { useId, useState, useTransition } from "react";
import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { toast } from "sonner";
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
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  MODES,
  MODE_LABELS,
  PAGE_LABELS,
  STATISTIC_KEYS,
  STATISTIC_LABELS,
  autoYear,
  moveItem,
  withYear,
  type PageKey,
  type PublicView,
  type StatisticKey,
  type StatisticMode,
  type StatisticSetting,
  type StatisticsAdmin,
  type StatisticsConfig,
  type YearEntry,
  type YearStatus,
} from "@/lib/statistics/config";
import {
  discardStatisticsDraftAction,
  publishStatisticsAction,
  saveStatisticsDraftAction,
  type StatisticsActionResult,
} from "./actions";

const number = new Intl.NumberFormat("en-GB");
const when = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Muscat",
  }).format(new Date(value));
/** Key order does not matter: the database stores JSON with its own key order. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b))
        )
      : v
  );
const select =
  "h-8 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";
const wholeOrNull = (value: string) =>
  value.trim() === ""
    ? null
    : /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : NaN;
const YEAR_STATUS: Record<YearStatus, string> = {
  auto: "Automatic",
  manual: "Manual",
  unknown: "Unknown",
};

/**
 * Statistics Management (ADR 0039). The editor keeps a local copy of the draft; Save draft stores
 * it (the database validates it and recalculates every figure and the preview), Publish makes the
 * saved draft public, Discard returns it to what is published. Without statistics.manage it is
 * read-only.
 */
export function StatisticsManager({ initial }: { initial: StatisticsAdmin }) {
  const [data, setData] = useState(initial);
  const [draft, setDraft] = useState<StatisticsConfig>(initial.draft);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [showPublished, setShowPublished] = useState(false);
  const dirty = stable(draft) !== stable(data.draft);
  const readOnly = !data.canManage;

  const apply = (result: StatisticsActionResult) => {
    if (result.ok) {
      setData(result.data);
      setDraft(result.data.draft);
      setProblem(null);
      toast.success(result.message);
    } else {
      setProblem(result.message);
      toast.error(result.message);
    }
  };
  const setStat = (key: StatisticKey, patch: Partial<StatisticSetting>) =>
    setDraft((d) => ({
      ...d,
      statistics: {
        ...d.statistics,
        [key]: { ...d.statistics[key], ...patch },
      },
    }));
  const setPage = (page: PageKey, patch: Record<string, unknown>) =>
    setDraft((d) => ({
      ...d,
      pages: { ...d.pages, [page]: { ...d.pages[page], ...patch } },
    }));
  const setItem = (
    page: PageKey,
    index: number,
    patch: Partial<StatisticsConfig["pages"]["home"]["items"][number]>
  ) =>
    setDraft((d) => {
      const items = d.pages[page].items.map((item, i) =>
        i === index ? { ...item, ...patch } : item
      );
      return {
        ...d,
        pages: { ...d.pages, [page]: { ...d.pages[page], items } },
      };
    });

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Draft and publishing
            {dirty ? (
              <Badge variant="destructive">Changes not saved</Badge>
            ) : data.unpublished ? (
              <Badge variant="secondary">Saved, not published</Badge>
            ) : (
              <Badge variant="outline">Published</Badge>
            )}
          </CardTitle>
          <CardDescription>
            Draft saved {when(data.draftUpdatedAt)}
            {data.draftUpdatedBy ? ` by ${data.draftUpdatedBy}` : ""} ·
            published {when(data.publishedAt)}
            {data.publishedBy ? ` by ${data.publishedBy}` : ""}. Calculated
            values are live as of {when(data.computedAt)}.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {readOnly ? (
            <p className="text-sm text-muted-foreground">
              You can view the statistics. Changing them needs the Manage public
              statistics permission.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={!dirty || pending}
                onClick={() =>
                  start(async () =>
                    apply(
                      await saveStatisticsDraftAction(data.draftRevision, draft)
                    )
                  )
                }
              >
                {pending ? <Spinner data-icon="inline-start" /> : null}
                Save draft
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={dirty || !data.unpublished || pending}
                onClick={() =>
                  start(async () =>
                    apply(await publishStatisticsAction(data.draftRevision))
                  )
                }
              >
                Publish
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={pending || (!data.unpublished && !dirty)}
                onClick={() => {
                  if (dirty && !data.unpublished) {
                    setDraft(data.draft);
                    return;
                  }
                  start(async () =>
                    apply(
                      await discardStatisticsDraftAction(data.draftRevision)
                    )
                  );
                }}
              >
                Discard draft
              </Button>
            </div>
          )}
          {dirty ? (
            <p className="text-sm text-muted-foreground" role="status">
              Save the draft to recalculate the figures and the preview below.
              Publishing uses the saved draft.
            </p>
          ) : null}
          {problem ? (
            <p className="text-sm text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <StatisticsTable
        data={data}
        draft={draft}
        readOnly={readOnly}
        setStat={setStat}
      />

      <div className="grid gap-6 @5xl/main:grid-cols-2">
        {(["home", "about"] as const).map((page) => (
          <PageDisplay
            key={page}
            page={page}
            draft={draft}
            readOnly={readOnly}
            setPage={setPage}
            setItem={setItem}
            move={(index, by) => setDraft((d) => moveItem(d, page, index, by))}
          />
        ))}
      </div>

      <AnnualRecord
        data={data}
        draft={draft}
        readOnly={readOnly}
        setDraft={setDraft}
      />

      <Card>
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>
            What the website shows{" "}
            {showPublished
              ? "now (published)."
              : "once the saved draft is published."}
            {dirty ? " Save the draft to include your latest changes." : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex gap-2" role="group" aria-label="Preview of">
            <Button
              type="button"
              size="sm"
              variant={showPublished ? "outline" : "secondary"}
              aria-pressed={!showPublished}
              onClick={() => setShowPublished(false)}
            >
              Saved draft
            </Button>
            <Button
              type="button"
              size="sm"
              variant={showPublished ? "secondary" : "outline"}
              aria-pressed={showPublished}
              onClick={() => setShowPublished(true)}
            >
              Published now
            </Button>
          </div>
          <Preview view={showPublished ? data.published : data.preview} />
        </CardContent>
      </Card>
    </div>
  );
}

function StatisticsTable({
  data,
  draft,
  readOnly,
  setStat,
}: {
  data: StatisticsAdmin;
  draft: StatisticsConfig;
  readOnly: boolean;
  setStat: (key: StatisticKey, patch: Partial<StatisticSetting>) => void;
}) {
  const id = useId();
  const shownOn = (key: StatisticKey) =>
    (["home", "about"] as const).filter(
      (page) =>
        draft.statistics[key].mode !== "hidden" &&
        draft.pages[page].enabled &&
        draft.pages[page].items.some((i) => i.key === key && i.visible)
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Statistics</CardTitle>
        <CardDescription>
          How each figure is calculated. Combined adds a verified historical
          value up to a date to the platform&apos;s records after that date, so
          nothing is counted twice.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Statistic</TableHead>
              <TableHead>Mode</TableHead>
              <TableHead className="text-right">Calculated</TableHead>
              <TableHead className="text-right">Historical</TableHead>
              <TableHead className="text-right">Public value</TableHead>
              <TableHead>Shown on</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {STATISTIC_KEYS.map((key) => {
              const s = draft.statistics[key];
              const e = data.evaluation.statistics[key];
              const pages = shownOn(key);
              return (
                <TableRow key={key} className="align-top">
                  <TableCell className="whitespace-normal">
                    <p className="font-medium">
                      {STATISTIC_LABELS[key].en}{" "}
                      <span
                        className="text-muted-foreground"
                        lang="ar"
                        dir="rtl"
                      >
                        {STATISTIC_LABELS[key].ar}
                      </span>
                    </p>
                    <p className="max-w-72 text-xs text-muted-foreground">
                      {STATISTIC_LABELS[key].source}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <div className="grid min-w-56 gap-2">
                      <select
                        className={select}
                        aria-label={`${STATISTIC_LABELS[key].en}: mode`}
                        value={s.mode}
                        disabled={readOnly}
                        onChange={(ev) =>
                          setStat(key, {
                            mode: ev.target.value as StatisticMode,
                          })
                        }
                      >
                        {MODES.map((m) => (
                          <option key={m} value={m}>
                            {MODE_LABELS[m].label}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-muted-foreground">
                        {MODE_LABELS[s.mode].hint}
                      </p>
                      {s.mode === "manual" ? (
                        <NumberField
                          id={`${id}-${key}-manual`}
                          label="Manual value"
                          value={s.manual}
                          disabled={readOnly}
                          onChange={(v) => setStat(key, { manual: v })}
                        />
                      ) : null}
                      {s.mode === "combined" ? (
                        <>
                          <NumberField
                            id={`${id}-${key}-historical`}
                            label="Verified historical value"
                            value={s.historical}
                            disabled={readOnly}
                            onChange={(v) => setStat(key, { historical: v })}
                          />
                          <div className="grid gap-1">
                            <Label htmlFor={`${id}-${key}-until`}>
                              Covers up to
                            </Label>
                            <Input
                              id={`${id}-${key}-until`}
                              type="date"
                              value={s.historicalUntil ?? ""}
                              disabled={readOnly}
                              onChange={(ev) =>
                                setStat(key, {
                                  historicalUntil: ev.target.value || null,
                                })
                              }
                            />
                          </div>
                        </>
                      ) : null}
                      {s.mode === "manual" || s.mode === "combined" ? (
                        <div className="grid gap-1">
                          <Label htmlFor={`${id}-${key}-note`}>
                            Source note
                          </Label>
                          <Input
                            id={`${id}-${key}-note`}
                            value={s.note ?? ""}
                            maxLength={500}
                            disabled={readOnly}
                            placeholder="Where the figure comes from"
                            onChange={(ev) =>
                              setStat(key, { note: ev.target.value || null })
                            }
                          />
                        </div>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {number.format(e.automatic)}
                    {e.platformPart !== null ? (
                      <span className="block text-xs text-muted-foreground">
                        {number.format(e.platformPart)} after{" "}
                        {e.historicalUntil}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {e.mode === "combined" && e.historical !== null
                      ? number.format(e.historical)
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {e.value === null ? (
                      <Badge variant="outline">Hidden</Badge>
                    ) : (
                      number.format(e.value)
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal text-sm">
                    {pages.length
                      ? pages.map((p) => PAGE_LABELS[p]).join(", ")
                      : "Not shown"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function NumberField({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: number | null;
  disabled: boolean;
  onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const parsed = wholeOrNull(text);
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        aria-invalid={Number.isNaN(parsed) || undefined}
        onChange={(ev) => {
          setText(ev.target.value);
          const v = wholeOrNull(ev.target.value);
          if (!Number.isNaN(v)) onChange(v);
        }}
      />
      {Number.isNaN(parsed) ? (
        <p className="text-xs text-destructive">Enter a whole number.</p>
      ) : null}
    </div>
  );
}

function PageDisplay({
  page,
  draft,
  readOnly,
  setPage,
  setItem,
  move,
}: {
  page: PageKey;
  draft: StatisticsConfig;
  readOnly: boolean;
  setPage: (page: PageKey, patch: Record<string, unknown>) => void;
  setItem: (
    page: PageKey,
    index: number,
    patch: Partial<StatisticsConfig["pages"]["home"]["items"][number]>
  ) => void;
  move: (index: number, by: -1 | 1) => void;
}) {
  const id = useId();
  const config = draft.pages[page];
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{PAGE_LABELS[page]}</CardTitle>
        <CardDescription>
          Which statistics show, in which order and with which words. Leave a
          label empty to keep the website&apos;s own wording. Hidden statistics
          leave no gap.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={config.enabled}
            disabled={readOnly}
            onCheckedChange={(v) => setPage(page, { enabled: v })}
          />
          Show the statistics section
        </label>
        {page === "about" ? (
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={draft.pages.about.chart}
              disabled={readOnly}
              onCheckedChange={(v) => setPage("about", { chart: v })}
            />
            Show the annual record chart
          </label>
        ) : null}
        <ol
          className="grid gap-2"
          aria-label={`${PAGE_LABELS[page]} statistics`}
        >
          {config.items.map((item, index) => {
            const name = STATISTIC_LABELS[item.key].en;
            const hiddenByMode = draft.statistics[item.key].mode === "hidden";
            return (
              <li key={item.key} className="grid gap-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={item.visible}
                      disabled={readOnly}
                      onChange={(ev) =>
                        setItem(page, index, { visible: ev.target.checked })
                      }
                    />
                    {index + 1}. {name}
                  </label>
                  <span className="flex items-center gap-1">
                    {hiddenByMode ? (
                      <Badge variant="outline">Hidden by its mode</Badge>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move ${name} up`}
                      disabled={readOnly || index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move ${name} down`}
                      disabled={readOnly || index === config.items.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" />
                    </Button>
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="grid gap-1">
                    <Label htmlFor={`${id}-${item.key}-en`}>
                      English label
                    </Label>
                    <Input
                      id={`${id}-${item.key}-en`}
                      value={item.label.en ?? ""}
                      maxLength={60}
                      disabled={readOnly}
                      placeholder={STATISTIC_LABELS[item.key].en}
                      onChange={(ev) =>
                        setItem(page, index, {
                          label: {
                            ...item.label,
                            en: ev.target.value.trim() ? ev.target.value : null,
                          },
                        })
                      }
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor={`${id}-${item.key}-ar`}>Arabic label</Label>
                    <Input
                      id={`${id}-${item.key}-ar`}
                      dir="rtl"
                      lang="ar"
                      value={item.label.ar ?? ""}
                      maxLength={60}
                      disabled={readOnly}
                      placeholder={STATISTIC_LABELS[item.key].ar}
                      onChange={(ev) =>
                        setItem(page, index, {
                          label: {
                            ...item.label,
                            ar: ev.target.value.trim() ? ev.target.value : null,
                          },
                        })
                      }
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function AnnualRecord({
  data,
  draft,
  readOnly,
  setDraft,
}: {
  data: StatisticsAdmin;
  draft: StatisticsConfig;
  readOnly: boolean;
  setDraft: (update: (d: StatisticsConfig) => StatisticsConfig) => void;
}) {
  const id = useId();
  const now = new Date().getFullYear();
  const [foundation, setFoundation] = useState(
    String(draft.history.foundationYear)
  );
  const automatic = new Map(
    data.evaluation.years.map((y) => [y.year, y.automatic])
  );
  const years = Array.from(
    { length: Math.max(0, now - draft.history.foundationYear + 1) },
    (_, i) => now - i
  );
  const entry = (year: number): YearEntry =>
    draft.history.years[String(year)] ?? autoYear();
  const set = (year: number, next: YearEntry) =>
    setDraft((d) => withYear(d, year, next));
  const knownTotals = (kind: "events" | "projects") => {
    let total = 0;
    let unknown = 0;
    for (const year of years) {
      const e = entry(year)[kind];
      if (e.status === "unknown") unknown++;
      else if (e.status === "manual") total += e.value ?? 0;
      else total += automatic.get(year)?.[kind] ?? 0;
    }
    return { total, unknown };
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Annual record</CardTitle>
        <CardDescription>
          Events (shown as activities) and projects for each year since the
          foundation, as the About page&apos;s chart shows them. A manual figure
          replaces the platform&apos;s count for that year; unknown is shown as
          unknown, never as zero. Restore automatic to undo a year&apos;s
          changes.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="grid gap-1">
            <Label htmlFor={`${id}-foundation`}>Foundation year</Label>
            <Input
              id={`${id}-foundation`}
              inputMode="numeric"
              className="w-28"
              value={foundation}
              disabled={readOnly}
              onChange={(ev) => {
                setFoundation(ev.target.value);
                const y = Number(ev.target.value);
                if (/^\d{4}$/.test(ev.target.value) && y >= 1950 && y <= now)
                  setDraft((d) => {
                    const kept = Object.fromEntries(
                      Object.entries(d.history.years).filter(
                        ([k]) => Number(k) >= y
                      )
                    );
                    return {
                      ...d,
                      history: { foundationYear: y, years: kept },
                    };
                  });
              }}
            />
          </div>
          {(["events", "projects"] as const).map((kind) => {
            const t = knownTotals(kind);
            return (
              <p key={kind} className="text-sm text-muted-foreground">
                {kind === "events" ? "Events" : "Projects"} in the record:{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {number.format(t.total)}
                </span>
                {t.unknown
                  ? ` + ${t.unknown} unknown year${t.unknown === 1 ? "" : "s"}`
                  : ""}
              </p>
            );
          })}
        </div>
        <div className="max-h-[36rem] overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Year</TableHead>
                <TableHead>Events</TableHead>
                <TableHead>Projects</TableHead>
                <TableHead>Year shown</TableHead>
                <TableHead>Note</TableHead>
                <TableHead>
                  <span className="sr-only">Restore</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {years.map((year) => {
                const e = entry(year);
                const auto = automatic.get(year);
                const changed = Boolean(draft.history.years[String(year)]);
                return (
                  <TableRow
                    key={year}
                    className="align-top"
                    data-hidden={e.hidden || undefined}
                  >
                    <TableCell className="font-medium tabular-nums">
                      {year}
                    </TableCell>
                    {(["events", "projects"] as const).map((kind) => (
                      <TableCell key={kind} className="whitespace-normal">
                        <YearValue
                          id={`${id}-${year}-${kind}`}
                          label={`${year} ${kind}`}
                          value={e[kind]}
                          automatic={auto?.[kind] ?? null}
                          disabled={readOnly}
                          onChange={(v) => set(year, { ...e, [kind]: v })}
                        />
                      </TableCell>
                    ))}
                    <TableCell>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={!e.hidden}
                          disabled={readOnly}
                          onChange={(ev) =>
                            set(year, { ...e, hidden: !ev.target.checked })
                          }
                        />
                        Shown
                      </label>
                    </TableCell>
                    <TableCell className="min-w-48">
                      <Input
                        aria-label={`${year} note`}
                        value={e.note ?? ""}
                        maxLength={500}
                        disabled={readOnly}
                        placeholder="Source or explanation"
                        onChange={(ev) =>
                          set(year, { ...e, note: ev.target.value || null })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      {changed && !readOnly ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => set(year, autoYear())}
                        >
                          <RotateCcw
                            aria-hidden="true"
                            data-icon="inline-start"
                          />
                          Restore automatic
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function YearValue({
  id,
  label,
  value,
  automatic,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: YearEntry["events"];
  automatic: number | null;
  disabled: boolean;
  onChange: (value: YearEntry["events"]) => void;
}) {
  const [text, setText] = useState(
    value.value === null ? "" : String(value.value)
  );
  return (
    <div className="grid min-w-40 gap-1">
      <span className="text-xs text-muted-foreground">
        Platform:{" "}
        {automatic === null ? "save to calculate" : number.format(automatic)}
      </span>
      <select
        className={select}
        aria-label={`${label}: source`}
        value={value.status}
        disabled={disabled}
        onChange={(ev) => {
          const status = ev.target.value as YearStatus;
          const v = status === "manual" ? (automatic ?? 0) : null;
          setText(v === null ? "" : String(v));
          onChange({ ...value, status, value: v });
        }}
      >
        {(Object.keys(YEAR_STATUS) as YearStatus[]).map((s) => (
          <option key={s} value={s}>
            {YEAR_STATUS[s]}
          </option>
        ))}
      </select>
      {value.status === "manual" ? (
        <Input
          id={id}
          aria-label={`${label}: value`}
          inputMode="numeric"
          value={text}
          disabled={disabled}
          aria-invalid={!/^\d+$/.test(text) || undefined}
          onChange={(ev) => {
            setText(ev.target.value);
            if (/^\d+$/.test(ev.target.value.trim()))
              onChange({ ...value, value: Number(ev.target.value.trim()) });
          }}
        />
      ) : null}
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={value.hidden}
          disabled={disabled}
          onChange={(ev) => onChange({ ...value, hidden: ev.target.checked })}
        />
        Hide in the chart
      </label>
    </div>
  );
}

function Preview({ view }: { view: PublicView }) {
  return (
    <div className="grid gap-6 @3xl/main:grid-cols-2">
      {(["home", "about"] as const).map((page) => {
        const p = view.pages[page];
        return (
          <section
            key={page}
            className="rounded-md border p-4"
            aria-label={`${PAGE_LABELS[page]} preview`}
          >
            <h3 className="mb-3 text-sm font-medium">{PAGE_LABELS[page]}</h3>
            {p.enabled ? (
              <dl className="grid grid-cols-2 gap-3">
                {p.items.map((item) => (
                  <div key={item.key} className="rounded-md bg-muted/50 p-3">
                    <dt className="text-xs text-muted-foreground">
                      {item.label.en ?? STATISTIC_LABELS[item.key].en}
                      <span className="block" lang="ar" dir="rtl">
                        {item.label.ar ?? STATISTIC_LABELS[item.key].ar}
                      </span>
                    </dt>
                    <dd className="text-xl font-semibold tabular-nums">
                      {number.format(item.value)}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">
                The statistics section is not shown.
              </p>
            )}
            {page === "about" ? (
              view.chart ? (
                <details className="mt-4 text-sm">
                  <summary className="cursor-pointer font-medium">
                    Annual chart: {view.chart.years.length} years
                  </summary>
                  <ul className="mt-2 grid max-h-60 gap-1 overflow-auto tabular-nums">
                    {view.chart.years.map((y) => (
                      <li key={y.year}>
                        {y.year}: events {show(y.events)} · projects{" "}
                        {show(y.projects)}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p className="mt-4 text-sm text-muted-foreground">
                  The annual chart is not shown.
                </p>
              )
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

const show = (v: number | "unknown" | null) =>
  v === null ? "hidden" : v === "unknown" ? "unknown" : number.format(v);
