import { buildFoodBank, computeRow, sumMacros, type Food } from "@/lib/nutrition/calc";
import { targetCalories } from "@/lib/plan/types";

/**
 * The example meal on the home page's method slips. Generic per-100 g values, like the demo seed's foods
 * (the real food bank is never committed). The totals are computed with the app's own maths, never typed.
 */
const food = (name: string, proteinPer100: number, carbsPer100: number, fiberPer100: number, fatPer100: number): Food => ({
  name,
  proteinPer100,
  carbsPer100,
  fiberPer100,
  fatPer100,
  sodiumMgPer100: null,
  potassiumMgPer100: null,
  gramsPerUnit: null,
  unitName: null,
});

export const EXAMPLE_FOODS: readonly Food[] = [
  food("Chicken breast, cooked", 31, 0, 0, 3.6),
  food("White rice, cooked", 2.7, 28.2, 0.4, 0.3),
  food("Coconut oil", 0, 0, 0, 100),
  food("Banana", 1.1, 22.8, 2.6, 0.3),
];

/** Grams chosen so that each printed column adds up to its printed total as well as to the unrounded one. */
export const EXAMPLE_MEAL = {
  items: [
    { food: "Chicken breast, cooked", grams: 175 },
    { food: "White rice, cooked", grams: 250 },
    { food: "Coconut oil", grams: 10 },
    { food: "Banana", grams: 75 },
  ],
} as const;

/** The check-in changes on the home page's Adjust slip, in order: each one of the meal's foods, its new grams, and its name on the slip. */
export const EXAMPLE_CHANGE = [
  { food: "White rice, cooked", label: "white rice", to: 150 },
  { food: "Coconut oil", label: "coconut oil", to: 5 },
] as const;

/** The example plan's training-day targets, the Nutrition slip's "Day targets" line; the calories follow from the grams (4, 4 and 9 kcal a gram). */
const EXAMPLE_TARGETS = { protein: 210, carbs: 300, fat: 70 } as const;

/** Whole numbers, as the plan editor shows meal totals and as the count prints them (fmt, components/site/motion.ts). */
const r0 = (n: number) => Math.round(n).toLocaleString("en-US");

export type ExampleTotals = { protein: string; carbs: string; fat: string; calories: string };

/** Unrounded protein, carbs, fat and calories, in that order: what the home page's count and totals strip run on. */
export type MacroValues = [number, number, number, number];

export type ExampleTicket = {
  rows: { food: string; grams: number; protein: string; carbs: string; fat: string }[];
  totals: ExampleTotals;
  /** EXAMPLE_CHANGE, each with its old grams read from the meal. */
  change: { label: string; from: number; to: number }[];
  /** The meal's totals after every change in EXAMPLE_CHANGE. */
  after: ExampleTotals;
  targets: ExampleTotals;
  /** The same numbers unrounded, for the motion: each row's contribution, the totals and after. */
  values: { rows: MacroValues[]; totals: MacroValues; after: MacroValues };
};

const totalsOf = (m: { protein: number; carbs: number; fat: number; calories: number }): ExampleTotals => ({
  protein: r0(m.protein),
  carbs: r0(m.carbs),
  fat: r0(m.fat),
  calories: r0(m.calories),
});

const valuesOf = (m: { protein: number; carbs: number; fat: number; calories: number }): MacroValues => [
  m.protein,
  m.carbs,
  m.fat,
  m.calories,
];

export function exampleTicket(): ExampleTicket {
  const bank = buildFoodBank(EXAMPLE_FOODS);
  const rows = EXAMPLE_MEAL.items.map((i) => ({ ...i, macros: computeRow(bank, i.food, i.grams) }));
  const change = EXAMPLE_CHANGE.map((c) => {
    const row = EXAMPLE_MEAL.items.find((i) => i.food === c.food);
    if (!row) throw new Error(`EXAMPLE_CHANGE names a food the meal does not have: ${c.food}`);
    return { label: c.label, from: row.grams, to: c.to };
  });
  const changed = EXAMPLE_MEAL.items.map((i) =>
    computeRow(bank, i.food, EXAMPLE_CHANGE.find((c) => c.food === i.food)?.to ?? i.grams),
  );
  const t = EXAMPLE_TARGETS;
  const totals = sumMacros(rows.map((r) => r.macros));
  const after = sumMacros(changed);
  const targets = { ...t, calories: targetCalories(t) };
  return {
    rows: rows.map((r) => ({
      food: r.food,
      grams: r.grams,
      protein: r0(r.macros.protein),
      carbs: r0(r.macros.carbs),
      fat: r0(r.macros.fat),
    })),
    totals: totalsOf(totals),
    change,
    after: totalsOf(after),
    targets: totalsOf(targets),
    values: {
      rows: rows.map((r) => valuesOf(r.macros)),
      totals: valuesOf(totals),
      after: valuesOf(after),
    },
  };
}
