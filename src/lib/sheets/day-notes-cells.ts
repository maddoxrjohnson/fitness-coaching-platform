import { DIETS, MAX_MEALS, type Plan } from "../plan/types";
import type { CellValues } from "./coaching-cells";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";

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

/**
 * The day notes cells a set of writes leaves out, as "High Day!M11": empty when the writes hold every day notes cell
 * of the three day tabs as a plain value, or none of them (a plan whose day notes are not managed; the day tabs'
 * other cells do not count). The read-back only looks at written cells, so notes written in part would leave the
 * rest as they were, unseen.
 */
export function dayNotesCellsLeftOut(writes: Record<string, Record<string, unknown>>): string[] {
  const all = DIETS.flatMap((diet) => [...DAY_NOTES_CELL_ADDRESSES].map((address) => [DAY_TAB[diet], address] as const));
  const plain = (tab: string, address: string) => {
    const value = writes[tab]?.[address];
    return typeof value === "string" || typeof value === "number";
  };
  const missing = all.filter(([tab, address]) => !plain(tab, address));
  return missing.length === all.length ? [] : missing.map(([tab, address]) => `${tab}!${address}`);
}
