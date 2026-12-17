/**
 * Golden test, step 1: builds sample plans from the real food bank (read from the workbook at runtime, never
 * committed) and writes what the app would put in a client file, split into the inputs a coach or client types
 * and the values the app resolves itself. Step 2 (`golden_compare.py`) types the inputs into a copy of the
 * template, lets LibreOffice recalculate it with the template's own formulas, and compares. Usage:
 *   npx tsx scripts/golden-plans.ts <template.xlsx> <out-dir>      (out-dir must be outside the repo)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSheet } from "read-excel-file/node";
import { parseFoodMenuRows } from "../src/lib/foodbank/parse";
import { assertSeasoningBlocks, parseSeasoningBlocks, seasoningSetOf } from "../src/lib/foodbank/seasoning";
import { buildFoodBank } from "../src/lib/nutrition/calc";
import { INTRA_FOOD, SLOTS, SLOT_CATEGORY, emptyPlan, type Plan } from "../src/lib/plan/types";
import { planToCoachingCells } from "../src/lib/sheets/coaching-cells";
import { BLOCK_ROWS, DAY_TAB, FIRST_MEAL_ROW, intraRow, mealFirstRow, planToDayTabs } from "../src/lib/sheets/day-tab-cells";
import { dayTotals, intraTotals, mealTotals } from "../src/lib/plan/totals";
import { computeRow } from "../src/lib/nutrition/calc";
import { DIETS } from "../src/lib/plan/types";

/** A small deterministic generator, so a failing plan can be rebuilt from its number. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const samplePlan = (seed: number, foodsByCategory: Map<string, string[]>, labels: string[]): Plan => {
  const r = rng(seed);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const p = emptyPlan();
  for (const d of ["high", "low", "refeed"] as const) {
    p.targets[d].meals = 3 + Math.floor(r() * 4);
    p.targets[d].intraOn = r() < 0.7;
    p.targets[d].intraCarbs = Math.round(r() * 60);
    for (const meal of p.meals[d]) {
      for (const slot of SLOTS) {
        if (r() < 0.25) continue; // leave some slots empty
        meal[slot] = { food: pick(foodsByCategory.get(SLOT_CATEGORY[slot]) ?? [""]), amount: Math.round(r() * 3000) / 10 };
      }
      meal.salt = pick(labels);
      meal.noSalt = pick(labels);
    }
  }
  p.intra = { afterMeal: 1 + Math.floor(r() * 3), salt: pick(labels), noSalt: pick(labels) };
  return p;
};

async function main() {
  const [path, outDir] = process.argv.slice(2);
  if (!path || !outDir) throw new Error("usage: golden-plans.ts <template.xlsx> <out-dir>");
  const sheet = await readSheet(path, "Coach - Food Menu");
  const rows = sheet.map((row) => Array.from({ length: 11 }, (_, i) => (typeof row[i] === "string" || typeof row[i] === "number" ? row[i] : null)));
  const { foods } = parseFoodMenuRows(rows);
  const blocks = parseSeasoningBlocks(rows);
  assertSeasoningBlocks(blocks);
  const bank = buildFoodBank(foods);
  const seasoning = seasoningSetOf(blocks);
  const byCategory = new Map<string, string[]>();
  for (const f of foods) byCategory.set(f.category, [...(byCategory.get(f.category) ?? []), f.name]);
  if (!bank.has(INTRA_FOOD.toLowerCase())) console.warn(`note: the food bank has no "${INTRA_FOOD}"`);
  const labels = seasoning.tspOptions.map((o) => o.label);

  const cases = [1, 2, 3, 4, 5, 6].map((seed) => {
    const plan = samplePlan(seed, byCategory, labels);
    const inputs: Record<string, Record<string, string | number | null>> = { Coaching: { ...planToCoachingCells(plan) } };
    const expected: Record<string, Record<string, string | number>> = {};
    for (const [tab, cells] of Object.entries(planToDayTabs(plan, bank, seasoning))) {
      inputs[tab] = {};
      expected[tab] = {};
      for (const [addr, v] of Object.entries(cells)) {
        const col = addr[0];
        const row = Number(addr.slice(1));
        const rel = (row - FIRST_MEAL_ROW) % BLOCK_ROWS;
        const isInput = col === "C" || col === "D" || col === "P";
        if (isInput) inputs[tab][addr] = v === "" ? null : v;
        else expected[tab][addr] = v;
        void rel;
      }
    }
    // Values the client file keeps as formulas (CALS in F, the other meal totals in N, the day TOTAL row 7). The
    // template computes them from the cells above; the app's own totals must agree.
    for (const day of DIETS) {
      const out = expected[DAY_TAB[day]];
      const used = plan.targets[day].meals;
      for (let n = 1; n <= used; n++) {
        const meal = plan.meals[day][n - 1];
        const first = mealFirstRow(n);
        SLOTS.forEach((slot, i) => {
          out[`F${first + i}`] = computeRow(bank, meal[slot].food || (slot === "veg" ? "Vegetable of choice" : ""), meal[slot].food ? meal[slot].amount : 0).calories;
        });
        const t = mealTotals(meal, bank, seasoning);
        [t.calories, t.protein, t.carbs, t.fat, t.fiber].forEach((v, i) => (out[`N${first + i}`] = v));
      }
      const m = intraTotals(plan, day, bank, seasoning);
      out[`F${intraRow(plan.intra.afterMeal)}`] = m.protein * 4 + m.carbs * 4 + m.fat * 9;
      const d = dayTotals(plan, day, bank, seasoning);
      ["calories", "protein", "carbs", "fat", "fiber", "sodiumMg", "potassiumMg"].forEach((k, i) => (out[`${"FGHIJKL"[i]}7`] = d[k as keyof typeof d] as number));
    }
    return { seed, inputs, expected };
  });

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "cases.json"), JSON.stringify({ dayTabs: Object.values(DAY_TAB), cases }));
  console.log(`wrote ${cases.length} cases to ${outDir}/cases.json`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
