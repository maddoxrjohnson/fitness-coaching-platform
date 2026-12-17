import { describe, expect, it } from "vitest";
import { emptyPlan } from "../plan/types";
import { COACHING_CELL_ADDRESSES, NO_TSP_LABEL, planToCoachingCells } from "./coaching-cells";

const plan = () => {
  const p = emptyPlan();
  p.targets.high = { meals: 5, protein: 200, carbs: 300, fat: 60, fiber: 40, sodiumMg: 3000, potassiumMg: 3500, intraCarbs: 30, intraOn: true, water: null };
  p.targets.refeed.meals = 4;
  p.rotation.mon = { diet: "high", training: "train" };
  p.rotation.sun = { diet: "refeed", training: "rest" };
  p.intra = { afterMeal: 3, salt: "1/4", noSalt: "" };
  p.cardio = { weeklyMinutes: 150, sessionsPerWeek: 3, minutesPerSession: 50, stepGoal: 9000, notes: "Zone 2 on the bike" };
  return p;
};

describe("planToCoachingCells", () => {
  const c = planToCoachingCells(plan());

  it("writes each day's targets on its own row, with calories worked out", () => {
    expect([c.B5, c.C5, c.D5, c.E5, c.F5, c.G5, c.H5, c.I5, c.K5]).toEqual([5, 200, 300, 40, 60, 200 * 4 + 300 * 4 + 60 * 9, 3000, 3500, 30]);
    expect(c.B7).toBe(4);
    expect(c.G6).toBe(0);
  });
  it("writes the intra switches, placement and salt boxes", () => {
    expect([c.K10, c.K11, c.K12]).toEqual(["On", "Off", "Off"]);
    expect(c.R10).toBe(3);
    expect(c.O14).toBe("1/4");
    expect(c.R14).toBe(NO_TSP_LABEL);
  });
  it("writes the rotation Monday to Sunday with the dropdown's own words", () => {
    expect([c.M5, c.N5, c.S5]).toEqual(["High", "Low", "Refeed"]);
    expect([c.M8, c.N8, c.S8]).toEqual(["Train", "Rest", "Rest"]);
  });
  it("writes the cardio inputs but not minutes per session, which the sheet works out", () => {
    expect([c.B9, c.B10, c.B12]).toEqual([150, 3, 9000]);
    expect(c.B13).toBe("Zone 2 on the bike");
    expect(c.B11).toBeUndefined();
  });
  it("never touches formula or setup cells", () => {
    for (const a of ["J5", "N7", "P7", "R7", "S7", "S10", "S11", "O10", "O11", "O13"]) expect(c[a]).toBeUndefined();
  });
  it("keeps the same addresses whatever the plan holds", () => {
    expect(Object.keys(c).sort()).toEqual([...COACHING_CELL_ADDRESSES].sort());
  });
});
