import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { parseFoodMenuRows } from "./parse";
import { upsertFoods } from "./upsert";
import { testPg } from "../../db/test-pg";

// Synthetic sheet shaped like the workbook's Food Menu.
const rows: (string | number | null)[][] = [
  ["COACH - FOOD MENU (values per 100 g)", null, null, null, null, null, null, null, null, null, null],
  [],
  ["CARB SOURCES", null, null, null, null, null, null, null, null, null, null],
  ["Food", "Protein /100g", "Carbs /100g", "Fiber /100g", "Fat /100g", "Cals", "Grams per unit", "Unit", "Na", "K", "Source"],
  ["Test Rice", 2.7, 28.2, 0.4, 0.3, "=formula", null, null, 1, 35, "made up"],
  ["Test Bread", 9, "49.5", 2.7, 3.2, null, 30, "slice", 491, 115, null],
  ["TEST RICE", 1, 1, 1, 1, null, null, null, 1, 1, null], // duplicate ignoring case
  [],
  ["PROTEIN SOURCES", null, null, null, null, null, null, null, null, null, null],
  ["Food", "Protein /100g", "Carbs /100g", "Fiber /100g", "Fat /100g"],
  ["Test Chicken", 31, 0, 0, 3.6, null, null, null, 74, 256, null],
  [],
  ["ADDED SEASONING (per 1/4 tsp)", null, null, null, null],
  ["Salt", null, null, null, null, null, null, null, 575, null, null],
  [],
  ["MYSTERY BLOCK", null, null, null, null],
];

describe("parseFoodMenuRows", () => {
  const r = parseFoodMenuRows(rows);

  it("reads foods from each table with the section as category", () => {
    expect(r.foods.map((f) => [f.name, f.category])).toEqual([
      ["Test Rice", "carb"],
      ["Test Bread", "carb"],
      ["Test Chicken", "protein"],
    ]);
  });

  it("maps columns, coerces numeric text, and treats blanks as null", () => {
    const bread = r.foods[1];
    expect(bread).toMatchObject({ proteinPer100: 9, carbsPer100: 49.5, gramsPerUnit: 30, unitName: "slice", sodiumMgPer100: 491 });
    expect(r.foods[0].gramsPerUnit).toBeNull();
    expect(r.foods[0].unitName).toBeNull();
  });

  it("keeps the first of case-insensitive duplicates and reports the rest", () => {
    expect(r.duplicates).toEqual(["TEST RICE"]);
    expect(r.foods[0].proteinPer100).toBe(2.7);
  });

  it("skips and reports sections without a Food table", () => {
    expect(r.skippedSections).toEqual(["MYSTERY BLOCK"]);
    expect(r.foods.find((f) => f.name === "Salt")).toBeUndefined();
  });
});

describe("upsertFoods", () => {
  let db: PGlite;
  const q = (t: string, p: unknown[]) => db.query(t, p);
  const count = async () => Number((await db.query<{ n: string }>("select count(*) n from foods")).rows[0].n);

  beforeAll(async () => {
    db = testPg();
    for (const s of readFileSync("drizzle/0000_init.sql", "utf8").split("--> statement-breakpoint")) {
      if (s.trim()) await db.exec(s);
    }
  });

  it("inserts, is idempotent, and updates edited values in place", async () => {
    const { foods } = parseFoodMenuRows(rows);
    await upsertFoods(q, foods);
    await upsertFoods(q, foods);
    expect(await count()).toBe(3);

    await upsertFoods(q, [{ ...foods[0], proteinPer100: 3.1, name: "test rice" }]);
    expect(await count()).toBe(3);
    const r = await db.query<{ name: string; protein_per_100: number }>(
      "select name, protein_per_100 from foods where lower(name) = 'test rice'",
    );
    expect(r.rows).toEqual([{ name: "test rice", protein_per_100: 3.1 }]);
  });
});

describe("parseFoodMenuRows edge cases", () => {
  it("keeps a mixed-case food with no values as a food, not a section title", () => {
    const r = parseFoodMenuRows([
      ["CARB SOURCES"],
      ["Food", "Protein /100g", "Carbs /100g", "Fiber /100g", "Fat /100g"],
      ["Placeholder Food"],
      ["Test Oats", 13, 68, 10, 6.5],
    ]);
    expect(r.foods.map((f) => f.name)).toEqual(["Placeholder Food", "Test Oats"]);
    expect(r.foods[0].proteinPer100).toBeNull();
  });
});
