import { EXERCISE_FIELDS, MAX_EXERCISES, WEEKDAYS, type ExerciseField, type Plan, type Weekday } from "../plan/types";
import type { CellValues } from "./coaching-cells";

export const TRAINING_TAB = "Training Plan";
/** The tab the client logs sets on; it fills its exercise rows from the Training Plan tab, block for block. */
export const LOGBOOK_TAB = "Logbook";

/** Programme name, phase / block and span, above the weekday blocks. */
export const TRAINING_TOP_CELLS = { program: "B10", phase: "B11", span: "E11" } as const;

/** The tab has one block per weekday, Monday first: the first starts at row 13 and each is 13 rows. */
const FIRST_BLOCK_ROW = 13;
export const BLOCK_ROWS = 13;

/** The Logbook has the same seven blocks of 13 rows, the first starting at row 4. */
export const LOGBOOK_FIRST_BLOCK_ROW = 4;
/** A weekday's block without the empty row under it: banner, session or headings, and the nine exercise rows. */
const BLOCK_SHOWN_ROWS = 12;

/** The exercise columns, in the tab's order. */
const COLUMN: Record<ExerciseField, string> = { name: "A", warmupSets: "B", workingSets: "C", repRange: "D", rir: "E", notes: "F" };

/**
 * The columns written as a number when the text is one. Rep range is never among them: its column is formatted as
 * text, and a range such as "8-10" entered as anything else can turn into a date. Names and notes stay text too.
 */
const NUMBER_COLUMNS: ReadonlySet<ExerciseField> = new Set(["warmupSets", "workingSets", "rir"]);

/** The row of a weekday's banner (a formula the app manages); the block's other rows follow it. */
const blockRow = (day: Weekday) => FIRST_BLOCK_ROW + BLOCK_ROWS * WEEKDAYS.indexOf(day);

/** The session name sits under the banner, in column A (the weekday label beside it is a managed formula). */
export const sessionCell = (day: Weekday) => `A${blockRow(day) + 1}`;

/** Exercise row `index` (0 to MAX_EXERCISES - 1) of a weekday: the nine rows start three rows under the banner. */
export const exerciseCell = (day: Weekday, index: number, field: ExerciseField) => `${COLUMN[field]}${blockRow(day) + 3 + index}`;

/**
 * Every programme cell of the Training Plan tab: the three top fields, seven session names and 7 x 9 x 6 exercise
 * cells (388). All are plain typed values in the template; the Logbook reads the exercise rows by formula.
 */
export const TRAINING_CELL_ADDRESSES: ReadonlySet<string> = new Set([
  ...Object.values(TRAINING_TOP_CELLS),
  ...WEEKDAYS.flatMap((day) => [
    sessionCell(day),
    ...Array.from({ length: MAX_EXERCISES }, (_, i) => EXERCISE_FIELDS.map((field) => exerciseCell(day, i, field))).flat(),
  ]),
]);

/** Text that is exactly how a plain, non-negative number prints ("3", "2.5"), so writing the number loses nothing. "08", "2.0" and "1e3" are not. */
export const isPlainNumber = (text: string) => /^\d+(\.\d+)?$/.test(text) && String(Number(text)) === text;

/**
 * The programme cells for a plan, by tab: nothing unless the plan's training is managed by the app (a programme the
 * coach built by hand on the sheet is then left alone). A managed plan gives all 388 cells, an empty field as "" (a
 * true clear), so an exercise taken out of the plan leaves the sheet too.
 */
export function planToTrainingTab(plan: Plan): Record<string, CellValues> {
  const { training } = plan;
  if (!training.managed) return {};
  const cells: CellValues = {
    [TRAINING_TOP_CELLS.program]: training.program,
    [TRAINING_TOP_CELLS.phase]: training.phase,
    [TRAINING_TOP_CELLS.span]: training.span,
  };
  for (const day of WEEKDAYS) {
    cells[sessionCell(day)] = training.days[day].session;
    training.days[day].exercises.forEach((exercise, i) => {
      for (const field of EXERCISE_FIELDS) {
        const text = exercise[field];
        cells[exerciseCell(day, i, field)] = NUMBER_COLUMNS.has(field) && isPlainNumber(text) ? Number(text) : text;
      }
    });
  }
  return { [TRAINING_TAB]: cells };
}

/**
 * The programme cells a set of writes leaves out, as "Training Plan!A1": empty when the writes hold every programme
 * cell as a plain value, or none of them (a plan whose training is not managed). The read-back only looks at written
 * cells, so a programme written in part would leave the rest of the tab as it was, unseen.
 */
export function trainingCellsLeftOut(writes: Record<string, Record<string, unknown>>): string[] {
  const cells = writes[TRAINING_TAB] ?? {};
  const plain = (address: string) => typeof cells[address] === "string" || typeof cells[address] === "number";
  const missing = [...TRAINING_CELL_ADDRESSES].filter((address) => !plain(address));
  return missing.length === TRAINING_CELL_ADDRESSES.size ? [] : missing.map((address) => `${TRAINING_TAB}!${address}`);
}

/** Rows `first` to `last` (1-based, inclusive) of a tab. */
export type RowSpan = { tab: string; first: number; last: number };

/**
 * The rows a client file must show for a plan: for every weekday that trains or holds anything in an exercise slot,
 * its block on the Training Plan tab and its block on the Logbook (the template hides the Saturday and Sunday rows).
 * Nothing unless the plan's training is managed by the app, as with the programme cells. The app only ever shows
 * rows; a block that is no longer used stays as it is.
 */
export function trainingRowsToShow(plan: Plan): RowSpan[] {
  const { training } = plan;
  if (!training.managed) return [];
  return WEEKDAYS.flatMap((day, d) => {
    const used = plan.rotation[day].training === "train" || training.days[day].exercises.some((exercise) => EXERCISE_FIELDS.some((field) => exercise[field] !== ""));
    if (!used) return [];
    const logbook = LOGBOOK_FIRST_BLOCK_ROW + BLOCK_ROWS * d;
    return [
      { tab: TRAINING_TAB, first: blockRow(day), last: blockRow(day) + BLOCK_SHOWN_ROWS - 1 },
      { tab: LOGBOOK_TAB, first: logbook, last: logbook + BLOCK_SHOWN_ROWS - 1 },
    ];
  });
}
