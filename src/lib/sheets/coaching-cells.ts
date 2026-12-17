import { DIETS, type DietKey, type Plan, WEEKDAYS, emptyPlan, targetCalories } from "../plan/types";

/** A1 address on the template's Coaching tab, for example "C5". */
export type CellValues = Record<string, string | number>;

/** Row of each day type in the Coaching tab's target table (High, Low, Refeed). */
export const TARGET_ROW: Record<DietKey, number> = { high: 5, low: 6, refeed: 7 };
/** Row of each day type's On/Off switch in the INTRA-WORKOUT block (column K). */
export const INTRA_ROW: Record<DietKey, number> = { high: 10, low: 11, refeed: 12 };
/** The rotation dropdown only accepts these words, whatever the coach calls the days. */
export const DIET_WORD: Record<DietKey, string> = { high: "High", low: "Low", refeed: "Refeed" };
/** Rotation columns M to S run Monday to Sunday. */
export const ROTATION_COLUMN = ["M", "N", "O", "P", "Q", "R", "S"];

/** The Food Menu's TSP OPTIONS list starts with "0"; the template's two intra salt boxes default to it. */
export const NO_TSP_LABEL = "0";

/**
 * A plan's values keyed by the cell of the template's Coaching tab that holds each one. The client file has no such
 * tab and the app writes none of these cells to it: `coachingExpressions` turns them into the literals that stand in
 * for `Coaching!` references in the client tabs' formulas. Only cells the coach sets by hand are included: formula cells (minutes per
 * session, the rotation counts, billing and date cells) are left out, and so is the water box, which
 * `coachingExpressions` adds itself. Client setup (check-in day, start date, time zone) comes from the client record,
 * not the plan.
 *
 * Not included: custom day names and the hidden third day (the tabs keep the template's names), and the foods
 * themselves (the day tabs get resolved meal values in a separate step).
 */
export function planToCoachingCells(plan: Plan): CellValues {
  const cells: CellValues = {};

  for (const d of DIETS) {
    const t = plan.targets[d];
    const r = TARGET_ROW[d];
    cells[`B${r}`] = t.meals;
    cells[`C${r}`] = t.protein;
    cells[`D${r}`] = t.carbs;
    cells[`E${r}`] = t.fiber;
    cells[`F${r}`] = t.fat;
    cells[`G${r}`] = targetCalories(t);
    cells[`H${r}`] = t.sodiumMg;
    cells[`I${r}`] = t.potassiumMg;
    cells[`K${r}`] = t.intraCarbs;
    cells[`K${INTRA_ROW[d]}`] = t.intraOn ? "On" : "Off";
  }

  cells.R10 = plan.intra.afterMeal;
  cells.O14 = plan.intra.salt || NO_TSP_LABEL;
  cells.R14 = plan.intra.noSalt || NO_TSP_LABEL;

  WEEKDAYS.forEach((w, i) => {
    const col = ROTATION_COLUMN[i];
    cells[`${col}5`] = DIET_WORD[plan.rotation[w].diet];
    cells[`${col}8`] = plan.rotation[w].training === "train" ? "Train" : "Rest";
  });

  cells.B9 = plan.cardio.weeklyMinutes;
  cells.B10 = plan.cardio.sessionsPerWeek;
  cells.B12 = plan.cardio.stepGoal;
  cells.B13 = plan.cardio.notes;

  return cells;
}

/** The cell addresses `planToCoachingCells` returns (they do not depend on the plan's values). */
export const COACHING_CELL_ADDRESSES: readonly string[] = Object.keys(planToCoachingCells(emptyPlan()));
