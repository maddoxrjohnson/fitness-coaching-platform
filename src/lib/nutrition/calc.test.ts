import { describe, expect, it } from "vitest";
import { buildFoodBank, computeRow, sumMacros, type Food } from "./calc";

// Synthetic foods only; the real food bank never lives in the repo.
const food = (over: Partial<Food> & { name: string }): Food => ({
  proteinPer100: 0,
  carbsPer100: 0,
  fiberPer100: 0,
  fatPer100: 0,
  sodiumMgPer100: 0,
  potassiumMgPer100: 0,
  gramsPerUnit: null,
  unitName: null,
  ...over,
});

const bank = buildFoodBank([
  food({ name: "Test Rice", proteinPer100: 2.7, carbsPer100: 28.2, fiberPer100: 0.4, fatPer100: 0.3, sodiumMgPer100: 1, potassiumMgPer100: 35 }),
  food({ name: "Test Egg", proteinPer100: 12.6, fatPer100: 9.5, gramsPerUnit: 50, unitName: "egg" }),
  food({ name: "Unit No Name", proteinPer100: 10, gramsPerUnit: 100 }),
  food({ name: "Dup", proteinPer100: 1 }),
  food({ name: "dup", proteinPer100: 99 }),
]);

describe("computeRow", () => {
  it("computes gram-based foods per 100 g", () => {
    const r = computeRow(bank, "Test Rice", 200);
    expect(r.protein).toBeCloseTo(5.4, 10);
    expect(r.carbs).toBeCloseTo(56.4, 10);
    expect(r.fat).toBeCloseTo(0.6, 10);
    expect(r.fiber).toBeCloseTo(0.8, 10);
    expect(r.sodiumMg).toBeCloseTo(2, 10);
    expect(r.potassiumMg).toBeCloseTo(70, 10);
    expect(r.calories).toBeCloseTo(5.4 * 4 + 56.4 * 4 + 0.6 * 9, 10);
    expect(r.unit).toBe("g");
  });

  it("converts unit foods through gramsPerUnit", () => {
    const r = computeRow(bank, "Test Egg", 3); // 3 eggs = 150 g
    expect(r.protein).toBeCloseTo(18.9, 10);
    expect(r.fat).toBeCloseTo(14.25, 10);
    expect(r.unit).toBe("egg");
  });

  it("matches food names case-insensitively and first match wins", () => {
    expect(computeRow(bank, "TEST rice", 100).protein).toBeCloseTo(2.7, 10);
    expect(computeRow(bank, "dup", 100).protein).toBeCloseTo(1, 10);
  });

  it("returns zeros with unit g for an unknown food", () => {
    expect(computeRow(bank, "Nope", 100)).toMatchObject({ calories: 0, protein: 0, unit: "g" });
  });

  it("returns a blank unit and zeros when no food is chosen", () => {
    expect(computeRow(bank, "", 100)).toMatchObject({ calories: 0, unit: "" });
    expect(computeRow(bank, null, 100).unit).toBe("");
  });

  it("coerces amounts like Excel: blank is 0, numeric text works, other text yields 0", () => {
    expect(computeRow(bank, "Test Rice", null).protein).toBe(0);
    expect(computeRow(bank, "Test Rice", "150").protein).toBeCloseTo(4.05, 10);
    expect(computeRow(bank, "Test Rice", "abc").protein).toBe(0);
    expect(computeRow(bank, "Test Rice", "abc").unit).toBe("g");
  });

  it("shows 0 as the unit label when a unit food has no unit name (as the sheet does)", () => {
    expect(computeRow(bank, "Unit No Name", 1).unit).toBe("0");
  });
});

describe("sumMacros", () => {
  it("adds rows", () => {
    const t = sumMacros([computeRow(bank, "Test Rice", 100), computeRow(bank, "Test Egg", 2)]);
    expect(t.protein).toBeCloseTo(2.7 + 12.6, 10);
  });
});
