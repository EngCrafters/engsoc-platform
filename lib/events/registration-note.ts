// How Core's own public pages say whether and how people can register (ADR 0053).
import type { PublicEvent } from "./types";
import {
  internalRegistration,
  NO_REGISTRATION,
  registrationSite,
} from "./registration";
import { formatEventDate } from "./format";

type Facts = Pick<PublicEvent, "registration" | "availability" | "eventDate">;

export const registrationOf = (event: Facts) =>
  event.registration ?? internalRegistration(event.availability);

const hasStarted = (event: Facts) => event.eventDate.getTime() <= Date.now();

/** One line for an event's card. */
export function registrationNote(event: Facts) {
  const { method, state, opensAt } = registrationOf(event);
  switch (state) {
    case "none":
      return hasStarted(event) ? "Event started" : NO_REGISTRATION.en.title;
    case "not_open":
      return opensAt
        ? `Registration opens on ${formatEventDate(new Date(opensAt))}`
        : "Registration not open yet";
    case "waitlist":
      return "Full — join the waitlist";
    case "full":
      return "Registration full";
    case "closed":
      return "Registration closed";
    case "open":
      return method === "email" ? "Register by email" : "Registration open";
  }
}

/** The heading and the sentence of an event page's registration section. */
export function registrationIntro(event: Facts): {
  title: string;
  text: string;
} {
  const { method, state, opensAt, url } = registrationOf(event);
  const started = hasStarted(event);
  switch (state) {
    case "none":
      return started
        ? {
            title: "Event started",
            text: "This event has already started. It needed no registration.",
          }
        : NO_REGISTRATION.en;
    case "not_open":
      return {
        title: "Registration is not open yet",
        text: opensAt
          ? `Registration opens on ${formatEventDate(new Date(opensAt), true)}.`
          : "Check back later.",
      };
    case "full":
      return {
        title: "Registration full",
        text: "All places are taken.",
      };
    case "closed":
      return {
        title: "Registration closed",
        text: started
          ? "This event has already started, so registration is closed."
          : "Registration for this event has closed.",
      };
    case "waitlist":
      return {
        title: "Join the waitlist",
        text: "Places are full or being allocated. Joining the waitlist does not confirm a place.",
      };
    case "open": {
      const title = "Register for this event";
      if (method === "external") {
        const { name, host } = registrationSite(url ?? "");
        return {
          title,
          text: `Registration is on ${name ? `${name} (${host})` : host || "another website"}, which opens in a new tab.`,
        };
      }
      if (method === "email")
        return {
          title,
          text: "Send an email to register. The organizers will reply to confirm.",
        };
      return {
        title,
        text: "No account is needed. Your name and email are used only for event administration.",
      };
    }
  }
}
