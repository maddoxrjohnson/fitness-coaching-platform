import { DIETS, EXPECTATION_COUNT, NOTE_LINE_COUNT, type Plan, type StandardTexts, blankStandardTexts } from "../plan/types";
import { DISCLAIMER_MAX, EXPECTATION_MAX, NOTE_LINE_MAX, OVERVIEW_MAX, TRACKER_NOTES_MAX } from "../plan/validate";
import { coveredBy, quoted } from "./a1";
import { DASHBOARD_TAB } from "./dashboard-cells";
import { DAY_TAB } from "./day-tab-cells";
import { type PartSaveInput, SHEET_READ_FIELDS, type SheetCellDiffs, type SheetReadResponse, type SheetTabRead, cellDiffs, cellOf, gridFrom, holdsSomething, lostByPlainWrite, partSaveRefusals, shownText, tabFromGrids, typedCellValue } from "./sheet-read";
import {
  DAILY_TRACKER_TAB,
  DISCLAIMER_CELL,
  OVERVIEW_CELL,
  STANDARD_TEXTS_CELL_ADDRESSES,
  TRACKER_NOTES_CELL,
  expectationCell,
  noteLineCell,
  planToStandardTextsCells,
} from "./standard-texts-cells";

/**
 * Reading the standard texts the coach typed by hand on a linked client sheet (the Dashboard's expectations and
 * disclaimer, the Daily Tracker's three notes boxes, and the day tabs' overview and note lines), so they can be saved
 * as a plan version the app manages. Pure: the caller does the one GET. Nothing here writes anywhere, and every
 * message names cells and counts only, never what a cell holds.
 */

const DAY_TABS = DIETS.map((diet) => DAY_TAB[diet]);

/** The box read on each tab, headings included. */
const BOXES: readonly (readonly [string, string])[] = [
  [DASHBOARD_TAB, "A31:J42"],
  [DAILY_TRACKER_TAB, "L6:V20"],
  ...DAY_TABS.map((tab) => [tab, "A10:L17"] as const),
];

/** Five ranges: one box on each tab. */
export const STANDARD_TEXTS_READ_RANGES: readonly string[] = BOXES.map(([tab, box]) => `${quoted(tab)}!${box}`);

export const STANDARD_TEXTS_READ_FIELDS = SHEET_READ_FIELDS;

/** The five tabs as read, by tab title, each holding only its box's cells. */
export type StandardTextsTabsRead = Record<string, SheetTabRead>;

/** Picks the five tabs' boxes out of the response. Throws when the read does not hold each tab's box. */
export const standardTextsTabsFromResponse = (body: SheetReadResponse): StandardTextsTabsRead =>
  Object.fromEntries(BOXES.map(([tab, box]) => [tab, tabFromGrids([gridFrom(body, tab, box.split(":")[0])])]));

/** The boxes' headings, by tab. */
const LABELS: readonly (readonly [string, string, string])[] = [
  [DASHBOARD_TAB, "A31", "EXPECTATIONS"],
  [DASHBOARD_TAB, "A38", "DISCLAIMER"],
  [DAILY_TRACKER_TAB, "L6", "DAILY LOG & METRICS"],
  [DAILY_TRACKER_TAB, "P6", "MEAL PLAN NOTES"],
  [DAILY_TRACKER_TAB, "T6", "ACTIVITY NOTES"],
  ...DAY_TABS.flatMap((tab) => [[tab, "A10", "MEAL PLAN OVERVIEW"] as const, [tab, "H10", "NOTES"] as const]),
];

/**
 * The cells whose heading differs from the template's, as "Low Day!H10": eleven headings. Empty means the boxes are
 * where the reader expects them.
 */
export function standardTextsLayoutProblems(tabs: StandardTextsTabsRead): string[] {
  return LABELS.filter(([tab, a1, label]) => shownText(tabs[tab], a1).trim() !== label).map(([tab, a1]) => `${tab}!${a1}`);
}

/**
 * The cells a merged box covers besides its first, by tab, as the template merges them: each expectation's B:J, the
 * disclaimer A39:J42, the three Daily Tracker boxes over rows 7 to 20, and on each day tab the overview A11:D17 and
 * each note line's H:L.
 */
const MERGED_HIDDEN_CELLS: readonly (readonly [string, string])[] = [
  ...Array.from({ length: EXPECTATION_COUNT }, (_, i) => coveredBy(expectationCell(i + 1), `J${32 + i}`)).flat().map((a1) => [DASHBOARD_TAB, a1] as const),
  ...coveredBy(DISCLAIMER_CELL, "J42").map((a1) => [DASHBOARD_TAB, a1] as const),
  ...[coveredBy("L7", "N20"), coveredBy("P7", "R20"), coveredBy("T7", "V20")].flat().map((a1) => [DAILY_TRACKER_TAB, a1] as const),
  ...DAY_TABS.flatMap((tab) => [...coveredBy(OVERVIEW_CELL, "D17"), ...Array.from({ length: NOTE_LINE_COUNT }, (_, i) => coveredBy(noteLineCell(i + 1), `L${11 + i}`)).flat()].map((a1) => [tab, a1] as const)),
];

type StandardTextsRead = {
  /** The texts as typed on the sheet (line breaks as "\n", trimmed), `managed` on. Not validated: the caller runs them through `validatePlan`. */
  standardTexts: StandardTexts;
  /** Cells the reader cannot take, with why, and day-tab cells that differ between the tabs. Any of these means the texts must not be saved. */
  problems: string[];
  /** What each of the 33 standard texts cells holds as typed, by "Dashboard!B32" ("" when empty or unreadable). */
  sheet: Record<string, string>;
};

/** A text as validation stores it: line breaks as "\n", trimmed. */
const storedText = (typed: string) => typed.replace(/\r\n?/g, "\n").trim();

/** Reads the standard texts cells. Call only when `standardTextsLayoutProblems` is empty; otherwise the cells mean something else. */
export function standardTextsFromSheet(tabs: StandardTextsTabsRead): StandardTextsRead {
  const problems: string[] = [];
  const sheet: Record<string, string> = {};

  /** One box's text, line breaks normalised and trimmed as validation stores it; "" when it cannot be taken. */
  const readText = (tab: string, a1: string, max: number, oneLine: boolean): string => {
    const cell = cellOf(tabs[tab], a1);
    const at = `${tab}!${a1}`;
    sheet[at] = "";
    const got = typedCellValue(cell, at);
    if ("problem" in got) {
      problems.push(got.problem);
      return "";
    }
    // The app writes these boxes as text, so a number would come back as text and read differently.
    if (typeof got.value === "number") {
      problems.push(`${at} holds a number, not text; retype it on the sheet as text`);
      return "";
    }
    const text = storedText(got.value);
    const lost = lostByPlainWrite(cell, at, got.value);
    if (lost !== null) problems.push(lost);
    else if (oneLine && text.includes("\n")) problems.push(`${at} holds more than one line; keep it on one line on the sheet`);
    else if (text.length > max) problems.push(`${at} holds more than ${max} characters; shorten it on the sheet`);
    else {
      sheet[at] = got.value;
      return text;
    }
    return "";
  };

  const texts = blankStandardTexts();
  texts.managed = true;
  texts.expectations = Array.from({ length: EXPECTATION_COUNT }, (_, i) => readText(DASHBOARD_TAB, expectationCell(i + 1), EXPECTATION_MAX, true));
  texts.disclaimer = readText(DASHBOARD_TAB, DISCLAIMER_CELL, DISCLAIMER_MAX, false);
  texts.trackerNotes = {
    log: readText(DAILY_TRACKER_TAB, TRACKER_NOTES_CELL.log, TRACKER_NOTES_MAX, false),
    meals: readText(DAILY_TRACKER_TAB, TRACKER_NOTES_CELL.meals, TRACKER_NOTES_MAX, false),
    activity: readText(DAILY_TRACKER_TAB, TRACKER_NOTES_CELL.activity, TRACKER_NOTES_MAX, false),
  };

  // One overview and one set of note lines are written to all three day tabs, so the tabs must already say the same.
  const dayTabText = (a1: string, max: number, oneLine: boolean): string => {
    const readable = DAY_TABS.flatMap((tab) => {
      const before = problems.length;
      const text = readText(tab, a1, max, oneLine);
      return problems.length === before ? [text] : [];
    });
    if (new Set(readable).size > 1) problems.push(`${DAY_TABS.map((tab) => `${tab}!${a1}`).join(", ")} hold different text; make the three day tabs the same on the sheet (a hidden day tab counts too)`);
    return readable[0] ?? "";
  };
  texts.overview = dayTabText(OVERVIEW_CELL, OVERVIEW_MAX, false);
  texts.noteLines = Array.from({ length: NOTE_LINE_COUNT }, (_, i) => dayTabText(noteLineCell(i + 1), NOTE_LINE_MAX, true));

  // Only a merged box's first cell is read, so anything typed in its other cells (a merge undone on the sheet) would go unseen.
  for (const [tab, a1] of MERGED_HIDDEN_CELLS)
    if (holdsSomething(cellOf(tabs[tab], a1)))
      problems.push(`${tab}!${a1} holds something inside a text box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`);
  return { standardTexts: texts, problems, sheet };
}

/** The cell(s) a plan field path such as "standardTexts.noteLines.3" is written to, as "High Day!H14, Low Day!H14, Refeed Day!H14", or null for any other path. */
export function standardTextsPathCell(path: string): string | null {
  const m = /^standardTexts\.(expectations|noteLines)\.(\d+)$/.exec(path);
  if (m) {
    const n = Number(m[2]) + 1;
    if (m[1] === "expectations") return n <= EXPECTATION_COUNT ? `${DASHBOARD_TAB}!${expectationCell(n)}` : null;
    return n <= NOTE_LINE_COUNT ? DAY_TABS.map((tab) => `${tab}!${noteLineCell(n)}`).join(", ") : null;
  }
  if (path === "standardTexts.disclaimer") return `${DASHBOARD_TAB}!${DISCLAIMER_CELL}`;
  if (path === "standardTexts.overview") return DAY_TABS.map((tab) => `${tab}!${OVERVIEW_CELL}`).join(", ");
  const t = /^standardTexts\.trackerNotes\.(log|meals|activity)$/.exec(path);
  return t ? `${DAILY_TRACKER_TAB}!${TRACKER_NOTES_CELL[t[1] as keyof typeof TRACKER_NOTES_CELL]}` : null;
}

/**
 * Compares the 33 cells the app would write for `plan` (whose standard texts must be managed) with what the sheet
 * holds as typed, so saving the read texts cannot change what the client sees at the next Update sheet. A cell whose
 * "\r\n" line breaks the app would make "\n" reads the same.
 */
export function standardTextsCellDiffs(plan: Plan, sheet: Record<string, string>): SheetCellDiffs {
  const app = planToStandardTextsCells(plan);
  const cells = [...STANDARD_TEXTS_CELL_ADDRESSES].flatMap(([tab, addresses]) => [...addresses].map((a1) => {
    const at = `${tab}!${a1}`;
    return { at, would: app[tab]?.[a1], holds: sheet[at] ?? "" };
  }));
  return cellDiffs(cells, storedText);
}

/** Why read standard texts must not be saved; empty means they may be. */
export const standardTextsSaveRefusals = (input: PartSaveInput): string[] =>
  partSaveRefusals(input, { name: "standard texts", pronoun: "them", cells: "standard texts", problems: "standard texts problem(s) on the sheet", outside: "the standard texts" });
