import type { Plan } from "./types";
import { MEAL_WATER_MAX } from "./validate";

/**
 * What the change list cannot say by itself about the day tabs' notes and water: when the app starts writing them, what
 * is typed in those boxes on the sheet is replaced, empty boxes included. One line then, nothing otherwise.
 */
export function dayNotesWarnings(before: Plan, after: Plan): string[] {
  return after.dayNotes.managed && !before.dayNotes.managed
    ? ["The food sensitivities, meal notes and water on the sheet's day tabs are replaced by these at the next Update sheet, empty boxes included."]
    : [];
}

/**
 * The water across a day's meals in use, in litres to one decimal, from the form's text values: an empty or unreadable
 * value counts as none, as it would not save anyway.
 */
export function waterAcrossMeals(waters: string[]): string {
  const total = waters.reduce((sum, w) => {
    const n = w.trim() === "" ? NaN : Number(w);
    return Number.isFinite(n) && n > 0 && n <= MEAL_WATER_MAX ? sum + n : sum;
  }, 0);
  return total.toFixed(1);
}
