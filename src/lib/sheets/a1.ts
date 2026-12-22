/** Cells and blocks by their A1 names. */

/** The letters of a 1-based column, e.g. 27 is "AA". */
export function columnLetters(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** The A1 name of a zero-based column and row, e.g. (14, 13) is "O14". */
export const a1 = (column: number, row: number) => `${columnLetters(column + 1)}${row + 1}`;

/** Zero-based column and row of an A1 cell such as "O14". */
export function cellIndex(cell: string): { column: number; row: number } {
  const m = /^([A-Z]+)([1-9]\d*)$/.exec(cell);
  if (!m) throw new Error(`not an A1 cell: ${cell}`);
  return { column: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, row: Number(m[2]) - 1 };
}

/** An A1 range such as "C21:C108" (or one cell) on a tab, as a Sheets API GridRange (zero-based, end exclusive). */
export function gridRange(sheetId: number, range: string): { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number } {
  const [from, to = from] = range.split(":").map(cellIndex);
  return { sheetId, startRowIndex: from.row, endRowIndex: to.row + 1, startColumnIndex: from.column, endColumnIndex: to.column + 1 };
}

/** Whether an A1 cell lies inside a bounded A1 range such as "C21:C108". */
export function inRange(cell: string, range: string): boolean {
  const at = cellIndex(cell);
  const [from, to] = range.split(":").map(cellIndex);
  return at.column >= from.column && at.column <= to.column && at.row >= from.row && at.row <= to.row;
}

/** The cells of the block `from:to` (its A1 corners) besides its first, row by row: what a merged box there covers. */
export function coveredBy(from: string, to: string): string[] {
  const a = cellIndex(from);
  const b = cellIndex(to);
  const cells: string[] = [];
  for (let row = a.row; row <= b.row; row++)
    for (let column = a.column; column <= b.column; column++) if (row !== a.row || column !== a.column) cells.push(a1(column, row));
  return cells;
}

/** A tab name quoted for an A1 range. */
export const quoted = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

/** A block of cells, 1-based and inclusive; an open end (whole column or row) is Infinity. */
export type Rect = { c1: number; r1: number; c2: number; r2: number };

/** A block as A1 text ("A1", "B2:C9", "D:D", "3:3", "A2:A"). */
export function rectA1({ c1, r1, c2, r2 }: Rect): string {
  const col = (c: number) => (Number.isFinite(c) ? columnLetters(c) : "");
  const row = (r: number) => (Number.isFinite(r) ? String(r) : "");
  if (c1 === 1 && r1 === 1 && !Number.isFinite(c2) && !Number.isFinite(r2)) return "the whole tab";
  if (c1 === 1 && !Number.isFinite(c2)) return `${r1}:${row(r2)}`;
  if (r1 === 1 && !Number.isFinite(r2)) return `${col(c1)}:${col(c2)}`;
  if (c1 === c2 && r1 === r2) return `${col(c1)}${r1}`;
  return `${col(c1)}${r1}:${col(c2)}${row(r2)}`;
}

/** A Sheets API GridRange (zero-based, end exclusive, missing bounds open) as a Rect. */
export function gridRangeRect(g: { startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number }): Rect {
  return { r1: (g.startRowIndex ?? 0) + 1, r2: g.endRowIndex ?? Infinity, c1: (g.startColumnIndex ?? 0) + 1, c2: g.endColumnIndex ?? Infinity };
}

/** A tab's cells as a `spreadsheets.get` returns them: blocks of rows, each from its own first row and column. */
type CellBlock<Cell> = { startRow?: number; startColumn?: number; rowData?: { values?: Cell[] }[] };

/** Visits every cell read for one tab (its `data`), row by row, with its A1 name and zero-based row and column. */
export function forEachCell<Cell>(data: readonly CellBlock<Cell>[] | undefined, visit: (cell: Cell, at: string, row: number, column: number) => void): void {
  for (const block of data ?? []) {
    (block.rowData ?? []).forEach((rowData, i) => {
      (rowData.values ?? []).forEach((cell, j) => {
        const row = (block.startRow ?? 0) + i;
        const column = (block.startColumn ?? 0) + j;
        visit(cell, a1(column, row), row, column);
      });
    });
  }
}
