"use client";

import { useState, type DragEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CheckSquare,
  ChevronDownSquare,
  CircleDot,
  Copy,
  FileUp,
  GripVertical,
  Hash,
  Heading,
  Mail,
  Phone,
  Plus,
  ScrollText,
  SeparatorHorizontal,
  ShieldCheck,
  TextCursorInput,
  ToggleLeft,
  Trash2,
  Type,
  AlignLeft,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  PARTICIPATION_QUESTION,
  TEXT_DEFAULT,
  TEXT_MAX,
  TYPE_LABELS,
  conditionSources,
  hasOptions,
  isQuestion,
  localized,
  newId,
  repairConditions,
  type Condition,
  type Item,
  type ItemType,
  type Option,
  type Structure,
  type Validation,
} from "@/lib/forms/structure";
import { teammateOverview, teammateQuestions } from "@/lib/forms/teammates";
import type { ParticipationMode } from "@/lib/forms/types";

// The form builder (ADR 0046): a palette of question types (click or drag onto the canvas), the
// canvas (select, drag or move up and down, duplicate, delete), and the selected item's
// properties: English and Arabic text, required, options, validation and one condition. Edits that
// leave a condition pointing at a later, deleted or changed question remove that condition.

const PALETTE: {
  group: string;
  types: { type: ItemType; icon: typeof Type }[];
}[] = [
  {
    group: "Text",
    types: [
      { type: "short_text", icon: TextCursorInput },
      { type: "long_text", icon: AlignLeft },
      { type: "email", icon: Mail },
      { type: "phone", icon: Phone },
      { type: "number", icon: Hash },
      { type: "date", icon: Calendar },
    ],
  },
  {
    group: "Choice",
    types: [
      { type: "dropdown", icon: ChevronDownSquare },
      { type: "single_choice", icon: CircleDot },
      { type: "multiple_choice", icon: CheckSquare },
      { type: "yes_no", icon: ToggleLeft },
      { type: "consent", icon: ShieldCheck },
      { type: "file", icon: FileUp },
    ],
  },
  {
    group: "Layout",
    types: [
      { type: "section", icon: Heading },
      { type: "description", icon: ScrollText },
      { type: "page_break", icon: SeparatorHorizontal },
    ],
  },
];
const ICONS = Object.fromEntries(
  PALETTE.flatMap((g) => g.types.map((t) => [t.type, t.icon]))
) as Record<ItemType, typeof Type>;

const NEW = "application/x-essqu-form-type";
const MOVE = "application/x-essqu-form-move";

function newItem(type: ItemType): Item {
  const id = newId("q");
  if (type === "page_break") return { id, type };
  if (type === "section") return { id, type, label: { en: "", ar: "" } };
  if (type === "description")
    return { id, type, label: { en: "", ar: "" }, help: { en: "", ar: "" } };
  const item: Item = { id, type, label: { en: "", ar: "" }, required: false };
  if (hasOptions(type))
    item.options = [1, 2].map((n) => ({
      id: newId("o"),
      label: { en: `Option ${n}`, ar: `الخيار ${n}` },
    }));
  if (type === "consent") item.required = true;
  return item;
}

export function FormBuilder({
  structure,
  onChange,
  participation,
  problems = [],
  readOnly = false,
  onRepair,
}: {
  structure: Structure;
  onChange: (structure: Structure) => void;
  participation: ParticipationMode;
  problems?: string[];
  readOnly?: boolean;
  /** Called with the items whose condition an edit removed. */
  onRepair?: (dropped: string[]) => void;
}) {
  const [selected, setSelected] = useState<string | null>(
    structure.items[0]?.id ?? null
  );
  const [dropAt, setDropAt] = useState<number | null>(null);
  const items = structure.items;
  const index = items.findIndex((i) => i.id === selected);
  const item = index >= 0 ? items[index] : null;
  const flagged = new Set(problems.map((p) => p.split(":")[1]).filter(Boolean));
  const fromTeammates = new Set(teammateQuestions(structure, participation));

  /** Applies a change, repairing conditions it broke. */
  function commit(next: Item[]) {
    const repaired = repairConditions({ items: next });
    if (repaired.dropped.length) onRepair?.(repaired.dropped);
    onChange(repaired.structure);
  }
  function insert(type: ItemType, at = index >= 0 ? index + 1 : items.length) {
    if (readOnly) return;
    const created = newItem(type);
    const next = [...items];
    next.splice(at, 0, created);
    commit(next);
    setSelected(created.id);
  }
  function move(from: number, to: number) {
    if (
      readOnly ||
      to < 0 ||
      to > items.length ||
      from === to ||
      from + 1 === to
    )
      return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, moved);
    commit(next);
  }
  function update(patch: Partial<Item>) {
    if (readOnly || !item) return;
    commit(items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)));
  }
  function remove(id: string) {
    if (readOnly) return;
    const at = items.findIndex((i) => i.id === id);
    commit(items.filter((i) => i.id !== id));
    setSelected(items[at + 1]?.id ?? items[at - 1]?.id ?? null);
  }
  function duplicate(id: string) {
    if (readOnly) return;
    const at = items.findIndex((i) => i.id === id);
    const copy: Item = { ...structuredClone(items[at]), id: newId("q") };
    const next = [...items];
    next.splice(at + 1, 0, copy);
    commit(next);
    setSelected(copy.id);
  }
  function onDrop(event: DragEvent, at: number) {
    event.preventDefault();
    setDropAt(null);
    const type = event.dataTransfer.getData(NEW);
    const from = event.dataTransfer.getData(MOVE);
    if (type) insert(type as ItemType, at);
    else if (from !== "") move(Number(from), at);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,1fr)_22rem]">
      <aside aria-label="Question types" className="flex flex-col gap-3">
        {PALETTE.map((g) => (
          <div key={g.group} className="flex flex-col gap-1">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {g.group}
            </p>
            {g.types.map(({ type, icon: Icon }) => (
              <button
                key={type}
                type="button"
                disabled={readOnly}
                draggable={!readOnly}
                onDragStart={(e) => {
                  e.dataTransfer.setData(NEW, type);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => insert(type)}
                className="flex items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-start text-sm hover:bg-muted disabled:opacity-50"
              >
                <Icon
                  aria-hidden="true"
                  className="size-4 text-muted-foreground"
                />
                <span>{TYPE_LABELS[type]}</span>
                <Plus
                  aria-hidden="true"
                  className="ms-auto size-3.5 text-muted-foreground"
                />
              </button>
            ))}
          </div>
        ))}
      </aside>

      <ol
        aria-label="Form questions"
        className="flex min-h-48 flex-col gap-2 rounded-lg border border-dashed p-2"
        onDragOver={(e) => {
          e.preventDefault();
          if (!items.length) setDropAt(0);
        }}
        onDrop={(e) => onDrop(e, dropAt ?? items.length)}
      >
        {items.length === 0 ? (
          <li className="m-auto max-w-xs py-10 text-center text-sm text-muted-foreground">
            Add the first question from the list, or drag one here. Name, email
            and phone are always asked; you don&apos;t need to add them.
          </li>
        ) : null}
        {items.map((it, i) => {
          const Icon = ICONS[it.type];
          const label = localized(it.label, "en") || localized(it.help, "en");
          return (
            <li
              key={it.id}
              draggable={!readOnly}
              onDragStart={(e) => {
                e.dataTransfer.setData(MOVE, String(i));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const box = e.currentTarget.getBoundingClientRect();
                setDropAt(e.clientY < box.top + box.height / 2 ? i : i + 1);
              }}
              onDrop={(e) => {
                e.stopPropagation();
                onDrop(e, dropAt ?? i);
              }}
              onDragEnd={() => setDropAt(null)}
              className={[
                "group relative rounded-md border bg-background p-3 transition-colors",
                selected === it.id
                  ? "border-primary ring-2 ring-primary/30"
                  : "hover:border-foreground/30",
                flagged.has(it.id) ? "border-destructive" : "",
                dropAt === i
                  ? "before:absolute before:inset-x-0 before:-top-1.5 before:h-0.5 before:bg-primary"
                  : "",
                dropAt === i + 1 && i === items.length - 1
                  ? "after:absolute after:inset-x-0 after:-bottom-1.5 after:h-0.5 after:bg-primary"
                  : "",
                it.type === "page_break" ? "border-dashed bg-muted/40" : "",
              ].join(" ")}
            >
              <div className="flex items-start gap-2">
                <GripVertical
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 cursor-grab text-muted-foreground"
                />
                <button
                  type="button"
                  aria-pressed={selected === it.id}
                  onClick={() => setSelected(it.id)}
                  className="flex min-w-0 flex-1 flex-col items-start gap-1 text-start"
                >
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Icon aria-hidden="true" className="size-3.5" />
                    {TYPE_LABELS[it.type]}
                    {it.required ? (
                      <Badge variant="secondary">Required</Badge>
                    ) : null}
                    {it.condition ? (
                      <Badge variant="outline">Conditional</Badge>
                    ) : null}
                    {fromTeammates.has(it.id) ? (
                      <Badge variant="outline">From teammates</Badge>
                    ) : null}
                    {flagged.has(it.id) ? (
                      <Badge variant="destructive">Incomplete</Badge>
                    ) : null}
                  </span>
                  <span
                    className={`truncate text-sm ${label ? "" : "text-muted-foreground italic"}`}
                  >
                    {it.type === "page_break"
                      ? "New page"
                      : label || "No label yet"}
                  </span>
                  {hasOptions(it.type) ? (
                    <span className="text-xs text-muted-foreground">
                      {(it.options ?? [])
                        .map((o) => localized(o.label, "en") || "—")
                        .join(" · ")}
                    </span>
                  ) : null}
                </button>
                <div className="flex shrink-0 gap-0.5 opacity-70 group-hover:opacity-100">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Move up"
                    disabled={readOnly || i === 0}
                    onClick={() => move(i, i - 1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Move down"
                    disabled={readOnly || i === items.length - 1}
                    onClick={() => move(i, i + 2)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Duplicate"
                    disabled={readOnly}
                    onClick={() => duplicate(it.id)}
                  >
                    <Copy aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Delete"
                    disabled={readOnly}
                    onClick={() => remove(it.id)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <aside
        aria-label="Selected question"
        className="flex flex-col gap-4 rounded-lg border p-3"
      >
        {item ? (
          <Properties
            key={item.id}
            item={item}
            index={index}
            structure={structure}
            participation={participation}
            readOnly={readOnly}
            onChange={update}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Select a question to edit it.
          </p>
        )}
      </aside>
    </div>
  );
}

function Bilingual({
  id,
  label,
  value,
  onChange,
  multiline,
  max,
  disabled,
}: {
  id: string;
  label: string;
  value: { en?: string; ar?: string } | undefined;
  onChange: (value: { en: string; ar: string }) => void;
  multiline?: boolean;
  max: number;
  disabled?: boolean;
}) {
  const Field = multiline ? Textarea : Input;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-sm font-medium">{label}</legend>
      <Field
        id={`${id}-en`}
        aria-label={`${label} (English)`}
        placeholder="English"
        maxLength={max}
        disabled={disabled}
        value={value?.en ?? ""}
        onChange={(e) => onChange({ en: e.target.value, ar: value?.ar ?? "" })}
      />
      <Field
        id={`${id}-ar`}
        aria-label={`${label} (Arabic)`}
        placeholder="العربية"
        dir="rtl"
        lang="ar"
        maxLength={max}
        disabled={disabled}
        value={value?.ar ?? ""}
        onChange={(e) => onChange({ en: value?.en ?? "", ar: e.target.value })}
      />
    </fieldset>
  );
}

const numberOrUndefined = (v: string) =>
  v.trim() === "" ? undefined : Number(v);

function Properties({
  item,
  index,
  structure,
  participation,
  readOnly,
  onChange,
}: {
  item: Item;
  index: number;
  structure: Structure;
  participation: ParticipationMode;
  readOnly: boolean;
  onChange: (patch: Partial<Item>) => void;
}) {
  const v = item.validation ?? {};
  const setValidation = (patch: Partial<Validation>) => {
    const next: Validation = { ...v, ...patch };
    for (const k of Object.keys(next) as (keyof Validation)[])
      if (
        next[k] === undefined ||
        (typeof next[k] === "number" && Number.isNaN(next[k] as number))
      )
        delete next[k];
    onChange({ validation: Object.keys(next).length ? next : undefined });
  };
  const id = `prop-${item.id}`;
  // ADR 0053: a question a team answers, and whether its wording says it is about teammates.
  const asked =
    participation === "individual"
      ? undefined
      : teammateOverview(structure).find((q) => q.item.id === item.id);

  if (item.type === "page_break")
    return (
      <p className="text-sm text-muted-foreground">
        A page break starts a new page. People see the questions before it
        first, then press Next.
      </p>
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-type`}>Type</Label>
        <select
          id={`${id}-type`}
          className="h-9 rounded-md border bg-background px-2 text-sm"
          disabled={readOnly}
          value={item.type}
          onChange={(e) => {
            const type = e.target.value as ItemType;
            const fresh = newItem(type);
            onChange({
              type,
              options: hasOptions(type)
                ? item.options?.length
                  ? item.options
                  : fresh.options
                : undefined,
              validation: undefined,
              required: isQuestion(type) ? (item.required ?? false) : undefined,
              // Only a question can be about teammates.
              teammate: isQuestion(type) ? item.teammate : undefined,
              help: type === "page_break" ? undefined : item.help,
              label: type === "page_break" ? undefined : item.label,
              condition: type === "page_break" ? undefined : item.condition,
            });
          }}
        >
          {(Object.keys(TYPE_LABELS) as ItemType[])
            .filter((t) => t !== "page_break")
            .map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
        </select>
      </div>
      <Bilingual
        id={`${id}-label`}
        label={
          item.type === "section"
            ? "Section title"
            : item.type === "description"
              ? "Title (optional)"
              : item.type === "consent"
                ? "Agreement text"
                : "Question"
        }
        value={item.label}
        max={300}
        disabled={readOnly}
        onChange={(label) => onChange({ label })}
      />
      <Bilingual
        id={`${id}-help`}
        label={item.type === "description" ? "Text" : "Help text (optional)"}
        value={item.help}
        max={2000}
        multiline
        disabled={readOnly}
        onChange={(help) =>
          onChange({
            help:
              help.en || help.ar || item.type === "description"
                ? help
                : undefined,
          })
        }
      />
      {isQuestion(item.type) ? (
        <label className="flex items-center justify-between gap-2 text-sm">
          Required
          <Switch
            checked={item.required === true}
            disabled={readOnly}
            onCheckedChange={(c) => onChange({ required: c })}
          />
        </label>
      ) : null}
      {asked ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-teammate`}>About teammates</Label>
          <select
            id={`${id}-teammate`}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            disabled={readOnly}
            value={item.teammate === undefined ? "" : String(item.teammate)}
            onChange={(e) =>
              onChange({
                teammate:
                  e.target.value === "" ? undefined : e.target.value === "true",
              })
            }
            aria-describedby={`${id}-teammate-hint`}
          >
            <option value="">
              Automatic: {asked.automatic ? "yes" : "no"}, from its wording
            </option>
            <option value="true">Yes: the leader asks teammates</option>
            <option value="false">No: the leader answers it</option>
          </select>
          <p
            id={`${id}-teammate-hint`}
            className="text-xs text-muted-foreground"
          >
            Questions about teammates are in the message that “Copy required
            details” gives a team leader.
          </p>
        </div>
      ) : null}
      {hasOptions(item.type) ? (
        <OptionsEditor
          options={item.options ?? []}
          readOnly={readOnly}
          onChange={(options) => onChange({ options })}
        />
      ) : null}
      {item.type === "short_text" || item.type === "long_text" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-max`}>Longest answer (characters)</Label>
          <Input
            id={`${id}-max`}
            type="number"
            min={1}
            max={TEXT_MAX[item.type]}
            placeholder={String(TEXT_DEFAULT[item.type])}
            disabled={readOnly}
            value={v.maxLength ?? ""}
            onChange={(e) =>
              setValidation({ maxLength: numberOrUndefined(e.target.value) })
            }
          />
        </div>
      ) : null}
      {item.type === "number" ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-min`}>Smallest</Label>
            <Input
              id={`${id}-min`}
              type="number"
              disabled={readOnly}
              value={typeof v.min === "number" ? v.min : ""}
              onChange={(e) =>
                setValidation({ min: numberOrUndefined(e.target.value) })
              }
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-maxn`}>Largest</Label>
            <Input
              id={`${id}-maxn`}
              type="number"
              disabled={readOnly}
              value={typeof v.max === "number" ? v.max : ""}
              onChange={(e) =>
                setValidation({ max: numberOrUndefined(e.target.value) })
              }
            />
          </div>
          <label className="col-span-2 flex items-center justify-between gap-2 text-sm">
            Whole numbers only
            <Switch
              checked={v.integer === true}
              disabled={readOnly}
              onCheckedChange={(c) =>
                setValidation({ integer: c || undefined })
              }
            />
          </label>
        </div>
      ) : null}
      {item.type === "date" ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-dmin`}>Earliest</Label>
            <Input
              id={`${id}-dmin`}
              type="date"
              disabled={readOnly}
              value={typeof v.min === "string" ? v.min : ""}
              onChange={(e) =>
                setValidation({ min: e.target.value || undefined })
              }
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-dmax`}>Latest</Label>
            <Input
              id={`${id}-dmax`}
              type="date"
              disabled={readOnly}
              value={typeof v.max === "string" ? v.max : ""}
              onChange={(e) =>
                setValidation({ max: e.target.value || undefined })
              }
            />
          </div>
        </div>
      ) : null}
      {item.type === "multiple_choice" ? (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-smin`}>At least</Label>
            <Input
              id={`${id}-smin`}
              type="number"
              min={0}
              max={50}
              disabled={readOnly}
              value={v.minSelected ?? ""}
              onChange={(e) =>
                setValidation({
                  minSelected: numberOrUndefined(e.target.value),
                })
              }
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-smax`}>At most</Label>
            <Input
              id={`${id}-smax`}
              type="number"
              min={1}
              max={50}
              disabled={readOnly}
              value={v.maxSelected ?? ""}
              onChange={(e) =>
                setValidation({
                  maxSelected: numberOrUndefined(e.target.value),
                })
              }
            />
          </div>
        </div>
      ) : null}
      {item.type === "file" ? (
        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="font-medium">Accepted files (at most 4 MB)</legend>
          {(["pdf", "image"] as const).map((k) => {
            const types = v.types ?? ["pdf", "image"];
            return (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={readOnly || (types.length === 1 && types[0] === k)}
                  checked={types.includes(k)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...types, k]
                      : types.filter((t) => t !== k);
                    setValidation({
                      types: next.length === 2 ? undefined : next,
                    });
                  }}
                />
                {k === "pdf" ? "PDF documents" : "Images (JPEG, PNG)"}
              </label>
            );
          })}
        </fieldset>
      ) : null}
      <ConditionEditor
        condition={item.condition}
        sources={conditionSources(structure, index)}
        participation={participation}
        readOnly={readOnly}
        onChange={(condition) => onChange({ condition })}
        section={item.type === "section"}
      />
    </div>
  );
}

function OptionsEditor({
  options,
  readOnly,
  onChange,
}: {
  options: Option[];
  readOnly: boolean;
  onChange: (options: Option[]) => void;
}) {
  const set = (i: number, label: { en: string; ar: string }) =>
    onChange(options.map((o, j) => (j === i ? { ...o, label } : o)));
  const move = (i: number, to: number) => {
    const next = [...options];
    const [moved] = next.splice(i, 1);
    next.splice(to, 0, moved);
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">Options</legend>
      {options.map((o, i) => (
        <div key={o.id} className="flex flex-col gap-1 rounded-md border p-2">
          <div className="flex gap-1">
            <Input
              aria-label={`Option ${i + 1} (English)`}
              placeholder="English"
              disabled={readOnly}
              value={o.label?.en ?? ""}
              maxLength={200}
              onChange={(e) =>
                set(i, { en: e.target.value, ar: o.label?.ar ?? "" })
              }
            />
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Move option ${i + 1} up`}
              disabled={readOnly || i === 0}
              onClick={() => move(i, i - 1)}
            >
              <ArrowUp aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove option ${i + 1}`}
              disabled={readOnly || options.length <= 1}
              onClick={() => onChange(options.filter((_, j) => j !== i))}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
          <Input
            aria-label={`Option ${i + 1} (Arabic)`}
            placeholder="العربية"
            dir="rtl"
            lang="ar"
            disabled={readOnly}
            value={o.label?.ar ?? ""}
            maxLength={200}
            onChange={(e) =>
              set(i, { en: o.label?.en ?? "", ar: e.target.value })
            }
          />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={readOnly || options.length >= 50}
        onClick={() =>
          onChange([
            ...options,
            {
              id: newId("o"),
              label: {
                en: `Option ${options.length + 1}`,
                ar: `الخيار ${options.length + 1}`,
              },
            },
          ])
        }
      >
        <Plus aria-hidden="true" data-icon="inline-start" />
        Add an option
      </Button>
    </fieldset>
  );
}

function ConditionEditor({
  condition,
  sources,
  participation,
  readOnly,
  onChange,
  section,
}: {
  condition: Condition | undefined;
  sources: Item[];
  participation: ParticipationMode;
  readOnly: boolean;
  onChange: (condition: Condition | undefined) => void;
  section: boolean;
}) {
  const withParticipation = participation !== "individual";
  const source = sources.find((s) => s.id === condition?.question);
  const choices: { value: string; label: string; json: string | boolean }[] =
    condition?.question === PARTICIPATION_QUESTION
      ? [
          { value: "individual", label: "an individual", json: "individual" },
          { value: "team", label: "a team", json: "team" },
        ]
      : source?.type === "yes_no"
        ? [
            { value: "true", label: "Yes", json: true },
            { value: "false", label: "No", json: false },
          ]
        : (source?.options ?? []).map((o) => ({
            value: o.id,
            label: localized(o.label, "en") || o.id,
            json: o.id,
          }));
  const ops: { value: Condition["op"]; label: string }[] =
    condition?.question === PARTICIPATION_QUESTION || source?.type === "yes_no"
      ? [{ value: "equals", label: "is" }]
      : source?.type === "multiple_choice"
        ? [{ value: "includes", label: "includes" }]
        : [
            { value: "equals", label: "is" },
            { value: "not_equals", label: "is not" },
          ];
  const select = "h-9 rounded-md border bg-background px-2 text-sm";
  const start = (question: string) => {
    if (!question) return onChange(undefined);
    if (question === PARTICIPATION_QUESTION)
      return onChange({ question, op: "equals", value: "team" });
    const s = sources.find((x) => x.id === question)!;
    if (s.type === "yes_no")
      return onChange({ question, op: "equals", value: true });
    const first = s.options?.[0]?.id ?? "";
    onChange({
      question,
      op: s.type === "multiple_choice" ? "includes" : "equals",
      value: first,
    });
  };
  if (!sources.length && !withParticipation)
    return (
      <p className="text-xs text-muted-foreground">
        To show this {section ? "section" : "question"} only after a particular
        answer, add a choice or yes/no question before it.
      </p>
    );
  return (
    <fieldset className="flex flex-col gap-2 rounded-md bg-muted/40 p-2">
      <legend className="text-sm font-medium">
        Show {section ? "this section" : "this question"}
      </legend>
      <select
        aria-label="Depends on"
        className={select}
        disabled={readOnly}
        value={condition?.question ?? ""}
        onChange={(e) => start(e.target.value)}
      >
        <option value="">Always</option>
        {withParticipation ? (
          <option value={PARTICIPATION_QUESTION}>
            Only when registering as…
          </option>
        ) : null}
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            Only when “{localized(s.label, "en") || "Untitled question"}”…
          </option>
        ))}
      </select>
      {condition ? (
        <div className="grid grid-cols-[auto_1fr] gap-2">
          <select
            aria-label="Comparison"
            className={select}
            disabled={readOnly || ops.length === 1}
            value={condition.op}
            onChange={(e) =>
              onChange({ ...condition, op: e.target.value as Condition["op"] })
            }
          >
            {ops.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Answer"
            className={select}
            disabled={readOnly}
            value={String(condition.value)}
            onChange={(e) =>
              onChange({
                ...condition,
                value: choices.find((c) => c.value === e.target.value)!.json,
              })
            }
          >
            {choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </fieldset>
  );
}
