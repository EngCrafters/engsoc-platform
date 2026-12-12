import { describe, expect, it } from "vitest";
import {
  formHeading,
  formRegistrationStatus,
  manualChange,
  repeatsEvent,
  settingsProblems,
  settingsSpec,
  type SettingsDraft,
} from "@/lib/forms/settings";
import type { AdminForm, FormContext, FormState } from "@/lib/forms/types";

// A form's settings page (ADR 0046, 0047, 0053): what a save sends, which problems it names, and
// where registration stands.

const NOW = Date.parse("2027-01-10T08:00:00Z");
const draft: SettingsDraft = {
  titleEn: "",
  titleAr: "",
  descriptionEn: "",
  descriptionAr: "",
  projectId: "",
  opensAt: "",
  closesAt: "",
  audience: "anyone",
  participation: "individual",
  teamMin: "2",
  teamMax: "5",
  teamMembers: "anyone",
  phoneMode: "optional",
  capacity: "",
  waitlist: true,
  acceptance: "automatic",
  confirmationEn: "",
  confirmationAr: "",
  allowEdit: false,
  allowWithdraw: false,
  activityStartsAt: "",
  activityEndsAt: "",
  activityLocation: "",
  attendanceEnabled: false,
};
const event: FormContext = {
  kind: "event",
  eventId: "11111111-1111-4111-8111-111111111111",
  title: { en: "Sumo Robot", ar: "سومو روبوت" },
  date: "2027-02-01T10:00:00Z",
  location: null,
  eventStatus: "published",
};
const state: FormState = {
  capacity: null,
  phoneMode: "optional",
  opensAt: null,
  closesAt: null,
  open: true,
  reason: null,
  full: false,
  waitlistAvailable: false,
  confirmed: 0,
  waitlisted: 0,
  pending: 0,
  method: "internal",
} as FormState;

describe("form settings", () => {
  it("sends only what changed; an event's form leaves the event's own settings alone", () => {
    const changed = {
      ...draft,
      titleEn: "  Team\tentry ",
      participation: "team" as const,
      capacity: "30",
      phoneMode: "required" as const,
      allowEdit: true,
      opensAt: "2027-01-12T08:00",
    };
    expect(settingsSpec(changed, draft, true)).toEqual({
      titleEn: "Team entry",
      participation: "team",
      teamMin: 2,
      teamMax: 5,
      allowEdit: true,
      opensAt: "2027-01-12T04:00:00.000Z",
    });
    expect(settingsSpec(changed, draft, false)).toMatchObject({
      capacity: 30,
      phoneMode: "required",
    });
    // Team sizes mean nothing while only individuals register.
    expect(settingsSpec({ ...draft, teamMax: "9" }, draft, true)).toEqual({});
  });

  it("names each problem under its field", () => {
    const form = { status: "published" as const, context: event };
    expect(
      settingsProblems(
        {
          ...draft,
          participation: "team",
          teamMin: "6",
          teamMax: "4",
          opensAt: "2027-01-12T08:00",
          closesAt: "2027-01-11T08:00",
        },
        form
      )
    ).toEqual({
      teamMax: "The largest team can't be smaller than the smallest.",
      closesAt: "Registration must close after it opens.",
    });
    expect(
      settingsProblems({ ...draft, opensAt: "2027-01-12" }, form).opensAt
    ).toMatch(/both the date and the time/);
    // A published form without an event needs a heading; an event's form has the event's.
    const standalone = {
      status: "published" as const,
      context: { kind: "standalone" as const },
    };
    expect(settingsProblems(draft, standalone).titleEn).toMatch(/title/);
    expect(settingsProblems(draft, form).titleEn).toBeUndefined();
    expect(
      settingsProblems(
        { ...draft, capacity: "0", activityEndsAt: "2027-01-12T08:00" },
        standalone
      )
    ).toMatchObject({
      capacity: expect.stringMatching(/whole number/),
      activityStartsAt: "Add when it starts, or clear the end.",
    });
  });

  it("shows a form's own title above it only when it adds something to the event's", () => {
    expect(
      formHeading({ titleEn: "Team entry", titleAr: "" }, event, "en")
    ).toBe("Team entry");
    expect(
      formHeading({ titleEn: " sumo  ROBOT ", titleAr: "" }, event, "en")
    ).toBe("");
    // The Arabic page falls back to the English title.
    expect(
      formHeading({ titleEn: "Team entry", titleAr: "" }, event, "ar")
    ).toBe("Team entry");
    expect(
      repeatsEvent(
        { ...draft, titleAr: "سومو روبوت", descriptionEn: "Build a robot." },
        {
          titles: ["Sumo Robot", "سومو روبوت"],
          descriptions: ["Build a robot."],
        }
      )
    ).toEqual({ title: true, description: true });
  });

  it("says where registration stands, for every method", () => {
    const form = (
      over: Partial<Pick<AdminForm, "status" | "opensAt" | "closesAt">> & {
        state?: Partial<FormState>;
        context?: FormContext;
      } = {}
    ) => ({
      status: "published" as const,
      opensAt: null,
      closesAt: null,
      context: event,
      ...over,
      state: { ...state, ...over.state },
    });
    const title = (f: ReturnType<typeof form>) =>
      formRegistrationStatus(f, NOW).title;
    expect(title(form())).toBe("Open now");
    expect(title(form({ status: "draft" }))).toBe("Not published yet");
    expect(title(form({ status: "archived" }))).toBe("Archived");
    expect(
      title(form({ state: { full: true, waitlistAvailable: true } }))
    ).toBe("Full, waitlist open");
    // A link or an address follows the form's dates.
    expect(
      title(
        form({
          opensAt: "2027-01-20T06:00:00Z",
          state: { method: "external", open: false, reason: "method" },
        })
      )
    ).toBe("Not open yet");
    expect(
      title(form({ state: { method: "email", open: false, reason: "method" } }))
    ).toBe("Open now");
    expect(
      title(form({ state: { method: "none", open: false, reason: "method" } }))
    ).toBe("No registration needed");
  });

  it("offers closing or reopening by hand only while it can matter", () => {
    const abilities = { publish: true } as AdminForm["abilities"];
    const form = (over: object = {}) => ({
      status: "published" as const,
      state,
      context: event,
      abilities,
      ...over,
    });
    expect(manualChange(form(), NOW)).toBe("close");
    expect(manualChange(form({ status: "closed" }), NOW)).toBe("reopen");
    expect(manualChange(form({ status: "draft" }), NOW)).toBeNull();
    expect(
      manualChange(form({ state: { ...state, method: "none" } }), NOW)
    ).toBeNull();
    expect(
      manualChange(
        form({ context: { ...event, date: "2027-01-01T00:00:00Z" } }),
        NOW
      )
    ).toBeNull();
    expect(
      manualChange(form({ abilities: { publish: false } }), NOW)
    ).toBeNull();
  });
});
