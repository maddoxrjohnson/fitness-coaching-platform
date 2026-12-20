import { describe, expect, it } from "vitest";
import { buildFoodBank, computeRow, sumMacros } from "@/lib/nutrition/calc";
import { EXAMPLE_CHANGE, EXAMPLE_FOODS, EXAMPLE_MEAL, exampleTicket } from "./example-ticket";

describe("the home page's example meal ticket", () => {
  it("shows these foods, grams and totals", () => {
    const { values, ...printed } = exampleTicket();
    expect(values.rows).toHaveLength(4);
    expect(printed).toEqual({
      rows: [
        { food: "Chicken breast, cooked", grams: 175, protein: "54", carbs: "0", fat: "6" },
        { food: "White rice, cooked", grams: 250, protein: "7", carbs: "71", fat: "1" },
        { food: "Coconut oil", grams: 10, protein: "0", carbs: "0", fat: "10" },
        { food: "Banana", grams: 75, protein: "1", carbs: "17", fat: "0" },
      ],
      totals: { protein: "62", carbs: "88", fat: "17", calories: "753" },
      change: [
        { label: "white rice", from: 250, to: 150 },
        { label: "coconut oil", from: 10, to: 5 },
      ],
      after: { protein: "59", carbs: "59", fat: "12", calories: "582" },
      targets: { protein: "210", carbs: "300", fat: "70", calories: "2,670" },
    });
  });

  it("each printed column adds up to its printed total, as a reader would check it", () => {
    const { rows, totals } = exampleTicket();
    for (const k of ["protein", "carbs", "fat"] as const) expect(rows.reduce((a, r) => a + Number(r[k]), 0)).toBe(Number(totals[k]));
  });

  it("every food is in the bank, so none counts as zero", () => {
    const bank = buildFoodBank(EXAMPLE_FOODS);
    for (const i of EXAMPLE_MEAL.items) expect(computeRow(bank, i.food, i.grams).calories).toBeGreaterThan(0);
  });

  it("the totals are the rounded sums of the rows, worked out by hand and by the app's maths", () => {
    const bank = buildFoodBank(EXAMPLE_FOODS);
    const sum = sumMacros(EXAMPLE_MEAL.items.map((i) => computeRow(bank, i.food, i.grams)));
    // by hand: 175 g chicken, 250 g rice, 10 g coconut oil, 75 g banana at their per-100 g values
    const protein = 1.75 * 31 + 2.5 * 2.7 + 0.75 * 1.1;
    const carbs = 2.5 * 28.2 + 0.75 * 22.8;
    const fat = 1.75 * 3.6 + 2.5 * 0.3 + 0.1 * 100 + 0.75 * 0.3;
    expect(sum.protein).toBeCloseTo(protein, 9);
    expect(sum.carbs).toBeCloseTo(carbs, 9);
    expect(sum.fat).toBeCloseTo(fat, 9);
    expect(sum.calories).toBeCloseTo(protein * 4 + carbs * 4 + fat * 9, 9);
    const { totals } = exampleTicket();
    expect(totals).toEqual({
      protein: String(Math.round(sum.protein)),
      carbs: String(Math.round(sum.carbs)),
      fat: String(Math.round(sum.fat)),
      calories: String(Math.round(sum.calories)),
    });
  });

  it("the Adjust slip's totals are the meal with the rice at 150 g and the coconut oil at 5 g, worked out by hand", () => {
    // 175 g chicken, 150 g rice, 5 g coconut oil, 75 g banana
    const protein = 1.75 * 31 + 1.5 * 2.7 + 0.75 * 1.1;
    const carbs = 1.5 * 28.2 + 0.75 * 22.8;
    const fat = 1.75 * 3.6 + 1.5 * 0.3 + 0.05 * 100 + 0.75 * 0.3;
    expect(exampleTicket().after).toEqual({
      protein: String(Math.round(protein)),
      carbs: String(Math.round(carbs)),
      fat: String(Math.round(fat)),
      calories: String(Math.round(protein * 4 + carbs * 4 + fat * 9)),
    });
  });

  it("the unrounded values behind the motion round to the printed numbers, and the rows add up to the totals", () => {
    const t = exampleTicket();
    const r0 = (n: number) => Math.round(n).toLocaleString("en-US");
    const printed = (v: number[]) => ({ protein: r0(v[0]), carbs: r0(v[1]), fat: r0(v[2]), calories: r0(v[3]) });
    expect(printed(t.values.totals)).toEqual(t.totals);
    expect(printed(t.values.after)).toEqual(t.after);
    t.values.rows.forEach((v, i) => {
      expect({ protein: r0(v[0]), carbs: r0(v[1]), fat: r0(v[2]) }).toEqual({
        protein: t.rows[i].protein,
        carbs: t.rows[i].carbs,
        fat: t.rows[i].fat,
      });
      // calories follow from the grams of each, as the app's maths has it
      expect(v[3]).toBeCloseTo(v[0] * 4 + v[1] * 4 + v[2] * 9, 9);
    });
    for (let k = 0; k < 4; k++) expect(t.values.rows.reduce((a, v) => a + v[k], 0)).toBeCloseTo(t.values.totals[k], 9);
    expect(t.targets).toEqual({ protein: "210", carbs: "300", fat: "70", calories: "2,670" });
  });

  it("each change is to a different one of the meal's foods, named on the slip as that food", () => {
    expect(EXAMPLE_CHANGE).toHaveLength(2);
    expect(new Set(EXAMPLE_CHANGE.map((c) => c.food)).size).toBe(EXAMPLE_CHANGE.length);
    for (const c of EXAMPLE_CHANGE) {
      expect(EXAMPLE_MEAL.items.map((i) => i.food)).toContain(c.food);
      expect(c.food.toLowerCase().startsWith(c.label)).toBe(true);
    }
  });
});
