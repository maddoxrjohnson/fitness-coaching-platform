import { MAX_MEALS } from "../plan/types";
import { BLOCK_ROWS, mealFirstRow } from "./day-tab-cells";

/** The client file's own time zone: the template's NOW() runs on it, and the time-zone shift (in `coachingExpressions`) is measured against it. */
export const CLIENT_FILE_TIME_ZONE = "Etc/UTC";

/** The client file's spreadsheet locale: the formula text the app writes assumes its decimal points and comma argument separators. */
export const CLIENT_FILE_LOCALE = "en_US";

/**
 * Day-tab cells whose data validation the template preparation (`buildTemplatePrep`) and the conversion remove: the
 * food cells (C) and salt boxes (P) of every meal block list from the Food Menu, which the client file does not have,
 * and the plan changes only in the app.
 */
const DAY_TAB_LAST_ROW = mealFirstRow(MAX_MEALS) + BLOCK_ROWS - 1;
export const DAY_TAB_VALIDATION_CLEARS: readonly string[] = ["C", "P"].map((col) => `${col}${mealFirstRow(1)}:${col}${DAY_TAB_LAST_ROW}`);

/** Parses an A1 range such as "I18:W69" into 1-based column and row bounds. */
function bounds(range: string): { c1: number; c2: number; r1: number; r2: number } {
  const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
  if (!m) throw new Error(`not an A1 range: ${range}`);
  const col = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  return { c1: col(m[1]), r1: Number(m[2]), c2: col(m[3]), r2: Number(m[4]) };
}

/** Whether a single A1 cell lies inside a range. */
export function inRange(cell: string, range: string): boolean {
  const { c1, c2, r1, r2 } = bounds(`${cell}:${cell}`);
  const b = bounds(range);
  return c1 >= b.c1 && c2 <= b.c2 && r1 >= b.r1 && r2 <= b.r2;
}
