import { describe, expect, it } from "vitest";
import { clientSetupCells, dateSerial } from "./setup-cells";

const MONDAYS = { effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 };
const client = { timezone: "America/New_York", rules: [MONDAYS], startDate: "2026-09-07" as string | null };

describe("dateSerial", () => {
  it("counts days from 1899-12-30, like Sheets and Excel", () => {
    expect(dateSerial("1899-12-30")).toBe(0);
    expect(dateSerial("2000-01-01")).toBe(36526);
    expect(dateSerial("2026-09-07")).toBe(46272);
  });
});

describe("clientSetupCells", () => {
  it("names the check-in day and gives the start date, and nothing else", () => {
    expect(clientSetupCells(client, new Date("2026-10-26T18:00:00Z"))).toEqual({ O10: "Monday", O11: 46272 });
  });
  it("leaves out the start date until it is set", () => {
    expect(clientSetupCells({ ...client, startDate: null }, new Date("2026-10-26T18:00:00Z")).O11).toBeUndefined();
  });
  it("uses Sunday for weekday 0", () => {
    expect(clientSetupCells({ ...client, rules: [{ ...MONDAYS, days: [0], mainWeekday: 0 }] }, new Date()).O10).toBe("Sunday");
  });
  it("names the main day of the schedule in force on the client's date, not the extra days", () => {
    const changed = { ...client, rules: [MONDAYS, { ...MONDAYS, effectiveFrom: "2026-10-27", days: [2, 5], mainWeekday: 5 }] };
    // 23:30 on 26 Oct in New York is already 27 Oct in UTC; the client's own date decides.
    expect(clientSetupCells(changed, new Date("2026-10-27T03:30:00Z")).O10).toBe("Monday");
    expect(clientSetupCells(changed, new Date("2026-10-27T04:30:00Z")).O10).toBe("Friday");
    expect(clientSetupCells(changed, new Date("2026-08-01T12:00:00Z")).O10).toBe("Monday");
  });
  it("leaves out the check-in day with no schedule", () => {
    expect(clientSetupCells({ ...client, rules: [] }, new Date("2026-10-26T18:00:00Z")).O10).toBeUndefined();
  });
});
