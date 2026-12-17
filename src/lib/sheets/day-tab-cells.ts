import type { SeasoningSet } from "../foodbank/seasoning";
import { type FoodBank, type Macros, ZERO_MACROS, computeRow } from "../nutrition/calc";
import { INTRA_FOOD, DIETS, type DietKey, MAX_MEALS, MAX_INTRA_AFTER, type Plan, SLOTS, type Slot } from "../plan/types";
import { intraTotals, mealTotals } from "../plan/totals";
import { NO_TSP_LABEL, type CellValues } from "./coaching-cells";

/** Tab name of each day type in the template (the tabs keep these names whatever the coach calls the days). */
export const DAY_TAB: Record<DietKey, string> = { high: "High Day", low: "Low Day", refeed: "Refeed Day" };

/** Meal 1's first slot row. Each meal block is 11 rows: 8 slot rows, a gap, the intra row, a gap. */
export const FIRST_MEAL_ROW = 21;
export const BLOCK_ROWS = 11;
/** The template shows this in the Veg row's food cell until a vegetable is chosen. */
export const VEG_PLACEHOLDER = "Vegetable of choice";

/** First slot row of meal `n` (1 to MAX_MEALS). */
export const mealFirstRow = (n: number): number => FIRST_MEAL_ROW + BLOCK_ROWS * (n - 1);
/** The intra row that follows meal `n` (1 to MAX_INTRA_AFTER). */
export const intraRow = (n: number): number => mealFirstRow(n) + 9;
/** Offsets from a meal's first row: the Na and K meal totals (column N) and the ADDED SALT / NO SALT boxes (column P). */
const NA_TOTAL_OFFSET = 5;
const K_TOTAL_OFFSET = 6;
const SALT_BOX_OFFSET = 6;
const NO_SALT_BOX_OFFSET = 7;

/** Columns of the resolved macro cells, which the template computes from the Food Menu: unit, then PRO to K. */
const MACRO_COLUMNS = [
  ["G", "protein"],
  ["H", "carbs"],
  ["I", "fat"],
  ["J", "fiber"],
  ["K", "sodiumMg"],
  ["L", "potassiumMg"],
] as const satisfies readonly (readonly [string, keyof Macros])[];

function writeResolved(cells: CellValues, row: number, unit: string, m: Macros): void {
  cells[`E${row}`] = unit;
  for (const [col, key] of MACRO_COLUMNS) cells[`${col}${row}`] = m[key];
}

/**
 * What meal `n`'s `slot` row of a day tab shows: the food in C and the amount in D, as `planToDayTabCells` writes
 * them. A meal past the day's meal count is blank; an empty Veg slot of a meal in use shows the placeholder with no
 * amount.
 */
export function slotRowShown(plan: Plan, day: DietKey, n: number, slot: Slot): { food: string; amount: number | "" } {
  const inUse = n <= plan.targets[day].meals;
  const food = inUse ? plan.meals[day][n - 1][slot].food : "";
  return { food: food || (inUse && slot === "veg" ? VEG_PLACEHOLDER : ""), amount: food ? plan.meals[day][n - 1][slot].amount : "" };
}

/**
 * The values the app writes into one day tab of the client file, keyed by cell address as laid out in the blank
 * template. Because the Food Menu is not in the client file, the cells that looked foods up (unit E, the
 * nutrient columns G to L, the Na and K meal totals N, which include the salt boxes) are written as resolved
 * values; the template's other formulas (CALS, the other meal totals, the day TOTAL and the intra amount in D)
 * keep working off them and are left alone. CALS in F is a formula over G to I, so it is not written.
 *
 * Meals past the day's meal count are written empty so the client never sees stale foods. An empty Veg slot
 * shows the template's placeholder. Intra rows hold values only on the row the plan places; the others are
 * zeroed, as the template does when their amount is blank (the plan math already gives zero when the day has
 * the intra row off or fewer meals than its placement).
 */
export function planToDayTabCells(plan: Plan, day: DietKey, bank: FoodBank, seasoning: SeasoningSet): CellValues {
  const cells: CellValues = {};
  const used = plan.targets[day].meals;

  for (let n = 1; n <= MAX_MEALS; n++) {
    const meal = plan.meals[day][n - 1];
    const first = mealFirstRow(n);
    const inUse = n <= used;

    SLOTS.forEach((slot, i) => {
      const row = first + i;
      const { food, amount } = slotRowShown(plan, day, n, slot);
      const r = computeRow(bank, food, amount === "" ? 0 : amount);
      cells[`C${row}`] = food;
      cells[`D${row}`] = amount;
      writeResolved(cells, row, r.unit, r);
    });

    const totals = inUse ? mealTotals(meal, bank, seasoning) : null;
    cells[`N${first + NA_TOTAL_OFFSET}`] = totals?.sodiumMg ?? 0;
    cells[`N${first + K_TOTAL_OFFSET}`] = totals?.potassiumMg ?? 0;
    cells[`P${first + SALT_BOX_OFFSET}`] = (inUse && meal.salt) || NO_TSP_LABEL;
    cells[`P${first + NO_SALT_BOX_OFFSET}`] = (inUse && meal.noSalt) || NO_TSP_LABEL;
  }

  const intraUnit = computeRow(bank, INTRA_FOOD, 0).unit;
  for (let n = 1; n <= MAX_INTRA_AFTER; n++) {
    const m = n === plan.intra.afterMeal ? intraTotals(plan, day, bank, seasoning) : ZERO_MACROS;
    writeResolved(cells, intraRow(n), intraUnit, m);
  }

  return cells;
}

/** Every day tab at once, keyed by the template's tab name. */
export function planToDayTabs(plan: Plan, bank: FoodBank, seasoning: SeasoningSet): Record<string, CellValues> {
  return Object.fromEntries(DIETS.map((d) => [DAY_TAB[d], planToDayTabCells(plan, d, bank, seasoning)]));
}
