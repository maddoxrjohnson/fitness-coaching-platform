import { type Plan, SUPPLEMENT_FIELDS } from "./types";

/**
 * What the change list cannot say by itself about the supplement list: when the app starts writing it, the list typed
 * on the sheet's Supplements tab is replaced, empty rows included. One line then, nothing otherwise.
 */
export function supplementsWarnings(before: Plan, after: Plan): string[] {
  return after.supplements.managed && !before.supplements.managed
    ? ["The list on the sheet's Supplements tab is replaced by this one at the next Update sheet, empty rows included."]
    : [];
}

/** A form value by path, and the path/value pairs a move or clear sets, as the plan form's `get` and `set` use them. */
type Get = (path: string) => string;
type Pairs = [string, string][];
const rowPath = (i: number, f: string) => `supplements.rows.${i}.${f}`;

/** The pairs that exchange supplement rows `i` and `j`, all six fields of each in one set, so nothing is left behind. */
export function supplementSwapPairs(get: Get, i: number, j: number): Pairs {
  return SUPPLEMENT_FIELDS.flatMap((f): Pairs => [
    [rowPath(i, f), get(rowPath(j, f))],
    [rowPath(j, f), get(rowPath(i, f))],
  ]);
}

/** The pairs that empty all six fields of supplement row `i`. */
export function supplementClearPairs(i: number): Pairs {
  return SUPPLEMENT_FIELDS.map((f): [string, string] => [rowPath(i, f), ""]);
}
