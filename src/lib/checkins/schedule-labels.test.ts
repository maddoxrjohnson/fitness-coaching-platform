import { describe, expect, it } from "vitest";
import { dayLabel, dayYearLabel, describeRule, hourLabel } from "./schedule-labels";

const rule = { effectiveFrom: "2026-11-02", days: [5, 1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 };

describe("schedule labels", () => {
  it("shows hours as clock times", () => {
    expect([0, 1, 11, 12, 13, 23].map(hourLabel)).toEqual(["12 AM (start of the day)", "1 AM", "11 AM", "12 PM (noon)", "1 PM", "11 PM"]);
  });
  it("says so when check-in day ends the week", () => {
    expect(describeRule({ ...rule, weekBoundary: "ends" })).toMatch(/Check-in day ends the week\.$/);
    expect(describeRule({ ...rule, weekBoundary: "starts" })).not.toContain("ends the week");
  });
  it("describes a rule, Monday first", () => {
    expect(describeRule(rule)).toBe(
      "Mondays and Fridays (main day Monday), once a day, due by 12 PM (noon); photos 3 hours apart start a new check-in.",
    );
    expect(describeRule({ ...rule, days: [0, 1, 2, 3, 4, 5, 6], perDay: 2, photoGapMinutes: 90, deadlineHour: 9 })).toBe(
      "Every day (main day Monday), 2 times a day, due by 9 AM; photos 1 hour 30 minutes apart start a new check-in.",
    );
    expect(describeRule({ ...rule, photoGapMinutes: 61 })).toContain("photos 1 hour 1 minute apart");
    expect(describeRule({ ...rule, photoGapMinutes: 45 })).toContain("photos 45 minutes apart");
  });
});

describe("dayLabel and dayYearLabel", () => {
  it("name a calendar date's weekday, whatever time zone this runs in", () => {
    expect(dayLabel("2026-10-26")).toBe("Mon, Oct 26");
    expect(dayYearLabel("2027-01-01")).toBe("Fri, Jan 1, 2027");
  });
});
