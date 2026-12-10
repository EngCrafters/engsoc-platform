// What the dashboard says for each routine answer (ADR 0046). Client-safe.

export const FORM_MESSAGES: Record<string, string> = {
  SUCCESS: "Saved.",
  FORBIDDEN: "You don't have permission to do this for this form.",
  NOT_FOUND: "This form is unavailable or outside your access.",
  VALIDATION_ERROR: "Some values are not valid. Check the form and try again.",
  STALE_REVISION:
    "Someone else changed this form. Reload the page to see their changes, then try again.",
  INVALID_TRANSITION: "The form is no longer in a state that allows this.",
  NOT_READY:
    "The form can't be published yet: every question needs a label, and every choice question options with labels.",
  EVENT_FORM:
    "An event's registration form stays with its event; archive or delete the event instead.",
  HAS_REGISTRATIONS:
    "People have registered with this form, so it can't be deleted. Archive it instead.",
  BUILT_IN:
    "Starter templates can't be edited. Duplicate one to make your own version.",
  TOO_MANY:
    "More than 10,000 responses match. Narrow the filters and export again.",
  SERVER_ERROR: "Something went wrong. Nothing was changed; try again.",
};

export const formMessage = (code: string | undefined) =>
  FORM_MESSAGES[code ?? "SERVER_ERROR"] ?? FORM_MESSAGES.SERVER_ERROR;

/** Publishing problems as the database names them (`label:<id>`), in words. */
export function publishProblem(problem: string): string {
  const [kind] = problem.split(":");
  switch (kind) {
    case "label":
      return "A question has no label.";
    case "options":
      return "A choice question has no options.";
    case "option_label":
      return "An option has no label.";
    case "text":
      return "A description block has no text.";
    case "title":
      return "The form needs a title.";
    case "too_many_questions":
      return "A form can have at most 100 questions.";
    default:
      return "Something in the form is incomplete.";
  }
}

export const REASON_LABELS: Record<string, string> = {
  draft: "Draft: not published yet",
  closed: "Closed by the organizers",
  archived: "Archived",
  event_unavailable: "The event is not public",
  not_open: "Not open yet",
  ended: "Registration has ended",
};
