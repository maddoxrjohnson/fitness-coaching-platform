import { DIETS, type DashboardDetails, MAX_KEY_DATES, type Plan, blankDashboard } from "../plan/types";
import { DATE_RANGE, DIVISION_MAX, FREE_MEAL_MAX, HEIGHT_FT_RANGE, HEIGHT_IN_RANGE, KEY_DATE_EVENT_MAX, PREV_STAGE_WEIGHT_RANGE } from "../plan/validate";
import { type ClientContact, DASHBOARD_CELL_ADDRESSES, DASHBOARD_TAB, FREE_MEAL_CELL, keyDateCell, keyEventCell, planToDashboardCells } from "./dashboard-cells";
import { type SheetReadCell, type SheetReadResponse, formattedInPart, gridFrom, linkBehindText, typedCellValue } from "./sheet-read";
import { dateSerial } from "./setup-cells";
import { cellIndex, quoted } from "./sheet-write";

/**
 * Reading the Dashboard details the coach typed by hand on a linked client sheet's Dashboard tab (date of birth,
 * height, previous stage weight, end date, division, key dates and free meals), and checking the name, email and
 * phone there against the client record, so the details can be saved as a plan version the app manages. Pure: the
 * caller does the one GET. Nothing here writes anywhere, and every message names cells and counts only, never what a
 * cell holds (these cells hold personal data).
 */

/** The labels column, the details, the key dates box and the free meal column. */
export const DASHBOARD_READ_RANGE = `${quoted(DASHBOARD_TAB)}!A4:J24`;
const READ_START = "A4";

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format (with its pattern), any link or smart chip it carries, and its text's formatting runs. */
export const DASHBOARD_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type,pattern)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

export type DashboardReadCell = SheetReadCell;
export type DashboardReadResponse = SheetReadResponse;

/** The Dashboard tab as read: `rows[r][c]` from A1, holding only the cells of the read range. */
export type DashboardTabRead = { rows: readonly (readonly DashboardReadCell[])[] };

/** Picks the Dashboard grid out of the response. Throws when the read does not hold the tab from A4. */
export function dashboardTabFromResponse(body: DashboardReadResponse): DashboardTabRead {
  const data = gridFrom(body, DASHBOARD_TAB, READ_START);
  const top = data.startRow ?? 0;
  const left = data.startColumn ?? 0;
  const rows: DashboardReadCell[][] = [];
  (data.rowData ?? []).forEach((row, r) => (row.values ?? []).forEach((cell, c) => ((rows[top + r] ??= [])[left + c] = cell)));
  return { rows };
}

const cellAt = (tab: DashboardTabRead, a1: string): DashboardReadCell => {
  const { row, column } = cellIndex(a1);
  return tab.rows[row]?.[column] ?? {};
};

const LABELS: Record<string, string> = {
  A5: "Name",
  A6: "Email",
  A7: "Phone",
  A8: "DOB (mm/dd/yy)",
  A9: "Height",
  C9: "ft",
  E9: "in",
  A11: "Prev. stage wt (lbs)",
  A16: "End date",
  A17: "Division",
  G11: "KEY DATES",
  G12: "Date",
  H12: "Event",
  J21: "Free meal",
};

/**
 * The cells whose label differs from the template's, as "Dashboard!A8": fourteen labels. Empty means the details are
 * where the reader expects them.
 */
export function dashboardLayoutProblems(tab: DashboardTabRead): string[] {
  const shown = (a1: string) => cellAt(tab, a1).effectiveValue?.stringValue ?? "";
  return Object.entries(LABELS)
    .filter(([a1, label]) => shown(a1).trim() !== label)
    .map(([a1]) => `${DASHBOARD_TAB}!${a1}`);
}

/** The cells a merged box covers besides its first: B5:E8 (one box per row), B11:E11, B16:E17 (one per row) and each key date event's H:J. */
const MERGED_HIDDEN_CELLS: readonly string[] = [
  ...[5, 6, 7, 8, 11, 16, 17].flatMap((row) => [..."CDE"].map((column) => `${column}${row}`)),
  ...Array.from({ length: MAX_KEY_DATES }, (_, i) => [..."IJ"].map((column) => `${column}${13 + i}`)).flat(),
];

const DAY_MS = 86_400_000;
/** A date serial (days from 1899-12-30) as YYYY-MM-DD. Call only with a serial inside `DATE_RANGE`. */
const isoFromSerial = (serial: number) => new Date(Date.UTC(1899, 11, 30) + serial * DAY_MS).toISOString().slice(0, 10);
const SERIAL_RANGE = [dateSerial(DATE_RANGE[0]), dateSerial(DATE_RANGE[1])] as const;

const pad = (n: number) => String(n).padStart(2, "0");
/** Whether year, month and day make a real calendar date (no 02/30). */
const isRealDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** The date of birth texts taken: M/D/YY, MM/DD/YY and MM/DD/YYYY (and their mixes, such as M/DD/YY). */
const DOB_TEXT = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;

/**
 * A date of birth typed as text, as YYYY-MM-DD, or null when it is not one of the forms taken or not a real date. A
 * two-digit year is ambiguous: it is read as 20yy only when that makes the client at least 10 years old on `today`
 * (YYYY-MM-DD), and as 19yy otherwise, which is right for anyone aged 10 to 109. `dobText` writes "MM/DD/YY", so a
 * date read this way is written back as the same text.
 */
export function dobFromText(text: string, today: string): string | null {
  const m = DOB_TEXT.exec(text.trim());
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  let year = Number(m[3]);
  if (m[3].length === 2) {
    // The tenth birthday of a 20yy birth date, compared as ISO text (a 29 Feb birthday sorts just after 28 Feb).
    const tenth = `${2000 + year + 10}-${pad(month)}-${pad(day)}`;
    year += tenth <= today ? 2000 : 1900;
  }
  return isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** The number formats a date cell may have; the template's date cells are DATE. */
const DATE_FORMATS = new Set(["DATE", "TIME", "DATE_TIME"]);
/** The template formats the previous stage weight `0.0`; the app writes the number into it (Update sheet sets the value and clears only the link, so the number format stays). */
const WEIGHT_FORMAT = { type: "NUMBER", pattern: "0.0" };

export type DashboardRead = {
  /** The details as typed on the sheet (text trimmed), `managed` on. Not validated: the caller runs them through `validatePlan`. */
  dashboard: DashboardDetails;
  /** Cells the reader cannot take, with why. Any of these means the details must not be saved. */
  problems: string[];
  /** What each of the 24 Dashboard details cells holds as typed, by A1 address ("" when empty or unreadable). */
  sheet: Record<string, string | number>;
};

/**
 * Reads the Dashboard details cells. `today` (YYYY-MM-DD, the client's date) settles a two-digit year of birth. Call
 * only when `dashboardLayoutProblems` is empty; otherwise the cells mean something else.
 */
export function dashboardFromSheet(tab: DashboardTabRead, today: string): DashboardRead {
  const problems: string[] = [];
  const sheet: Record<string, string | number> = {};
  const atOf = (a1: string) => `${DASHBOARD_TAB}!${a1}`;

  /** False (with the problem noted) when the cell carries a smart chip, a link to anything but its own text, or formatting on part of its text. */
  const linkFree = (cell: DashboardReadCell, a1: string, text: string): boolean => {
    // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
    if (cell.chipRuns?.length) problems.push(`${atOf(a1)} holds a smart chip (a link, date or person shown as a chip); type the value itself on the sheet`);
    // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to
    // itself, alone or in a sentence, is fine, an email address linked as "mailto:" included.
    else if (linkBehindText(cell, text, { mailto: true })) problems.push(`${atOf(a1)} holds a link behind other text; type the address itself on the sheet`);
    // The app writes plain text, so bold, a colour or the like on part of it would be lost.
    else if (formattedInPart(cell)) problems.push(`${atOf(a1)} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`);
    else return true;
    return false;
  };

  /** A text cell, trimmed as validation stores it; "" when it cannot be taken. A plain number is taken as its text. `max` null: no cap (name, email and phone are only compared with the client record). */
  const readText = (a1: string, max: number | null): string => {
    const cell = cellAt(tab, a1);
    const got = typedCellValue(cell, atOf(a1));
    sheet[a1] = "";
    if ("problem" in got) problems.push(got.problem);
    else if (!linkFree(cell, a1, String(got.value))) return "";
    else if (max !== null && String(got.value).trim().length > max) problems.push(`${atOf(a1)} holds more than ${max} characters; shorten it on the sheet`);
    else sheet[a1] = got.value;
    return String(sheet[a1]).trim();
  };

  /**
   * An empty cell, or one holding only spaces (empty to the app, kept as typed so the compare lists it as stored
   * another way): true. Anything else that is not a number: false with the problem noted, or null when it is a
   * number for the caller to take.
   */
  const emptyOrNotNumber = (cell: DashboardReadCell, a1: string, what: string): boolean | null => {
    if (cell.userEnteredValue?.numberValue !== undefined) return null;
    const got = typedCellValue(cell, atOf(a1));
    if ("problem" in got) problems.push(got.problem);
    else if (!linkFree(cell, a1, String(got.value))) return false;
    else if (String(got.value).trim() !== "") problems.push(`${atOf(a1)} holds text, not ${what}; retype it on the sheet`);
    else {
      sheet[a1] = got.value;
      return true;
    }
    return false;
  };

  /**
   * A number cell (height or weight): null when empty or when it cannot be taken. `format` "0.0" asks for the
   * template's `0.0` format, as the day notes' water does; otherwise the number must show as its plain text (a
   * General cell). `whole` asks for a whole number, otherwise at most one decimal.
   */
  const readNumber = (a1: string, [min, max]: readonly [number, number], opts: { whole: boolean; format: "0.0" | null; what: string }): number | null => {
    const cell = cellAt(tab, a1);
    const at = atOf(a1);
    sheet[a1] = "";
    if (emptyOrNotNumber(cell, a1, opts.what) !== null) return null;
    const n = cell.userEnteredValue?.numberValue ?? 0;
    const format = cell.effectiveFormat?.numberFormat;
    if (DATE_FORMATS.has(format?.type ?? "")) problems.push(`${at} is a date or time, not ${opts.what}; retype it on the sheet as a number`);
    else if (opts.format !== null && (format?.type !== WEIGHT_FORMAT.type || format.pattern !== WEIGHT_FORMAT.pattern)) problems.push(`${at} is a number not shown in the template's 0.0 format; give the cell that format on the sheet`);
    else if (opts.format === null && cell.formattedValue !== String(n)) problems.push(`${at} is a number shown through a number format (a percent, fixed decimals or the like); clear the cell's format on the sheet`);
    else if (n < min || n > max) problems.push(`${at} is not ${opts.what} from ${min} to ${max}`);
    else if (opts.whole && !Number.isInteger(n)) problems.push(`${at} is not a whole number; retype it on the sheet`);
    // The 0.0 format rounds what the client sees, so a second decimal would be saved but never shown.
    else if (!opts.whole && Math.round(n * 10) / 10 !== n) problems.push(`${at} has more than one decimal; retype it on the sheet with one decimal`);
    else if (linkFree(cell, a1, String(n))) {
      sheet[a1] = n;
      return n;
    }
    return null;
  };

  /** A number that is a whole-day date in a date-formatted cell, as YYYY-MM-DD; null with the problem noted otherwise. */
  const dateOf = (cell: DashboardReadCell, a1: string, n: number): string | null => {
    const at = atOf(a1);
    if (cell.effectiveFormat?.numberFormat?.type !== "DATE") problems.push(`${at} is not a date (a number, a time or a date with a time); retype it on the sheet as a date`);
    else if (!Number.isInteger(n)) problems.push(`${at} holds a date with a time of day; retype it on the sheet as a date alone`);
    else if (n < SERIAL_RANGE[0] || n > SERIAL_RANGE[1]) problems.push(`${at} is a date outside 1900 to 2100; retype it on the sheet`);
    else if (linkFree(cell, a1, String(n))) {
      sheet[a1] = n;
      return isoFromSerial(n);
    }
    return null;
  };

  /** A date cell (end date or a key date): a whole-day date, or empty; anything else is refused. */
  const readDate = (a1: string): string | null => {
    const cell = cellAt(tab, a1);
    sheet[a1] = "";
    if (emptyOrNotNumber(cell, a1, "a date") !== null) return null;
    return dateOf(cell, a1, cell.userEnteredValue?.numberValue ?? 0);
  };

  /** The date of birth: text as M/D/YY, MM/DD/YY or MM/DD/YYYY, or a whole-day date (Sheets turns a date typed into a General cell into one). */
  const readDob = (a1: string): string | null => {
    const cell = cellAt(tab, a1);
    const at = atOf(a1);
    sheet[a1] = "";
    const n = cell.userEnteredValue?.numberValue;
    if (n !== undefined) {
      const iso = dateOf(cell, a1, n);
      if (iso === null) return null;
      // Sheets settles a two-digit year typed into a General cell with its own window ("03/01/25" becomes 2025), so a
      // date that makes the client under 10 may have the wrong century: refused, as the text rule would read it as 19yy.
      if (`${Number(iso.slice(0, 4)) + 10}${iso.slice(4)}` > today) {
        sheet[a1] = "";
        problems.push(`${at} is a date of birth that makes the client under 10, so the year of birth is ambiguous; type it with four digits on the sheet`);
        return null;
      }
      return iso;
    }
    const got = typedCellValue(cell, at);
    if ("problem" in got) problems.push(got.problem);
    else if (!linkFree(cell, a1, String(got.value))) return null;
    else if (String(got.value).trim() === "") sheet[a1] = got.value;
    else {
      const iso = dobFromText(String(got.value), today);
      if (iso === null) problems.push(`${at} is not a date of birth as MM/DD/YY; retype it on the sheet`);
      else {
        sheet[a1] = got.value;
        return iso;
      }
    }
    return null;
  };

  // Name, email and phone come from the client record; they are read only to be compared with it.
  for (const a1 of ["B5", "B6", "B7"]) readText(a1, null);
  const dashboard = blankDashboard();
  dashboard.managed = true;
  dashboard.dob = readDob("B8");
  dashboard.heightFt = readNumber("B9", HEIGHT_FT_RANGE, { whole: true, format: null, what: "a number of feet" });
  dashboard.heightIn = readNumber("D9", HEIGHT_IN_RANGE, { whole: false, format: null, what: "a number of inches" });
  dashboard.prevStageWeight = readNumber("B11", PREV_STAGE_WEIGHT_RANGE, { whole: false, format: "0.0", what: "a weight in lbs" });
  dashboard.endDate = readDate("B16");
  dashboard.division = readText("B17", DIVISION_MAX);
  for (let n = 1; n <= MAX_KEY_DATES; n++) dashboard.keyDates[n - 1] = { date: readDate(keyDateCell(n)), event: readText(keyEventCell(n), KEY_DATE_EVENT_MAX) };
  // All three, a hidden third day's included: the app writes the free meal for each day type as stored.
  for (const diet of DIETS) dashboard.freeMeal[diet] = readText(FREE_MEAL_CELL[diet], FREE_MEAL_MAX);
  // Only a merged box's first cell is read, so anything typed in its other cells (a merge undone on the sheet) would go unseen.
  for (const a1 of MERGED_HIDDEN_CELLS) {
    const cell = cellAt(tab, a1);
    if (cell.userEnteredValue !== undefined || cell.chipRuns?.length)
      problems.push(`${atOf(a1)} holds something inside a details box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`);
  }
  return { dashboard, problems, sheet };
}

const PATH_CELL: Record<string, string> = {
  "dashboard.dob": "B8",
  "dashboard.heightFt": "B9",
  "dashboard.heightIn": "D9",
  "dashboard.prevStageWeight": "B11",
  "dashboard.endDate": "B16",
  "dashboard.division": "B17",
  ...Object.fromEntries(Array.from({ length: MAX_KEY_DATES }, (_, i) => [[`dashboard.keyDates.${i}.date`, keyDateCell(i + 1)], [`dashboard.keyDates.${i}.event`, keyEventCell(i + 1)]]).flat()),
  ...Object.fromEntries(DIETS.map((diet) => [`dashboard.freeMeal.${diet}`, FREE_MEAL_CELL[diet]])),
};

/** The cell a plan field path such as "dashboard.keyDates.2.event" is written to, as "Dashboard!H15", or null for any other path. */
export function dashboardPathCell(path: string): string | null {
  const a1 = PATH_CELL[path];
  return a1 === undefined ? null : `${DASHBOARD_TAB}!${a1}`;
}

/**
 * Name, email and phone as the contact form stores them (`validateContact`): trimmed, the name's runs of spaces made
 * one and the email lowercased. The compare cleans the sheet's text and the client record's value the same way, so a
 * difference the form would have cleaned away (spaces, an email's capitals) reads the same.
 */
const CONTACT_CLEAN: Record<string, (s: string) => string> = {
  B5: (s) => s.trim().replace(/\s+/g, " "),
  // A case-only difference reads the same; Update sheet then writes the record's email, which the contact form lowercases.
  B6: (s) => s.trim().toLowerCase(),
  B7: (s) => s.trim(),
};

export type DashboardCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /**
   * Cells that would read the same but be stored another way: a number held as text, spaces around the text dropped,
   * a contact detail that differs from the record only as the contact form cleans it, or a date of birth stored as a
   * date or in another text form.
   */
  sameText: string[];
  /**
   * Name, email or phone cells the sheet leaves blank where the client record has the detail: Update sheet fills them
   * in, which adds to what the client sees rather than changing it, so they do not stop a save.
   */
  filled: string[];
};

/**
 * Compares the 24 cells the app would write for `plan` (whose Dashboard details must be managed) and the client
 * record's `contact` with what the sheet holds as typed (`read.sheet`, and the date of birth as `read.dashboard.dob`),
 * so saving the read details cannot change what the client sees at the next Update sheet. A name, email or phone that
 * differs from the record counts as a change: the record is what Update sheet writes.
 */
export function dashboardCellDiffs(plan: Plan, contact: ClientContact, read: Pick<DashboardRead, "dashboard" | "sheet" | "problems">): DashboardCellDiffs {
  const app = planToDashboardCells(plan, contact)[DASHBOARD_TAB] ?? {};
  const differ: string[] = [];
  const sameText: string[] = [];
  const filled: string[] = [];
  for (const a1 of DASHBOARD_CELL_ADDRESSES) {
    const would = app[a1];
    const holds = read.sheet[a1] ?? "";
    if (would === holds) continue;
    // A cell the reader could not take (a formula, a chip, a link behind other text...) reads as "" too, but is not empty.
    const unread = read.problems.some((p) => p.startsWith(`${DASHBOARD_TAB}!${a1} `));
    if (CONTACT_CLEAN[a1] && !unread && String(holds).trim() === "" && would !== undefined && String(would).trim() !== "") {
      filled.push(`${DASHBOARD_TAB}!${a1}`);
      continue;
    }
    let same = would !== undefined && String(holds).trim() === String(would);
    const clean = CONTACT_CLEAN[a1];
    if (clean && would !== undefined) same = clean(String(holds)) === clean(String(would));
    // Dates of birth compare by the date: the app writes "MM/DD/YY" text, and the sheet may hold a date or "M/D/YYYY".
    if (a1 === "B8" && would !== undefined && plan.dashboard.dob !== null) same = plan.dashboard.dob === read.dashboard.dob;
    (same ? sameText : differ).push(`${DASHBOARD_TAB}!${a1}`);
  }
  return { differ, sameText, filled };
}

/**
 * Why read Dashboard details must not be saved; empty means they may be. `otherChanges` is the number of plan fields
 * outside the Dashboard details that saving would change (it must be none: the reader only adds the details).
 */
export function dashboardSaveRefusals(input: { read: DashboardRead; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: DashboardCellDiffs; otherChanges: number }): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push("the client has no saved plan to add the Dashboard details to");
  if (input.alreadyManaged) refusals.push("the app already manages this client's Dashboard details (edit them in the plan editor)");
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} Dashboard details problem(s) on the sheet`);
  if (!input.valid) refusals.push("the plan with the Dashboard details does not validate");
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} Dashboard details cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside the Dashboard details would change`);
  return refusals;
}
