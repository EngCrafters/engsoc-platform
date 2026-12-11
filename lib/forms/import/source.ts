// The intermediate description of a Google Form (ADR 0052). Every import method (the Forms API,
// the public form page, a JSON export) produces this, and one normaliser turns it into ESSQU
// items. Text here is already cleaned plain text. Pure types; client-safe.

export type SourceKind = "google_api" | "google_public" | "json";

/** Where a respondent goes next: Google's navigation for options and section ends. */
export type GoTo =
  | { kind: "next" }
  | { kind: "submit" }
  | { kind: "restart" }
  | { kind: "section"; id: string };

export type SourceOption = {
  value: string;
  isOther: boolean;
  goTo: GoTo | null;
  hasImage: boolean;
};

export type SourceValidation =
  | { kind: "email" }
  | { kind: "url" }
  | {
      kind: "number";
      op:
        | "gt"
        | "ge"
        | "lt"
        | "le"
        | "eq"
        | "ne"
        | "between"
        | "not_between"
        | "is_number"
        | "whole";
      args: number[];
    }
  | { kind: "length"; op: "max" | "min"; value: number }
  | { kind: "checkbox"; op: "at_least" | "at_most" | "exactly"; value: number }
  | { kind: "text"; op: "contains" | "not_contains" }
  | { kind: "regex" }
  | { kind: "grid_columns" }
  | { kind: "unknown" };

export type ChoiceKind = "RADIO" | "CHECKBOX" | "DROP_DOWN";

export type SourceQuestion =
  | { kind: "text"; paragraph: boolean }
  | {
      kind: "choice";
      type: ChoiceKind;
      options: SourceOption[];
      shuffle: boolean;
    }
  | {
      kind: "scale";
      low: number;
      high: number;
      lowLabel: string;
      highLabel: string;
    }
  | { kind: "rating"; levels: number }
  | { kind: "date"; includeTime: boolean; includeYear: boolean }
  | { kind: "time"; duration: boolean }
  | {
      kind: "file";
      types: string[];
      maxFiles: number | null;
      maxBytes: number | null;
    }
  | { kind: "unknown"; typeName: string };

type Base = { id: string; title: string; description: string };

export type SourceItem =
  | (Base & {
      kind: "question";
      required: boolean;
      question: SourceQuestion;
      validation: SourceValidation | null;
      hasImage: boolean;
      graded: boolean;
    })
  | (Base & {
      kind: "grid";
      rows: { id: string; title: string; required: boolean }[];
      columns: string[];
      multiple: boolean;
      shuffle: boolean;
      validation: SourceValidation | null;
      hasImage: boolean;
    })
  /** A new page. `previousGoTo` is where the page before it goes when it ends (public page only). */
  | (Base & { kind: "section"; previousGoTo: GoTo | null })
  | (Base & { kind: "text" })
  | (Base & { kind: "image" })
  | (Base & { kind: "video" })
  | (Base & { kind: "unknown"; typeName: string });

export type SourceForm = {
  kind: SourceKind;
  /** Stable key of the Google form (its ID, or its published ID), for repeatable question IDs. */
  formKey: string;
  /** The form's edit ID when known. */
  formId: string | null;
  title: string;
  description: string;
  quiz: boolean;
  collectsEmail: boolean;
  /** Whether section ends' navigation is known (the public page has it, the API does not). */
  sectionNavigationKnown: boolean;
  items: SourceItem[];
};

/** Why reading a form failed, in words the dashboard can show. */
export type ImportErrorCode =
  | "invalid_link"
  | "not_google_form"
  | "not_found"
  | "sign_in_required"
  | "closed"
  | "unreadable"
  | "too_large"
  | "unavailable"
  | "rate_limited"
  | "google_not_configured"
  | "google_not_connected"
  | "google_reconnect"
  | "google_forbidden"
  | "invalid_json"
  | "not_a_form";

export const IMPORT_ERRORS: Record<ImportErrorCode, string> = {
  invalid_link:
    "That isn't a Google Forms link. Paste a link like https://docs.google.com/forms/d/…/edit, https://docs.google.com/forms/d/e/…/viewform or https://forms.gle/….",
  not_google_form:
    "Only Google Forms links (docs.google.com/forms or forms.gle) can be imported.",
  not_found:
    "Google says this form doesn't exist. Check the link, or whether the form was deleted.",
  sign_in_required:
    "This form is only open to signed-in users, so its public page can't be read. Connect a Google account that can edit the form and paste its edit link, or import a JSON export.",
  closed:
    "This form no longer accepts responses, so its public page doesn't show the questions. Connect a Google account that can edit the form and paste its edit link, or import a JSON export.",
  unreadable:
    "Google's page for this form couldn't be read. Google may have changed it. Connect a Google account and use the edit link, or import a JSON export.",
  too_large: "The form is too large to import (over the size limit).",
  unavailable:
    "Google didn't answer in time. Try again in a moment; nothing was changed.",
  rate_limited:
    "Google is limiting requests right now. Wait a minute and try again.",
  google_not_configured:
    "Google accounts can't be connected here yet: the Google OAuth client isn't configured. Use the form's public link or a JSON export.",
  google_not_connected:
    "Reading this form needs a Google account. Connect one that can edit the form, or use the form's public link or a JSON export.",
  google_reconnect:
    "The Google connection has expired. Connect your Google account again.",
  google_forbidden:
    "The connected Google account can't open this form. Connect an account that can edit it, or ask its owner to share it.",
  invalid_json:
    "This file isn't valid JSON. Export the form with the Google Forms API (forms.get) and try again.",
  not_a_form:
    "This JSON isn't a Google Forms API form (it needs “info” and “items” as forms.get returns them).",
};
