import { MAX_EXERCISES, WEEKDAYS } from "../plan/types";
import { a1 } from "./a1";
import type { RestyleCell, RestyleSheet } from "./restyle-read";
import { RESTYLE_MAP, type Unmapped } from "./restyle-rules";
import type { SheetsRequest } from "./sheet-write";
import { BLOCK_ROWS, LOGBOOK_FIRST_BLOCK_ROW } from "./training-cells";

/** The Logbook laid out for phones: narrower columns, taller exercise rows, wrapped names. Pure. */

/** The one cell field besides `CELL_FORMAT_FIELDS` the plan sets: the Logbook's exercise names wrap. */
export const WRAP_FIELD = "userEnteredFormat.wrapStrategy";

/** Logbook row 5's headers in A5:E5 (case and outer spaces aside); "WEEK 1" and "WEEK 52" head the first and last weeks' columns (G4, MZ4). */
const LOGBOOK_HEADERS = ["#", "exercise", "wu sets", "sets", "reps"];
const LOGBOOK_FROZEN_COLUMNS = 6;
const LOGBOOK_WEEKS = 52;
/** Each week's columns from G: six lbs/reps columns, then a spacer left as it is. */
const LOGBOOK_WEEK_COLUMNS = 7;

/**
 * The Logbook's phone layout (`RESTYLE_MAP.logbook`), or why the tab isn't the shape it is for. Only sizes that
 * differ are set (contiguous runs with the same size in one request), with `pixelSize` alone in the mask, so hidden
 * rows stay hidden; only exercise-name cells not already wrapping get `WRAP_FIELD`. Nothing when all is as approved.
 */
export function logbookLayoutRequests(sheet: RestyleSheet, cells: Map<string, RestyleCell>): SheetsRequest[] | Unmapped {
  const sheetId = sheet.properties.sheetId;
  const value = (at: string) => cells.get(at)?.userEnteredValue;
  const wrong: string[] = [];
  const frozen = sheet.properties.gridProperties?.frozenColumnCount ?? 0;
  if (frozen !== LOGBOOK_FROZEN_COLUMNS) wrong.push(`${frozen} frozen columns, not ${LOGBOOK_FROZEN_COLUMNS}`);
  const headerRow = LOGBOOK_FIRST_BLOCK_ROW + 1;
  if (LOGBOOK_HEADERS.some((h, c) => value(a1(c, headerRow - 1))?.stringValue?.trim().toLowerCase() !== h)) wrong.push(`A${headerRow}:E${headerRow} are not the exercise headings`);
  // The first and last weeks' headings (typed or a formula), so a shifted tab stops before its columns are resized.
  const weekHeading = (n: number) => {
    const at = a1(LOGBOOK_FROZEN_COLUMNS + (n - 1) * LOGBOOK_WEEK_COLUMNS, LOGBOOK_FIRST_BLOCK_ROW - 1);
    const week = value(at);
    if (!new RegExp(`WEEK\\s*${n}(?!\\d)`, "i").test(week?.stringValue ?? week?.formulaValue ?? "")) wrong.push(`${at} is not the WEEK ${n} heading`);
  };
  weekHeading(1);
  weekHeading(LOGBOOK_WEEKS);
  if (wrong.length > 0) return { unmapped: `not laid out as the template (${wrong.join("; ")}), so it can't be narrowed for phones` };

  const sizes = (key: "rowMetadata" | "columnMetadata") => {
    const out = new Map<number, number | undefined>();
    for (const block of sheet.data ?? []) (block[key] ?? []).forEach((m, i) => out.set((key === "rowMetadata" ? (block.startRow ?? 0) : (block.startColumn ?? 0)) + i, m.pixelSize));
    return out;
  };
  const columnSizes = sizes("columnMetadata");
  const rowSizes = sizes("rowMetadata");
  const l = RESTYLE_MAP.logbook;

  const columns: [number, number][] = l.columns.map((px, c) => [c, px]);
  const firstWeek = LOGBOOK_FROZEN_COLUMNS;
  for (let c = firstWeek; c < firstWeek + LOGBOOK_WEEKS * LOGBOOK_WEEK_COLUMNS; c++) if ((c - firstWeek) % LOGBOOK_WEEK_COLUMNS < LOGBOOK_WEEK_COLUMNS - 1) columns.push([c, l.logColumn]);
  // Each block: banner, two heading rows, then the exercise rows (0-based here).
  const exerciseRows = WEEKDAYS.flatMap((_, k) => Array.from({ length: MAX_EXERCISES }, (_, i) => LOGBOOK_FIRST_BLOCK_ROW - 1 + BLOCK_ROWS * k + 3 + i)).filter((r) => rowSizes.has(r));

  /** Contiguous indexes (in order) that need the same thing, as [first, end) runs. */
  const runs = <T>(wanted: [number, T][], needs: (index: number, want: T) => boolean) => {
    const out: { start: number; end: number; want: T }[] = [];
    for (const [index, want] of wanted) {
      if (!needs(index, want)) continue;
      const last = out.at(-1);
      if (last && last.end === index && last.want === want) last.end++;
      else out.push({ start: index, end: index + 1, want });
    }
    return out;
  };
  const resize = (dimension: "COLUMNS" | "ROWS", current: Map<number, number | undefined>, wanted: [number, number][]): SheetsRequest[] =>
    runs(wanted, (i, px) => current.has(i) && current.get(i) !== px).map(({ start, end, want }) => ({
      updateDimensionProperties: { range: { sheetId, dimension, startIndex: start, endIndex: end }, properties: { pixelSize: want }, fields: "pixelSize" },
    }));
  const wraps = runs(exerciseRows.map((r): [number, true] => [r, true]), (r) => cells.get(a1(1, r))?.userEnteredFormat?.wrapStrategy !== "WRAP").map(({ start, end }) => ({
    repeatCell: { range: { sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { wrapStrategy: "WRAP" } }, fields: WRAP_FIELD },
  }));
  return [...resize("COLUMNS", columnSizes, columns), ...resize("ROWS", rowSizes, exerciseRows.map((r) => [r, l.exerciseRow])), ...wraps];
}
