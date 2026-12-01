/**
 * Public statistics (ADR 0039): the configuration document's shape, the words the dashboard uses,
 * and pure edits on a draft. The database validates every document again
 * (`private.statistics_config_problem`); these helpers only keep the editor's copy well formed.
 */

export const STATISTIC_KEYS = [
  "members",
  "visitors",
  "projects",
  "events",
  "leaders",
] as const;
export type StatisticKey = (typeof STATISTIC_KEYS)[number];
export const MODES = ["automatic", "manual", "combined", "hidden"] as const;
export type StatisticMode = (typeof MODES)[number];
export type PageKey = "home" | "about";
export type YearStatus = "auto" | "manual" | "unknown";

export type StatisticSetting = {
  mode: StatisticMode;
  manual: number | null;
  historical: number | null;
  /** The day the historical value covers up to (combined): the platform counts only after it. */
  historicalUntil: string | null;
  note: string | null;
};
export type PageItem = {
  key: StatisticKey;
  visible: boolean;
  /** Empty: the website's own wording. */
  label: { en: string | null; ar: string | null };
};
export type YearEntry = {
  hidden: boolean;
  note: string | null;
  events: { status: YearStatus; value: number | null; hidden: boolean };
  projects: { status: YearStatus; value: number | null; hidden: boolean };
};
export type StatisticsConfig = {
  statistics: Record<StatisticKey, StatisticSetting>;
  pages: {
    home: { enabled: boolean; items: PageItem[] };
    about: { enabled: boolean; chart: boolean; items: PageItem[] };
  };
  history: { foundationYear: number; years: Record<string, YearEntry> };
};

/** What the database computed for a document (`private.statistics_evaluate`). */
export type Evaluation = {
  statistics: Record<
    StatisticKey,
    {
      mode: StatisticMode;
      automatic: number;
      platformPart: number | null;
      historical: number | null;
      historicalUntil: string | null;
      manual: number | null;
      note: string | null;
      value: number | null;
    }
  >;
  years: {
    year: number;
    automatic: { events: number; projects: number };
    events: YearEntry["events"];
    projects: YearEntry["projects"];
    hidden: boolean;
    note: string | null;
    shown: { events: number | "unknown"; projects: number | "unknown" };
  }[];
};
/** What the website shows (`private.statistics_public_view`). */
export type PublicView = {
  pages: Record<
    PageKey,
    {
      enabled: boolean;
      items: {
        key: StatisticKey;
        label: { en: string | null; ar: string | null };
        value: number;
      }[];
    }
  >;
  chart: {
    foundationYear: number;
    years: {
      year: number;
      events: number | "unknown" | null;
      projects: number | "unknown" | null;
    }[];
  } | null;
};
export type StatisticsAdmin = {
  canManage: boolean;
  draft: StatisticsConfig;
  draftRevision: number;
  draftUpdatedAt: string;
  draftUpdatedBy: string | null;
  publishedAt: string;
  publishedBy: string | null;
  unpublished: boolean;
  evaluation: Evaluation;
  preview: PublicView;
  published: PublicView;
  computedAt: string;
};

export const STATISTIC_LABELS: Record<
  StatisticKey,
  { en: string; ar: string; source: string }
> = {
  members: {
    en: "Members",
    ar: "الأعضاء",
    source:
      "Member records (members and graduates), by the date each became a member.",
  },
  visitors: {
    en: "Website visitors",
    ar: "زوّار الموقع",
    source:
      "Website visits, each browser counted once a day from 2026-12-01; no personal data kept.",
  },
  projects: {
    en: "Projects",
    ar: "المشاريع",
    source: "Published projects, by the date each was created.",
  },
  events: {
    en: "Events",
    ar: "الفعاليات",
    source: "Published or full events, archived ones included, by event date.",
  },
  leaders: {
    en: "Leadership members",
    ar: "أعضاء القيادة",
    source:
      "Members holding a current Chief or Assistant Chief appointment in any live committee or active team.",
  },
};
export const MODE_LABELS: Record<
  StatisticMode,
  { label: string; hint: string }
> = {
  automatic: {
    label: "Automatic",
    hint: "Counted from the platform's records.",
  },
  manual: {
    label: "Manual",
    hint: "The value you enter is published instead.",
  },
  combined: {
    label: "Combined",
    hint: "A verified historical value up to a date, plus the platform's records after that date.",
  },
  hidden: {
    label: "Hidden",
    hint: "Not shown anywhere on the website.",
  },
};
export const PAGE_LABELS: Record<PageKey, string> = {
  home: "Home page",
  about: "About page",
};

/** A year with nothing changed from automatic. */
export const autoYear = (): YearEntry => ({
  hidden: false,
  note: null,
  events: { status: "auto", value: null, hidden: false },
  projects: { status: "auto", value: null, hidden: false },
});
const isAutoYear = (y: YearEntry) =>
  !y.hidden &&
  !y.note &&
  y.events.status === "auto" &&
  !y.events.hidden &&
  y.projects.status === "auto" &&
  !y.projects.hidden;

/** Sets one year's entry; an entry equal to automatic is removed (restoring automatic). */
export function withYear(
  config: StatisticsConfig,
  year: number,
  entry: YearEntry
): StatisticsConfig {
  const years = { ...config.history.years };
  if (isAutoYear(entry)) delete years[String(year)];
  else years[String(year)] = entry;
  return { ...config, history: { ...config.history, years } };
}

/** Moves a page's item one place up (-1) or down (+1). */
export function moveItem(
  config: StatisticsConfig,
  page: PageKey,
  index: number,
  by: -1 | 1
): StatisticsConfig {
  const items = [...config.pages[page].items];
  const to = index + by;
  if (to < 0 || to >= items.length) return config;
  [items[index], items[to]] = [items[to], items[index]];
  return {
    ...config,
    pages: { ...config.pages, [page]: { ...config.pages[page], items } },
  };
}

/** Where a validation problem path points, in words. */
export function problemLabel(field: string | undefined): string {
  if (!field) return "Check the values and try again.";
  const [section, key, part] = field.split(".");
  if (section === "statistics") {
    const name = STATISTIC_LABELS[key as StatisticKey]?.en ?? key;
    if (part === "manual")
      return `${name}: enter a whole number for the manual value.`;
    if (part === "historical")
      return `${name}: enter a whole number for the historical value.`;
    if (part === "historicalUntil")
      return `${name}: enter the date the historical value covers up to (not in the future).`;
    if (part === "note")
      return `${name}: the note is too long (500 characters at most).`;
    return `${name}: check its settings.`;
  }
  if (section === "pages")
    return `${PAGE_LABELS[key as PageKey] ?? key}: check the labels (60 characters at most) and the list.`;
  if (section === "history") {
    if (key === "foundationYear")
      return "The foundation year must be between 1950 and this year.";
    return `Year ${key ?? ""}: check its figures (whole numbers up to 100,000) and note.`;
  }
  return "Check the values and try again.";
}
