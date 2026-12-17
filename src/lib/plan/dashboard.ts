import type { Plan } from "./types";

/**
 * What the change list cannot say by itself about the Dashboard details: when the app starts writing them, what is
 * typed in those cells on the sheet is replaced, empty boxes included, and the name, email and phone are taken from the
 * client record. One line then, nothing otherwise.
 */
export function dashboardWarnings(before: Plan, after: Plan): string[] {
  return after.dashboard.managed && !before.dashboard.managed
    ? ["The client details, key dates and free meals on the sheet's Dashboard tab are replaced by these at the next Update sheet, empty boxes included, with the name, email and phone from the client record."]
    : [];
}

/** A form value by path, and the path/value pairs a move or clear sets, as the plan form's `get` and `set` use them. */
type Get = (path: string) => string;
type Pairs = [string, string][];
const KEY_DATE_FIELDS = ["date", "event"] as const;
const rowPath = (i: number, f: string) => `dashboard.keyDates.${i}.${f}`;

/** The pairs that exchange key-date rows `i` and `j`, date and event of each in one set, so nothing is left behind. */
export function keyDateSwapPairs(get: Get, i: number, j: number): Pairs {
  return KEY_DATE_FIELDS.flatMap((f): Pairs => [
    [rowPath(i, f), get(rowPath(j, f))],
    [rowPath(j, f), get(rowPath(i, f))],
  ]);
}

/** The pairs that empty the date and event of key-date row `i`. */
export function keyDateClearPairs(i: number): Pairs {
  return KEY_DATE_FIELDS.map((f): [string, string] => [rowPath(i, f), ""]);
}
