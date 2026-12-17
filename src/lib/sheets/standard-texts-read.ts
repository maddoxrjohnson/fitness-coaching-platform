import { DIETS, EXPECTATION_COUNT, NOTE_LINE_COUNT, type Plan, type StandardTexts, blankStandardTexts } from "../plan/types";
import { DISCLAIMER_MAX, EXPECTATION_MAX, NOTE_LINE_MAX, OVERVIEW_MAX, TRACKER_NOTES_MAX } from "../plan/validate";
import { DASHBOARD_TAB } from "./dashboard-cells";
import { DAY_TAB } from "./day-tab-cells";
import { type SheetReadCell, type SheetReadResponse, formattedInPart, gridFrom, linkBehindText, typedCellValue } from "./sheet-read";
import { cellIndex, quoted } from "./sheet-write";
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

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format, any link or smart chip it carries, and its text's formatting runs. */
export const STANDARD_TEXTS_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type,pattern)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

export type StandardTextsReadCell = SheetReadCell;
export type StandardTextsReadResponse = SheetReadResponse;

/** One tab as read: `rows[r][c]` from A1, holding only its box's cells. */
export type StandardTextsTabRead = { rows: readonly (readonly StandardTextsReadCell[])[] };
/** The five tabs as read, by tab title. */
export type StandardTextsTabsRead = Record<string, StandardTextsTabRead>;

/** Picks the five tabs' boxes out of the response. Throws when the read does not hold each tab's box. */
export function standardTextsTabsFromResponse(body: StandardTextsReadResponse): StandardTextsTabsRead {
  const tabs: Record<string, StandardTextsTabRead> = {};
  for (const [tab, box] of BOXES) {
    const data = gridFrom(body, tab, box.split(":")[0]);
    const top = data.startRow ?? 0;
    const left = data.startColumn ?? 0;
    const rows: StandardTextsReadCell[][] = [];
    (data.rowData ?? []).forEach((row, r) => (row.values ?? []).forEach((cell, c) => ((rows[top + r] ??= [])[left + c] = cell)));
    tabs[tab] = { rows };
  }
  return tabs;
}

const cellAt = (tabs: StandardTextsTabsRead, tab: string, a1: string): StandardTextsReadCell => {
  const { row, column } = cellIndex(a1);
  return tabs[tab]?.rows[row]?.[column] ?? {};
};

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
  return LABELS.filter(([tab, a1, label]) => (cellAt(tabs, tab, a1).effectiveValue?.stringValue ?? "").trim() !== label).map(([tab, a1]) => `${tab}!${a1}`);
}

/** Every cell of `from:to` (same-sheet A1 corners) but its first. */
const coveredBy = (from: string, to: string): string[] => {
  const a = cellIndex(from);
  const b = cellIndex(to);
  const cells: string[] = [];
  for (let r = a.row; r <= b.row; r++)
    for (let c = a.column; c <= b.column; c++) if (r !== a.row || c !== a.column) cells.push(`${String.fromCharCode(65 + c)}${r + 1}`);
  return cells;
};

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

export type StandardTextsRead = {
  /** The texts as typed on the sheet (line breaks as "\n", trimmed), `managed` on. Not validated: the caller runs them through `validatePlan`. */
  standardTexts: StandardTexts;
  /** Cells the reader cannot take, with why, and day-tab cells that differ between the tabs. Any of these means the texts must not be saved. */
  problems: string[];
  /** What each of the 33 standard texts cells holds as typed, by "Dashboard!B32" ("" when empty or unreadable). */
  sheet: Record<string, string>;
};

/** Reads the standard texts cells. Call only when `standardTextsLayoutProblems` is empty; otherwise the cells mean something else. */
export function standardTextsFromSheet(tabs: StandardTextsTabsRead): StandardTextsRead {
  const problems: string[] = [];
  const sheet: Record<string, string> = {};

  /** One box's text, line breaks normalised and trimmed as validation stores it; "" when it cannot be taken. */
  const readText = (tab: string, a1: string, max: number, oneLine: boolean): string => {
    const cell = cellAt(tabs, tab, a1);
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
    const text = got.value.replace(/\r\n?/g, "\n").trim();
    // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
    if (cell.chipRuns?.length) problems.push(`${at} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`);
    // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to itself is fine.
    else if (linkBehindText(cell, got.value)) problems.push(`${at} holds a link behind other text; type the address itself on the sheet`);
    // The app writes plain text, so bold, a colour or the like on part of it would be lost.
    else if (formattedInPart(cell)) problems.push(`${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`);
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
  for (const [tab, a1] of MERGED_HIDDEN_CELLS) {
    const cell = cellAt(tabs, tab, a1);
    if (cell.userEnteredValue !== undefined || cell.chipRuns?.length)
      problems.push(`${tab}!${a1} holds something inside a text box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`);
  }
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

export type StandardTextsCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /** Cells that would read the same but be stored another way: spaces around the text dropped, or "\r\n" line breaks made "\n". */
  sameText: string[];
};

/**
 * Compares the 33 cells the app would write for `plan` (whose standard texts must be managed) with what the sheet
 * holds as typed, so saving the read texts cannot change what the client sees at the next Update sheet.
 */
export function standardTextsCellDiffs(plan: Plan, sheet: Record<string, string>): StandardTextsCellDiffs {
  const app = planToStandardTextsCells(plan);
  const differ: string[] = [];
  const sameText: string[] = [];
  for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES)
    for (const a1 of addresses) {
      const at = `${tab}!${a1}`;
      const would = app[tab]?.[a1];
      const holds = sheet[at] ?? "";
      if (would === holds) continue;
      (would !== undefined && holds.replace(/\r\n?/g, "\n").trim() === String(would) ? sameText : differ).push(at);
    }
  return { differ, sameText };
}

/**
 * Why read standard texts must not be saved; empty means they may be. `otherChanges` is the number of plan fields
 * outside the standard texts that saving would change (it must be none: the reader only adds the texts).
 */
export function standardTextsSaveRefusals(input: { read: StandardTextsRead; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: StandardTextsCellDiffs; otherChanges: number }): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push("the client has no saved plan to add the standard texts to");
  if (input.alreadyManaged) refusals.push("the app already manages this client's standard texts (edit them in the plan editor)");
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} standard texts problem(s) on the sheet`);
  if (!input.valid) refusals.push("the plan with the standard texts does not validate");
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} standard texts cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside the standard texts would change`);
  return refusals;
}
