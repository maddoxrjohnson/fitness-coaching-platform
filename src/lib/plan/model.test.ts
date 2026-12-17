import { describe, expect, it } from "vitest";
import { buildFoodBank, type Food } from "../nutrition/calc";
import { diffPlans } from "./diff";
import { fieldLabel, valueLabel } from "./labels";
import { dayTarget, dayTotals, intraTotals, mealTotals } from "./totals";
import { emptyPlan, withDefaults } from "./types";
import { validatePlan } from "./validate";

const food = (name: string, over: Partial<Food> = {}): Food => ({
  name, proteinPer100: 0, carbsPer100: 0, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0,
  gramsPerUnit: null, unitName: null, ...over,
});
const bank = buildFoodBank([
  food("Test Rice", { proteinPer100: 2.7, carbsPer100: 28.2, fatPer100: 0.3 }),
  food("Test Egg", { proteinPer100: 12.6, fatPer100: 9.5, gramsPerUnit: 50, unitName: "egg" }),
]);

describe("withDefaults", () => {
  it("fills a plan saved before meals existed", () => {
    const old = { targets: { high: { meals: 5, protein: 200, carbs: 300, fat: 60, fiber: 30, sodiumMg: 2000, potassiumMg: 3000, intraCarbs: 0 } }, cardio: { weeklyMinutes: 120 } };
    const p = withDefaults(old);
    expect(p.mode).toBe("meals");
    expect(p.targets.high.protein).toBe(200);
    expect(p.targets.low.meals).toBe(4);
    expect(p.meals.high).toHaveLength(8);
    expect(p.days.refeed).toEqual({ name: "Refeed day", enabled: true });
    expect(p.cardio.weeklyMinutes).toBe(120);
    expect(p.cardio.stepGoal).toBe(0);
  });
});

describe("meal totals", () => {
  it("sums a meal and a day using only the first N meals", () => {
    const p = emptyPlan();
    p.targets.high.meals = 2;
    p.meals.high[0].carb1 = { food: "Test Rice", amount: 200 };
    p.meals.high[0].protein1 = { food: "Test Egg", amount: 3 };
    p.meals.high[1].carb1 = { food: "Test Rice", amount: 100 };
    p.meals.high[2].carb1 = { food: "Test Rice", amount: 999 }; // beyond meal count: ignored
    expect(mealTotals(p.meals.high[0], bank).protein).toBeCloseTo(5.4 + 18.9, 10);
    const day = dayTotals(p, "high", bank);
    expect(day.carbs).toBeCloseTo(56.4 + 28.2, 10);
    expect(day.protein).toBeCloseTo(5.4 + 18.9 + 2.7, 10);
  });
  it("derives the target calories from target macros", () => {
    const p = emptyPlan();
    p.targets.low = { ...p.targets.low, protein: 200, carbs: 150, fat: 60 };
    expect(dayTarget(p, "low").calories).toBe(200 * 4 + 150 * 4 + 60 * 9);
  });
});

describe("validatePlan with meals and days", () => {
  const known = new Set(["test rice", "test egg"]);
  const raw = () => JSON.parse(JSON.stringify(emptyPlan()));

  it("accepts foods from the bank, and numeric-string amounts", () => {
    const r = raw();
    r.meals.high[0].carb1 = { food: "Test Rice", amount: "150" };
    const v = validatePlan(r, { knownFoods: known });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.plan.meals.high[0].carb1).toEqual({ food: "Test Rice", amount: 150 });
  });
  it("rejects a food that is not in the bank, a bad amount, and an amount-less food", () => {
    const r = raw();
    r.meals.high[0].carb1 = { food: "Mystery Mush", amount: 100 };
    r.meals.high[0].carb2 = { food: "Test Rice", amount: "lots" };
    r.meals.low[1].protein1 = { food: "Test Egg", amount: 99999 };
    const v = validatePlan(r, { knownFoods: known });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(Object.keys(v.errors).sort()).toEqual(
      ["meals.high.0.carb1.food", "meals.high.0.carb2.amount", "meals.low.1.protein1.amount"].sort());
  });
  it("lets the third day be renamed or hidden, but not the first two", () => {
    const r = raw();
    r.days.high.name = "Training day";
    r.days.refeed = { name: "Medium day", enabled: false };
    expect(validatePlan(r).ok).toBe(true);
    r.days.low.enabled = false;
    r.days.high.name = "";
    const v = validatePlan(r);
    expect(v.ok).toBe(false);
    // (the default rotation also points at the hidden Low day, so rotation errors appear too)
    if (!v.ok) expect(Object.keys(v.errors)).toEqual(expect.arrayContaining(["days.high.name", "days.low.enabled"]));
  });
  it("rejects scheduling a hidden day in the rotation", () => {
    const r = raw();
    r.days.refeed.enabled = false;
    r.rotation.thu.diet = "refeed";
    const v = validatePlan(r);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors["rotation.thu.diet"]).toBe("That day type is hidden");
  });
  it("rejects an unknown plan type but defaults a missing one", () => {
    const r = raw();
    r.mode = "weird";
    expect(validatePlan(r).ok).toBe(false);
    delete r.mode;
    const v = validatePlan(r);
    expect(v.ok && v.plan.mode).toBe("meals");
  });
  it("records meal edits, renames and visibility changes as field-level diffs", () => {
    const a = emptyPlan();
    const b = structuredClone(a);
    b.meals.low[1].carb1 = { food: "Test Rice", amount: 220 };
    b.days.high.name = "Training day";
    b.days.refeed.enabled = false;
    expect(diffPlans(a, b)).toEqual([
      { fieldPath: "days.high.name", oldValue: "High day", newValue: "Training day" },
      { fieldPath: "days.refeed.enabled", oldValue: true, newValue: false },
      { fieldPath: "meals.low.1.carb1.amount", oldValue: 0, newValue: 220 },
      { fieldPath: "meals.low.1.carb1.food", oldValue: "", newValue: "Test Rice" },
    ]);
  });
});

describe("added salt and no salt boxes", () => {
  const seasoning = {
    tspOptions: [{ label: "1/4 tsp", teaspoons: 0.25 }, { label: "1/2 tsp", teaspoons: 0.5 }],
    salt: { sodiumMgPerQuarterTsp: 575, potassiumMgPerQuarterTsp: null },
    noSalt: { sodiumMgPerQuarterTsp: null, potassiumMgPerQuarterTsp: 650 },
  };

  it("adds sodium from the salt box and potassium from the no-salt box to a meal and its day", () => {
    const plan = emptyPlan();
    plan.targets.high.meals = 2;
    plan.meals.high[0].salt = "1/2 tsp";
    plan.meals.high[1].noSalt = "1/4 tsp";
    expect(mealTotals(plan.meals.high[0], bank, seasoning).sodiumMg).toBe(1150);
    expect(mealTotals(plan.meals.high[0], bank).sodiumMg).toBe(0);
    const day = dayTotals(plan, "high", bank, seasoning);
    expect(day.sodiumMg).toBe(1150);
    expect(day.potassiumMg).toBe(650);
  });

  it("counts an unknown box value as 0, like the template", () => {
    const plan = emptyPlan();
    plan.meals.high[0].salt = "a pinch";
    expect(mealTotals(plan.meals.high[0], bank, seasoning).sodiumMg).toBe(0);
  });

  it("defaults the boxes for plans saved before they existed", () => {
    const old = { meals: { high: [{ carb1: { food: "Test Rice", amount: 100 } }] } };
    expect(withDefaults(old).meals.high[0].salt).toBe("");
  });

  it("validates the boxes against the TSP options and records changes", () => {
    const plan = emptyPlan();
    const knownTsp = new Map([["1/4 tsp", "1/4 tsp"]]);
    const ok = structuredClone(plan);
    ok.meals.low[2].salt = "1/4 tsp";
    const res = validatePlan(ok, { knownTsp });
    expect(res.ok).toBe(true);
    if (res.ok) expect(diffPlans(plan, res.plan)).toEqual([{ fieldPath: "meals.low.2.salt", oldValue: "", newValue: "1/4 tsp" }]);

    ok.meals.low[2].salt = "1/4 TSP";
    const cased = validatePlan(ok, { knownTsp });
    expect(cased.ok && cased.plan.meals.low[2].salt).toBe("1/4 tsp");

    ok.meals.low[2].salt = "a handful";
    const bad = validatePlan(ok, { knownTsp });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors["meals.low.2.salt"]).toBeDefined();
  });
});

describe("intra-workout row", () => {
  const seasoning = {
    tspOptions: [{ label: "1/4 tsp", teaspoons: 0.25 }, { label: "1/2 tsp", teaspoons: 0.5 }],
    salt: { sodiumMgPerQuarterTsp: 575, potassiumMgPerQuarterTsp: null },
    noSalt: { sodiumMgPerQuarterTsp: null, potassiumMgPerQuarterTsp: 650 },
  };
  const withIntra = () => {
    const plan = emptyPlan();
    plan.targets.high.meals = 3;
    plan.targets.high.intraOn = true;
    plan.targets.high.intraCarbs = 40;
    return plan;
  };

  it("counts grams of carbs directly when the food bank lacks the intra food", () => {
    const t = intraTotals(withIntra(), "high", bank);
    expect(t.carbs).toBe(40);
    expect(t.calories).toBe(160);
    expect(dayTotals(withIntra(), "high", bank).carbs).toBe(40);
  });

  it("uses the food bank's intra food when it exists", () => {
    const b = buildFoodBank([food("Carbs from intraworkout", { carbsPer100: 100 })]);
    expect(intraTotals(withIntra(), "high", b).carbs).toBe(40);
  });

  it("is skipped when off or when the day has fewer meals than the after-meal setting", () => {
    const off = withIntra();
    off.targets.high.intraOn = false;
    expect(intraTotals(off, "high", bank).carbs).toBe(0);
    const short = withIntra();
    short.intra.afterMeal = 4;
    expect(intraTotals(short, "high", bank).carbs).toBe(0);
  });

  it("adds the shared salt and no-salt boxes, even at 0 g, only while the row is present", () => {
    const plan = withIntra();
    plan.targets.high.intraCarbs = 0;
    plan.intra.salt = "1/2 tsp";
    plan.intra.noSalt = "1/4 tsp";
    const t = intraTotals(plan, "high", bank, seasoning);
    expect(t.sodiumMg).toBe(1150);
    expect(t.potassiumMg).toBe(650);
    plan.targets.high.intraOn = false;
    expect(intraTotals(plan, "high", bank, seasoning).sodiumMg).toBe(0);
  });

  it("defaults for older plans, validates, and records changes in plain words", () => {
    const p = withDefaults({});
    expect(p.intra).toEqual({ afterMeal: 2, salt: "", noSalt: "" });
    expect(p.targets.low.intraOn).toBe(false);

    const knownTsp = new Map([["1/4 tsp", "1/4 tsp"]]);
    const next = structuredClone(p);
    next.targets.high.intraOn = true;
    next.intra.afterMeal = 3;
    next.intra.salt = "1/4 tsp";
    const res = validatePlan(next, { knownTsp });
    expect(res.ok).toBe(true);
    if (res.ok) {
      const changes = diffPlans(p, res.plan).map((c) => fieldLabel(c.fieldPath));
      expect(changes).toEqual(["Intra-workout after meal", "Intra-workout added salt (tsp)", "High day intra-workout"]);
      expect(valueLabel("targets.high.intraOn", true)).toBe("on");
    }

    next.intra.afterMeal = 9;
    next.intra.noSalt = "a handful";
    const bad = validatePlan(next, { knownTsp });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(["intra.afterMeal", "intra.noSalt"]);
  });

  it("accepts the strings a form sends for the on/off switch and rejects anything else", () => {
    const form = (v: string) => ({ ...structuredClone(emptyPlan()), targets: { ...emptyPlan().targets, high: { ...emptyPlan().targets.high, intraOn: v } } });
    const on = validatePlan(form("true"));
    expect(on.ok && on.plan.targets.high.intraOn).toBe(true);
    const off = validatePlan(form("false"));
    expect(off.ok && off.plan.targets.high.intraOn).toBe(false);
    const bad = validatePlan(form("maybe"));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors["targets.high.intraOn"]).toBeDefined();
  });
});

describe("water target", () => {
  it("defaults to not set for older plans and keeps a saved number", () => {
    expect(withDefaults({}).targets.high.water).toBeNull();
    expect(withDefaults({ targets: { low: { water: 4 } } }).targets.low.water).toBe(4);
    expect(withDefaults({ targets: { low: { water: "4" } } }).targets.low.water).toBeNull();
  });

  it("takes a number or empty from a form, and records changes in plain words", () => {
    const p = emptyPlan();
    const form = (v: string) => ({ ...structuredClone(p), targets: { ...p.targets, high: { ...p.targets.high, water: v } } });
    const set = validatePlan(form("3.5"));
    expect(set.ok && set.plan.targets.high.water).toBe(3.5);
    const empty = validatePlan(form(" "));
    expect(empty.ok && empty.plan.targets.high.water).toBeNull();
    const bad = validatePlan(form("lots"));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors)).toEqual(["targets.high.water"]);
    if (set.ok) {
      const [change] = diffPlans(p, set.plan);
      expect(change).toEqual({ fieldPath: "targets.high.water", oldValue: null, newValue: 3.5 });
      expect(`${fieldLabel(change.fieldPath)}: ${valueLabel(change.fieldPath, change.oldValue)} to ${valueLabel(change.fieldPath, change.newValue)}`).toBe("High day water: none to 3.5");
    }
  });
});
