import { describe, expect, it } from "vitest";
import { type ImportedLogSource, type PlanVersionSource, planInForce } from "./in-force";
import { emptyPlan } from "./types";

function version(version: number, effectiveFromWeek: number | null, edit: (p: ReturnType<typeof emptyPlan>) => void = () => {}): PlanVersionSource {
  const data = emptyPlan();
  edit(data);
  return { version, data, effectiveFromWeek };
}

const imported = (fromWeek: number, over: Partial<ImportedLogSource> = {}): ImportedLogSource => ({
  fromWeek,
  highCals: 2600,
  highDays: 2,
  lowCals: 2000,
  lowDays: 5,
  refeedCals: null,
  refeedDays: null,
  steps: 9000,
  cardioSessions: 3,
  minPerSession: 30,
  ...over,
});

describe("planInForce", () => {
  it("judges weeks before every source against the earliest source, and is null with no sources", () => {
    expect(planInForce(3, { versions: [version(1, 5)], imported: [imported(4)] })?.source).toEqual({ kind: "imported" });
    expect(planInForce(3, { versions: [version(1, 4)], imported: [imported(4)] })?.source).toEqual({ kind: "version", version: 1 });
    expect(planInForce(2, { versions: [version(2, 6), version(1, 5)], imported: [] })?.source).toEqual({ kind: "version", version: 1 });
    expect(planInForce(1, { versions: [], imported: [] })).toBeNull();
  });

  it("sums a plan version from its targets and rotation", () => {
    const v = version(1, null, (p) => {
      p.targets.high = { ...p.targets.high, protein: 200, carbs: 300, fat: 60 };
      p.targets.low = { ...p.targets.low, protein: 200, carbs: 150, fat: 60 };
      p.rotation.mon.diet = "high";
      p.rotation.thu.diet = "high";
      p.cardio = { ...p.cardio, weeklyMinutes: 120, sessionsPerWeek: 4, minutesPerSession: 30, stepGoal: 10000 };
    });
    const f = planInForce(1, { versions: [v], imported: [] });
    expect(f).toMatchObject({
      source: { kind: "version", version: 1 },
      fromWeek: 1,
      days: { high: { cals: 2540, days: 2 }, low: { cals: 1940, days: 5 }, refeed: { cals: 0, days: 0 } },
      stepGoal: 10000,
      cardioSessions: 4,
      minPerSession: 30,
      weeklyCardioMin: 120,
    });
    expect(f?.avgCals).toBeCloseTo((2540 * 2 + 1940 * 5) / 7);
  });

  it("treats a target of 0 as not set", () => {
    expect(planInForce(2, { versions: [version(1, 1)], imported: [] })).toMatchObject({ stepGoal: null, weeklyCardioMin: null, cardioSessions: null });
  });

  it("leaves days whose day type has 0 calories out of the average, and has none when every day type is at 0", () => {
    const partial = version(1, 1, (p) => {
      p.targets.high = { ...p.targets.high, protein: 200, carbs: 300, fat: 60 };
      p.rotation.mon.diet = "high";
      p.rotation.thu.diet = "high";
    });
    const f = planInForce(1, { versions: [partial], imported: [] });
    expect(f?.avgCals).toBeCloseTo(2540);
    // The day list still shows the day type at 0, so it is plain what is missing.
    expect(f?.days.low).toEqual({ cals: 0, days: 5 });
    expect(planInForce(1, { versions: [version(1, 1)], imported: [] })?.avgCals).toBeNull();
    expect(planInForce(1, { versions: [], imported: [imported(1, { lowCals: 0 })] })?.avgCals).toBeCloseTo(2600);
  });

  it("fills the same shape from an imported row, cardio as sessions times minutes", () => {
    const f = planInForce(2, { versions: [], imported: [imported(1)] });
    expect(f).toMatchObject({ source: { kind: "imported" }, fromWeek: 1, stepGoal: 9000, weeklyCardioMin: 90, days: { refeed: { cals: null, days: null } } });
    expect(f?.avgCals).toBeCloseTo((2600 * 2 + 2000 * 5) / 7);
    expect(planInForce(2, { versions: [], imported: [imported(1, { minPerSession: null })] })?.weeklyCardioMin).toBeNull();
  });

  it("takes the newest source started by the week, and the version when both start the same week", () => {
    const sources = { versions: [version(1, 6), version(2, 9)], imported: [imported(1), imported(4, { steps: 8000 }), imported(6, { steps: 7000 })] };
    expect(planInForce(3, sources)).toMatchObject({ source: { kind: "imported" }, fromWeek: 1, stepGoal: 9000 });
    expect(planInForce(5, sources)).toMatchObject({ source: { kind: "imported" }, fromWeek: 4, stepGoal: 8000 });
    expect(planInForce(6, sources)).toMatchObject({ source: { kind: "version", version: 1 }, fromWeek: 6 });
    expect(planInForce(12, sources)).toMatchObject({ source: { kind: "version", version: 2 }, fromWeek: 9 });
  });

  it("prefers the higher version, and the later imported row, at the same start week", () => {
    expect(planInForce(2, { versions: [version(2, 2), version(1, 2)], imported: [] })?.source).toEqual({ kind: "version", version: 2 });
    expect(planInForce(2, { versions: [], imported: [imported(2, { steps: 1 }), imported(2, { steps: 2 })] })?.stepGoal).toBe(2);
  });
});
