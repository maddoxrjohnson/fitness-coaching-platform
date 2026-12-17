import { describe, expect, it } from "vitest";
import type { ScheduleRule } from "./schedule";
import { sheetMainDayChange } from "./schedule-change";

const rule = (effectiveFrom: string, mainWeekday: number, days = [mainWeekday]): ScheduleRule => ({
  effectiveFrom, days, mainWeekday, perDay: 1, photoGapMinutes: 180, deadlineHour: 12,
});
const TODAY = "2026-11-03";
const history = [rule("2026-10-01", 1), rule("2026-10-20", 2)];

describe("sheetMainDayChange", () => {
  it("ignores a back-dated rule that a later rule already overrides", () => {
    expect(sheetMainDayChange(history, rule("2026-10-05", 3), TODAY)).toBeNull();
  });
  it("says now when today's main day changes", () => {
    expect(sheetMainDayChange(history, rule("2026-11-03", 3), TODAY)).toBe("now");
    expect(sheetMainDayChange(history, rule("2026-10-25", 5), TODAY)).toBe("now");
    expect(sheetMainDayChange([], rule("2026-11-01", 1), TODAY)).toBe("now");
  });
  it("replacing today's rule with the same main day changes nothing", () => {
    expect(sheetMainDayChange(history, rule("2026-10-20", 2, [2, 5]), TODAY)).toBeNull();
  });
  it("names the start date when only a future day changes", () => {
    expect(sheetMainDayChange(history, rule("2026-11-10", 4), TODAY)).toEqual({ from: "2026-11-10" });
    expect(sheetMainDayChange(history, rule("2026-11-10", 2, [2, 4]), TODAY)).toBeNull();
    // A later future rule already in place still shows the new start date when it changes the day there.
    expect(sheetMainDayChange([...history, rule("2026-12-01", 6)], rule("2026-11-10", 4), TODAY)).toEqual({ from: "2026-11-10" });
  });
});
