/** A cell of the Food Menu sheet as the workbook reader gives it. */
export type Cell = string | number | null | undefined;

export const text = (v: Cell): string => (v === null || v === undefined ? "" : String(v).trim());

/** The cell's number, numeric text included; null when it is blank or holds other text. */
export function num(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = text(v);
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
