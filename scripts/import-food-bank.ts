/**
 * Imports the food bank from the coaching workbook into Postgres. The workbook is read at runtime and
 * never committed. Usage:
 *   npx tsx scripts/import-food-bank.ts <workbook.xlsx>           # dry run: prints counts only
 *   DATABASE_URL=... npx tsx scripts/import-food-bank.ts <workbook.xlsx> --write
 */
import postgres from "postgres";
import { postgresUrl } from "../src/db/url";
import { assertSeasoningBlocks } from "../src/lib/foodbank/seasoning";
import { upsertFoods, upsertSeasoningBlocks } from "../src/lib/foodbank/upsert";
import { run } from "./cli";
import { readFoodMenu } from "./food-menu";

async function main() {
  const [path, ...flags] = process.argv.slice(2);
  if (!path) throw new Error("usage: import-food-bank.ts <workbook.xlsx> [--write]");
  const { foods, duplicates, skippedSections, blocks } = await readFoodMenu(path);
  const byCategory = new Map<string, number>();
  for (const f of foods) byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + 1);
  console.log(`parsed ${foods.length} foods`, Object.fromEntries(byCategory));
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

run(main);
