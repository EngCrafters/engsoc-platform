import { describe, expect, it } from "vitest";
import {
  describeHistory,
  fromMuscatInput,
  normalizePassToken,
  scanMessage,
  toMuscatInput,
} from "../lib/event-management/attendance";

// The dashboard's attendance helpers (ADR 0032). The database decides; these only shape input
// and words.
describe("attendance helpers", () => {
  it("reads and writes dashboard times as Oman time (UTC+04:00, no daylight saving)", () => {
    expect(fromMuscatInput("2026-11-24T18:30")).toBe(
      "2026-11-24T14:30:00.000Z"
    );
    expect(fromMuscatInput("2026-06-01T00:15")).toBe(
      "2026-05-31T20:15:00.000Z"
    );
    expect(toMuscatInput("2026-11-24T14:30:00.000Z")).toBe("2026-11-24T18:30");
    expect(toMuscatInput(fromMuscatInput("2027-01-01T03:05")!)).toBe(
      "2027-01-01T03:05"
    );
    for (const bad of [
      "",
      "2026-11-24",
      "2026-11-24 18:30",
      "2026-13-40T99:99",
      "x",
    ])
      expect(fromMuscatInput(bad)).toBeNull();
  });

  it("accepts only the pass format the database issues, trimming scanner whitespace", () => {
    const token = `ESSQU-P1.11111111-1111-4111-8111-111111111111.${"0a".repeat(16)}`;
    expect(normalizePassToken(token)).toBe(token);
    expect(normalizePassToken(`  ${token}\r\n`)).toBe(token);
    for (const bad of [
      "",
      `${token}0`,
      token.toUpperCase(),
      token.replace("ESSQU-P1", "ESSQU-P2"),
      "https://essqu.com/events/x/attendance#checkin=" + "a".repeat(64),
      "x".repeat(300),
    ])
      expect(normalizePassToken(bad)).toBeNull();
  });

  it("describes history rows and scan outcomes in plain words", () => {
    expect(
      describeHistory("attendance.session_changed", { operation: "pause" })
    ).toBe("Paused check-in");
    expect(
      describeHistory("attendance.settings_changed", { mode: "open" })
    ).toBe("Set attendance to Open attendance");
    expect(
      describeHistory("attendance.walk_in", {
        method: "pass",
        fromWaitlist: true,
      })
    ).toBe("Walk-in · Member pass · was waitlisted");
    expect(
      describeHistory("attendance.manual_reverted", {
        reason: "recorded_in_error",
      })
    ).toBe("Check-in undone · recorded by mistake");
    expect(
      describeHistory("attendance.exported", { rowCount: 12, format: "xlsx" })
    ).toBe("Exported 12 rows (XLSX)");
    expect(scanMessage("SUCCESS", "Amal", { walkIn: true })).toEqual({
      tone: "success",
      text: "Amal checked in as a walk-in.",
    });
    expect(scanMessage("SUCCESS", "Amal", { alreadyAttended: true }).tone).toBe(
      "info"
    );
    expect(scanMessage("NOT_REGISTERED", "Amal").text).toContain(
      "not registered"
    );
    expect(scanMessage("PASS_EXPIRED").text).toContain("expired");
    expect(scanMessage("SOMETHING_ELSE").tone).toBe("error");
  });
});
