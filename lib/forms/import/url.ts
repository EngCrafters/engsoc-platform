// Google Forms links (ADR 0052). Only these shapes are accepted; Core builds the URLs it fetches
// itself from the IDs found here, so nothing the administrator types is fetched as given. Pure.

export type GoogleFormLink =
  /** docs.google.com/forms/d/<id>/edit (or /viewform): the form's own ID, usable with the API. */
  | { kind: "edit"; formId: string }
  /** docs.google.com/forms/d/e/<id>/viewform: the published (responder) ID. */
  | { kind: "published"; publicId: string }
  /** forms.gle/<code>: a short link to the responder page. */
  | { kind: "short"; code: string };

const FORM_ID = /^[A-Za-z0-9_-]{20,200}$/;
const SHORT = /^[A-Za-z0-9]{4,40}$/;

/** The link's kind and ID, or why it is not a Google Forms link. */
export function parseGoogleFormLink(
  input: string
): GoogleFormLink | { error: "invalid_link" | "not_google_form" } {
  const raw = input.trim();
  if (!raw || raw.length > 2000 || /\s/.test(raw))
    return { error: "invalid_link" };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { error: "invalid_link" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { error: "invalid_link" };
  if (url.username || url.password || (url.port && url.port !== "443"))
    return { error: "not_google_form" };
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  if (host === "forms.gle") {
    return segments.length === 1 && SHORT.test(segments[0])
      ? { kind: "short", code: segments[0] }
      : { error: "invalid_link" };
  }
  if (host !== "docs.google.com") return { error: "not_google_form" };
  // /forms[/u/<n>]/d/[e/]<id>[/...]
  if (segments[0] !== "forms") return { error: "not_google_form" };
  let i = 1;
  if (segments[i] === "u" && /^\d{1,2}$/.test(segments[i + 1] ?? "")) i += 2;
  if (segments[i] !== "d") return { error: "invalid_link" };
  if (segments[i + 1] === "e") {
    const id = segments[i + 2] ?? "";
    return FORM_ID.test(id)
      ? { kind: "published", publicId: id }
      : { error: "invalid_link" };
  }
  const id = segments[i + 1] ?? "";
  return FORM_ID.test(id)
    ? { kind: "edit", formId: id }
    : { error: "invalid_link" };
}

/** The public responder page Core reads for a link (never the administrator's own URL). */
export function publicPageUrl(
  link: Exclude<GoogleFormLink, { kind: "short" }>
) {
  return link.kind === "edit"
    ? `https://docs.google.com/forms/d/${link.formId}/viewform`
    : `https://docs.google.com/forms/d/e/${link.publicId}/viewform`;
}

export const shortLinkUrl = (code: string) => `https://forms.gle/${code}`;

/** The Forms API URL for a form ID. */
export const apiFormUrl = (formId: string) =>
  `https://forms.googleapis.com/v1/forms/${encodeURIComponent(formId)}`;
