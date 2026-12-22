import { DIETS, type DayNotes, type DietKey, MAX_MEALS, type Plan, blankDayNotes } from "../plan/types";
import { MEAL_NOTES_MAX, MEAL_WATER_MAX, SENSITIVITIES_MAX } from "../plan/validate";
import { coveredBy, quoted } from "./a1";
import { DAY_NOTES_CELL_ADDRESSES, SENSITIVITIES_CELL, mealNotesCell, mealWaterCell, planToDayNotesCells } from "./day-notes-cells";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";
import { type PartSaveInput, SHEET_READ_FIELDS, type SheetCellDiffs, type SheetReadCell, type SheetReadResponse, type SheetTabRead, cellDiffs, cellOf, gridFrom, holdsSomething, isDateFormat, isOneDecimalFormat, labelsThatDiffer, lostByPlainWrite, partSaveRefusals, tabFromGrids, typedCellValue } from "./sheet-read";

/**
 * Reading the food sensitivities and each meal's notes and water the coach typed by hand on a linked client sheet's
 * three day tabs, so they can be saved as a plan version the app manages. Pure: the caller does the one GET. Nothing
 * here writes anywhere, and every message names cells and counts only, never what a cell holds.
 */

/** The two boxes read on each day tab: the sensitivities with their heading, and the meal blocks' notes and water columns. */
const BOXES = ["M10:P17", "O20:P104"] as const;

/** Six ranges: both boxes on each of the three day tabs. */
export const DAY_NOTES_READ_RANGES: readonly string[] = DIETS.flatMap((diet) => BOXES.map((box) => `${quoted(DAY_TAB[diet])}!${box}`));

export const DAY_NOTES_READ_FIELDS = SHEET_READ_FIELDS;

/** The three day tabs as read, each holding only its two boxes' cells. */
export type DayNotesTabsRead = Record<DietKey, SheetTabRead>;

/** Picks the three day tabs' boxes out of the response. Throws when the read does not hold both boxes of each tab. */
export function dayNotesTabsFromResponse(body: SheetReadResponse): DayNotesTabsRead {
  const tabOf = (diet: DietKey) => tabFromGrids(BOXES.map((box) => gridFrom(body, DAY_TAB[diet], box.split(":")[0])));
  return { high: tabOf("high"), low: tabOf("low"), refeed: tabOf("refeed") };
}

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
export const dayNotesLayoutProblems = (tabs: DayNotesTabsRead): string[] =>
  DIETS.flatMap((diet) => labelsThatDiffer(tabs[diet], LABELS).map((a1) => `${DAY_TAB[diet]}!${a1}`));

/** The cells a merged box covers besides its first: the sensitivities (M11:P17) and each meal's notes (O:P over its first five rows). */
const MERGED_HIDDEN_CELLS: readonly string[] = [
  ...coveredBy(SENSITIVITIES_CELL, "P17"),
  ...Array.from({ length: MAX_MEALS }, (_, i) => coveredBy(mealNotesCell(i + 1), `P${mealFirstRow(i + 1) + 4}`)).flat(),
];

type DayNotesRead = {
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
  const linkFree = (cell: SheetReadCell, at: string, text: string): boolean => {
    const problem = lostByPlainWrite(cell, at, text);
    if (problem !== null) problems.push(problem);
    return problem === null;
  };

  /** A text box (sensitivities or a meal's notes), trimmed as validation stores it; "" when it cannot be taken. A plain number is taken as its text, as supplements do. */
  const readText = (diet: DietKey, a1: string, max: number): string => {
    const cell = cellOf(tabs[diet], a1);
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
    const cell = cellOf(tabs[diet], a1);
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
    if (isDateFormat(format)) problems.push(`${at} is a date or time, not a number of litres; retype it on the sheet as a number in the 0.0 format`);
    // The template formats every water box `0.0`. Supplements and training take a number only when it shows as its plain
    // text, since they write into unformatted cells; here the app writes the number into the template's `0.0` cell
    // (Update sheet sets the value only, so the format stays), so `0.0` is the one format that reads the same. Any other,
    // General or none included, is a box that no longer matches the template: the coach gives it `0.0` again.
    else if (!isOneDecimalFormat(format)) problems.push(`${at} is a number not shown in the template's 0.0 format; give the cell that format on the sheet`);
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
    for (const a1 of MERGED_HIDDEN_CELLS)
      if (holdsSomething(cellOf(tabs[diet], a1)))
        problems.push(`${DAY_TAB[diet]}!${a1} holds something inside a notes box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`);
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

/**
 * Compares the 51 cells the app would write for `plan` (whose day notes must be managed) with what the sheet holds as
 * typed, so saving the read notes cannot change what the client sees at the next Update sheet.
 */
export function dayNotesCellDiffs(plan: Plan, sheet: Record<string, string | number>): SheetCellDiffs {
  const app = planToDayNotesCells(plan);
  return cellDiffs(DIETS.flatMap((diet) => [...DAY_NOTES_CELL_ADDRESSES].map((a1) => {
    const at = `${DAY_TAB[diet]}!${a1}`;
    return { at, would: app[DAY_TAB[diet]]?.[a1], holds: sheet[at] ?? "" };
  })));
}

/** Why read day notes must not be saved; empty means they may be. */
export const dayNotesSaveRefusals = (input: PartSaveInput): string[] =>
  partSaveRefusals(input, { name: "day notes", pronoun: "them", cells: "day notes", problems: "day notes problem(s) on the sheet", outside: "day notes" });
