import { type FoodBank, type Macros, ZERO_MACROS, computeRow, sumMacros } from "../nutrition/calc";
import { type SeasoningSet, addedNoSaltPotassiumMg, addedSaltSodiumMg } from "../foodbank/seasoning";
import { INTRA_FOOD, type DietKey, type Meal, type Plan, SLOTS, targetCalories } from "./types";

/**
 * Adds what a row's salt boxes hold: ADDED SALT adds sodium and ADDED NO SALT adds potassium, as on the day tabs.
 * Without the seasoning blocks those boxes count as 0.
 */
function withSaltBoxes(total: Macros, boxes: { salt: string; noSalt: string }, seasoning?: SeasoningSet): Macros {
  if (!seasoning) return total;
  const { tspOptions, salt, noSalt } = seasoning;
  return {
    ...total,
    sodiumMg: total.sodiumMg + addedSaltSodiumMg(tspOptions, salt, boxes.salt),
    potassiumMg: total.potassiumMg + addedNoSaltPotassiumMg(tspOptions, noSalt, boxes.noSalt),
  };
}

/** A meal's totals, its salt boxes included. */
export function mealTotals(meal: Meal, bank: FoodBank, seasoning?: SeasoningSet): Macros {
  return withSaltBoxes(sumMacros(SLOTS.map((s) => computeRow(bank, meal[s].food, meal[s].amount))), meal, seasoning);
}

/** Whether a day has the intra-workout row: its day type has it on, and at least as many meals as the "after meal" setting. */
export const hasIntraRow = (plan: Plan, day: DietKey): boolean => plan.targets[day].intraOn && plan.intra.afterMeal <= plan.targets[day].meals;

/**
 * The intra-workout row (day tab rows 30, 41, ...), all zero on a day without one. Its amount is grams of carbs, run through the food
 * bank's "Carbs from intraworkout" row (or counted as plain carbs if the bank lacks it); the shared salt
 * and no-salt boxes add sodium and potassium whenever the row is present, even at 0 g.
 */
export function intraTotals(plan: Plan, day: DietKey, bank: FoodBank, seasoning?: SeasoningSet): Macros {
  const t = plan.targets[day];
  if (!hasIntraRow(plan, day)) return { ...ZERO_MACROS };
  const row = bank.has(INTRA_FOOD.toLowerCase())
    ? computeRow(bank, INTRA_FOOD, t.intraCarbs)
    : { ...ZERO_MACROS, carbs: t.intraCarbs, calories: t.intraCarbs * 4 };
  return withSaltBoxes(row, plan.intra, seasoning);
}

/** What a day adds up to: the first targets[day].meals meals plus the intra row, as in the workbook's TOTAL row. */
export function dayTotals(plan: Plan, day: DietKey, bank: FoodBank, seasoning?: SeasoningSet): Macros {
  const n = plan.targets[day].meals;
  const meals = plan.meals[day].slice(0, n);
  return sumMacros([...meals.map((m) => mealTotals(m, bank, seasoning)), intraTotals(plan, day, bank, seasoning)]);
}

export type DayTarget = { calories: number; protein: number; carbs: number; fat: number; fiber: number };

export function dayTarget(plan: Plan, day: DietKey): DayTarget {
  const t = plan.targets[day];
  return { calories: targetCalories(t), protein: t.protein, carbs: t.carbs, fat: t.fat, fiber: t.fiber };
}
