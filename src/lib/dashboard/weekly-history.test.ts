import { describe, expect, it } from "vitest";
import type { WeekSummary } from "../sheets/tracker";
import { weeklyHistory } from "./weekly-history";

const summary = (week: number, firstDate: string, over: Partial<WeekSummary> = {}): WeekSummary => ({
  week, firstDate, lastDate: firstDate, midDate: firstDate, weighIns: 0, avgWeight: null, change: null, changeShare: null,
  avgSteps: null, stepGoal: null, stepsMet: null, cardioMin: null, cardioTarget: null, cardioVsTarget: null, cardioMet: null, ...over,
});

const imported = { fromWeek: 1, highCals: 2600, highDays: 2, lowCals: 2000, lowDays: 5, refeedCals: null, refeedDays: null, steps: 9000, cardioSessions: 3, minPerSession: 30 };

describe("weeklyHistory", () => {
  it("lists started weeks newest first with their notes and plan, and keeps notes for weeks the tracker lacks", () => {
    const weeks = [
      summary(1, "2026-09-07", { avgWeight: 180, stepsMet: true }),
      summary(2, "2026-09-14", { avgWeight: 179, change: -1, cardioMet: false }),
      summary(3, "2026-09-21"),
    ];
    const notes = [
      { week: 2, phase: "Cut", notes: "Good week" },
      { week: 40, phase: null, notes: "Show prep" },
    ];
    const rows = weeklyHistory(weeks, notes, { versions: [], imported: [imported] }, "2026-09-20");
    expect(rows.map((r) => r.week)).toEqual([40, 2, 1]);
    expect(rows[1]).toMatchObject({ firstDate: "2026-09-14", avgWeight: 179, change: -1, cardioMet: false, phase: "Cut", notes: "Good week" });
    expect(rows[1].plan?.stepGoal).toBe(9000);
    expect(rows[0]).toMatchObject({ firstDate: null, avgWeight: null, notes: "Show prep" });
    expect(rows[2]).toMatchObject({ stepsMet: true, phase: null, notes: null });
  });

  it("leaves Met blank for the week still running, and fills it once the week has ended", () => {
    const weeks = [
      summary(1, "2026-09-07", { lastDate: "2026-09-13", stepsMet: true, cardioMet: false }),
      summary(2, "2026-09-14", { lastDate: "2026-09-20", stepsMet: true, cardioMet: false }),
    ];
    const met = (today: string) => weeklyHistory(weeks, [], { versions: [], imported: [] }, today).map((r) => [r.week, r.stepsMet, r.cardioMet]);
    expect(met("2026-09-20")).toEqual([[2, null, null], [1, true, false]]);
    expect(met("2026-09-21")).toEqual([[2, true, false], [1, true, false]]);
  });

  it("has no rows with no tracker and no notes", () => {
    expect(weeklyHistory([], [], { versions: [], imported: [] }, "2026-09-20")).toEqual([]);
  });
});
