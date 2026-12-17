/**
 * Parses the rows of the workbook's "Coach - Food Menu" sheet into food records.
 * Layout: section title row (text in col A, nothing else), a header row starting with "Food",
 * then one food per row until a blank col A. Columns: A name, B protein, C carbs, D fiber, E fat,
 * F (calories, a formula; ignored), G grams per unit, H unit name, I sodium mg, J potassium mg, K source.
 * Sections without a "Food" header are skipped and reported, except the seasoning and TSP blocks,
 * which seasoning.ts reads.
 */

export type ParsedFood = {
  name: string;
  category: string;
  proteinPer100: number | null;
  carbsPer100: number | null;
  fiberPer100: number | null;
  fatPer100: number | null;
  sodiumMgPer100: number | null;
  potassiumMgPer100: number | null;
  gramsPerUnit: number | null;
  unitName: string | null;
  source: string | null;
};

export type ParseResult = {
  foods: ParsedFood[];
  /** Names dropped because an earlier row had the same name ignoring case (Excel MATCH takes the first). */
  duplicates: string[];
  /** Section titles that had no "Food" table and were not imported. */
  skippedSections: string[];
};

type Cell = string | number | null | undefined;

const text = (v: Cell): string => (v === null || v === undefined ? "" : String(v).trim());

function num(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = text(v);
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const isBlank = (row: readonly Cell[], from: number, to: number) =>
  row.slice(from, to).every((c) => text(c) === "");

function categoryFromTitle(title: string): string {
  return title
    .replace(/\(.*\)/, "")
    .replace(/\bSOURCES?\b/i, "")
    .trim()
    .toLowerCase();
}

export function parseFoodMenuRows(rows: readonly (readonly Cell[])[]): ParseResult {
  const foods: ParsedFood[] = [];
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const skipped: string[] = [];

  let title = "";
  let sectionHadTable = false;
  let inTable = false;

  const closeSection = () => {
    if (title && !sectionHadTable) skipped.push(title);
  };

  for (const row of rows) {
    const a = text(row[0]);
    if (a === "") {
      inTable = false;
      continue;
    }
    if (a.toLowerCase() === "food") {
      inTable = true;
      sectionHadTable = true;
      continue;
    }
    // A text-only row (nothing in B..K) is a section title (or the sheet banner before any table).
    // Inside a table a title must also be all-caps, so a food with no values filled in stays a food.
    if (isBlank(row, 1, 11) && (!inTable || a === a.toUpperCase())) {
      closeSection();
      title = a;
      sectionHadTable = false;
      inTable = false;
      continue;
    }
    if (!inTable) continue;

    const k = a.toLowerCase();
    if (seen.has(k)) {
      duplicates.push(a);
      continue;
    }
    seen.add(k);
    foods.push({
      name: a,
      category: categoryFromTitle(title),
      proteinPer100: num(row[1]),
      carbsPer100: num(row[2]),
      fiberPer100: num(row[3]),
      fatPer100: num(row[4]),
      gramsPerUnit: num(row[6]),
      unitName: text(row[7]) || null,
      sodiumMgPer100: num(row[8]),
      potassiumMgPer100: num(row[9]),
      source: text(row[10]) || null,
    });
  }
  closeSection();
  // The first title is the sheet banner, which never has a table of its own.
  return { foods, duplicates, skippedSections: skipped.filter((s) => !/^(COACH|ADDED SEASONING|TSP OPTIONS)/i.test(s)) };
}
