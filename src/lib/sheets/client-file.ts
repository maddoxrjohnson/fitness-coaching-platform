import type { SeasoningSet } from "../foodbank/seasoning";
import type { FoodBank } from "../nutrition/calc";
import { MAX_INTRA_AFTER, MAX_MEALS, type Plan } from "../plan/types";
import { type FormulaCells, type FormulaClient, MANAGED_FORMULA_ADDRESSES, clientFormulaCells } from "./client-formulas";
import type { CellValues } from "./coaching-cells";
import { DASHBOARD_CELL_ADDRESSES, DASHBOARD_TAB, dashboardCellsLeftOut, planToDashboardCells } from "./dashboard-cells";
import { DAY_NOTES_CELL_ADDRESSES, dayNotesCellsLeftOut, planToDayNotesCells } from "./day-notes-cells";
import { BLOCK_ROWS, DAY_TAB, FIRST_MEAL_ROW, planToDayTabs } from "./day-tab-cells";
import { STANDARD_TEXTS_CELL_ADDRESSES, planToStandardTextsCells, standardTextsCellsLeftOut } from "./standard-texts-cells";
import { SUPPLEMENTS_TAB, SUPPLEMENT_CELL_ADDRESSES, planToSupplementsTab, supplementCellsLeftOut } from "./supplement-cells";
import { TRAINING_CELL_ADDRESSES, TRAINING_TAB, planToTrainingTab, trainingCellsLeftOut } from "./training-cells";

/** The nine client tabs of the template, in the template's order; the day tabs are among them. */
export const CLIENT_TABS = [
  "Dashboard",
  "Daily Tracker",
  "High Day",
  "Low Day",
  "Training Plan",
  "Logbook",
  "Supplements",
  "Refeed Day",
  "Food Swaps",
] as const;
/** The template's coach panel tab and its food bank tab; neither may stay in a client file. */
export const COACHING_TAB = "Coaching";
export const FOOD_MENU_TAB = "Coach - Food Menu";
/** Tabs that stay in the app (the coach's panel and food bank) and must never be in, or written to, a client file. */
export const COACH_ONLY_TABS = [COACHING_TAB, FOOD_MENU_TAB] as const;

/** The client file's own time zone: the template's NOW() runs on it, and the time-zone shift (in `coachingExpressions`) is measured against it. */
export const CLIENT_FILE_TIME_ZONE = "Etc/UTC";
/** The client file's spreadsheet locale: the formula text the app writes assumes its decimal points and comma argument separators. */
export const CLIENT_FILE_LOCALE = "en_US";

/** The last row of the day tabs' last meal block. */
const LAST_ROW = FIRST_MEAL_ROW + BLOCK_ROWS * MAX_MEALS - 1;
/**
 * Day-tab cells whose data validation the template preparation (`buildTemplatePrep`) and the conversion remove: the
 * food cells (C) and salt boxes (P) of every meal block list from the Food Menu, which the client file does not have,
 * and the plan changes only in the app.
 */
export const DAY_TAB_VALIDATION_CLEARS: readonly string[] = ["C", "P"].map((col) => `${col}${FIRST_MEAL_ROW}:${col}${LAST_ROW}`);

/** One cell the app writes: a number or text as a plain value, or a formula (its text starts with "="). */
export type CellWrite = string | number | { formula: string };
/** Everything the app writes to a client file for a plan: cells by tab name, then by A1 address. */
export type ClientFileWrites = Record<string, Record<string, CellWrite>>;

/** Puts the value cells and the formula cells into one set of writes. Throws if both claim the same cell. */
export function mergeClientFileWrites(values: Record<string, CellValues>, formulas: FormulaCells): ClientFileWrites {
  const writes: ClientFileWrites = Object.fromEntries(Object.entries(values).map(([tab, cells]) => [tab, { ...cells }]));
  for (const [tab, cells] of Object.entries(formulas)) {
    const merged = (writes[tab] ??= {});
    for (const [address, formula] of Object.entries(cells)) {
      if (address in merged) throw new Error(`${tab}!${address} would be written as both a value and a formula`);
      merged[address] = { formula };
    }
  }
  return writes;
}

/**
 * Puts value cells from several writers into one set, tab by tab, so two writers can share a tab (the day tabs' foods
 * and their notes). Throws if two claim the same cell.
 */
export function mergeValueCells(...parts: Record<string, CellValues>[]): Record<string, CellValues> {
  const merged: Record<string, CellValues> = {};
  for (const part of parts) {
    for (const [tab, cells] of Object.entries(part)) {
      const into = (merged[tab] ??= {});
      for (const [address, value] of Object.entries(cells)) {
        if (address in into) throw new Error(`${tab}!${address} would be written twice`);
        into[address] = value;
      }
    }
  }
  return merged;
}

/**
 * The day tabs' resolved meal values and, when the plan's day notes are managed by the app, their notes and water
 * (`planToDayNotesCells`, merged into the same tabs), the Training Plan tab's programme cells when the plan's training is managed by
 * the app (`planToTrainingTab`), the Supplements tab's rows when the plan's supplements are managed by the app
 * (`planToSupplementsTab`), the Dashboard details when the plan's Dashboard details are managed by the app
 * (`planToDashboardCells`, with the client record's name, email and phone), the standard texts on the Dashboard, Daily Tracker and
 * day tabs when the plan's standard texts are managed by the app (`planToStandardTextsCells`), plus the formula cells the app manages on the client tabs (`clientFormulaCells`),
 * in which the plan's targets and the client's setup (check-in day, start date, show date, time-zone shift) are
 * written out; there is no Plan or Coaching tab. `at` is the instant the shift and the check-in day are worked out
 * for (repeat the write after a DST change).
 *
 * Seasoning is required: the client file has no Food Menu, so the salt boxes' sodium and potassium can only come
 * from the values written here. Foods, amounts and salt boxes are inputs but the lookups beside them are fixed
 * values: protect those cells in the client file, or a client's edit will leave stale numbers.
 */
export function planToClientFile(plan: Plan, bank: FoodBank, seasoning: SeasoningSet, client: FormulaClient, at: Date): ClientFileWrites {
  const values = mergeValueCells(planToDayTabs(plan, bank, seasoning), planToDayNotesCells(plan), planToTrainingTab(plan), planToSupplementsTab(plan), planToDashboardCells(plan, client.contact), planToStandardTextsCells(plan));
  return mergeClientFileWrites(values, clientFormulaCells(plan, client, at));
}

const RESOLVED_COLUMNS = new Set(["E", "G", "H", "I", "J", "K", "L"]);

/** Whether the app may write a plain value to this cell on a day tab: only the food/amount inputs, the resolved lookups and the salt boxes. */
function isWritableDayCell(address: string): boolean {
  const m = /^([A-Z]+)([1-9]\d*)$/.exec(address);
  if (!m) return false;
  const [, col, rowText] = m;
  const row = Number(rowText);
  if (row < FIRST_MEAL_ROW || row > LAST_ROW) return false;
  const block = Math.floor((row - FIRST_MEAL_ROW) / BLOCK_ROWS);
  const rel = (row - FIRST_MEAL_ROW) % BLOCK_ROWS;
  if (rel <= 7) {
    return col === "C" || col === "D" || RESOLVED_COLUMNS.has(col) || (col === "N" && (rel === 5 || rel === 6)) || (col === "P" && (rel === 6 || rel === 7));
  }
  return rel === 9 && block < MAX_INTRA_AFTER && RESOLVED_COLUMNS.has(col);
}

/** Whether the app may write a plain value to this cell of a day tab: a meal cell (`isWritableDayCell`), a day notes cell or a standard texts cell. */
const writableOnDayTab = (tab: string, address: string) =>
  isWritableDayCell(address) || DAY_NOTES_CELL_ADDRESSES.has(address) || STANDARD_TEXTS_CELL_ADDRESSES.get(tab)?.has(address) === true;

/** Whether the app may write a plain value to this cell of the Training Plan, Supplements, Dashboard or Daily Tracker tab. */
const writableOnTab = (tab: string, address: string) =>
  (tab === TRAINING_TAB && TRAINING_CELL_ADDRESSES.has(address)) ||
  (tab === SUPPLEMENTS_TAB && SUPPLEMENT_CELL_ADDRESSES.has(address)) ||
  (tab === DASHBOARD_TAB && DASHBOARD_CELL_ADDRESSES.has(address)) ||
  STANDARD_TEXTS_CELL_ADDRESSES.get(tab)?.has(address) === true;

/** A formula's text with its text literals emptied (a doubled quote inside one is an escaped quote), so only references and function names are left. */
export const outsideTextLiterals = (formula: string) => formula.replace(/"(?:[^"]|"")*"/g, '""');

/** What is wrong with a formula the app would write (empty means fine): it must start with "=", name no coach-only tab outside a text literal and not read the Plan tab. */
function formulaProblems(formula: unknown): string[] {
  if (typeof formula !== "string" || !formula.startsWith("=")) return ['holds a formula that does not start with "="'];
  const bare = outsideTextLiterals(formula);
  const problems = COACH_ONLY_TABS.filter((tab) => bare.toLowerCase().includes(tab.toLowerCase())).map((tab) => `holds a formula that mentions "${tab}" outside a text literal`);
  // A reference to the old Plan tab (Plan!B5 or 'Plan'!B5), which the client file is losing.
  if (/(^|[^A-Za-z0-9_.'])plan!|'plan'!/i.test(bare)) problems.push('holds a formula that reads the "Plan" tab');
  return problems;
}

/**
 * Checks a set of writes against the client-file rules and returns what is wrong (empty means fine): only the tabs
 * with managed formula cells, the three day tabs and the Supplements tab are written (so no Plan tab), and nothing is written to a
 * coach-only tab; a formula goes only to a managed formula cell, starts with "=" and names no coach-only tab outside
 * a text literal (a cardio note may say "Coaching call Friday"); a plain value goes only to a day-tab cell the app is
 * allowed to fill (no formula, label or setup cell) or a day notes cell, to a programme cell of the Training Plan tab, to a supplement
 * cell of the Supplements tab, to a Dashboard details cell or to a standard texts cell, never to a managed formula cell, and is a finite number or a string.
 */
export function checkClientFileWrites(writes: ClientFileWrites): string[] {
  const problems: string[] = [];
  const dayTabs = new Set<string>(Object.values(DAY_TAB));

  for (const [tab, cells] of Object.entries(writes)) {
    if ((COACH_ONLY_TABS as readonly string[]).includes(tab)) {
      problems.push(`writes to coach-only tab "${tab}"`);
      continue;
    }
    const managed = MANAGED_FORMULA_ADDRESSES.get(tab);
    if (!managed && !dayTabs.has(tab) && tab !== SUPPLEMENTS_TAB) {
      problems.push(`writes to unexpected tab "${tab}"`);
      continue;
    }
    for (const [address, value] of Object.entries(cells)) {
      if (typeof value === "object" && value !== null) {
        if (!managed?.has(address)) problems.push(`${tab}!${address} is not a cell the app may write a formula to`);
        problems.push(...formulaProblems(value.formula).map((p) => `${tab}!${address} ${p}`));
        continue;
      }
      if (managed?.has(address)) problems.push(`${tab}!${address} is a formula cell the app manages, so it may not hold a plain value`);
      else if (!(dayTabs.has(tab) ? writableOnDayTab(tab, address) : writableOnTab(tab, address))) problems.push(`${tab}!${address} is not a cell the app may write`);
      if (typeof value === "number" ? !Number.isFinite(value) : typeof value !== "string") problems.push(`${tab}!${address} holds a value that is not a finite number or text`);
    }
  }
  return problems;
}

/**
 * The managed formula cells (`MANAGED_FORMULA_ADDRESSES`) a set of writes does not hold as a formula, as "Tab!A1" in
 * the table's order: left out, or given a plain value. Empty means the writes are complete. `checkClientFileWrites`
 * and the read-back only look at the cells that are written, so a write that left a managed cell out would pass both
 * and leave whatever the file held there; callers that write a whole client file check this before they touch it.
 */
export function managedFormulasLeftOut(writes: ClientFileWrites): string[] {
  const missing: string[] = [];
  for (const [tab, addresses] of MANAGED_FORMULA_ADDRESSES) {
    for (const address of addresses) {
      const value = writes[tab]?.[address];
      if (typeof value !== "object" || value === null) missing.push(`${tab}!${address}`);
    }
  }
  return missing;
}

/** The parts of a plan the app writes whole or not at all: how a message names each, and which of its cells the writes leave out. */
const WHOLE_PARTS: { part: string; whose: "its" | "their"; leftOut: (writes: ClientFileWrites) => string[] }[] = [
  { part: "the training programme", whose: "its", leftOut: trainingCellsLeftOut },
  { part: "the supplement list", whose: "its", leftOut: supplementCellsLeftOut },
  { part: "the day-tab notes and water", whose: "their", leftOut: dayNotesCellsLeftOut },
  { part: "the Dashboard details", whose: "their", leftOut: dashboardCellsLeftOut },
  { part: "the standard texts", whose: "their", leftOut: standardTextsCellsLeftOut },
];

/** The parts of a plan a set of writes holds only in part, each with the cells left out ("Tab!A1"); empty means every part is written whole or not at all. */
export const partsHalfWritten = (writes: ClientFileWrites): { part: string; whose: "its" | "their"; cells: string[] }[] =>
  WHOLE_PARTS.map(({ part, whose, leftOut }) => ({ part, whose, cells: leftOut(writes) })).filter(({ cells }) => cells.length > 0);
