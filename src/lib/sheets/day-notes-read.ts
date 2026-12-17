import { DIETS, type DayNotes, type DietKey, MAX_MEALS, type Plan, blankDayNotes } from "../plan/types";
import { MEAL_NOTES_MAX, MEAL_WATER_MAX, SENSITIVITIES_MAX } from "../plan/validate";
import { DAY_NOTES_CELL_ADDRESSES, SENSITIVITIES_CELL, mealNotesCell, mealWaterCell, planToDayNotesCells } from "./day-notes-cells";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";
import { type SheetReadCell, type SheetReadResponse, formattedInPart, gridFrom, linkBehindText, typedCellValue } from "./sheet-read";
import { cellIndex, quoted } from "./sheet-write";

/**
 * Reading the food sensitivities and each meal's notes and water the coach typed by hand on a linked client sheet's
 * three day tabs, so they can be saved as a plan version the app manages. Pure: the caller does the one GET. Nothing
 * here writes anywhere, and every message names cells and counts only, never what a cell holds.
 */

/** The two boxes read on each day tab: the sensitivities with their heading, and the meal blocks' notes and water columns. */
const BOXES = ["M10:P17", "O20:P104"] as const;

/** Six ranges: both boxes on each of the three day tabs. */
export const DAY_NOTES_READ_RANGES: readonly string[] = DIETS.flatMap((diet) => BOXES.map((box) => `${quoted(DAY_TAB[diet])}!${box}`));

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format (with its pattern), any link or smart chip it carries, and its text's formatting runs. */
export const DAY_NOTES_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type,pattern)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

export type DayNotesReadCell = SheetReadCell;
export type DayNotesReadResponse = SheetReadResponse;

/** One day tab as read: `rows[r][c]` from A1, holding only the two boxes' cells (anything else is left out). */
export type DayNotesTabRead = { rows: readonly (readonly DayNotesReadCell[])[] };
export type DayNotesTabsRead = Record<DietKey, DayNotesTabRead>;

/** Picks the three day tabs' boxes out of the response. Throws when the read does not hold both boxes of each tab. */
export function dayNotesTabsFromResponse(body: DayNotesReadResponse): DayNotesTabsRead {
  const tabOf = (diet: DietKey): DayNotesTabRead => {
    const rows: DayNotesReadCell[][] = [];
    for (const box of BOXES) {
      const data = gridFrom(body, DAY_TAB[diet], box.split(":")[0]);
      const top = data.startRow ?? 0;
      const left = data.startColumn ?? 0;
      (data.rowData ?? []).forEach((row, r) => (row.values ?? []).forEach((cell, c) => ((rows[top + r] ??= [])[left + c] = cell)));
    }
    return { rows };
  };
  return { high: tabOf("high"), low: tabOf("low"), refeed: tabOf("refeed") };
}

const cellAt = (tab: DayNotesTabRead, a1: string): DayNotesReadCell => {
  const { row, column } = cellIndex(a1);
  return tab.rows[row]?.[column] ?? {};
};

/** The same on every day tab: the sensitivities heading, the notes heading over meal 1 only, and each meal's water label left of its water box. */
const LABELS: Record<string, string> = {
  M10: "FOOD SENSITIVITIES",
  O20: "NOTES",
  ...Object.fromEntries(Array.from({ length: MAX_MEALS }, (_, i) => [mealWaterCell(i + 1).replace(/^P/, "O"), "WATER (L)"])),
};

/**
 * The cells whose label differs from the template's, as "High Day!O26": ten labels on each day tab. Empty means the
 * boxes are where the reader expects them.
 */
export function dayNotesLayoutProblems(tabs: DayNotesTabsRead): string[] {
  return DIETS.flatMap((diet) => {
    const shown = (a1: string) => cellAt(tabs[diet], a1).effectiveValue?.stringValue ?? "";
    return Object.entries(LABELS)
      .filter(([a1, label]) => shown(a1).trim() !== label)
      .map(([a1]) => `${DAY_TAB[diet]}!${a1}`);
  });
}

/**
 * The template formats every water box `0.0`. Supplements and training take a number only when it shows as its plain
 * text, since they write into unformatted cells; here the app writes the number into the template's `0.0` cell (Update
 * sheet sets the value only, so the format stays), so `0.0` is the one format that reads the same. Any other format,
 * General or none included, is refused as a box that no longer matches the template: the coach gives it `0.0` again.
 */
const WATER_FORMAT = { type: "NUMBER", pattern: "0.0" };
const DATE_FORMATS = new Set(["DATE", "TIME", "DATE_TIME"]);

/** The cells a merged box covers besides its first: the sensitivities (M11:P17) and each meal's notes (O:P over its first five rows). */
const MERGED_HIDDEN_CELLS: readonly string[] = [
  ...Array.from({ length: 7 }, (_, r) => [..."MNOP"].map((column) => `${column}${11 + r}`)).flat(),
  ...Array.from({ length: MAX_MEALS }, (_, i) => Array.from({ length: 5 }, (_, r) => [..."OP"].map((column) => `${column}${mealFirstRow(i + 1) + r}`)).flat()).flat(),
].filter((a1) => a1 !== SENSITIVITIES_CELL && !Array.from({ length: MAX_MEALS }, (_, i) => mealNotesCell(i + 1)).includes(a1));

export type DayNotesRead = {
  /** The notes as typed on the sheet (text trimmed), `managed` on. Not validated: the caller runs them through `validatePlan`. */
  dayNotes: DayNotes;
  /** Cells the reader cannot take, with why, and sensitivities that differ between the tabs. Any of these means the notes must not be saved. */
  problems: string[];
  /** What each of the 51 day notes cells holds as typed, by "High Day!M11" ("" when empty or unreadable). */
  sheet: Record<string, string | number>;
};

/** Reads the day notes cells. Call only when `dayNotesLayoutProblems` is empty; otherwise the cells mean something else. */
export function dayNotesFromSheet(tabs: DayNotesTabsRead): DayNotesRead {
  const problems: string[] = [];
  const sheet: Record<string, string | number> = {};

  /** False (with the problem noted) when the cell carries a smart chip, a link to anything but its own text, or formatting on part of its text. */
  const linkFree = (cell: DayNotesReadCell, at: string, text: string): boolean => {
    // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
    if (cell.chipRuns?.length) problems.push(`${at} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`);
    // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to
    // itself, alone or in a sentence, is fine.
    else if (linkBehindText(cell, text)) problems.push(`${at} holds a link behind other text; type the address itself on the sheet`);
    // The app writes plain text, so bold, a colour or the like on part of it would be lost.
    else if (formattedInPart(cell)) problems.push(`${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`);
    else return true;
    return false;
  };

  /** A text box (sensitivities or a meal's notes), trimmed as validation stores it; "" when it cannot be taken. A plain number is taken as its text, as supplements do. */
  const readText = (diet: DietKey, a1: string, max: number): string => {
    const cell = cellAt(tabs[diet], a1);
    const at = `${DAY_TAB[diet]}!${a1}`;
    const got = typedCellValue(cell, at);
    sheet[at] = "";
    if ("problem" in got) problems.push(got.problem);
    else if (!linkFree(cell, at, String(got.value))) return "";
    else if (String(got.value).trim().length > max) problems.push(`${at} holds more than ${max} characters; shorten it on the sheet`);
    else sheet[at] = got.value;
    return String(sheet[at]).trim();
  };

  /** A water box: a number of litres in the template's `0.0` format, or null when empty or when it cannot be taken. */
  const readWater = (diet: DietKey, a1: string): number | null => {
    const cell = cellAt(tabs[diet], a1);
    const at = `${DAY_TAB[diet]}!${a1}`;
    sheet[at] = "";
    const litres = cell.userEnteredValue?.numberValue;
    if (litres === undefined) {
      const got = typedCellValue(cell, at);
      if ("problem" in got) problems.push(got.problem);
      else if (!linkFree(cell, at, String(got.value))) return null;
      else if (String(got.value).trim() !== "") problems.push(`${at} holds text, not a number of litres; type a number from 0 to ${MEAL_WATER_MAX} on the sheet`);
      // Only spaces: empty to the app, kept as typed so the compare lists it as stored another way.
      else sheet[at] = got.value;
      return null;
    }
    const format = cell.effectiveFormat?.numberFormat;
    if (DATE_FORMATS.has(format?.type ?? "")) problems.push(`${at} is a date or time, not a number of litres; retype it on the sheet as a number in the 0.0 format`);
    else if (format?.type !== WATER_FORMAT.type || format.pattern !== WATER_FORMAT.pattern) problems.push(`${at} is a number not shown in the template's 0.0 format; give the cell that format on the sheet`);
    else if (litres < 0 || litres > MEAL_WATER_MAX) problems.push(`${at} is not a number of litres from 0 to ${MEAL_WATER_MAX}`);
    // The 0.0 format rounds what the client sees, so a second decimal would be saved but never shown.
    else if (Math.round(litres * 10) / 10 !== litres) problems.push(`${at} has more decimals than its 0.0 format shows; retype it on the sheet with one decimal`);
    else if (linkFree(cell, at, String(litres))) {
      sheet[at] = litres;
      return litres;
    }
    return null;
  };

  const dayNotes = blankDayNotes();
  dayNotes.managed = true;
  // One sensitivities text is written to all three tabs, so they must already say the same.
  const sensitivities = DIETS.map((diet) => {
    const before = problems.length;
    const text = readText(diet, SENSITIVITIES_CELL, SENSITIVITIES_MAX);
    return { text, readable: problems.length === before };
  });
  const readable = sensitivities.filter((s) => s.readable);
  if (new Set(readable.map((s) => s.text)).size > 1)
    problems.push(`${DIETS.map((diet) => `${DAY_TAB[diet]}!${SENSITIVITIES_CELL}`).join(", ")} hold different food sensitivities; make the three the same on the sheet`);
  dayNotes.sensitivities = readable[0]?.text ?? "";
  // Meals past the day's meal count are read too: Update sheet would clear them, which the cell compare then shows.
  for (const diet of DIETS)
    for (let n = 1; n <= MAX_MEALS; n++)
      dayNotes.meals[diet][n - 1] = { notes: readText(diet, mealNotesCell(n), MEAL_NOTES_MAX), water: readWater(diet, mealWaterCell(n)) };
  // Only a merged box's first cell is read, so anything typed in its other cells (a merge undone on the sheet) would go unseen.
  for (const diet of DIETS)
    for (const a1 of MERGED_HIDDEN_CELLS) {
      const cell = cellAt(tabs[diet], a1);
      if (cell.userEnteredValue !== undefined || cell.chipRuns?.length)
        problems.push(`${DAY_TAB[diet]}!${a1} holds something inside a notes box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`);
    }
  return { dayNotes, problems, sheet };
}

/** The cell(s) a plan field path such as "dayNotes.meals.low.2.water" is written to, as "Low Day!P48", or null for any other path. */
export function dayNotesPathCell(path: string): string | null {
  if (path === "dayNotes.sensitivities") return DIETS.map((diet) => `${DAY_TAB[diet]}!${SENSITIVITIES_CELL}`).join(", ");
  const m = /^dayNotes\.meals\.(\w+)\.(\d+)\.(notes|water)$/.exec(path);
  const diet = DIETS.find((d) => d === m?.[1]);
  if (!m || !diet || Number(m[2]) >= MAX_MEALS) return null;
  const n = Number(m[2]) + 1;
  return `${DAY_TAB[diet]}!${m[3] === "notes" ? mealNotesCell(n) : mealWaterCell(n)}`;
}

export type DayNotesCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /** Cells that would read the same but be stored another way: a number held as text, or spaces around the text dropped. */
  sameText: string[];
};

/**
 * Compares the 51 cells the app would write for `plan` (whose day notes must be managed) with what the sheet holds as
 * typed, so saving the read notes cannot change what the client sees at the next Update sheet.
 */
export function dayNotesCellDiffs(plan: Plan, sheet: Record<string, string | number>): DayNotesCellDiffs {
  const app = planToDayNotesCells(plan);
  const differ: string[] = [];
  const sameText: string[] = [];
  for (const diet of DIETS)
    for (const a1 of DAY_NOTES_CELL_ADDRESSES) {
      const at = `${DAY_TAB[diet]}!${a1}`;
      const would = app[DAY_TAB[diet]]?.[a1];
      const holds = sheet[at] ?? "";
      if (would === holds) continue;
      (would !== undefined && String(holds).trim() === String(would) ? sameText : differ).push(at);
    }
  return { differ, sameText };
}

/**
 * Why read day notes must not be saved; empty means they may be. `otherChanges` is the number of plan fields outside
 * day notes that saving would change (it must be none: the reader only adds the notes).
 */
export function dayNotesSaveRefusals(input: { read: DayNotesRead; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: DayNotesCellDiffs; otherChanges: number }): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push("the client has no saved plan to add the day notes to");
  if (input.alreadyManaged) refusals.push("the app already manages this client's day notes (edit them in the plan editor)");
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} day notes problem(s) on the sheet`);
  if (!input.valid) refusals.push("the plan with the day notes does not validate");
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} day notes cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside day notes would change`);
  return refusals;
}
