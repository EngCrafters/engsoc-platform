// How people register for an event (ADR 0053): its ESSQU form, a link to another platform, email,
// or no registration at all. Pure and client-safe. The same rules as migration 0064, which stays the
// authority; this copy lets the dashboard check before anything is sent and tidies what is typed.

export const REGISTRATION_METHODS = [
  "internal",
  "external",
  "email",
  "none",
] as const;
export type RegistrationMethod = (typeof REGISTRATION_METHODS)[number];

/** Derived by the database from the method, the form's dates and status, and the event. */
export type RegistrationState =
  "open" | "waitlist" | "full" | "not_open" | "closed" | "none";

export type EventRegistration = {
  method: RegistrationMethod;
  state: RegistrationState;
  opensAt: string | null;
  /** When registration closes: the form's closing date, never after the event starts. */
  closesAt: string | null;
  /** Only while the state is open, for the external and email methods. */
  url: string | null;
  email: string | null;
};

export const REGISTRATION_URL_MAX = 2000;
export const REGISTRATION_EMAIL_MAX = 254;

const HOST = String.raw`([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})`;
const URL_RULE = new RegExp(
  String.raw`^https?://${HOST}(:[0-9]{1,5})?([/?#][\]a-z0-9._~:/?#[@!$&'()*+,;=%-]*)?$`,
  "i"
);
const EMAIL_RULE = new RegExp(
  String.raw`^[a-z0-9_%+'-]+(\.[a-z0-9_%+'-]+)*@${HOST}$`,
  "i"
);
/** Typed without its scheme, as people do: `forms.gle/abc`, `example.com:8080/form`. */
const BARE = new RegExp(String.raw`^${HOST}(:[0-9]{1,5})?([/?#]|$)`, "i");

export type UrlProblem =
  "required" | "too_long" | "scheme" | "credentials" | "host" | "invalid";

/** A registration link as it will be stored, or what is wrong with it. */
export function checkRegistrationUrl(
  input: string
): { url: string } | { problem: UrlProblem } {
  const text = input.trim();
  if (!text) return { problem: "required" };
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return { problem: "invalid" };
  let parsed: URL;
  try {
    parsed = new URL(BARE.test(text) ? `https://${text}` : text);
  } catch {
    return {
      problem: /^[a-z][a-z0-9+.-]*:/i.test(text) ? "invalid" : "scheme",
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return { problem: "scheme" };
  if (parsed.username || parsed.password) return { problem: "credentials" };
  // The few characters a browser leaves as they are but the stored form doesn't hold.
  const url = parsed.href.replace(/[^\]a-z0-9._~:/?#[@!$&'()*+,;=%-]/gi, (c) =>
    encodeURIComponent(c)
  );
  if (url.length > REGISTRATION_URL_MAX) return { problem: "too_long" };
  if (URL_RULE.test(url)) return { url };
  return {
    problem: new RegExp(`^${HOST}$`, "i").test(parsed.hostname)
      ? "invalid"
      : "host",
  };
}

export type EmailProblem = "required" | "too_long" | "invalid";

/** A registration address as it will be stored, or what is wrong with it. */
export function checkRegistrationEmail(
  input: string
): { email: string } | { problem: EmailProblem } {
  const email = input.trim().replace(/^mailto:/i, "");
  if (!email) return { problem: "required" };
  if (email.length > REGISTRATION_EMAIL_MAX) return { problem: "too_long" };
  return EMAIL_RULE.test(email) ? { email } : { problem: "invalid" };
}

const PLATFORMS: [name: string, hosts: RegExp, path?: RegExp][] = [
  ["Google Forms", /^forms\.gle$/],
  ["Google Forms", /^docs\.google\.com$/, /^\/forms\//],
  [
    "Microsoft Forms",
    /^(forms\.(office|microsoft|osi\.office365)\.com|forms\.cloud\.microsoft)$/,
  ],
  ["Typeform", /(^|\.)typeform\.com$/],
  ["Jotform", /(^|\.)jotform\.com$/],
  ["Eventbrite", /(^|\.)eventbrite\.(com|[a-z]{2}|co\.[a-z]{2})$/],
];

/** Where a link leads, as people know it: the platform's name, otherwise the site's address. */
export function registrationSite(url: string) {
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, "");
    const known = PLATFORMS.find(
      ([, hosts, path]) => hosts.test(host) && (!path || path.test(pathname))
    );
    return { name: known?.[0] ?? null, host };
  } catch {
    return { name: null, host: "" };
  }
}

/**
 * Something to check about a valid link before visitors use it: a Google Form's editing address (it
 * asks visitors for permission; the one to share ends in /viewform), or a site without encryption.
 */
export function linkAdvice(url: string): "google_edit" | "unencrypted" | null {
  const { protocol, hostname, pathname } = new URL(url);
  if (
    hostname === "docs.google.com" &&
    /^\/forms\/(u\/\d+\/)?d\/(?!e\/)[^/]+(\/edit)?\/?$/.test(pathname)
  )
    return "google_edit";
  return protocol === "http:" ? "unencrypted" : null;
}

/** A `mailto:` link to a checked address, with a subject. */
export function mailtoHref(email: string, subject: string) {
  const at = email.lastIndexOf("@");
  return `mailto:${encodeURIComponent(email.slice(0, at))}@${email.slice(at + 1)}?subject=${encodeURIComponent(subject)}`;
}

/** The subject a "Register by email" message starts with, in the page's language. */
export const registrationSubject = (title: string, language: "en" | "ar") =>
  language === "ar" ? `التسجيل في ${title}` : `Registration for ${title}`;

/** What an event page says when the event takes no registration. */
export const NO_REGISTRATION = {
  en: {
    title: "No registration needed",
    text: "You can come to this event without registering.",
  },
  ar: {
    title: "لا يلزم التسجيل",
    text: "يمكنك حضور هذه الفعالية مباشرةً دون تسجيل.",
  },
} as const;

/** The registration of an event whose reader sends none (a synthetic fixture, an older row). */
export function internalRegistration(
  availability: "open" | "waitlist" | "closed"
): EventRegistration {
  return {
    method: "internal",
    state: availability,
    opensAt: null,
    closesAt: null,
    url: null,
    email: null,
  };
}
