import type { ParsedFood } from "./parse";
import type { SeasoningBlocks } from "./seasoning";

/** Minimal query function so the same code runs on postgres.js in production and PGlite in tests. */
export type Query = (text: string, params: unknown[]) => Promise<unknown>;

const UPSERT = `
insert into foods (name, category, protein_per_100, carbs_per_100, fiber_per_100, fat_per_100,
                   sodium_mg_per_100, potassium_mg_per_100, grams_per_unit, unit_name, source)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
on conflict (lower(name)) do update set
  name = excluded.name, category = excluded.category,
  protein_per_100 = excluded.protein_per_100, carbs_per_100 = excluded.carbs_per_100,
  fiber_per_100 = excluded.fiber_per_100, fat_per_100 = excluded.fat_per_100,
  sodium_mg_per_100 = excluded.sodium_mg_per_100, potassium_mg_per_100 = excluded.potassium_mg_per_100,
  grams_per_unit = excluded.grams_per_unit, unit_name = excluded.unit_name, source = excluded.source`;

/** Idempotent: re-running with the same foods changes nothing; edited values are updated in place. */
export async function upsertFoods(query: Query, foods: readonly ParsedFood[]): Promise<number> {
  for (const f of foods) {
    await query(UPSERT, [
      f.name, f.category, f.proteinPer100, f.carbsPer100, f.fiberPer100, f.fatPer100,
      f.sodiumMgPer100, f.potassiumMgPer100, f.gramsPerUnit, f.unitName, f.source,
    ]);
  }
  return foods.length;
}

const UPSERT_SEASONING = `
insert into seasonings (position, name, sodium_mg_per_quarter_tsp, potassium_mg_per_quarter_tsp, source)
values ($1,$2,$3,$4,$5)
on conflict (position) do update set
  name = excluded.name, sodium_mg_per_quarter_tsp = excluded.sodium_mg_per_quarter_tsp,
  potassium_mg_per_quarter_tsp = excluded.potassium_mg_per_quarter_tsp, source = excluded.source`;

const UPSERT_TSP = `
insert into tsp_options (position, label, teaspoons) values ($1,$2,$3)
on conflict (position) do update set label = excluded.label, teaspoons = excluded.teaspoons`;

/** Idempotent. Rows are keyed by sheet position, and positions past the end are removed so a shorter block leaves no stale rows. */
export async function upsertSeasoningBlocks(query: Query, blocks: SeasoningBlocks): Promise<void> {
  for (const [i, s] of blocks.seasonings.entries()) {
    await query(UPSERT_SEASONING, [i, s.name, s.sodiumMgPerQuarterTsp, s.potassiumMgPerQuarterTsp, s.source]);
  }
  await query("delete from seasonings where position >= $1", [blocks.seasonings.length]);
  for (const [i, o] of blocks.tspOptions.entries()) await query(UPSERT_TSP, [i, o.label, o.teaspoons]);
  await query("delete from tsp_options where position >= $1", [blocks.tspOptions.length]);
}
