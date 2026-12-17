import { DIETS, EXPECTATION_COUNT, NOTE_LINE_COUNT, type Plan } from "../plan/types";
import type { CellValues } from "./coaching-cells";
import { DASHBOARD_TAB } from "./dashboard-cells";
import { DAY_TAB } from "./day-tab-cells";

export const DAILY_TRACKER_TAB = "Daily Tracker";

/** Expectation `n`'s cell on the Dashboard (1 to EXPECTATION_COUNT): B32:B36, each the anchor of its B:J merge. */
export const expectationCell = (n: number) => `B${31 + n}`;
/** The Dashboard's disclaimer box (merged A39:J42). */
export const DISCLAIMER_CELL = "A39";
/** The Daily Tracker's notes boxes: daily log and metrics (L7:N20), meal plan (P7:R20) and activity (T7:V20). */
export const TRACKER_NOTES_CELL = { log: "L7", meals: "P7", activity: "T7" } as const;
/** The day tabs' meal plan overview box (merged A11:D17), the same on every day tab. */
export const OVERVIEW_CELL = "A11";
/** Note line `n`'s cell on a day tab (1 to NOTE_LINE_COUNT): H11:H17, each the anchor of its H:L merge. */
export const noteLineCell = (n: number) => `H${10 + n}`;

const dayTabAddresses = [OVERVIEW_CELL, ...Array.from({ length: NOTE_LINE_COUNT }, (_, i) => noteLineCell(i + 1))];

/**
 * The standard texts cells by tab (33): the expectations and disclaimer on the Dashboard (6), the Daily Tracker's
 * three notes boxes (3), and the overview and note lines on each of the three day tabs (8 each). All are plain typed
 * values in the template; none is a managed formula cell.
 */
export const STANDARD_TEXTS_CELL_ADDRESSES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [DASHBOARD_TAB, new Set([...Array.from({ length: EXPECTATION_COUNT }, (_, i) => expectationCell(i + 1)), DISCLAIMER_CELL])],
  [DAILY_TRACKER_TAB, new Set(Object.values(TRACKER_NOTES_CELL))],
  ...DIETS.map((diet) => [DAY_TAB[diet], new Set(dayTabAddresses)] as const),
]);

/**
 * The standard texts cells for a plan, by tab: nothing unless the plan's standard texts are managed by the app (texts
 * the coach typed by hand on a sheet are then left alone). A managed plan gives all 33 cells as text, the overview and
 * note lines on all three day tabs, a hidden third day's too, as day notes do. An empty box is written as "" (a true
 * clear). Text goes out as a plain string value, so a line starting with "-" or "=" stays text.
 */
export function planToStandardTextsCells(plan: Plan): Record<string, CellValues> {
  const { standardTexts: texts } = plan;
  if (!texts.managed) return {};
  const dashboard: CellValues = { [DISCLAIMER_CELL]: texts.disclaimer };
  texts.expectations.forEach((line, i) => (dashboard[expectationCell(i + 1)] = line));
  const tracker: CellValues = {
    [TRACKER_NOTES_CELL.log]: texts.trackerNotes.log,
    [TRACKER_NOTES_CELL.meals]: texts.trackerNotes.meals,
    [TRACKER_NOTES_CELL.activity]: texts.trackerNotes.activity,
  };
  const dayTab = (): CellValues => {
    const cells: CellValues = { [OVERVIEW_CELL]: texts.overview };
    texts.noteLines.forEach((line, i) => (cells[noteLineCell(i + 1)] = line));
    return cells;
  };
  return {
    [DASHBOARD_TAB]: dashboard,
    [DAILY_TRACKER_TAB]: tracker,
    ...Object.fromEntries(DIETS.map((diet) => [DAY_TAB[diet], dayTab()])),
  };
}

/**
 * The standard texts cells a set of writes leaves out, as "Dashboard!B32": empty when the writes hold every one of
 * the 33 as a plain value, or none of them (a plan whose standard texts are not managed; the tabs' other cells do not
 * count). The read-back only looks at written cells, so texts written in part would leave the rest as they were,
 * unseen.
 */
export function standardTextsCellsLeftOut(writes: Record<string, Record<string, unknown>>): string[] {
  const all = [...STANDARD_TEXTS_CELL_ADDRESSES].flatMap(([tab, addresses]) => [...addresses].map((address) => [tab, address] as const));
  const plain = (tab: string, address: string) => {
    const value = writes[tab]?.[address];
    return typeof value === "string" || typeof value === "number";
  };
  const missing = all.filter(([tab, address]) => !plain(tab, address));
  return missing.length === all.length ? [] : missing.map(([tab, address]) => `${tab}!${address}`);
}
