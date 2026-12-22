import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { ParsedFood } from "./parse";
import { getSeasoningBlocks, listFoods } from "./store";
import { upsertFoods, upsertSeasoningBlocks } from "./upsert";

const pg = testPg();
const db = drizzle(pg, { schema });
const query = (text: string, params: unknown[]) => pg.query(text, params);

const food = (name: string, category: string): ParsedFood => ({
  name,
  category,
  proteinPer100: 9,
  carbsPer100: 49.5,
  fiberPer100: 2.7,
  fatPer100: null,
  sodiumMgPer100: 491,
  potassiumMgPer100: 115,
  gramsPerUnit: 30,
  unitName: "slice",
  source: "made up",
});

beforeAll(async () => {
  await applyMigrations((sql) => pg.exec(sql));
});

describe("listFoods", () => {
  it("gives the foods by category, then name, without what the pickers and the plan math do not use", async () => {
    await upsertFoods(query, [food("Test Turkey", "protein"), food("Test Rice", "carb"), food("Test Bread", "carb")]);
    const foods = await listFoods(db);
    expect(foods.map((f) => f.name)).toEqual(["Test Bread", "Test Rice", "Test Turkey"]);
    const { source, ...kept } = food("Test Bread", "carb");
    expect(source).toBe("made up");
    expect(foods[0]).toEqual(kept);
  });
});

describe("getSeasoningBlocks", () => {
  it("gives back the blocks as imported, in sheet order", async () => {
    const blocks = {
      seasonings: [
        { name: "Test salt", sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0, source: null },
        { name: "A substitute", sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640, source: "made up" },
      ],
      tspOptions: [
        { label: "1/4", teaspoons: 0.25 },
        { label: "0", teaspoons: 0 },
      ],
    };
    await upsertSeasoningBlocks(query, blocks);
    expect(await getSeasoningBlocks(db)).toEqual(blocks);
  });
});
