import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { addedNoSaltPotassiumMg, addedSaltSodiumMg, assertSeasoningBlocks, parseSeasoningBlocks, teaspoonsFor } from "./seasoning";
import { upsertSeasoningBlocks } from "./upsert";
import { testPg } from "../../db/test-pg";

const pad = (...cells: (string | number | null)[]) => Array.from({ length: 11 }, (_, i) => cells[i] ?? null);

// Synthetic rows shaped like the workbook's blocks, with made-up values.
const rows = [
  pad("TEST FRUIT SOURCES"),
  pad("Food", "Protein /100g"),
  pad("Test Apple", 0.3),
  pad(),
  pad("ADDED SEASONING   (per 1/4 tsp)"),
  pad("Seasoning", "Sodium (mg) per 1/4 tsp", "Potassium (mg) per 1/4 tsp", null, null, null, null, null, null, null, "Source / database"),
  pad("Test salt", 500, 0, null, null, null, null, null, null, null, "made up"),
  pad("Test substitute", 0, 600, null, null, null, null, null, null, null, null),
  pad(),
  pad("TSP OPTIONS"),
  pad("Amount (tsp)", "Teaspoons (number)"),
  pad("0", 0),
  pad("1/8", 0.125),
  pad("1/4", 0.25),
  pad("1", 1),
  pad(),
];

describe("parseSeasoningBlocks", () => {
  const r = parseSeasoningBlocks(rows);

  it("reads seasonings in row order with their minerals and source", () => {
    expect(r.seasonings).toEqual([
      { name: "Test salt", sodiumMgPerQuarterTsp: 500, potassiumMgPerQuarterTsp: 0, source: "made up" },
      { name: "Test substitute", sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 600, source: null },
    ]);
  });

  it("reads the teaspoon options", () => {
    expect(r.tspOptions.map((o) => [o.label, o.teaspoons])).toEqual([["0", 0], ["1/8", 0.125], ["1/4", 0.25], ["1", 1]]);
  });

  it("returns nothing when the blocks are missing", () => {
    expect(parseSeasoningBlocks([pad("CARB SOURCES")])).toEqual({ seasonings: [], tspOptions: [] });
  });
});

describe("block limits and checks", () => {
  it("keeps only the rows the day tabs read", () => {
    const extra = [
      pad("ADDED SEASONING"), pad("Seasoning", "Na", "K"), pad("a", 1, 1), pad("b", 1, 1), pad("c", 1, 1), pad(),
      pad("TSP OPTIONS"), pad("Amount (tsp)", "n"), ...Array.from({ length: 9 }, (_, i) => pad(String(i), i)),
    ];
    const r = parseSeasoningBlocks(extra);
    expect(r.seasonings.map((s) => s.name)).toEqual(["a", "b"]);
    expect(r.tspOptions).toHaveLength(8);
  });

  it("refuses to import when a block is missing", () => {
    expect(() => assertSeasoningBlocks(parseSeasoningBlocks([pad("CARB SOURCES")]))).toThrow();
    expect(() => assertSeasoningBlocks(parseSeasoningBlocks(rows))).not.toThrow();
  });
});

describe("added salt and no salt minerals", () => {
  const { seasonings, tspOptions } = parseSeasoningBlocks(rows);
  const [salt, noSalt] = seasonings;

  it("scales per 1/4 tsp like the day-tab formula", () => {
    expect(addedSaltSodiumMg(tspOptions, salt, "1/4")).toBe(500);
    expect(addedSaltSodiumMg(tspOptions, salt, "1")).toBe(2000);
    expect(addedNoSaltPotassiumMg(tspOptions, noSalt, "1/8")).toBe(300);
  });

  it("matches the box text case-insensitively without trimming, and treats numbers as text", () => {
    expect(teaspoonsFor(tspOptions, 0)).toBe(0);
    expect(teaspoonsFor(tspOptions, 1)).toBe(1);
    expect(teaspoonsFor(tspOptions, " 1 ")).toBe(0);
  });

  it("adds 0 for unknown or blank values and missing seasonings (IFERROR)", () => {
    expect(addedSaltSodiumMg(tspOptions, salt, "3/4")).toBe(0);
    expect(addedSaltSodiumMg(tspOptions, salt, null)).toBe(0);
    expect(addedSaltSodiumMg(tspOptions, undefined, "1")).toBe(0);
  });

  it("uses only sodium for salt and only potassium for the substitute", () => {
    expect(addedSaltSodiumMg(tspOptions, { sodiumMgPerQuarterTsp: 100, potassiumMgPerQuarterTsp: 999 }, "1/4")).toBe(100);
    expect(addedNoSaltPotassiumMg(tspOptions, { sodiumMgPerQuarterTsp: 999, potassiumMgPerQuarterTsp: 100 }, "1/4")).toBe(100);
  });
});

describe("upsertSeasoningBlocks", () => {
  let db: PGlite;
  const q = (t: string, p: unknown[]) => db.query(t, p);
  beforeAll(async () => {
    db = testPg();
    for (const f of ["0000_init", "0001_checkins", "0002_seasonings"]) {
      for (const s of readFileSync(`drizzle/${f}.sql`, "utf8").split("--> statement-breakpoint")) {
        if (s.trim()) await db.exec(s);
      }
    }
  });

  it("is idempotent, keeps sheet order, updates in place, and drops rows past the end", async () => {
    const blocks = parseSeasoningBlocks(rows);
    await upsertSeasoningBlocks(q, blocks);
    await upsertSeasoningBlocks(q, blocks);
    await upsertSeasoningBlocks(q, {
      seasonings: [{ ...blocks.seasonings[0], name: "Other salt", sodiumMgPerQuarterTsp: 450 }, blocks.seasonings[1]],
      tspOptions: blocks.tspOptions.slice(0, 2),
    });
    const s = await db.query("select position, name, sodium_mg_per_quarter_tsp from seasonings order by position");
    expect(s.rows).toEqual([
      { position: 0, name: "Other salt", sodium_mg_per_quarter_tsp: 450 },
      { position: 1, name: "Test substitute", sodium_mg_per_quarter_tsp: 0 },
    ]);
    const t = await db.query("select label, teaspoons from tsp_options order by position");
    expect(t.rows).toEqual([{ label: "0", teaspoons: 0 }, { label: "1/8", teaspoons: 0.125 }]);
  });
});
