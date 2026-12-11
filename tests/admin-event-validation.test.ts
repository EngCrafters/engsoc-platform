import { describe, expect, it } from "vitest";
import {
  eventProblemMessage,
  isEventDateValue,
  validateEventDetails,
  type EventDetailsInput,
} from "../lib/admin-events/validation";
import {
  getEventLifecycleStatus,
  isEventPast,
} from "../lib/admin-events/status";

// ADR 0049 (any date from 1980 to 2100, field-by-field messages) and ADR 0050 (English, Arabic or
// both, at least one title): the rules the event form and its server action share.
const valid: EventDetailsInput = {
  titleEn: "Engineering workshop",
  titleAr: "",
  descriptionEn: "",
  descriptionAr: "",
  eventDate: "2026-09-28T18:00",
  location: "Hall 3",
  capacity: null,
  needsDescription: false,
  confirmed: 0,
};

describe("event form validation", () => {
  it("accepts past, present and future dates", () => {
    for (const eventDate of [
      "2026-09-28T18:00",
      "1990-01-01T00:00",
      "2099-12-31T23:59",
    ])
      expect(validateEventDetails({ ...valid, eventDate })).toEqual({});
  });

  it("names a date that is missing, not real or a mistyped year", () => {
    expect(validateEventDetails({ ...valid, eventDate: "" }).eventDate).toBe(
      "Choose the date and time the event starts."
    );
    expect(
      validateEventDetails({ ...valid, eventDate: "2026-02-30T10:00" })
        .eventDate
    ).toMatch(/real date and time/);
    expect(isEventDateValue("2026-02-29T10:00")).toBe(false);
    expect(isEventDateValue("2028-02-29T10:00")).toBe(true);
    expect(
      validateEventDetails({ ...valid, eventDate: "0026-09-28T18:00" })
        .eventDate
    ).toMatch(/between 1 January 1980 and 31 December 2100/);
  });

  it("needs a title in at least one language, each within its limit", () => {
    expect(
      validateEventDetails({ ...valid, titleEn: "  ", titleAr: "" }).title
    ).toMatch(/English, Arabic or both/);
    expect(
      validateEventDetails({ ...valid, titleEn: "", titleAr: "ورشة هندسية" })
    ).toEqual({});
    const errors = validateEventDetails({
      ...valid,
      titleEn: "x".repeat(201),
      titleAr: "ع".repeat(201),
    });
    expect(errors.titleEn).toMatch(/English title to 200 characters.*201/);
    expect(errors.titleAr).toMatch(/Arabic title to 200 characters/);
  });

  it("needs a description in either language once the event is published", () => {
    expect(
      validateEventDetails({ ...valid, needsDescription: true }).description
    ).toMatch(/description in English, Arabic or both/);
    expect(
      validateEventDetails({
        ...valid,
        needsDescription: true,
        descriptionAr: "وصف",
      })
    ).toEqual({});
  });

  it("accepts an optional end after the start, and names the problem otherwise (ADR 0051)", () => {
    expect(validateEventDetails({ ...valid, endsAt: "" })).toEqual({});
    expect(
      validateEventDetails({ ...valid, endsAt: "2026-09-28T20:00" })
    ).toEqual({});
    expect(
      validateEventDetails({ ...valid, endsAt: "2026-09-28T18:00" }).endsAt
    ).toMatch(/end must be after the start/);
    expect(
      validateEventDetails({ ...valid, endsAt: "2026-02-30T10:00" }).endsAt
    ).toMatch(/real end date and time/);
    expect(
      validateEventDetails({ ...valid, endsAt: "2101-01-01T10:00" }).endsAt
    ).toMatch(/31 December 2100/);
    expect(
      eventProblemMessage({
        code: "VALIDATION_ERROR",
        field: "endsAt",
        reason: "before_start",
      })
    ).toMatchObject({ field: "endsAt" });
  });

  it("explains capacity problems, including confirmed registrations", () => {
    expect(validateEventDetails({ ...valid, capacity: "" }).capacity).toMatch(
      /turn off Limit capacity/
    );
    expect(validateEventDetails({ ...valid, capacity: "2.5" }).capacity).toBe(
      "Enter the capacity as a whole number of 1 or more."
    );
    expect(validateEventDetails({ ...valid, capacity: "0" }).capacity).toBe(
      "Enter the capacity as a whole number of 1 or more."
    );
    expect(
      validateEventDetails({ ...valid, capacity: "3", confirmed: 5 }).capacity
    ).toMatch(/lower than the 5 confirmed registrations. Enter 5 or more/);
  });

  it("reports every problem at once, one per field", () => {
    const errors = validateEventDetails({
      ...valid,
      titleEn: "",
      eventDate: "",
      location: "x".repeat(501),
      capacity: "-1",
    });
    expect(Object.keys(errors).sort()).toEqual([
      "capacity",
      "eventDate",
      "location",
      "title",
    ]);
  });

  it("turns the database's field refusals into the same messages", () => {
    expect(
      eventProblemMessage({
        code: "VALIDATION_ERROR",
        field: "eventDate",
        reason: "out_of_range",
      })
    ).toMatchObject({ field: "eventDate", message: /1 January 1980/ });
    expect(
      eventProblemMessage({ code: "CAPACITY_BELOW_COUNT", confirmed: 1 })
    ).toMatchObject({
      field: "capacity",
      message: /the 1 confirmed registration\./,
    });
    expect(
      eventProblemMessage({
        code: "VALIDATION_ERROR",
        field: "title",
        reason: "one_required",
      })?.field
    ).toBe("title");
    expect(eventProblemMessage({ code: "CONFLICT" })).toBeNull();
  });
});

describe("event lifecycle status", () => {
  const now = new Date("2026-12-11T08:00:00Z");
  const base = {
    archivedAt: null,
    reviewRequired: false,
    approvedBy: null,
    eventDate: "2026-09-28T14:00:00Z",
  };

  it("keeps a draft dated in the past a draft, so it can be published", () => {
    expect(
      getEventLifecycleStatus({ ...base, status: "draft" as const }, now)
    ).toBe("draft");
    expect(
      getEventLifecycleStatus(
        { ...base, status: "draft" as const, reviewRequired: true },
        now
      )
    ).toBe("review");
  });

  it("calls a published or full event past once it has started", () => {
    expect(
      getEventLifecycleStatus({ ...base, status: "published" as const }, now)
    ).toBe("past");
    expect(
      getEventLifecycleStatus({ ...base, status: "full" as const }, now)
    ).toBe("past");
    expect(
      getEventLifecycleStatus(
        {
          ...base,
          status: "published" as const,
          eventDate: "2027-01-01T00:00:00Z",
        },
        now
      )
    ).toBe("published");
    expect(isEventPast(base, now)).toBe(true);
  });

  it("shows archived first, whatever the date", () => {
    expect(
      getEventLifecycleStatus(
        { ...base, status: "draft" as const, archivedAt: base.eventDate },
        now
      )
    ).toBe("archived");
  });
});
