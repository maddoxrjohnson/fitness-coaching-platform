/**
 * Imports the food bank from the coaching workbook into Postgres. The workbook is read at runtime and
 * never committed. Usage:
 *   npx tsx scripts/import-food-bank.ts <workbook.xlsx>           # dry run: prints counts only
 *   DATABASE_URL=... npx tsx scripts/import-food-bank.ts <workbook.xlsx> --write
 */
import { readSheet } from "read-excel-file/node";
import postgres from "postgres";
import { postgresUrl } from "../src/db/url";
import { parseFoodMenuRows } from "../src/lib/foodbank/parse";
import { assertSeasoningBlocks, parseSeasoningBlocks } from "../src/lib/foodbank/seasoning";
import { upsertFoods, upsertSeasoningBlocks } from "../src/lib/foodbank/upsert";
import { printableError } from "../src/lib/sheets/google-api";

const SHEET = "Coach - Food Menu";

async function main() {
  const [path, ...flags] = process.argv.slice(2);
  if (!path) throw new Error("usage: import-food-bank.ts <workbook.xlsx> [--write]");
  const sheet = await readSheet(path, SHEET);
  // Normalise to the shapes the parser takes: text, number, or null (formula cells carry no cached value here).
  const rows = sheet.map((row) =>
    Array.from({ length: 11 }, (_, i) => {
      const v = row[i];
      return typeof v === "string" || typeof v === "number" ? v : null;
    }),
  );

  const { foods, duplicates, skippedSections } = parseFoodMenuRows(rows);
  const byCategory = new Map<string, number>();
  for (const f of foods) byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + 1);
  console.log(`parsed ${foods.length} foods`, Object.fromEntries(byCategory));
  const blocks = parseSeasoningBlocks(rows);
  assertSeasoningBlocks(blocks);
  console.log(`parsed ${blocks.seasonings.length} seasonings, ${blocks.tspOptions.length} teaspoon options`);
  console.log(`duplicates dropped: ${duplicates.length}; sections skipped: ${skippedSections.join(", ") || "none"}`);

  if (!flags.includes("--write")) {
    console.log("dry run: nothing written (pass --write with DATABASE_URL to import)");
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required with --write");
  const sql = postgres(postgresUrl(url));
  try {
    const n = await upsertFoods((t, p) => sql.unsafe(t, p as never[]), foods);
    await upsertSeasoningBlocks((t, p) => sql.unsafe(t, p as never[]), blocks);
    console.log(`upserted ${n} foods, ${blocks.seasonings.length} seasonings, ${blocks.tspOptions.length} teaspoon options`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(printableError(e));
  process.exit(1);
});
