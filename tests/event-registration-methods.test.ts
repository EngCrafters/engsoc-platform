import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkRegistrationEmail,
  checkRegistrationUrl,
  internalRegistration,
  linkAdvice,
  mailtoHref,
  registrationSite,
  registrationSubject,
  type EventRegistration,
} from "@/lib/events/registration";
import {
  registrationIntro,
  registrationNote,
} from "@/lib/events/registration-note";
import {
  methodSummary,
  registrationStatus,
} from "@/lib/admin-events/registration";
import {
  changedFields,
  draftOf,
  effectiveDraft,
  instantFor,
  muscatValue,
  shiftedEnd,
} from "@/lib/admin-events/draft";
import { changedKeys, mergeEdits } from "@/lib/edits";
import type { AdminEvent } from "@/lib/admin-events/types";

// How people register for an event (ADR 0053): the rules the dashboard checks before anything is
// sent, and the words Core's own pages use. Migration 0064 stays the authority
// (tests/db/event-registration-methods.test.ts).

describe("registration links", () => {
  it("accepts web addresses, adds a missing scheme and tidies what was pasted", () => {
    expect(checkRegistrationUrl(" forms.gle/Abc123 ")).toEqual({
      url: "https://forms.gle/Abc123",
    });
    expect(
      checkRegistrationUrl(
        "https://docs.google.com/forms/d/e/1FAIpQL/viewform?usp=sf_link"
      )
    ).toEqual({
      url: "https://docs.google.com/forms/d/e/1FAIpQL/viewform?usp=sf_link",
    });
    expect(checkRegistrationUrl("http://example.com:8080/a")).toEqual({
      url: "http://example.com:8080/a",
    });
    // A browser keeps these as typed; the stored link has them encoded.
    expect(checkRegistrationUrl("https://example.com/a|b^c")).toEqual({
      url: "https://example.com/a%7Cb%5Ec",
    });
    // An international domain is stored in its ASCII form.
    expect(checkRegistrationUrl("https://مثال.عمان/تسجيل")).toMatchObject({
      url: expect.stringMatching(/^https:\/\/xn--/),
    });
  });

  it("says what is wrong with anything else", () => {
    for (const [input, problem] of [
      ["", "required"],
      ["   ", "required"],
      ["javascript:alert(1)", "scheme"],
      ["data:text/html,hello", "scheme"],
      ["ftp://example.com/a", "scheme"],
      ["mailto:events@example.com", "scheme"],
      ["https://user:secret@example.com/", "credentials"],
      ["https://localhost/form", "host"],
      ["https://127.0.0.1/form", "host"],
      ["https://[::1]/form", "host"],
      ["https://example.com/a b", "invalid"],
      ["https://example.com/\nx", "invalid"],
      [`https://example.com/${"a".repeat(2000)}`, "too_long"],
    ] as const)
      expect(checkRegistrationUrl(input), input).toEqual({ problem });
  });

  it("names the platform a link leads to, and advises on two common slips", () => {
    expect(registrationSite("https://forms.gle/x")).toEqual({
      name: "Google Forms",
      host: "forms.gle",
    });
    expect(registrationSite("https://www.example.com/r")).toEqual({
      name: null,
      host: "example.com",
    });
    expect(registrationSite("https://forms.gle.evil.test/x").name).toBeNull();
    expect(registrationSite("not a link")).toEqual({ name: null, host: "" });
    expect(linkAdvice("https://docs.google.com/forms/d/1AbCdEf/edit")).toBe(
      "google_edit"
    );
    expect(
      linkAdvice("https://docs.google.com/forms/d/e/1FAIpQL/viewform")
    ).toBeNull();
    expect(linkAdvice("http://example.com/form")).toBe("unencrypted");
    expect(linkAdvice("https://example.com/form")).toBeNull();
  });
});

describe("registration by email", () => {
  it("takes one address, also pasted as a mailto link, and nothing that adds to a message", () => {
    expect(checkRegistrationEmail(" mailto:Events@Example.com ")).toEqual({
      email: "Events@Example.com",
    });
    for (const [input, problem] of [
      ["", "required"],
      ["events@example", "invalid"],
      ["a@example.com?cc=b@example.com", "invalid"],
      ["a@example.com,b@example.com", "invalid"],
      ["a b@example.com", "invalid"],
      [`${"a".repeat(250)}@example.com`, "too_long"],
    ] as const)
      expect(checkRegistrationEmail(input), input).toEqual({ problem });
  });

  it("opens a message whose subject names the event, in the page's language", () => {
    expect(
      mailtoHref("events@example.com", registrationSubject("Sumo & Co?", "en"))
    ).toBe(
      "mailto:events@example.com?subject=Registration%20for%20Sumo%20%26%20Co%3F"
    );
    const href = mailtoHref(
      "a+b@example.com",
      registrationSubject("سومو روبوت", "ar")
    );
    expect(href.startsWith("mailto:a%2Bb@example.com?subject=")).toBe(true);
    expect(decodeURIComponent(href.split("subject=")[1])).toBe(
      "التسجيل في سومو روبوت"
    );
  });
});

describe("Core's public pages", () => {
  const NOW = new Date("2027-01-10T08:00:00Z");
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());
  const later = new Date("2027-02-01T10:00:00Z");
  const earlier = new Date("2027-01-01T10:00:00Z");
  const facts = (
    registration: Partial<EventRegistration> | undefined,
    eventDate = later
  ) => ({
    eventDate,
    availability: "open" as const,
    registration: registration && {
      ...internalRegistration("open"),
      ...registration,
    },
  });

  it("says how to register with each method", () => {
    expect(registrationNote(facts(undefined))).toBe("Registration open");
    expect(registrationNote(facts({ method: "email", email: "a@b.co" }))).toBe(
      "Register by email"
    );
    expect(
      registrationIntro(
        facts({ method: "external", url: "https://forms.gle/x" })
      ).text
    ).toBe(
      "Registration is on Google Forms (forms.gle), which opens in a new tab."
    );
    expect(
      registrationIntro(
        facts({ method: "external", url: "https://example.com/r" })
      ).text
    ).toMatch(/on example\.com, which opens in a new tab/);
    expect(registrationIntro(facts({ method: "email" })).text).toMatch(
      /Send an email/
    );
  });

  it("says when registration is not needed, not open yet, full or closed", () => {
    const none = facts({ method: "none", state: "none" });
    expect(registrationNote(none)).toBe("No registration needed");
    expect(registrationIntro(none).title).toBe("No registration needed");
    // A past event that needed no registration does not invite anyone to come.
    const pastNone = facts({ method: "none", state: "none" }, earlier);
    expect(registrationNote(pastNone)).toBe("Event started");
    expect(registrationIntro(pastNone).text).toMatch(/already started/);
    expect(
      registrationNote(
        facts({ state: "not_open", opensAt: "2027-01-20T06:00:00Z" })
      )
    ).toMatch(/^Registration opens on /);
    expect(registrationNote(facts({ state: "full" }))).toBe(
      "Registration full"
    );
    expect(registrationNote(facts({ state: "waitlist" }))).toMatch(/waitlist/);
    expect(registrationIntro(facts({ state: "closed" }, earlier)).text).toMatch(
      /already started/
    );
  });
});

describe("the dashboard's registration status", () => {
  const NOW = Date.parse("2027-01-10T08:00:00Z");
  const event = (
    registration: Partial<AdminEvent["registration"] & object>,
    over: Partial<{
      status: AdminEvent["status"];
      archivedAt: string | null;
      eventDate: string | null;
    }> = {}
  ) => ({
    status: "published" as const,
    archivedAt: null,
    eventDate: "2027-02-01T10:00:00Z",
    ...over,
    registration: {
      method: "internal" as const,
      state: "open" as const,
      closesAt: null,
      formStatus: "published" as const,
      formOpensAt: null,
      formClosesAt: null,
      ...registration,
    },
  });

  it("reads the state in the order that decides it", () => {
    const title = (e: ReturnType<typeof event>) =>
      registrationStatus(e, NOW).title;
    expect(title(event({ method: "none", state: "none" }))).toBe(
      "No registration needed"
    );
    expect(title(event({}, { archivedAt: "2027-01-01T00:00:00Z" }))).toBe(
      "Not available"
    );
    expect(title(event({}, { eventDate: "2027-01-01T00:00:00Z" }))).toBe(
      "Closed"
    );
    expect(title(event({ formStatus: "closed" }))).toBe(
      "Closed by an organizer"
    );
    expect(title(event({}, { status: "draft" }))).toBe("Not published yet");
    expect(
      title(event({ state: "not_open", formOpensAt: "2027-01-20T06:00:00Z" }))
    ).toBe("Not open yet");
    expect(title(event({ state: "waitlist" }))).toBe("Full, waitlist open");
    expect(title(event({ state: "full" }))).toBe("Full");
    const open = registrationStatus(
      event({ method: "external", closesAt: "2027-01-31T10:00:00Z" }),
      NOW
    );
    expect(open).toMatchObject({ open: true, title: "Open now" });
    expect(open.detail).toMatch(/^It closes on 31 January 2027, 14:00/);
    expect(
      registrationStatus(
        event({ state: "closed", formClosesAt: "2027-01-05T10:00:00Z" }),
        NOW
      ).detail
    ).toMatch(/choose a later closing date/);
  });

  it("names the method in one line, with where a link leads", () => {
    expect(methodSummary("internal")).toBe("ESSQU form");
    expect(methodSummary("external", "https://forms.gle/x")).toBe(
      "External link: Google Forms"
    );
    expect(methodSummary("external", "https://example.com/x")).toBe(
      "External link: example.com"
    );
    expect(methodSummary("none")).toBe("No registration");
  });
});

describe("the event editor's draft", () => {
  const saved = {
    ...draftOf(),
    titleEn: "Workshop",
    eventDate: "2027-02-14T09:30",
    phoneRequired: true,
    limited: true,
    capacity: "40",
    opensAt: "2027-01-01T08:00",
  };

  it("reads an event from before 0064 as registering here", () => {
    expect(draftOf().method).toBe("internal");
    expect(
      draftOf({
        title: "Old",
        description: "Text",
        eventDate: "2027-02-14T05:30:00.000Z",
        capacity: null,
      } as AdminEvent)
    ).toMatchObject({
      titleEn: "Old",
      descriptionEn: "Text",
      eventDate: "2027-02-14T09:30",
      method: "internal",
      url: "",
    });
  });

  it("sends only the chosen method's own settings, keeping the form's for later", () => {
    const external = {
      ...saved,
      method: "external" as const,
      url: "forms.gle/x",
      email: "typed@example.test",
      phoneRequired: false,
      limited: false,
    };
    expect(effectiveDraft(external, saved)).toMatchObject({
      url: "forms.gle/x",
      email: "",
      phoneRequired: true,
      capacity: "40",
    });
    expect(changedFields(external, saved).sort()).toEqual(["method", "url"]);
    // No registration: the dates stay as saved, whatever was typed.
    const none = { ...saved, method: "none" as const, opensAt: "" };
    expect(changedFields(none, saved)).toEqual(["method"]);
    // Spaces around a word are no change; the save trims them.
    expect(changedFields({ ...saved, titleEn: " Workshop " }, saved)).toEqual(
      []
    );
  });

  it("works in Oman time and keeps a saved time that has seconds", () => {
    expect(muscatValue("2027-02-14T05:30:46.482Z")).toBe("2027-02-14T09:30");
    expect(muscatValue("")).toBe("");
    expect(muscatValue("soon")).toBe("");
    expect(instantFor("2027-02-14T09:30", "2027-02-14T05:30:46.482Z")).toBe(
      "2027-02-14T05:30:46.482Z"
    );
    expect(instantFor("2027-02-14T09:31", "2027-02-14T05:30:46.482Z")).toBe(
      "2027-02-14T09:31:00+04:00"
    );
    expect(instantFor("2027-02-14T09:30")).toBe("2027-02-14T09:30:00+04:00");
    expect(
      shiftedEnd("2027-02-14T09:30", "2027-02-15T10:00", "2027-02-14T11:00")
    ).toBe("2027-02-15T11:30");
    expect(shiftedEnd("2027-02-14T09:30", "2027-02-15", "x")).toBe("x");
  });

  it("brings in someone else's save without losing what was typed", () => {
    const before = { title: "A", place: "Hall", note: "x" };
    const after = { title: "A", place: "Room 2", note: "y" };
    const draft = { title: "A edited", place: "Hall", note: "x " };
    expect(changedKeys(draft, before)).toEqual(["title"]);
    expect(mergeEdits(draft, before, after)).toEqual({
      title: "A edited",
      place: "Room 2",
      note: "y",
    });
  });
});
