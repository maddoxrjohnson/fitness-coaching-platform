import { describe, expect, it } from "vitest";
import { copyDay, countFood, swapFood } from "./helpers";
import { emptyPlan } from "./types";

type V = Record<string, unknown>;

const at = (v: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((n, k) => (n as V | undefined)?.[k], v);

// Same stringification as the plan editor: leaves become strings, arrays become index-keyed objects.
const toStrings = (v: unknown): unknown =>
  v !== null && typeof v === "object"
    ? Object.fromEntries(Object.entries(v as V).map(([k, x]) => [k, toStrings(x)]))
    : String(v);

function sample(): V {
  const p = emptyPlan();
  p.targets.high.meals = 3;
  p.targets.low.meals = 2;
  p.meals.high[0].carb1 = { food: "Test Rice", amount: 200 };
  p.meals.high[1].carb2 = { food: "test rice", amount: 100 };
  p.meals.high[0].protein1 = { food: "Test Egg", amount: 3 };
  p.meals.low[0].carb1 = { food: "Test Rice", amount: 150 };
  p.meals.low[0].fat1 = { food: "Test Oil", amount: 5 };
  return toStrings(p) as V;
}

describe("swapFood", () => {
  it("swaps in every day and keeps amounts, ignoring case", () => {
    const r = swapFood(sample(), "Test Rice", "Test Pasta");
    expect(r.swapped).toBe(3);
    expect(at(r.values, "meals.high.0.carb1")).toEqual({ food: "Test Pasta", amount: "200" });
    expect(at(r.values, "meals.high.1.carb2")).toEqual({ food: "Test Pasta", amount: "100" });
    expect(at(r.values, "meals.low.0.carb1")).toEqual({ food: "Test Pasta", amount: "150" });
    expect(at(r.values, "meals.high.0.protein1.food")).toBe("Test Egg");
  });
  it("can be limited to one day, and does not mutate its input", () => {
    const v = sample();
    const r = swapFood(v, "Test Rice", "Test Pasta", "low");
    expect(r.swapped).toBe(1);
    expect(at(r.values, "meals.high.0.carb1.food")).toBe("Test Rice");
    expect(at(v, "meals.low.0.carb1.food")).toBe("Test Rice");
  });
  it("skips slots whose category does not accept the new food", () => {
    const r = swapFood(sample(), "Test Rice", "Test Pasta", "all", (slot) => slot === "carb1");
    expect(r.swapped).toBe(2);
    expect(r.skipped).toBe(1);
    expect(at(r.values, "meals.high.1.carb2.food")).toBe("test rice");
  });
  it("also works on a real array-shaped plan", () => {
    const p = emptyPlan();
    p.meals.high[0].carb1 = { food: "Test Rice", amount: 200 };
    const r = swapFood(p as unknown as V, "Test Rice", "Test Pasta");
    expect(r.swapped).toBe(1);
  });
  it("does nothing for empty or identical foods", () => {
    expect(swapFood(sample(), "", "Test Pasta").swapped).toBe(0);
    expect(swapFood(sample(), "Test Rice", "").swapped).toBe(0);
    expect(swapFood(sample(), "Test Rice", "test rice").swapped).toBe(0);
  });
});

describe("countFood", () => {
  it("counts matching slots, optionally per day", () => {
    expect(countFood(sample(), "Test Rice")).toBe(3);
    expect(countFood(sample(), "Test Rice", "high")).toBe(2);
    expect(countFood(sample(), "")).toBe(0);
  });
});

describe("copyDay", () => {
  it("copies meals and meal count but not targets or names", () => {
    const v = sample();
    (at(v, "targets.high") as V).protein = "200";
    (at(v, "targets.refeed") as V).protein = "50";
    const r = copyDay(v, "high", "refeed");
    expect(at(r, "meals.refeed")).toEqual(at(v, "meals.high"));
    expect(at(r, "meals.refeed")).not.toBe(at(r, "meals.high"));
    expect(at(r, "targets.refeed.meals")).toBe("3");
    expect(at(r, "targets.refeed.protein")).toBe("50");
    expect(at(r, "days.refeed.name")).toBe("Refeed day");
  });
  it("is a no-op onto itself", () => {
    const v = sample();
    expect(copyDay(v, "low", "low")).toEqual(v);
  });
});
