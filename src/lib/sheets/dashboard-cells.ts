import { DIETS, type DietKey, MAX_KEY_DATES, type Plan } from "../plan/types";
import type { CellValues } from "./coaching-cells";
import { dateSerial } from "./setup-cells";

export const DASHBOARD_TAB = "Dashboard";

/** The client's contact details, from the client record (not the plan): written to the Dashboard's B5:B7. */
export type ClientContact = { name: string; email: string | null; phone: string | null };

/** The Dashboard cell holding the client's email, which the app links as "mailto:" plus the address (see `writtenLink`). */
export const EMAIL_CELL = "B6";

/** Key date `n`'s date and event cells (1 to MAX_KEY_DATES): G13:G18, and H13:H18, each the anchor of its H:J merge. */
export const keyDateCell = (n: number) => `G${12 + n}`;
export const keyEventCell = (n: number) => `H${12 + n}`;
/** The free meal per day type, in the Dashboard's targets table (rows 22 to 24, high, low, refeed). */
export const FREE_MEAL_CELL: Record<DietKey, string> = { high: "J22", low: "J23", refeed: "J24" };

/**
 * The Dashboard details cells (24): name, email, phone and date of birth (B5:B8, each the anchor of its B:E merge),
 * height in feet and inches (B9, D9), previous stage weight (B11), end date (B16), division (B17), the key dates
 * (G13:G18, H13:H18) and the free meals (J22:J24). All are plain typed values in the template; none is a managed
 * formula cell.
 */
export const DASHBOARD_CELL_ADDRESSES: ReadonlySet<string> = new Set([
  "B5",
  "B6",
  "B7",
  "B8",
  "B9",
  "D9",
  "B11",
  "B16",
  "B17",
  ...Array.from({ length: MAX_KEY_DATES }, (_, i) => keyDateCell(i + 1)),
  ...Array.from({ length: MAX_KEY_DATES }, (_, i) => keyEventCell(i + 1)),
  ...DIETS.map((d) => FREE_MEAL_CELL[d]),
]);

/** An ISO date as the text "MM/DD/YY", as the Dashboard's "DOB (mm/dd/yy)" label asks. */
export const dobText = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y.slice(-2)}`;
};

const serialOrClear = (iso: string | null) => (iso === null ? "" : dateSerial(iso));
const numberOrClear = (n: number | null) => (n === null ? "" : n);

/**
 * The Dashboard details cells for a plan and its client's contact details: nothing unless the plan's Dashboard
 * details are managed by the app (details the coach typed by hand on a sheet are then left alone). A managed plan
 * gives all 24 cells: name, email and phone as text from the client record; the date of birth as "MM/DD/YY" text
 * (the cell is General, so a serial would show as a bare number); heights and the previous stage weight as numbers;
 * the end date and key dates as date serials (their cells are date formatted); the division, events and free meals
 * as text, so text that looks like a number stays text. The free meal is written for all three day types as stored,
 * a hidden third day's too, as its targets row is. An empty value is written as "" (a true clear).
 */
export function planToDashboardCells(plan: Plan, contact: ClientContact): Record<string, CellValues> {
  const { dashboard } = plan;
  if (!dashboard.managed) return {};
  const cells: CellValues = {
    B5: contact.name,
    [EMAIL_CELL]: contact.email ?? "",
    B7: contact.phone ?? "",
    B8: dashboard.dob === null ? "" : dobText(dashboard.dob),
    B9: numberOrClear(dashboard.heightFt),
    D9: numberOrClear(dashboard.heightIn),
    B11: numberOrClear(dashboard.prevStageWeight),
    B16: serialOrClear(dashboard.endDate),
    B17: dashboard.division,
  };
  dashboard.keyDates.forEach((row, i) => {
    cells[keyDateCell(i + 1)] = serialOrClear(row.date);
    cells[keyEventCell(i + 1)] = row.event;
  });
  for (const diet of DIETS) cells[FREE_MEAL_CELL[diet]] = dashboard.freeMeal[diet];
  return { [DASHBOARD_TAB]: cells };
}

/**
 * The Dashboard details cells a set of writes leaves out, as "Dashboard!B5": empty when the writes hold every one of
 * the 24 as a plain value, or none of them (a plan whose Dashboard details are not managed; the Dashboard's managed
 * formulas do not count). The read-back only looks at written cells, so details written in part would leave the rest
 * as they were, unseen.
 */
export function dashboardCellsLeftOut(writes: Record<string, Record<string, unknown>>): string[] {
  const all = [...DASHBOARD_CELL_ADDRESSES];
  const plain = (address: string) => {
    const value = writes[DASHBOARD_TAB]?.[address];
    return typeof value === "string" || typeof value === "number";
  };
  const missing = all.filter((address) => !plain(address));
  return missing.length === all.length ? [] : missing.map((address) => `${DASHBOARD_TAB}!${address}`);
}
