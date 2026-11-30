"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  AudienceFilterFields,
  DISCIPLINE_LABELS,
  applyAudienceFilter,
  type AudienceFilterOptions,
  type AudienceFilterValue,
} from "@/components/admin/audience-filters";
import { memberListErrorMessage } from "@/lib/certificates/labels";
import { memberAudienceAction, memberFilterOptionsAction } from "../actions";

export type FoundMember = {
  id: string;
  name: string;
  email: string;
  category: string | null;
  institution: string | null;
  year: number | null;
  discipline: string | null;
  status: string;
};
const PAGE = 25;
const MAX = 1000;
/** Filter options change rarely (categories, institutions, committees): reused for five minutes. */
const OPTIONS_TTL_MS = 5 * 60_000;

type OptionsAnswer =
  { ok: true; options: AudienceFilterOptions } | { ok: false; code: string };

// Shared by every finder on the page and across visits in this tab: one request at a time, a
// successful answer kept for OPTIONS_TTL_MS, and a failure never kept (the next try asks again).
let cachedOptions: { at: number; options: AudienceFilterOptions } | null = null;
let pendingOptions: Promise<OptionsAnswer> | null = null;

function loadFilterOptions(): Promise<OptionsAnswer> {
  if (cachedOptions && Date.now() - cachedOptions.at < OPTIONS_TTL_MS)
    return Promise.resolve({ ok: true, options: cachedOptions.options });
  pendingOptions ??= memberFilterOptionsAction()
    .then((data): OptionsAnswer => {
      if (data.code !== "SUCCESS") return { ok: false, code: data.code };
      const options: AudienceFilterOptions = {
        categories: data.categories,
        institutions: data.institutions,
        disciplines: data.disciplines,
        interests: data.interests,
        committees: data.committees,
        positions: data.positions,
      };
      cachedOptions = { at: Date.now(), options };
      return { ok: true, options };
    })
    .catch((): OptionsAnswer => ({ ok: false, code: "SERVER_ERROR" }))
    .finally(() => {
      pendingOptions = null;
    });
  return pendingOptions;
}

/**
 * Find Society members for a certificate with the Email Centre's filters (ADR 0034): combine
 * filters, optionally search by name or email, then add members one by one or every match at once.
 * The list loads at once with every member; filters and the search narrow it, separately or
 * together, and the filters are shown open from the start. Email
 * preferences do not apply: a certificate is not an announcement. Loading, empty and failed
 * states are explicit; a failure offers a retry instead of leaving the finder waiting.
 */
export function MemberFinder({
  added,
  onAdd,
}: {
  added: Set<string>;
  onAdd: (members: FoundMember[]) => void;
}) {
  const [options, setOptions] = useState<AudienceFilterOptions | null>(
    () => cachedOptions?.options ?? null
  );
  const [optionsError, setOptionsError] = useState("");
  const [optionsTry, setOptionsTry] = useState(0);
  const [filters, setFilters] = useState<AudienceFilterValue>({});
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{
    matching: number;
    members: FoundMember[];
  } | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [error, setError] = useState("");
  const [searchTry, setSearchTry] = useState(0);
  const [adding, setAdding] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    let live = true;
    loadFilterOptions().then((answer) => {
      if (!live) return;
      if (answer.ok) {
        setOptions(answer.options);
        setOptionsError("");
      } else setOptionsError(memberListErrorMessage(answer.code));
    });
    return () => {
      live = false;
    };
  }, [optionsTry]);

  // One request at a time, debounced, while the filters or search change.
  const key = JSON.stringify([filters, search.trim(), offset, searchTry]);
  useEffect(() => {
    const ticket = ++request.current;
    const timer = setTimeout(async () => {
      let data: Awaited<ReturnType<typeof memberAudienceAction>>;
      try {
        data = await memberAudienceAction(
          filters,
          search.trim(),
          offset,
          false
        );
      } catch {
        data = { code: "SERVER_ERROR" };
      }
      if (ticket !== request.current) return;
      setLoadedKey(JSON.stringify([filters, search.trim(), offset, searchTry]));
      if (data.code === "SUCCESS") {
        setResult({ matching: data.matching, members: data.members });
        setError("");
      } else {
        setResult(null);
        setError(memberListErrorMessage(data.code));
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [filters, search, offset, searchTry]);
  const loading = loadedKey !== key;
  const active = Object.keys(filters).length;
  const matching = result?.matching ?? 0;
  const clearFilters = useCallback(() => {
    setFilters({});
    setOffset(0);
  }, []);

  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <Label htmlFor="issue-member-search">Search members</Label>
        <Input
          id="issue-member-search"
          value={search}
          maxLength={100}
          placeholder="Name or email (optional)"
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
        />
      </div>
      <details className="rounded-md border p-3" open>
        <summary className="cursor-pointer text-sm font-medium">
          Filters{active ? ` (${active} in use)` : ""}
        </summary>
        <div className="mt-3 grid gap-4">
          {options ? (
            <AudienceFilterFields
              options={options}
              value={filters}
              onChange={(k, v) => {
                setFilters((f) => applyAudienceFilter(f, k, v, options));
                setOffset(0);
              }}
            />
          ) : optionsError ? (
            <div className="grid gap-2" role="alert">
              <p className="text-sm text-destructive">
                The filters could not be loaded. {optionsError}
              </p>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOptionsError("");
                    setOptionsTry((n) => n + 1);
                  }}
                >
                  Try again
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Searching by name or email still works.
              </p>
            </div>
          ) : (
            <p
              className="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner aria-hidden="true" />
              Loading filters…
            </p>
          )}
          {active > 0 && (
            <div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={clearFilters}
              >
                Clear filters
              </Button>
            </div>
          )}
        </div>
      </details>
      <section aria-label="Matching members" className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            className="flex items-center gap-2 text-sm"
            role="status"
            aria-live="polite"
          >
            {loading ? <Spinner aria-hidden="true" /> : null}
            {result
              ? `${matching} member${matching === 1 ? "" : "s"} match${matching === 1 ? "es" : ""}`
              : error && !loading
                ? "Members could not be loaded."
                : "Loading members…"}
            {loading && result ? " · updating…" : ""}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!matching || matching > MAX || adding || loading}
            onClick={async () => {
              setAdding(true);
              try {
                const data = await memberAudienceAction(
                  filters,
                  search.trim(),
                  0,
                  true
                );
                if (data.code === "SUCCESS") onAdd(data.members);
                else setError(memberListErrorMessage(data.code));
              } catch {
                setError(memberListErrorMessage("SERVER_ERROR"));
              } finally {
                setAdding(false);
              }
            }}
          >
            {adding ? <Spinner data-icon="inline-start" /> : null}
            {matching > MAX
              ? `Narrow to ${MAX} or fewer to add all`
              : `Add all ${matching} member${matching === 1 ? "" : "s"}`}
          </Button>
        </div>
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm text-destructive"
          >
            <span>{error}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setSearchTry((n) => n + 1)}
            >
              Try again
            </Button>
          </div>
        )}
        {result && result.members.length === 0 && !loading && (
          <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            <p>
              No member matches
              {search.trim() ? ` “${search.trim()}”` : ""}
              {active ? " with these filters" : ""}.
            </p>
            {active > 0 && (
              <Button
                type="button"
                size="sm"
                variant="link"
                className="h-auto px-0"
                onClick={clearFilters}
              >
                Clear the filters
              </Button>
            )}
          </div>
        )}
        {result && result.members.length > 0 && (
          <ul className="grid gap-1">
            {result.members.map((m) => (
              <li
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-sm"
              >
                <span className="min-w-0" dir="auto">
                  <span className="font-medium">{m.name}</span>{" "}
                  <span className="text-xs text-muted-foreground">
                    {m.email}
                    {m.discipline
                      ? ` · ${DISCIPLINE_LABELS[m.discipline] ?? m.discipline}`
                      : ""}
                    {m.year ? ` · year ${m.year}` : ""}
                    {m.status === "graduate" ? " · graduate" : ""}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Add ${m.name}`}
                  disabled={added.has(m.id)}
                  onClick={() => onAdd([m])}
                >
                  {added.has(m.id) ? "Added" : "Add"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {matching > PAGE && (
          <div className="flex items-center gap-2 text-sm">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE))}
            >
              Previous
            </Button>
            <span className="text-muted-foreground">
              {offset + 1}–{Math.min(offset + PAGE, matching)} of {matching}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={offset + PAGE >= matching}
              onClick={() => setOffset((o) => o + PAGE)}
            >
              Next
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
