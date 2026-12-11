"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Eye, FileJson, Link2, PencilRuler, Upload } from "lucide-react";
import { FormBuilder } from "@/components/forms/form-builder";
import { FormPreview } from "@/components/forms/form-preview";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { Textarea } from "@/components/ui/textarea";
import { composeImport, COMPOSE_PROBLEMS } from "@/lib/forms/import/compose";
import {
  normalize,
  SUPPORT_LABELS,
  type ImportDraft,
  type ReportEntry,
} from "@/lib/forms/import/normalize";
import type { SourceForm } from "@/lib/forms/import/source";
import type { LanguageMode } from "@/lib/forms/import/text";
import { publishProblem } from "@/lib/forms/messages";
import {
  isQuestion,
  localized,
  MAX_OPTIONS,
  repairConditions,
  structureProblems,
  type Item,
  type Language,
  type Structure,
} from "@/lib/forms/structure";
import type {
  FormStatus,
  ParticipationMode,
  PhoneMode,
} from "@/lib/forms/types";
import {
  confirmImportAction,
  disconnectGoogleAction,
  loadJsonAction,
  loadLinkAction,
  type ConfirmSpec,
} from "./actions";

export type ImportTarget = {
  id: string;
  title: string;
  status: FormStatus;
  revision: number;
  draft: Structure;
  answered: Record<string, number>;
  eventForm: boolean;
  hasRegistrations: boolean;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  phoneMode: PhoneMode;
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
};

type Connection = {
  configured: boolean;
  connected: boolean;
  expiresAt: string | null;
};

const select =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs";
const JSON_LIMIT = 1024 * 1024;
const METHOD_LABELS = {
  api: "Read through your Google account (Forms API)",
  public: "Read from the form's public page",
  json: "Read from a JSON export",
} as const;
const REASONS: Record<NonNullable<ReportEntry["reason"]>, string> = {
  duplicate: "Already in the form",
  similar: "Similar question exists",
  built_in: "Asked by every registration",
  nothing: "Nothing to import",
};

const itemLabel = (item: Item) =>
  localized(item.label, "en") ||
  localized(item.label, "ar") ||
  localized(item.help, "en") ||
  localized(item.help, "ar") ||
  (item.type === "page_break" ? "Page break" : "Untitled");

function supportVariant(support: ReportEntry["support"]) {
  return support === "full"
    ? ("secondary" as const)
    : support === "partial"
      ? ("outline" as const)
      : ("destructive" as const);
}

export function ImportClient({
  target,
  owners,
  projects,
  google,
  notice,
}: {
  target: ImportTarget | null;
  owners: { value: string; label: string }[];
  projects: { id: string; title: string }[];
  google: Connection;
  notice: { tone: "info" | "error"; text: string } | null;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [method, setMethod] = useState<"link" | "json">("link");
  const [link, setLink] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connection, setConnection] = useState(google);
  const [loaded, setLoaded] = useState<{
    source: SourceForm;
    method: "api" | "public" | "json";
  } | null>(null);
  const [language, setLanguage] = useState<LanguageMode>("auto");
  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [structure, setStructure] = useState<Structure>({ items: [] });
  const [stash, setStash] = useState<Record<string, Item>>({});
  const [edited, setEdited] = useState(false);
  const [view, setView] = useState<"build" | "preview">("build");
  const [previewLang, setPreviewLang] = useState<Language>("en");
  // Where the import goes.
  const [mode, setMode] = useState<"append" | "replace">("append");
  const [removeAnswered, setRemoveAnswered] = useState(false);
  const [useDetails, setUseDetails] = useState(false);
  const [owner, setOwner] = useState(owners[0]?.value ?? "");
  const [project, setProject] = useState("");
  const [details, setDetails] = useState({
    titleEn: "",
    titleAr: "",
    descriptionEn: "",
    descriptionAr: "",
  });
  const [confirming, setConfirming] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function begin(source: SourceForm, lang: LanguageMode) {
    const next = normalize(source, { language: lang, existing: target?.draft });
    const included = new Set(
      next.report.filter((e) => e.include).flatMap((e) => e.itemIds)
    );
    setDraft(next);
    setStructure(
      repairConditions({ items: next.items.filter((i) => included.has(i.id)) })
        .structure
    );
    setStash({});
    setEdited(false);
    setDetails({
      titleEn: next.title.en,
      titleAr: next.title.ar,
      descriptionEn: next.description.en,
      descriptionAr: next.description.ar,
    });
    setSaveError(null);
  }

  function received(result: Awaited<ReturnType<typeof loadLinkAction>>) {
    if (!result.ok) {
      setLoadError(result.message);
      return;
    }
    if (
      draft &&
      edited &&
      !window.confirm(
        "Read the new form? Your changes to the current one are discarded."
      )
    )
      return;
    setLoadError(null);
    setLoaded({ source: result.source, method: result.method });
    begin(result.source, language);
    toast.success(`Read “${result.source.title || "Untitled form"}”.`);
  }

  function readLink() {
    if (!link.trim()) {
      setLoadError("Paste a Google Forms link first.");
      return;
    }
    start(async () => received(await loadLinkAction(link.trim())));
  }

  function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > JSON_LIMIT) {
      setLoadError(
        "The file is larger than 1 MB, which no Google Form export needs."
      );
      return;
    }
    start(async () => {
      const text = await file.text();
      received(await loadJsonAction(text));
      if (fileRef.current) fileRef.current.value = "";
    });
  }

  function changeLanguage(next: LanguageMode) {
    if (!loaded) return;
    if (
      edited &&
      !window.confirm(
        "Change how languages are mapped? Your edits to the imported questions are discarded."
      )
    )
      return;
    setLanguage(next);
    begin(loaded.source, next);
  }

  function commit(items: Item[], fromBuilder = false) {
    const repaired = repairConditions({ items });
    if (repaired.dropped.length)
      toast.warning(
        `${repaired.dropped.length} condition${repaired.dropped.length === 1 ? " was" : "s were"} removed because the question it depended on is no longer before it.`
      );
    setStructure(repaired.structure);
    if (fromBuilder) setEdited(true);
  }

  const present = useMemo(
    () => new Set(structure.items.map((i) => i.id)),
    [structure]
  );

  const composed = useMemo(
    () =>
      composeImport({
        existing: target?.draft ?? { items: [] },
        answered: target?.answered ?? {},
        imported: structure.items,
        mode: target ? mode : "new",
        removeAnswered,
      }),
    [target, structure, mode, removeAnswered]
  );
  const baseIds = useMemo(() => {
    if (!target) return new Set<string>();
    return new Set(
      (mode === "append" ? target.draft.items : composed.kept).map((i) => i.id)
    );
  }, [target, mode, composed.kept]);

  function toggle(entry: ReportEntry, on: boolean) {
    if (!draft) return;
    if (on) {
      const order = new Map(draft.items.map((item, n) => [item.id, n]));
      const items = [...structure.items];
      for (const id of entry.itemIds) {
        if (present.has(id)) continue;
        const item = stash[id] ?? draft.items.find((i) => i.id === id);
        if (!item) continue;
        const rank = order.get(id) ?? Number.MAX_SAFE_INTEGER;
        const at = items.findIndex((i) => (order.get(i.id) ?? -1) > rank);
        items.splice(at < 0 ? items.length : at, 0, item);
      }
      commit(items);
    } else {
      const leaving = structure.items.filter((i) =>
        entry.itemIds.includes(i.id)
      );
      setStash((s) => ({
        ...s,
        ...Object.fromEntries(leaving.map((i) => [i.id, i])),
      }));
      commit(structure.items.filter((i) => !entry.itemIds.includes(i.id)));
    }
  }

  const entryState = (entry: ReportEntry) => {
    if (!entry.itemIds.length) return "none" as const;
    const inside = entry.itemIds.filter((id) => present.has(id)).length;
    return inside === entry.itemIds.length
      ? ("all" as const)
      : inside
        ? ("some" as const)
        : ("off" as const);
  };
  const blocked = (entry: ReportEntry) =>
    entry.itemIds.some((id) => baseIds.has(id));

  const counts = useMemo(() => {
    if (!draft) return null;
    const report = draft.report;
    const states = report.map((e) => ({ e, s: entryState(e) }));
    return {
      questions: structure.items.filter(
        (i) => isQuestion(i.type) && !baseIds.has(i.id)
      ).length,
      leftOut: states.filter((x) => x.s === "off").length,
      partial: states.filter((x) => x.e.support === "partial" && x.s !== "off")
        .length,
      unsupported: report.filter((e) => e.support === "none").length,
    };
    // entryState reads `present`, which follows `structure`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, structure, baseIds]);

  const tooManyOptions = structure.items.filter(
    (i) => (i.options?.length ?? 0) > MAX_OPTIONS
  );
  const publishLater = structureProblems(composed.structure);
  const answeredInDraft = target
    ? target.draft.items.filter((i) => target.answered[i.id])
    : [];
  const newTitle = details.titleEn.trim() || details.titleAr.trim();
  const blocking =
    composed.problems.length > 0 ||
    tooManyOptions.length > 0 ||
    (!target && (!newTitle || owners.length === 0));

  function confirm() {
    if (!loaded || !draft) return;
    const spec: ConfirmSpec = {
      target: target
        ? {
            kind: "existing",
            formId: target.id,
            revision: target.revision,
            mode,
            removeAnswered,
            details: useDetails ? details : null,
          }
        : { kind: "new", owner, project, ...details },
      items: structure.items,
      source: {
        kind: loaded.source.kind,
        formId: loaded.source.formId,
        title: Array.from(loaded.source.title).slice(0, 300).join(""),
      },
      summary: {
        leftOut: counts?.leftOut ?? 0,
        partial: counts?.partial ?? 0,
        unsupported: counts?.unsupported ?? 0,
      },
    };
    start(async () => {
      const result = await confirmImportAction(spec);
      if (!result.ok) {
        setConfirming(false);
        setSaveError(
          result.code === "STALE_REVISION"
            ? "Someone changed this form while you were importing. Reload to see their changes; your import choices stay."
            : result.message
        );
        if (result.code === "STALE_REVISION") router.refresh();
        return;
      }
      setEdited(false);
      toast.success(result.message);
      router.push(`/admin/forms/${result.formId}/build`);
    });
  }

  const startHref = `/admin/forms/import/google/start${target ? `?into=${target.id}` : ""}`;

  return (
    <div className="flex flex-col gap-6">
      {notice ? (
        <Alert variant={notice.tone === "error" ? "destructive" : "default"}>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>1. Choose the Google Form</CardTitle>
          <CardDescription>
            Paste a link, or upload a JSON export. Only the form&apos;s
            questions are read; Google&apos;s responses and respondents stay in
            Google.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div
            role="radiogroup"
            aria-label="Import from"
            className="flex w-fit rounded-md border p-0.5"
          >
            {(["link", "json"] as const).map((m) => (
              <Button
                key={m}
                type="button"
                size="sm"
                role="radio"
                aria-checked={method === m}
                variant={method === m ? "secondary" : "ghost"}
                onClick={() => {
                  setMethod(m);
                  setLoadError(null);
                }}
              >
                {m === "link" ? (
                  <Link2 aria-hidden="true" data-icon="inline-start" />
                ) : (
                  <FileJson aria-hidden="true" data-icon="inline-start" />
                )}
                {m === "link" ? "Google Forms link" : "JSON export"}
              </Button>
            ))}
          </div>

          {method === "link" ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                readLink();
              }}
            >
              <Label htmlFor="import-link">Link to the form</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="import-link"
                  dir="ltr"
                  inputMode="url"
                  autoComplete="off"
                  maxLength={2000}
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder="https://docs.google.com/forms/d/…/edit or https://forms.gle/…"
                  aria-describedby="import-link-help"
                />
                <Button type="submit" disabled={busy}>
                  {busy ? "Reading…" : "Read the form"}
                </Button>
              </div>
              <p
                id="import-link-help"
                className="text-xs text-muted-foreground"
              >
                An edit link (…/edit) is read through your connected Google
                account when one is connected. Responder links (…/viewform),
                forms.gle short links and edit links without an account are read
                from the form&apos;s public page, which works only while the
                form accepts responses from anyone.
              </p>
            </form>
          ) : (
            <div className="flex flex-col gap-2">
              <Label htmlFor="import-file">JSON export (up to 1 MB)</Label>
              <Input
                id="import-file"
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                disabled={busy}
                onChange={(e) => readFile(e.target.files?.[0])}
                aria-describedby="import-file-help"
              />
              <p
                id="import-file-help"
                className="text-xs text-muted-foreground"
              >
                The form as the Google Forms API&apos;s forms.get returns it —
                for example from Google&apos;s API Explorer, signed in as
                someone who can edit the form.
              </p>
            </div>
          )}

          {loadError ? (
            <Alert variant="destructive">
              <AlertDescription>{loadError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="rounded-md border p-3 text-sm">
            <p className="font-medium">Google account</p>
            {!connection.configured ? (
              <p className="text-muted-foreground">
                Connecting a Google account isn&apos;t set up on this site, so
                forms are read from their public page or a JSON export.
              </p>
            ) : connection.connected ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-muted-foreground">
                  Connected (read-only access to forms) until{" "}
                  {connection.expiresAt
                    ? new Date(connection.expiresAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "it expires"}
                  . Edit links are read through Google.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    start(async () => {
                      await disconnectGoogleAction();
                      setConnection({
                        ...connection,
                        connected: false,
                        expiresAt: null,
                      });
                      toast.success("Google account disconnected.");
                    })
                  }
                >
                  Disconnect
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-muted-foreground">
                  Connect an account that can edit the form to read forms that
                  need sign-in or are closed. Access is read-only, limited to
                  forms, and ends within an hour.
                </p>
                <Button asChild size="sm" variant="outline">
                  <a href={startHref}>Connect Google account</a>
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {loaded && draft && counts ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                2. Review “{loaded.source.title || "Untitled form"}”
              </CardTitle>
              <CardDescription>
                {METHOD_LABELS[loaded.method]}. {draft.googleQuestions} Google
                question{draft.googleQuestions === 1 ? "" : "s"};{" "}
                {counts.questions} to import, {counts.leftOut} left out,{" "}
                {counts.partial} partly supported, {counts.unsupported} not
                imported.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {draft.notes.length ? (
                <Alert>
                  <AlertTitle>About this form</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc ps-5">
                      {draft.notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="flex max-w-sm flex-col gap-2">
                <Label htmlFor="import-language">Languages</Label>
                <select
                  id="import-language"
                  className={select}
                  value={language}
                  onChange={(e) =>
                    changeLanguage(e.target.value as LanguageMode)
                  }
                >
                  <option value="auto">
                    Automatic: Arabic text in Arabic, other text in English
                  </option>
                  <option value="en">Everything in the English fields</option>
                  <option value="ar">Everything in the Arabic fields</option>
                </select>
                <p className="text-xs text-muted-foreground">
                  Text with both languages (“Name / الاسم”) is split into the
                  two fields. Each language falls back to the other on the
                  website.
                </p>
              </div>

              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <caption className="sr-only">
                    What will be imported from each Google item
                  </caption>
                  <thead className="bg-muted/50 text-start text-xs text-muted-foreground">
                    <tr>
                      <th scope="col" className="w-12 p-2 text-start">
                        Import
                      </th>
                      <th scope="col" className="p-2 text-start">
                        Google item
                      </th>
                      <th scope="col" className="p-2 text-start">
                        Becomes
                      </th>
                      <th scope="col" className="p-2 text-start">
                        Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.report.map((entry, n) => {
                      const state = entryState(entry);
                      const locked = blocked(entry) || state === "none";
                      const id = `import-entry-${n}`;
                      return (
                        <tr
                          key={`${entry.key}-${n}`}
                          className="border-t align-top"
                        >
                          <td className="p-2">
                            <input
                              id={id}
                              type="checkbox"
                              className="mt-1"
                              checked={state === "all" || state === "some"}
                              ref={(el) => {
                                if (el) el.indeterminate = state === "some";
                              }}
                              disabled={locked || busy}
                              onChange={(e) => toggle(entry, e.target.checked)}
                            />
                          </td>
                          <td className="p-2">
                            <label
                              htmlFor={id}
                              className="font-medium"
                              dir="auto"
                            >
                              {entry.title || "Untitled"}
                            </label>
                            <span className="block text-xs text-muted-foreground">
                              {entry.googleType}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className="block">{entry.result}</span>
                            <span className="mt-1 flex flex-wrap gap-1">
                              <Badge variant={supportVariant(entry.support)}>
                                {SUPPORT_LABELS[entry.support]}
                              </Badge>
                              {blocked(entry) ? (
                                <Badge variant="outline">
                                  {REASONS.duplicate}
                                </Badge>
                              ) : entry.reason && entry.reason !== "nothing" ? (
                                <Badge variant="outline">
                                  {REASONS[entry.reason]}
                                </Badge>
                              ) : null}
                            </span>
                          </td>
                          <td className="p-2 text-xs text-muted-foreground">
                            {entry.notes.length ? (
                              <ul className="list-disc ps-4">
                                {entry.notes.map((note) => (
                                  <li key={note}>{note}</li>
                                ))}
                              </ul>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>3. Edit the imported questions</CardTitle>
              <CardDescription>
                Change labels in English and Arabic, types, options and
                conditions, reorder with the arrows or by dragging, or remove
                items. Preview shows the whole form as it will be.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="radiogroup"
                  aria-label="Mode"
                  className="flex rounded-md border p-0.5"
                >
                  {(["build", "preview"] as const).map((v) => (
                    <Button
                      key={v}
                      type="button"
                      size="sm"
                      role="radio"
                      aria-checked={view === v}
                      variant={view === v ? "secondary" : "ghost"}
                      onClick={() => setView(v)}
                    >
                      {v === "build" ? (
                        <PencilRuler
                          aria-hidden="true"
                          data-icon="inline-start"
                        />
                      ) : (
                        <Eye aria-hidden="true" data-icon="inline-start" />
                      )}
                      {v === "build" ? "Edit" : "Preview"}
                    </Button>
                  ))}
                </div>
                {view === "preview" ? (
                  <div
                    role="radiogroup"
                    aria-label="Language"
                    className="flex rounded-md border p-0.5"
                  >
                    {(["en", "ar"] as const).map((l) => (
                      <Button
                        key={l}
                        type="button"
                        size="sm"
                        role="radio"
                        aria-checked={previewLang === l}
                        variant={previewLang === l ? "secondary" : "ghost"}
                        onClick={() => setPreviewLang(l)}
                      >
                        {l === "en" ? "English" : "العربية"}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
              {view === "build" ? (
                <FormBuilder
                  structure={structure}
                  participation={target?.participation ?? "individual"}
                  problems={structureProblems(structure)}
                  onChange={(next) => commit(next.items, true)}
                />
              ) : (
                <div className="mx-auto w-full max-w-3xl">
                  <FormPreview
                    key={previewLang}
                    structure={composed.structure}
                    language={previewLang}
                    title={
                      target
                        ? target.title
                        : previewLang === "ar"
                          ? details.titleAr || details.titleEn
                          : details.titleEn || details.titleAr
                    }
                    description={
                      previewLang === "ar"
                        ? target && !useDetails
                          ? target.descriptionAr || target.descriptionEn
                          : details.descriptionAr || details.descriptionEn
                        : target && !useDetails
                          ? target.descriptionEn || target.descriptionAr
                          : details.descriptionEn || details.descriptionAr
                    }
                    participation={target?.participation ?? "individual"}
                    teamMin={target?.teamMin ?? null}
                    teamMax={target?.teamMax ?? null}
                    phoneMode={target?.phoneMode ?? "optional"}
                  />
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>4. Where it goes</CardTitle>
              <CardDescription>
                {target
                  ? `Into “${target.title}”. Only its working copy changes; ${target.status === "draft" ? "it stays a draft" : "the published version stays as it is until you publish the changes"}.`
                  : "A new registration form, saved as a draft. Publish it from the builder when it's ready."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {target ? (
                <>
                  <fieldset className="flex flex-col gap-2">
                    <legend className="mb-1 text-sm font-medium">
                      The form&apos;s current {target.draft.items.length} item
                      {target.draft.items.length === 1 ? "" : "s"}
                    </legend>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="radio"
                        name="import-mode"
                        className="mt-1"
                        checked={mode === "append"}
                        onChange={() => setMode("append")}
                      />
                      <span>
                        Keep them and add the imported questions after them
                      </span>
                    </label>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="radio"
                        name="import-mode"
                        className="mt-1"
                        checked={mode === "replace"}
                        onChange={() => setMode("replace")}
                      />
                      <span>Replace them with the imported questions</span>
                    </label>
                  </fieldset>
                  {mode === "replace" ? (
                    <Alert>
                      <AlertTitle>
                        {composed.removed.length} item
                        {composed.removed.length === 1 ? "" : "s"} will be
                        removed
                      </AlertTitle>
                      <AlertDescription className="flex flex-col gap-2">
                        {composed.removed.length ? (
                          <ul className="list-disc ps-5">
                            {composed.removed.slice(0, 12).map((i) => (
                              <li key={i.id} dir="auto">
                                {itemLabel(i)}
                                {target.answered[i.id]
                                  ? ` (${target.answered[i.id]} answer${target.answered[i.id] === 1 ? "" : "s"})`
                                  : ""}
                              </li>
                            ))}
                            {composed.removed.length > 12 ? (
                              <li>and {composed.removed.length - 12} more</li>
                            ) : null}
                          </ul>
                        ) : null}
                        {composed.kept.length ? (
                          <p>
                            Kept because they have answers (or a kept question
                            depends on them):{" "}
                            {composed.kept.map(itemLabel).join(", ")}.
                          </p>
                        ) : null}
                        {answeredInDraft.length ? (
                          <label className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={removeAnswered}
                              onChange={(e) =>
                                setRemoveAnswered(e.target.checked)
                              }
                            />
                            <span>
                              Also remove the {answeredInDraft.length} question
                              {answeredInDraft.length === 1 ? "" : "s"} that
                              already have answers. Their answers stay with the
                              responses and in exports; new registrations
                              won&apos;t be asked them once you publish.
                            </span>
                          </label>
                        ) : null}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={useDetails}
                      onChange={(e) => setUseDetails(e.target.checked)}
                    />
                    <span>
                      Also replace the form&apos;s title and description with
                      the Google form&apos;s
                      {target.eventForm
                        ? " (an event's form shows the event's title on the website)"
                        : ""}
                    </span>
                  </label>
                </>
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-owner">Owner</Label>
                    <select
                      id="import-owner"
                      className={select}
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
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-project">
                      Linked project (optional)
                    </Label>
                    <select
                      id="import-project"
                      className={select}
                      value={project}
                      onChange={(e) => setProject(e.target.value)}
                    >
                      <option value="">None: a standalone form</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
              {!target || useDetails ? (
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-title-en">English title</Label>
                    <Input
                      id="import-title-en"
                      maxLength={200}
                      value={details.titleEn}
                      onChange={(e) =>
                        setDetails({ ...details, titleEn: e.target.value })
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-title-ar">
                      Arabic title — عنوان النموذج
                    </Label>
                    <Input
                      id="import-title-ar"
                      dir="rtl"
                      lang="ar"
                      maxLength={200}
                      value={details.titleAr}
                      onChange={(e) =>
                        setDetails({ ...details, titleAr: e.target.value })
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-description-en">
                      English description
                    </Label>
                    <Textarea
                      id="import-description-en"
                      maxLength={5000}
                      rows={3}
                      value={details.descriptionEn}
                      onChange={(e) =>
                        setDetails({
                          ...details,
                          descriptionEn: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="import-description-ar">
                      Arabic description — وصف النموذج
                    </Label>
                    <Textarea
                      id="import-description-ar"
                      dir="rtl"
                      lang="ar"
                      maxLength={5000}
                      rows={3}
                      value={details.descriptionAr}
                      onChange={(e) =>
                        setDetails({
                          ...details,
                          descriptionAr: e.target.value,
                        })
                      }
                    />
                  </div>
                  {!newTitle ? (
                    <p className="text-sm text-destructive md:col-span-2">
                      The form needs a title in English or Arabic.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {composed.problems.length || tooManyOptions.length ? (
                <Alert variant="destructive">
                  <AlertTitle>Fix these before importing</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc ps-5">
                      {composed.problems.map((p) => (
                        <li key={p}>{COMPOSE_PROBLEMS[p]}</li>
                      ))}
                      {tooManyOptions.map((i) => (
                        <li key={i.id} dir="auto">
                          “{itemLabel(i)}” has {i.options?.length} options; at
                          most {MAX_OPTIONS} are allowed.
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}
              {publishLater.length ? (
                <Alert>
                  <AlertTitle>Before publishing</AlertTitle>
                  <AlertDescription>
                    You can import now; the form can&apos;t be published until
                    these are fixed in the builder:{" "}
                    {Array.from(new Set(publishLater.map(publishProblem))).join(
                      " "
                    )}
                  </AlertDescription>
                </Alert>
              ) : null}
              {saveError ? (
                <Alert variant="destructive">
                  <AlertDescription>{saveError}</AlertDescription>
                </Alert>
              ) : null}
              <div>
                <Button
                  type="button"
                  disabled={busy || blocking}
                  onClick={() => setConfirming(true)}
                >
                  <Upload aria-hidden="true" data-icon="inline-start" />
                  {target
                    ? `Import ${counts.questions} question${counts.questions === 1 ? "" : "s"}`
                    : "Create the form"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {target ? "Import into this form?" : "Create the form?"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-sm">
                {target ? (
                  <>
                    <p>
                      {mode === "append"
                        ? `${counts?.questions ?? 0} question${counts?.questions === 1 ? "" : "s"} will be added after the form's current items, which stay as they are.`
                        : `The form's questions will be replaced: ${composed.removed.length} item${composed.removed.length === 1 ? "" : "s"} removed${composed.kept.length ? `, ${composed.kept.length} kept because of answers` : ""}, ${counts?.questions ?? 0} question${counts?.questions === 1 ? "" : "s"} added.`}
                    </p>
                    {removeAnswered &&
                    mode === "replace" &&
                    answeredInDraft.length ? (
                      <p>
                        Questions that already have answers are removed too;
                        their answers stay with the responses.
                      </p>
                    ) : null}
                    <p>
                      Existing registrations and their answers aren&apos;t
                      changed, and nothing is published.
                    </p>
                  </>
                ) : (
                  <p>
                    A draft form “{newTitle}” with {counts?.questions ?? 0}{" "}
                    question{counts?.questions === 1 ? "" : "s"}, owned by{" "}
                    {owners.find((o) => o.value === owner)?.label ??
                      "the Society"}
                    .
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                confirm();
              }}
            >
              {busy ? "Importing…" : target ? "Import" : "Create"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
