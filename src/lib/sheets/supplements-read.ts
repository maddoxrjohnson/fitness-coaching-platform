import { MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type Plan, type Supplements, blankSupplements } from "../plan/types";
import { quoted } from "./a1";
import { type PartSaveInput, type SheetCellDiffs, type SheetReadResponse, type SheetTabRead, cellDiffs, cellOf, gridFromA1, holdsSomething, labelsThatDiffer, partSaveRefusals, plainCellValue } from "./sheet-read";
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

/** Picks the Supplements grid out of the response. Throws when the read does not hold the tab from A1. */
export function supplementsTabFromResponse(body: SheetReadResponse): SheetTabRead {
  const data = gridFromA1(body, SUPPLEMENTS_TAB);
  return { rows: (data.rowData ?? []).map((r) => r.values ?? []) };
}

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
export const supplementsLayoutProblems = (tab: SheetTabRead): string[] => labelsThatDiffer(tab, LABELS).map((a1) => `${SUPPLEMENTS_TAB}!${a1}`);

type SupplementsRead = {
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
export function supplementsFromSheet(tab: SheetTabRead): SupplementsRead {
  const problems: string[] = [];
  const sheet: Record<string, string | number> = {};
  const read = (a1: string): string => {
    const got = plainCellValue(cellOf(tab, a1), `${SUPPLEMENTS_TAB}!${a1}`);
    if ("problem" in got) problems.push(got.problem);
    sheet[a1] = "problem" in got ? "" : got.value;
    return String(sheet[a1]);
  };

  const supplements = blankSupplements();
  supplements.managed = true;
  for (let i = 0; i < MAX_SUPPLEMENTS; i++) for (const field of SUPPLEMENT_FIELDS) supplements.rows[i][field] = read(supplementCell(i, field));
  // Anything below the table is outside the list; a row inserted on the sheet pushes the last supplement there.
  for (let row = BELOW_FIRST_ROW; row <= BELOW_LAST_ROW; row++)
    for (const column of "ABCDEF")
      if (holdsSomething(cellOf(tab, `${column}${row}`)))
        problems.push(`${SUPPLEMENTS_TAB}!${column}${row} holds something below the ${MAX_SUPPLEMENTS} supplement rows (a row may have been inserted); move it into rows 4 to 18 or clear it`);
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

/**
 * Compares the 90 cells the app would write for `plan` (whose supplements must be managed) with what the sheet holds
 * as typed, so saving the read list cannot change what the client sees at the next Update sheet.
 */
export function supplementCellDiffs(plan: Plan, sheet: Record<string, string | number>): SheetCellDiffs {
  const app = planToSupplementsTab(plan)[SUPPLEMENTS_TAB] ?? {};
  return cellDiffs([...SUPPLEMENT_CELL_ADDRESSES].map((a1) => ({ at: `${SUPPLEMENTS_TAB}!${a1}`, would: app[a1], holds: sheet[a1] ?? "" })));
}

/** Why a read supplement list must not be saved; empty means it may be. */
export const supplementsSaveRefusals = (input: PartSaveInput): string[] =>
  partSaveRefusals(input, { name: "supplement list", pronoun: "it", cells: "supplement", problems: "supplement cell(s) could not be read", outside: "supplements" });
