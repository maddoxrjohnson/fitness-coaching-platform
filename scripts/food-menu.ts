/** Reads the coaching workbook's food menu for the scripts that need the real food bank. It is never committed. */
import { readSheet } from "read-excel-file/node";
import { parseFoodMenuRows } from "../src/lib/foodbank/parse";
import { parseSeasoningBlocks } from "../src/lib/foodbank/seasoning";

/** The foods, and the seasoning and teaspoon blocks as found (see assertSeasoningBlocks), of the workbook at `path`. */
export async function readFoodMenu(path: string) {
  const sheet = await readSheet(path, "Coach - Food Menu");
  // Normalised to the shapes the parsers take: text, number, or null (formula cells carry no cached value here).
  const rows = sheet.map((row) =>
    Array.from({ length: 11 }, (_, i) => {
      const v = row[i];
      return typeof v === "string" || typeof v === "number" ? v : null;
    }),
  );
  return { ...parseFoodMenuRows(rows), blocks: parseSeasoningBlocks(rows) };
}
