// How the dashboard words an event's registration (ADR 0053): the methods, and where registration
// stands for a saved event. Client-safe; the state itself comes from the database.
import {
  registrationSite,
  type RegistrationMethod,
} from "@/lib/events/registration";
import type { AdminEvent, AdminEventRegistration } from "./types";

export const METHOD_INFO: Record<
  RegistrationMethod,
  { label: string; description: string }
> = {
  internal: {
    label: "ESSQU form",
    description:
      "People register here: alone or as a team, members and guests, with your own questions.",
  },
  external: {
    label: "External link",
    description:
      "A Google Form or another site, opened in a new tab with a Register now button.",
  },
  email: {
    label: "By email",
    description:
      "People write to an address; the subject already names the event.",
  },
  none: {
    label: "No registration",
    description: "Anyone can come. The event page says so instead of a form.",
  },
};

/** Above an event's registrations and its form's pages, when the form takes no registrations. */
export const METHOD_NOTICE: Record<
  RegistrationMethod,
  { title: string; text: string } | null
> = {
  internal: null,
  external: {
    title: "People register through an external link",
    text: "ESSQU does not see registrations made there.",
  },
  email: {
    title: "People register by email",
    text: "ESSQU does not see registrations sent to that address.",
  },
  none: {
    title: "This event takes no registrations",
    text: "The event page says that no registration is needed.",
  },
};

/** "12 January 2027, 10:00": the two parts apart, as runtimes join them differently. */
const when = (iso: string) =>
  [{ dateStyle: "long" } as const, { timeStyle: "short" } as const]
    .map((style) =>
      new Intl.DateTimeFormat("en-GB", {
        ...style,
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    )
    .join(", ");

export type RegistrationStatusText = {
  open: boolean;
  title: string;
  detail: string | null;
};

/** What the status is worked out from: an event's, or a form's (lib/forms/settings.ts). */
type RegistrationFacts = {
  status: AdminEvent["status"];
  archivedAt: string | null;
  /** Null for a form without an event, which closes only by its own dates or by hand. */
  eventDate: string | null;
  registration: Pick<
    AdminEventRegistration,
    | "method"
    | "state"
    | "closesAt"
    | "formStatus"
    | "formOpensAt"
    | "formClosesAt"
  >;
};

/** Where registration stands now, as visitors meet it. */
export function registrationStatus(
  event: RegistrationFacts,
  now = Date.now()
): RegistrationStatusText {
  const r = event.registration;
  const opensLater = r.formOpensAt && Date.parse(r.formOpensAt) > now;
  if (r.method === "none")
    return { open: false, title: "No registration needed", detail: null };
  if (event.archivedAt)
    return {
      open: false,
      title: "Not available",
      detail: "The event is archived.",
    };
  if (event.eventDate && Date.parse(event.eventDate) <= now)
    return {
      open: false,
      title: "Closed",
      detail: "Registration closed when the event started.",
    };
  if (r.formStatus === "closed")
    return {
      open: false,
      title: "Closed by an organizer",
      detail: "It stays closed, whatever the dates, until someone reopens it.",
    };
  if (event.status === "draft")
    return {
      open: false,
      title: "Not published yet",
      detail: opensLater
        ? `Once the event is published, registration opens on ${when(r.formOpensAt!)}.`
        : "Registration opens when the event is published.",
    };
  switch (r.state) {
    case "not_open":
      return {
        open: false,
        title: "Not open yet",
        detail: `It opens on ${when(r.formOpensAt!)}.`,
      };
    case "open":
      return {
        open: true,
        title: "Open now",
        detail: r.closesAt ? `It closes on ${when(r.closesAt)}.` : null,
      };
    case "waitlist":
      return {
        open: true,
        title: "Full, waitlist open",
        detail: "New registrations join the waitlist.",
      };
    case "full":
      return {
        open: false,
        title: "Full",
        detail: event.eventDate
          ? "No seats are left, or an organizer marked the event full on the Lifecycle tab."
          : "No places are left, and the form has no waitlist.",
      };
    default:
      return {
        open: false,
        title: "Closed",
        detail:
          r.formClosesAt && Date.parse(r.formClosesAt) <= now
            ? `It closed on ${when(r.formClosesAt)}. To reopen it, choose a later closing date or clear it.`
            : null,
      };
  }
}

/** One line for lists and headers: the method and, for a link, where it leads. */
export function methodSummary(method: RegistrationMethod, url?: string | null) {
  if (method !== "external" || !url) return METHOD_INFO[method].label;
  const site = registrationSite(url);
  return `${METHOD_INFO.external.label}: ${site.name ?? site.host}`;
}
