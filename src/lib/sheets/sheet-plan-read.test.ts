import { describe, expect, it } from "vitest";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Food, buildFoodBank } from "../nutrition/calc";
import { validatePlan } from "../plan/validate";
import { DIETS, type DietKey, type Plan, emptyPlan } from "../plan/types";
import { TARGET_ROW, planToCoachingCells } from "./coaching-cells";
import { DAY_TAB, VEG_PLACEHOLDER, mealFirstRow, planToDayTabCells } from "./day-tab-cells";
import { cellIndex } from "./sheet-write";
import { type Grid, compareWithSheet, dayTabLabels, expectedDayTabValues, layoutProblems, planFromSheet, planTabLabels, saveRefusals, valueAt } from "./sheet-plan-read";

const food = (name: string, o: Partial<Food> = {}): Food => ({
  name, proteinPer100: 0, carbsPer100: 0, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0, gramsPerUnit: null, unitName: null, ...o,
});
const bank = buildFoodBank([
  food("Rice", { carbsPer100: 28, proteinPer100: 2.5, fiberPer100: 0.4, sodiumMgPer100: 1, potassiumMgPer100: 35 }),
  food("Chicken", { proteinPer100: 31, fatPer100: 3.6 }),
  food("Egg", { proteinPer100: 12.5, fatPer100: 9.5, gramsPerUnit: 50, unitName: "egg" }),
  food("Spinach", { fiberPer100: 2.2, carbsPer100: 3.6 }),
  food("Carbs from intraworkout", { carbsPer100: 100 }),
  food("Vegetable of choice", { proteinPer100: 2.2, carbsPer100: 5, fiberPer100: 2.3 }),
]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }, { label: "1/4", teaspoons: 0.25 }, { label: "1/2", teaspoons: 0.5 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};
const knownFoods = new Set([...bank.keys()]);
const knownTsp = new Map(seasoning.tspOptions.map((o) => [o.label.toLowerCase(), o.label]));

function samplePlan(): Plan {
  const p = emptyPlan();
  for (const d of DIETS) Object.assign(p.targets[d], { meals: 3, protein: 180, carbs: 220, fat: 60, fiber: 30, sodiumMg: 3000, potassiumMg: 3500 });
  p.targets.high.intraOn = true;
  p.targets.high.intraCarbs = 40;
  p.targets.high.water = 4;
  p.targets.low.water = 3.5;
  p.intra = { afterMeal: 2, salt: "1/4", noSalt: "1/2" };
  p.meals.high[0].carb1 = { food: "Rice", amount: 150 };
  p.meals.high[0].protein1 = { food: "Chicken", amount: 170 };
  p.meals.high[0].veg = { food: "Spinach", amount: 80 };
  p.meals.high[0].salt = "1/4";
  p.meals.high[1].protein1 = { food: "Egg", amount: 3 };
  p.meals.low[2].carb2 = { food: "Rice", amount: 90.5 };
  p.meals.low[1].veg = { food: "Vegetable of choice", amount: 150 }; // the real bank food, not the placeholder
  p.meals.low[2].noSalt = "1/2";
  p.rotation.mon = { diet: "high", training: "train" };
  p.rotation.sun = { diet: "refeed", training: "rest" };
  p.cardio = { weeklyMinutes: 120, sessionsPerWeek: 4, minutesPerSession: 30, stepGoal: 9000, notes: "Walk after dinner" };
  return p;
}

/** A Sheets-style grid from cells keyed by A1. */
function toGrid(cells: Record<string, unknown>): unknown[][] {
  const grid: unknown[][] = [];
  for (const [a1, v] of Object.entries(cells)) {
    const { row, column } = cellIndex(a1);
    (grid[row] ??= [])[column] = v;
  }
  return Array.from(grid, (r) => Array.from(r ?? [], (v) => v ?? ""));
}

/** What a hand-built sheet for `plan` would read back as: labels, inputs and the template's computed values. */
function sheetFor(plan: Plan, edit: { plan?: Record<string, unknown>; days?: Partial<Record<DietKey, Record<string, unknown>>> } = {}) {
  // The app does not write water, so a hand-built sheet's J5:J7 are added here.
  const water = Object.fromEntries(DIETS.flatMap((d) => (plan.targets[d].water === null ? [] : [[`J${TARGET_ROW[d]}`, plan.targets[d].water]])));
  const planGrid = toGrid({ ...planTabLabels(), ...planToCoachingCells(plan), ...water, B11: plan.cardio.minutesPerSession, ...edit.plan });
  const days = Object.fromEntries(
    DIETS.map((d) => {
      const inputs = Object.fromEntries(Object.entries(planToDayTabCells(plan, d, bank, seasoning)).filter(([a1]) => /^[CDP]\d/.test(a1)));
      return [d, toGrid({ ...dayTabLabels(), ...inputs, ...expectedDayTabValues(plan, d, bank, seasoning), ...edit.days?.[d] }) as Grid];
    }),
  ) as Record<DietKey, Grid>;
  return { planGrid, days };
}

describe("planFromSheet", () => {
  it("reads back the plan a sheet was built from, and the app computes the same cells", () => {
    const plan = samplePlan();
    const { planGrid, days } = sheetFor(plan);
    expect(layoutProblems("Coaching", planGrid, days)).toEqual([]);
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.problems).toEqual([]);
    expect(read.notes).toEqual([]);
    const checked = validatePlan(read.plan, { knownFoods, knownTsp });
    expect(checked).toEqual({ ok: true, plan });
    const { compared, diffs } = compareWithSheet(plan, bank, seasoning, days);
    expect(compared).toBeGreaterThan(300);
    expect(diffs).toEqual([]);
  });

  it("names the one cell where the sheet's numbers differ from the app's", () => {
    const plan = samplePlan();
    const row = mealFirstRow(1); // Rice
    const { days } = sheetFor(plan, { days: { high: { [`H${row}`]: 99 } } });
    const { diffs } = compareWithSheet(plan, bank, seasoning, days);
    expect(diffs).toEqual([{ tab: DAY_TAB.high, cell: `H${row}`, app: 42, sheet: 99 }]);
  });

  it("names a changed label as a layout problem", () => {
    const { planGrid, days } = sheetFor(samplePlan(), { plan: { G4: "Kcal" }, days: { low: { O27: "SALT" } } });
    expect(layoutProblems("Coaching", planGrid, days)).toEqual(["Coaching!G4", "Low Day!O27"]);
  });

  it("takes the salt box labels with or without \" (tsp)\", and nothing else in their place", () => {
    expect(dayTabLabels().O27).toBe("ADDED SALT (tsp)");
    expect(dayTabLabels().O28).toBe("ADDED NO SALT (tsp)");
    const older = { O27: "ADDED SALT", O28: "added no salt ", O38: "ADDED SALT", O39: "ADDED NO SALT" };
    const { planGrid, days } = sheetFor(samplePlan(), { days: { high: older, low: { O27: "ADDED SALT (tsp)" }, refeed: { O27: "ADDED SALT (g)", O28: "ADDED SALT (tsp)" } } });
    expect(layoutProblems("Coaching", planGrid, days)).toEqual(["Refeed Day!O27", "Refeed Day!O28"]);
  });

  it("treats the Veg placeholder and the 0 salt box as empty, and a hidden Refeed tab as a hidden day", () => {
    const plan = samplePlan();
    const { planGrid, days } = sheetFor(plan);
    expect(valueAt(days.low, `C${mealFirstRow(1) + 7}`)).toBe(VEG_PLACEHOLDER);
    expect(valueAt(days.low, `P${mealFirstRow(1) + 6}`)).toBe("0");
    const read = planFromSheet("Coaching", planGrid, days, new Set(["refeed"]));
    expect(read.plan.meals.low[0].veg).toEqual({ food: "", amount: 0 });
    expect(read.plan.meals.low[1].veg).toEqual({ food: "Vegetable of choice", amount: 150 });
    expect(read.plan.meals.low[0].salt).toBe("");
    expect(read.plan.days.refeed.enabled).toBe(false);
    expect(read.problems).toEqual([]);
  });

  it("refuses a hidden High or Low tab and words it does not know", () => {
    const { planGrid, days } = sheetFor(samplePlan(), { plan: { N5: "Medium", R8: "Off", K11: "Maybe", C6: "lots" } });
    const read = planFromSheet("Coaching", planGrid, days, new Set(["low"]));
    expect(read.problems).toEqual([
      "Coaching!C6: not a number",
      "Coaching!K11: not On or Off",
      "Low Day: hidden, but the first two day types are always on",
      "Coaching!N5: not High, Low or Refeed",
      "Coaching!R8: not Train or Rest",
    ]);
  });

  it("reads water text such as \"4 L\" as no target, with a note, without refusing the plan", () => {
    const { planGrid, days } = sheetFor(samplePlan(), { plan: { J6: "4 L" } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.problems).toEqual([]);
    expect(read.plan.targets.low.water).toBeNull();
    expect(read.plan.targets.high.water).toBe(4);
    expect(read.notes).toContain("Coaching!J6: water is not a number; the app reads it as no target");
  });

  it("notes what the app would change: typed calories, foods past the meal count, odd amounts", () => {
    const plan = samplePlan();
    const past = mealFirstRow(5);
    const { planGrid, days } = sheetFor(plan, {
      plan: { G5: 2000, B11: 27.5 },
      days: { high: { [`C${past}`]: "Rice", [`D${past}`]: 100, [`C${past + 2}`]: "Chicken", [`D${mealFirstRow(1) + 1}`]: 50 } },
    });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.problems).toEqual([]);
    expect(read.notes).toEqual([
      "Coaching!G5: calories 2000 in the sheet, the app writes 2140 (protein x4 + carbs x4 + fat x9)",
      "Coaching!B11: minutes per session 27.5 rounded to 28",
      `High Day!D${mealFirstRow(1) + 1}: an amount with no food; the app drops it`,
      `High Day!D${past + 2}: a food with no amount; the app reads it as 0`,
      "High Day: 2 food(s) in meals past the meal count (3); the app keeps them in the plan but clears them from the sheet",
    ]);
    expect(read.plan.meals.high[4].carb1).toEqual({ food: "Rice", amount: 100 });
  });

  it("reads a salt box of number 0 as none, and the Veg food name with amount 0 as that food", () => {
    const plan = samplePlan();
    const first = mealFirstRow(1);
    const { planGrid, days } = sheetFor(plan, { days: { low: { [`P${first + 6}`]: 0, [`D${first + 7}`]: 0 } } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.plan.meals.low[0].salt).toBe("");
    expect(read.plan.meals.low[0].veg).toEqual({ food: VEG_PLACEHOLDER, amount: 0 });
    expect(read.problems).toEqual([]);
  });

  it("reads numbers stored as text, with a note", () => {
    const plan = samplePlan();
    const { planGrid, days } = sheetFor(plan, { plan: { C5: "180" }, days: { high: { [`D${mealFirstRow(1)}`]: "150" } } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.problems).toEqual([]);
    expect(read.notes).toEqual(["Coaching!C5: a number stored as text; the app writes it as a number", `High Day!D${mealFirstRow(1)}: a number stored as text; the app writes it as a number`]);
    expect(validatePlan(read.plan, { knownFoods, knownTsp })).toEqual({ ok: true, plan });
  });

  it("refuses a meal count over 8 or a blank intra placement, and still compares without crashing", () => {
    const { planGrid, days } = sheetFor(samplePlan(), { plan: { B5: 9, R10: "" } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.problems).toEqual(["Coaching!B5: not a whole number from 1 to 8", "Coaching!R10: not a whole number from 1 to 7"]);
    expect(() => compareWithSheet(read.plan, bank, seasoning, days)).not.toThrow();
  });

  it("counts a blank computed cell as a difference (its formula was deleted)", () => {
    const plan = samplePlan();
    const row = mealFirstRow(1) + 4; // Fat 1, empty: CALS is 0 in the template
    const { days } = sheetFor(plan, { days: { high: { [`F${row}`]: "" } } });
    expect(compareWithSheet(plan, bank, seasoning, days).diffs).toEqual([{ tab: DAY_TAB.high, cell: `F${row}`, app: 0, sheet: "" }]);
  });

  it("notes a fully blank Veg row and intra On with no carbs", () => {
    const plan = samplePlan();
    const { planGrid, days } = sheetFor(plan, { plan: { K5: "" }, days: { low: { [`C${mealFirstRow(1) + 7}`]: "" } } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    expect(read.notes).toEqual([
      "Coaching!K5: intra is On with no carbs; the app writes 0 g, so the intra salt boxes start counting",
      'Low Day: 1 empty Veg row(s) left fully blank; the app shows "Vegetable of choice" there (unit g, all zeros)',
    ]);
  });

  it("leaves an unknown food for validation to name", () => {
    const { planGrid, days } = sheetFor(samplePlan(), { days: { high: { [`C${mealFirstRow(1)}`]: "Quinoa" } } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    const checked = validatePlan(read.plan, { knownFoods, knownTsp });
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(Object.keys(checked.errors)).toEqual(["meals.high.0.carb1.food"]);
  });

  it("allows a save only when the only differences are units on fully blank Veg rows", () => {
    const plan = samplePlan();
    const vegRow = mealFirstRow(1) + 7; // Low meal 1: empty Veg
    const { planGrid, days } = sheetFor(plan, { days: { low: { [`C${vegRow}`]: "", [`E${vegRow}`]: "" } } });
    const read = planFromSheet("Coaching", planGrid, days, new Set());
    const { diffs } = compareWithSheet(read.plan, bank, seasoning, days);
    expect(diffs).toEqual([{ tab: DAY_TAB.low, cell: `E${vegRow}`, app: "g", sheet: "" }]);
    expect(saveRefusals(read, true, diffs, false)).toEqual([]);
    expect(saveRefusals(read, true, diffs, true)).toEqual(["the client already has a saved plan"]);
    expect(saveRefusals(read, false, diffs, false)).toEqual(["the plan does not validate"]);

    // A unit that differs on a row with a food (a renamed unit in the sheet's Food Menu) stops it, numbers or not.
    const eggRow = mealFirstRow(2) + 2;
    const renamed = sheetFor(plan, { days: { high: { [`E${eggRow}`]: "eggs" } } });
    const r2 = planFromSheet("Coaching", renamed.planGrid, renamed.days, new Set());
    const d2 = compareWithSheet(r2.plan, bank, seasoning, renamed.days).diffs;
    expect(saveRefusals(r2, true, d2, false)).toEqual(["1 computed cell(s) differ"]);

    const bad = planFromSheet("Coaching", sheetFor(plan, { plan: { C5: "lots" } }).planGrid, days, new Set());
    expect(saveRefusals(bad, true, [], false)).toEqual(["cells failed to read"]);
  });
});
