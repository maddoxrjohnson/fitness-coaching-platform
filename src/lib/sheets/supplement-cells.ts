import { MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type Plan, type SupplementField } from "../plan/types";
import type { CellValues } from "./coaching-cells";
import { isPlainNumber } from "./training-cells";

export const SUPPLEMENTS_TAB = "Supplements";

/** The fifteen supplement rows start under the title, an empty row and the headings. */
const FIRST_ROW = 4;

/** The supplement columns, in the tab's order. */
const COLUMN: Record<SupplementField, string> = { name: "A", dosage: "B", timing: "C", withFood: "D", notes: "E", link: "F" };

/** Supplement row `index` (0 to MAX_SUPPLEMENTS - 1). */
export const supplementCell = (index: number, field: SupplementField) => `${COLUMN[field]}${FIRST_ROW + index}`;

/**
 * Every supplement cell of the Supplements tab, A4:F18 (90). All are plain typed values in the template, and nothing
 * else on the tab or in the file reads them.
 */
export const SUPPLEMENT_CELL_ADDRESSES: ReadonlySet<string> = new Set(
  Array.from({ length: MAX_SUPPLEMENTS }, (_, i) => SUPPLEMENT_FIELDS.map((field) => supplementCell(i, field))).flat(),
);

/**
 * The supplement cells for a plan, by tab: nothing unless the plan's supplements are managed by the app (a list the
 * coach typed by hand on the sheet is then left alone). A managed plan gives all 90 cells, an empty field as "" (a
 * true clear), so a supplement taken out of the plan leaves the sheet too. A dosage that is a plain number is written
 * as one; everything else, a link included, is text.
 */
export function planToSupplementsTab(plan: Plan): Record<string, CellValues> {
  const { supplements } = plan;
  if (!supplements.managed) return {};
  const cells: CellValues = {};
  supplements.rows.forEach((row, i) => {
    for (const field of SUPPLEMENT_FIELDS) {
      const text = row[field];
      cells[supplementCell(i, field)] = field === "dosage" && isPlainNumber(text) ? Number(text) : text;
    }
  });
  return { [SUPPLEMENTS_TAB]: cells };
}

/**
 * The supplement cells a set of writes leaves out, as "Supplements!A4": empty when the writes hold every supplement
 * cell as a plain value, or none of them (a plan whose supplements are not managed). The read-back only looks at
 * written cells, so a list written in part would leave the rest of the tab as it was, unseen.
 */
export function supplementCellsLeftOut(writes: Record<string, Record<string, unknown>>): string[] {
  const cells = writes[SUPPLEMENTS_TAB] ?? {};
  const plain = (address: string) => typeof cells[address] === "string" || typeof cells[address] === "number";
  const missing = [...SUPPLEMENT_CELL_ADDRESSES].filter((address) => !plain(address));
  return missing.length === SUPPLEMENT_CELL_ADDRESSES.size ? [] : missing.map((address) => `${SUPPLEMENTS_TAB}!${address}`);
}
