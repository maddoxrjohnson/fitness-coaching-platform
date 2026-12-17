import { MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type Plan, type Supplements, blankSupplements } from "../plan/types";
import { type SheetReadCell, type SheetReadResponse, formattedInPart, gridFromA1, linkBehindText, typedCellValue } from "./sheet-read";
import { cellIndex, quoted } from "./sheet-write";
import { SUPPLEMENT_CELL_ADDRESSES, SUPPLEMENTS_TAB, planToSupplementsTab, supplementCell } from "./supplement-cells";

/**
 * Reading a supplement list the coach typed by hand on a linked client sheet's Supplements tab, so it can be saved as
 * a plan version the app manages. Pure: the caller does the one GET. Nothing here writes anywhere, and every message
 * names cells and counts only, never what a cell holds.
 */

/** The tab's title, headings and fifteen supplement rows, and twelve rows below them that must be empty. */
export const SUPPLEMENTS_READ_RANGE = `${quoted(SUPPLEMENTS_TAB)}!A1:F30`;
const BELOW_FIRST_ROW = 19;
const BELOW_LAST_ROW = 30;

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format, any link or smart chip it carries, and its text's formatting runs. */
export const SUPPLEMENTS_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

export type SupplementsReadCell = SheetReadCell;
export type SupplementsReadResponse = SheetReadResponse;

/** The tab as read: `rows[r][c]` from A1 (rows and cells past the last typed one are left out). */
export type SupplementsTabRead = { rows: readonly (readonly SupplementsReadCell[])[] };

/** Picks the Supplements grid out of the response. Throws when the read does not hold the tab from A1. */
export function supplementsTabFromResponse(body: SupplementsReadResponse): SupplementsTabRead {
  const data = gridFromA1(body, SUPPLEMENTS_TAB);
  return { rows: (data.rowData ?? []).map((r) => r.values ?? []) };
}

const cellAt = (tab: SupplementsTabRead, a1: string): SupplementsReadCell => {
  const { row, column } = cellIndex(a1);
  return tab.rows[row]?.[column] ?? {};
};

const LABELS: Record<string, string> = {
  A1: "SUPPLEMENT PROTOCOL",
  A3: "Supplement",
  B3: "Daily dosage",
  C3: "Timing",
  D3: "With / without food",
  E3: "Notes",
  F3: "Link",
};

/**
 * The cells whose label differs from the template's, as "Supplements!B3": the title and the six column headings.
 * Empty means the rows are where the reader expects them.
 */
export function supplementsLayoutProblems(tab: SupplementsTabRead): string[] {
  const shown = (a1: string) => cellAt(tab, a1).effectiveValue?.stringValue ?? "";
  return Object.entries(LABELS)
    .filter(([a1, label]) => shown(a1).trim() !== label)
    .map(([a1]) => `${SUPPLEMENTS_TAB}!${a1}`);
}

export type SupplementsRead = {
  /** The list as typed on the sheet, `managed` on. Not validated: the caller runs it through `validatePlan`. */
  supplements: Supplements;
  /** Supplement cells the reader cannot take, with why. Any of these means the list must not be saved. */
  problems: string[];
  /** What each of the 90 supplement cells holds as typed ("" when empty or unreadable). */
  sheet: Record<string, string | number>;
  /** How many supplement rows have a name. */
  count: number;
};

/** Reads the supplement cells. Call only when `supplementsLayoutProblems` is empty; otherwise the cells mean something else. */
export function supplementsFromSheet(tab: SupplementsTabRead): SupplementsRead {
  const problems: string[] = [];
  const sheet: Record<string, string | number> = {};
  const read = (a1: string): string => {
    const cell = cellAt(tab, a1);
    const at = `${SUPPLEMENTS_TAB}!${a1}`;
    const got = typedCellValue(cell, at);
    sheet[a1] = "";
    if ("problem" in got) problems.push(got.problem);
    // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
    else if (cell.chipRuns?.length) problems.push(`${at} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`);
    // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to
    // itself, alone or in a sentence, is fine.
    else if (linkBehindText(cell, String(got.value))) problems.push(`${at} holds a link behind other text; type the address itself on the sheet`);
    // The app writes plain text, so bold, a colour or the like on part of it would be lost.
    else if (formattedInPart(cell)) problems.push(`${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`);
    else sheet[a1] = got.value;
    return String(sheet[a1]);
  };

  const supplements = blankSupplements();
  supplements.managed = true;
  for (let i = 0; i < MAX_SUPPLEMENTS; i++) for (const field of SUPPLEMENT_FIELDS) supplements.rows[i][field] = read(supplementCell(i, field));
  // Anything below the table is outside the list; a row inserted on the sheet pushes the last supplement there.
  for (let row = BELOW_FIRST_ROW; row <= BELOW_LAST_ROW; row++)
    for (const column of "ABCDEF") {
      const cell = cellAt(tab, `${column}${row}`);
      if (cell.userEnteredValue !== undefined || cell.chipRuns?.length)
        problems.push(`${SUPPLEMENTS_TAB}!${column}${row} holds something below the ${MAX_SUPPLEMENTS} supplement rows (a row may have been inserted); move it into rows 4 to 18 or clear it`);
    }
  const count = supplements.rows.filter((row) => row.name.trim() !== "").length;
  return { supplements, problems, sheet, count };
}

/** The supplement cell a plan field path such as "supplements.rows.3.dosage" is written to, or null for any other path. */
export function supplementPathCell(path: string): string | null {
  const m = /^supplements\.rows\.(\d+)\.(\w+)$/.exec(path);
  if (!m) return null;
  const field = SUPPLEMENT_FIELDS.find((f) => f === m[2]);
  return field && Number(m[1]) < MAX_SUPPLEMENTS ? supplementCell(Number(m[1]), field) : null;
}

export type SupplementCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /** Cells that would read the same but be stored another way: a number held as text or text as a number, or spaces around the text dropped. */
  sameText: string[];
};

/**
 * Compares the 90 cells the app would write for `plan` (whose supplements must be managed) with what the sheet holds
 * as typed, so saving the read list cannot change what the client sees at the next Update sheet.
 */
export function supplementCellDiffs(plan: Plan, sheet: Record<string, string | number>): SupplementCellDiffs {
  const app = planToSupplementsTab(plan)[SUPPLEMENTS_TAB] ?? {};
  const differ: string[] = [];
  const sameText: string[] = [];
  for (const a1 of SUPPLEMENT_CELL_ADDRESSES) {
    const would = app[a1];
    const holds = sheet[a1] ?? "";
    if (would === holds) continue;
    (would !== undefined && String(holds).trim() === String(would) ? sameText : differ).push(`${SUPPLEMENTS_TAB}!${a1}`);
  }
  return { differ, sameText };
}

/**
 * Why a read supplement list must not be saved; empty means it may be. `otherChanges` is the number of plan fields
 * outside supplements that saving would change (it must be none: the reader only adds the list).
 */
export function supplementsSaveRefusals(input: { read: SupplementsRead; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: SupplementCellDiffs; otherChanges: number }): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push("the client has no saved plan to add the supplement list to");
  if (input.alreadyManaged) refusals.push("the app already manages this client's supplement list (edit it in the plan editor)");
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} supplement cell(s) could not be read`);
  if (!input.valid) refusals.push("the plan with the supplement list does not validate");
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} supplement cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside supplements would change`);
  return refusals;
}
