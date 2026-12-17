import { EXERCISE_FIELDS, MAX_EXERCISES, WEEKDAYS, type Plan, type Training, type Weekday, blankTraining } from "../plan/types";
import { type SheetReadCell, type SheetReadResponse, formattedInPart, gridFromA1, linkBehindText, typedCellValue } from "./sheet-read";
import { cellIndex, quoted } from "./sheet-write";
import { TRAINING_CELL_ADDRESSES, TRAINING_TAB, TRAINING_TOP_CELLS, exerciseCell, planToTrainingTab, sessionCell, trainingRowsToShow } from "./training-cells";

/**
 * Reading a programme the coach built by hand on a linked client sheet's Training Plan tab, so it can be saved as a
 * plan version the app manages. Pure: the caller does the one GET. Nothing here writes anywhere, and every message
 * names cells and counts only, never what a cell holds.
 */

/** The tab's programme area: the top fields and the seven weekday blocks (Sunday's last exercise row is 102). */
export const TRAINING_READ_RANGE = `${quoted(TRAINING_TAB)}!A1:F102`;
const READ_ROWS = 102;

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format, any link or smart chip it carries, its text's formatting runs, and which rows are hidden. */
export const TRAINING_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowMetadata(hiddenByUser),rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

export type TrainingReadCell = SheetReadCell;
export type TrainingReadResponse = SheetReadResponse;

/** The tab as read: `rows[r][c]` from A1 (rows and cells past the last typed one are left out), and each row's hidden flag. */
export type TrainingTabRead = { rows: readonly (readonly TrainingReadCell[])[]; hidden: readonly boolean[] };

/** Picks the Training Plan grid out of the response. Throws when the read does not hold the tab from A1, or says nothing about its rows. */
export function trainingTabFromResponse(body: TrainingReadResponse): TrainingTabRead {
  const data = gridFromA1(body, TRAINING_TAB);
  if ((data.rowMetadata ?? []).length < READ_ROWS) throw new Error(`the read did not say which ${TRAINING_TAB} rows are hidden`);
  return { rows: (data.rowData ?? []).map((r) => r.values ?? []), hidden: (data.rowMetadata ?? []).map((m) => m.hiddenByUser === true) };
}

const cellAt = (tab: TrainingTabRead, a1: string): TrainingReadCell => {
  const { row, column } = cellIndex(a1);
  return tab.rows[row]?.[column] ?? {};
};

const DAY_NAME: Record<Weekday, string> = { mon: "MONDAY", tue: "TUESDAY", wed: "WEDNESDAY", thu: "THURSDAY", fri: "FRIDAY", sat: "SATURDAY", sun: "SUNDAY" };
const HEADINGS = ["Exercise", "Warmup Sets", "Working Sets", "Rep Range", "RIR", "Notes"];
const TOP_LABELS: Record<string, string> = { A1: "TRAINING PLAN", A10: "Program:", A11: "Phase / Block:", D11: "Span" };

const rowOf = (a1: string) => cellIndex(a1).row + 1;
const column = (index: number) => String.fromCharCode(65 + index);

/**
 * The cells whose label differs from the template's, as "Training Plan!A15": the top labels, each weekday's banner
 * (it must start "DAY n  —  WEEKDAY", whatever it says about rest) and its six column headings. Empty means the
 * blocks are where the reader expects them.
 */
export function trainingLayoutProblems(tab: TrainingTabRead): string[] {
  const shown = (a1: string) => cellAt(tab, a1).effectiveValue?.stringValue ?? "";
  const problems: string[] = [];
  for (const [a1, label] of Object.entries(TOP_LABELS)) if (shown(a1).trim() !== label) problems.push(`${TRAINING_TAB}!${a1}`);
  WEEKDAYS.forEach((day, d) => {
    const session = rowOf(sessionCell(day));
    if (!shown(`A${session - 1}`).startsWith(`DAY ${d + 1}  —  ${DAY_NAME[day]}`)) problems.push(`${TRAINING_TAB}!A${session - 1}`);
    HEADINGS.forEach((label, c) => {
      if (shown(`${column(c)}${session + 1}`).trim() !== label) problems.push(`${TRAINING_TAB}!${column(c)}${session + 1}`);
    });
  });
  return problems;
}

export type TrainingRead = {
  /** The programme as typed on the sheet, `managed` on. Not validated: the caller runs it through `validatePlan`. */
  training: Training;
  /** Programme cells the reader cannot take, with why. Any of these means the programme must not be saved. */
  problems: string[];
  /** What each of the 388 programme cells holds as typed ("" when empty or unreadable). */
  sheet: Record<string, string | number>;
  /** Per weekday: how many exercise rows have a name, and whether the session has a name. */
  counts: Record<Weekday, { exercises: number; session: boolean }>;
};

/** Reads the programme cells. Call only when `trainingLayoutProblems` is empty; otherwise the cells mean something else. */
export function trainingFromSheet(tab: TrainingTabRead): TrainingRead {
  const problems: string[] = [];
  const sheet: Record<string, string | number> = {};
  const read = (a1: string): string => {
    const cell = cellAt(tab, a1);
    const at = `${TRAINING_TAB}!${a1}`;
    const got = typedCellValue(cell, at);
    sheet[a1] = "";
    if ("problem" in got) problems.push(got.problem);
    // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
    else if (cell.chipRuns?.length) problems.push(`${at} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`);
    // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to itself,
    // alone or in a sentence (a form video in a note), is fine.
    else if (linkBehindText(cell, String(got.value))) problems.push(`${at} holds a link behind other text; type the address itself on the sheet`);
    // The app writes plain text, so bold, a colour or the like on part of it would be lost.
    else if (formattedInPart(cell)) problems.push(`${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`);
    else sheet[a1] = got.value;
    return String(sheet[a1]);
  };

  const training = blankTraining();
  training.managed = true;
  training.program = read(TRAINING_TOP_CELLS.program);
  training.phase = read(TRAINING_TOP_CELLS.phase);
  training.span = read(TRAINING_TOP_CELLS.span);
  const counts = {} as TrainingRead["counts"];
  for (const day of WEEKDAYS) {
    training.days[day].session = read(sessionCell(day));
    for (let i = 0; i < MAX_EXERCISES; i++) for (const field of EXERCISE_FIELDS) training.days[day].exercises[i][field] = read(exerciseCell(day, i, field));
    counts[day] = { exercises: training.days[day].exercises.filter((e) => e.name.trim() !== "").length, session: training.days[day].session.trim() !== "" };
  }
  return { training, problems, sheet, counts };
}

/** The programme cell a plan field path such as "training.days.mon.exercises.3.repRange" is written to, or null for any other path. */
export function trainingPathCell(path: string): string | null {
  const top = /^training\.(program|phase|span)$/.exec(path);
  if (top) return TRAINING_TOP_CELLS[top[1] as keyof typeof TRAINING_TOP_CELLS];
  const m = /^training\.days\.(\w+)\.(?:(session)|exercises\.(\d+)\.(\w+))$/.exec(path);
  if (!m || !(WEEKDAYS as readonly string[]).includes(m[1])) return null;
  const day = m[1] as Weekday;
  if (m[2]) return sessionCell(day);
  const field = EXERCISE_FIELDS.find((f) => f === m[4]);
  return field && Number(m[3]) < MAX_EXERCISES ? exerciseCell(day, Number(m[3]), field) : null;
}

export type TrainingCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /** Cells that would read the same but be stored another way: a number held as text or text as a number, or spaces around the text dropped. */
  sameText: string[];
};

/**
 * Compares the 388 cells the app would write for `plan` (whose training must be managed) with what the sheet holds
 * as typed, so saving the read programme cannot change what the client sees at the next Update sheet.
 */
export function trainingCellDiffs(plan: Plan, sheet: Record<string, string | number>): TrainingCellDiffs {
  const app = planToTrainingTab(plan)[TRAINING_TAB] ?? {};
  const differ: string[] = [];
  const sameText: string[] = [];
  for (const a1 of TRAINING_CELL_ADDRESSES) {
    const would = app[a1];
    const holds = sheet[a1] ?? "";
    if (would === holds) continue;
    (would !== undefined && String(holds).trim() === String(would) ? sameText : differ).push(`${TRAINING_TAB}!${a1}`);
  }
  return { differ, sameText };
}

/** The Training Plan blocks a managed `plan` shows that are hidden on the sheet now, as "rows 80-91": Update sheet will show them. */
export function hiddenBlocksToShow(plan: Plan, tab: TrainingTabRead): string[] {
  return trainingRowsToShow(plan)
    .filter(({ tab: name, first, last }) => name === TRAINING_TAB && tab.hidden.slice(first - 1, last).some(Boolean))
    .map(({ first, last }) => `rows ${first}-${last}`);
}

/**
 * Why a read programme must not be saved; empty means it may be. `otherChanges` is the number of plan fields outside
 * training that saving would change (it must be none: the reader only adds the programme).
 */
export function trainingSaveRefusals(input: { read: TrainingRead; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: TrainingCellDiffs; otherChanges: number }): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push("the client has no saved plan to add the programme to");
  if (input.alreadyManaged) refusals.push("the app already manages this client's programme (edit it in the plan editor)");
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} programme cell(s) could not be read`);
  if (!input.valid) refusals.push("the plan with the programme does not validate");
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} programme cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside training would change`);
  return refusals;
}
