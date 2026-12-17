import { type FoodBank, type Macros, ZERO_MACROS, computeRow, sumMacros } from "../nutrition/calc";
import { type SeasoningSet, addedNoSaltPotassiumMg, addedSaltSodiumMg } from "../foodbank/seasoning";
import { INTRA_FOOD, type DietKey, type Meal, type Plan, SLOTS, targetCalories } from "./types";

/**
 * A meal's totals. With the seasoning blocks, the ADDED SALT box adds sodium and the ADDED NO SALT box
 * adds potassium, as on the day tabs; without them those boxes count as 0.
 */
export function mealTotals(meal: Meal, bank: FoodBank, seasoning?: SeasoningSet): Macros {
  const total = sumMacros(SLOTS.map((s) => computeRow(bank, meal[s].food, meal[s].amount)));
  if (!seasoning) return total;
  const { tspOptions, salt, noSalt } = seasoning;
  return {
    ...total,
    sodiumMg: total.sodiumMg + addedSaltSodiumMg(tspOptions, salt, meal.salt),
    potassiumMg: total.potassiumMg + addedNoSaltPotassiumMg(tspOptions, noSalt, meal.noSalt),
  };
}

/**
 * The intra-workout row (day tab rows 30, 41, ...): present when the day type has it on and the day has
 * at least as many meals as the "after meal" setting. Its amount is grams of carbs, run through the food
 * bank's "Carbs from intraworkout" row (or counted as plain carbs if the bank lacks it); the shared salt
 * and no-salt boxes add sodium and potassium whenever the row is present, even at 0 g.
 */
export function intraTotals(plan: Plan, day: DietKey, bank: FoodBank, seasoning?: SeasoningSet): Macros {
  const t = plan.targets[day];
  if (!t.intraOn || plan.intra.afterMeal > t.meals) return { ...ZERO_MACROS };
  const row = bank.has(INTRA_FOOD.toLowerCase())
    ? computeRow(bank, INTRA_FOOD, t.intraCarbs)
    : { ...ZERO_MACROS, carbs: t.intraCarbs, calories: t.intraCarbs * 4 };
  if (!seasoning) return row;
  const { tspOptions, salt, noSalt } = seasoning;
  return {
    ...row,
    sodiumMg: row.sodiumMg + addedSaltSodiumMg(tspOptions, salt, plan.intra.salt),
    potassiumMg: row.potassiumMg + addedNoSaltPotassiumMg(tspOptions, noSalt, plan.intra.noSalt),
  };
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
