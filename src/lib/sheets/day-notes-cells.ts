import { DIETS, MAX_MEALS, type Plan } from "../plan/types";
import type { CellValues } from "./coaching-cells";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";
import { cellsLeftOut } from "./left-out";

/** The food sensitivities box (merged M11:P17), the same on every day tab. */
export const SENSITIVITIES_CELL = "M11";
/** Meal `n`'s notes box (1 to MAX_MEALS): the anchor of its O:P merge over the meal's first five rows. */
export const mealNotesCell = (n: number) => `O${mealFirstRow(n)}`;
/** Meal `n`'s water box, in litres (1 to MAX_MEALS): under its notes, labelled "WATER (L)" in O, salt boxes below. */
export const mealWaterCell = (n: number) => `P${mealFirstRow(n) + 5}`;

/**
 * The day notes cells of one day tab (17): the sensitivities and each meal's notes and water. All are plain typed
 * values in the template; the only reader is the day's water total in M7, which nothing reads.
 */
export const DAY_NOTES_CELL_ADDRESSES: ReadonlySet<string> = new Set([
  SENSITIVITIES_CELL,
  ...Array.from({ length: MAX_MEALS }, (_, i) => [mealNotesCell(i + 1), mealWaterCell(i + 1)]).flat(),
]);

/**
 * The day notes cells for a plan, by day tab: nothing unless the plan's day notes are managed by the app (notes the
 * coach typed by hand on a sheet are then left alone). A managed plan gives all 17 cells on each of the three tabs:
 * the sensitivities on every tab, and the notes and water of the meals in use, water as a number. An empty value, and
 * both boxes of a meal past the day's meal count, are written as "" (a true clear), so the client never sees stale
 * notes, as `planToDayTabCells` does for foods.
 */
export function planToDayNotesCells(plan: Plan): Record<string, CellValues> {
  const { dayNotes } = plan;
  if (!dayNotes.managed) return {};
  return Object.fromEntries(
    DIETS.map((diet) => {
      const cells: CellValues = { [SENSITIVITIES_CELL]: dayNotes.sensitivities };
      const used = plan.targets[diet].meals;
      for (let n = 1; n <= MAX_MEALS; n++) {
        const note = dayNotes.meals[diet][n - 1];
        const inUse = n <= used;
        cells[mealNotesCell(n)] = inUse ? note.notes : "";
        cells[mealWaterCell(n)] = inUse && note.water !== null ? note.water : "";
      }
      return [DAY_TAB[diet], cells];
    }),
  );
}

/** The day notes cells of the three day tabs a set of writes leaves out when it holds them only in part (see `cellsLeftOut`). */
export const dayNotesCellsLeftOut = (writes: Record<string, Record<string, unknown>>): string[] => cellsLeftOut(writes, DIETS.map((diet) => [DAY_TAB[diet], DAY_NOTES_CELL_ADDRESSES] as const));
