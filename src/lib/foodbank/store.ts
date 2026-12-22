/** Reads the food bank the plan editor and the sheet writer work from. `upsert.ts` fills it from the workbook. */
import { asc } from "drizzle-orm";
import { foods, seasonings, tspOptions } from "../../db/schema";
import type { Db } from "../../db/types";
import type { Food } from "../nutrition/calc";
import type { SeasoningBlocks } from "./seasoning";

export type BankFood = Food & { category: string | null };

/** The food bank, ordered for pickers. */
export async function listFoods(db: Db): Promise<BankFood[]> {
  const rows = await db.select().from(foods).orderBy(asc(foods.category), asc(foods.name));
  return rows.map((r) => ({
    name: r.name,
    category: r.category,
    proteinPer100: r.proteinPer100,
    carbsPer100: r.carbsPer100,
    fiberPer100: r.fiberPer100,
    fatPer100: r.fatPer100,
    sodiumMgPer100: r.sodiumMgPer100,
    potassiumMgPer100: r.potassiumMgPer100,
    gramsPerUnit: r.gramsPerUnit,
    unitName: r.unitName,
  }));
}

/** The food bank's ADDED SEASONING and TSP OPTIONS blocks, in sheet order (position matters: salt first). */
export async function getSeasoningBlocks(db: Db): Promise<SeasoningBlocks> {
  const [s, t] = await Promise.all([
    db.select().from(seasonings).orderBy(asc(seasonings.position)),
    db.select().from(tspOptions).orderBy(asc(tspOptions.position)),
  ]);
  return {
    seasonings: s.map((r) => ({
      name: r.name,
      sodiumMgPerQuarterTsp: r.sodiumMgPerQuarterTsp,
      potassiumMgPerQuarterTsp: r.potassiumMgPerQuarterTsp,
      source: r.source,
    })),
    tspOptions: t.map((r) => ({ label: r.label, teaspoons: r.teaspoons })),
  };
}
