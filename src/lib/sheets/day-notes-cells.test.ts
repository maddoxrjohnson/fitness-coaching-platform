import { describe, expect, it } from "vitest";
import { buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Plan, DIETS, emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { checkClientFileWrites, mergeValueCells, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { DAY_NOTES_CELL_ADDRESSES, dayNotesCellsLeftOut, mealNotesCell, mealWaterCell, planToDayNotesCells } from "./day-notes-cells";
import { DAY_TAB, planToDayTabs } from "./day-tab-cells";
import { assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { applyCellWrites } from "./test-grid";

const bank = buildFoodBank([]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};
const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-09-07", showDate: null, contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
const NOW = new Date("2026-11-11T15:00:00Z");
const DAY_TABS = DIETS.map((d) => DAY_TAB[d]);

/** Fictional managed day notes: three meals on the high day, with notes and water past the count that must be cleared. */
function managedPlan(): Plan {
  const p = emptyPlan();
  p.targets.high.meals = 3;
  p.meals.high[0].carb1 = { food: "Test oats", amount: 80 };
  p.dayNotes.managed = true;
  p.dayNotes.sensitivities = "Test sensitivity";
  p.dayNotes.meals.high[0] = { notes: "Test note", water: 0.5 };
  p.dayNotes.meals.high[2] = { notes: "", water: 1 };
  p.dayNotes.meals.high[3] = { notes: "Test note past the count", water: 2 };
  p.dayNotes.meals.low[1] = { notes: "Test low note", water: null };
  return p;
}

describe("day notes cell addresses", () => {
  it("are M11 and each meal's notes anchor and water box, 17 per day tab", () => {
    expect(DAY_NOTES_CELL_ADDRESSES.size).toBe(17);
    expect(new Set(DAY_NOTES_CELL_ADDRESSES)).toEqual(
      new Set(["M11", "O21", "O32", "O43", "O54", "O65", "O76", "O87", "O98", "P26", "P37", "P48", "P59", "P70", "P81", "P92", "P103"]),
    );
    expect([mealNotesCell(1), mealWaterCell(1), mealNotesCell(8), mealWaterCell(8)]).toEqual(["O21", "P26", "O98", "P103"]);
  });

  it("hold no formula cell the app manages", () => {
    for (const tab of DAY_TABS) for (const address of DAY_NOTES_CELL_ADDRESSES) expect(MANAGED_FORMULA_ADDRESSES.get(tab)?.has(address)).toBe(false);
  });
});

describe("planToDayNotesCells", () => {
  it("writes nothing for a plan whose day notes are not managed, even if it holds notes", () => {
    const p = managedPlan();
    p.dayNotes.managed = false;
    expect(planToDayNotesCells(p)).toEqual({});
    const writes = planToClientFile(p, bank, seasoning, client, NOW);
    for (const tab of DAY_TABS) for (const address of DAY_NOTES_CELL_ADDRESSES) expect(writes[tab]).not.toHaveProperty(address);
    expect(planToClientFile(emptyPlan(), bank, seasoning, client, NOW)["High Day"]).not.toHaveProperty("M11");
  });

  it("gives all 51 cells for a managed plan: the sensitivities on every tab, water as a number, empty values as empty text", () => {
    const cells = planToDayNotesCells(managedPlan());
    expect(Object.keys(cells).sort()).toEqual([...DAY_TABS].sort());
    for (const tab of DAY_TABS) {
      expect(new Set(Object.keys(cells[tab]))).toEqual(new Set(DAY_NOTES_CELL_ADDRESSES));
      expect(cells[tab].M11).toBe("Test sensitivity");
    }
    const high = cells["High Day"];
    expect([high.O21, high.P26, high.O32, high.P37, high.O43, high.P48]).toEqual(["Test note", 0.5, "", "", "", 1]);
    expect(cells["Low Day"].O32).toBe("Test low note");
    expect(cells["Low Day"].P37).toBe("");
    const p = managedPlan();
    p.dayNotes.sensitivities = "";
    expect(planToDayNotesCells(p)["Refeed Day"].M11).toBe("");
  });

  it("clears both boxes of every meal past the day's meal count, whatever the plan stores there", () => {
    const high = planToDayNotesCells(managedPlan())["High Day"];
    for (let n = 4; n <= 8; n++) expect([high[mealNotesCell(n)], high[mealWaterCell(n)]]).toEqual(["", ""]);
    const p = managedPlan();
    p.targets.high.meals = 4;
    expect([planToDayNotesCells(p)["High Day"].O54, planToDayNotesCells(p)["High Day"].P59]).toEqual(["Test note past the count", 2]);
  });
});

describe("merging day notes into the day tabs", () => {
  it("keeps the food cells of each day tab beside the notes", () => {
    const p = managedPlan();
    const foods = planToDayTabs(p, bank, seasoning);
    const writes = planToClientFile(p, bank, seasoning, client, NOW);
    for (const tab of DAY_TABS) {
      for (const [address, value] of Object.entries(foods[tab])) expect(writes[tab][address]).toEqual(value);
      for (const address of DAY_NOTES_CELL_ADDRESSES) expect(writes[tab]).toHaveProperty(address);
    }
    expect(writes["High Day"].C21).toBe("Test oats");
    expect(writes["High Day"].O21).toBe("Test note");
  });

  it("throws when two writers claim the same cell", () => {
    expect(mergeValueCells({ "High Day": { C21: "x" } }, { "High Day": { M11: "y" } }, { "Low Day": { M11: "z" } })).toEqual({ "High Day": { C21: "x", M11: "y" }, "Low Day": { M11: "z" } });
    expect(() => mergeValueCells({ "High Day": { C21: "x", P27: "0" } }, { "High Day": { P27: "0" } })).toThrow("High Day!P27 would be written twice");
  });
});

describe("client-file rules for day notes", () => {
  it("pass a managed plan's whole file and send water as a number and an empty box as no value", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(checkClientFileWrites(writes)).toEqual([]);
    expect(() => assertManagedFormulasComplete(writes)).not.toThrow();

    const sent = new Map<string, unknown>();
    applyCellWrites(buildCellWrites({ "High Day": 3 }, { "High Day": writes["High Day"] }), () => "High Day", (key, value) => sent.set(key, value));
    const at = (address: string) => sent.get(`${quoted("High Day")}!${address}`);
    expect([at("M11"), at("O21"), at("P26"), at("P48")]).toEqual(["Test sensitivity", "Test note", 0.5, 1]);
    expect(sent.has(`${quoted("High Day")}!O54`)).toBe(true);
    expect(at("O54")).toBeUndefined();
  });

  it("refuse a formula at a day notes cell, and still refuse their neighbours while the salt boxes stay allowed", () => {
    expect(checkClientFileWrites({ "High Day": { M11: { formula: "=1" }, P26: { formula: "=1" } } })).toEqual([
      "High Day!M11 is not a cell the app may write a formula to",
      "High Day!P26 is not a cell the app may write a formula to",
    ]);
    expect(checkClientFileWrites({ "Low Day": { M11: "x", O21: "x", P26: 1.5, P103: "", P27: "0", P28: "0" } })).toEqual([]);
    // The "WATER (L)" label, cells inside the notes and sensitivities merges, and the boxes beside them.
    expect(checkClientFileWrites({ "High Day": { O26: "x", P25: "x", O22: "x", P21: "x", N11: "x", M12: "x", L11: "x", O27: "x" } })).toEqual([
      "High Day!O26 is not a cell the app may write",
      "High Day!P25 is not a cell the app may write",
      "High Day!O22 is not a cell the app may write",
      "High Day!P21 is not a cell the app may write",
      "High Day!N11 is not a cell the app may write",
      "High Day!M12 is not a cell the app may write",
      "High Day!L11 is not a cell the app may write",
      "High Day!O27 is not a cell the app may write",
    ]);
    // A day notes address is no cell of another tab.
    expect(checkClientFileWrites({ Supplements: { M11: "x" } })).toEqual(["Supplements!M11 is not a cell the app may write"]);
  });

  it("refuse day notes written only in part, and accept all of them or none of them", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(dayNotesCellsLeftOut(writes)).toEqual([]);
    expect(dayNotesCellsLeftOut(planToClientFile(emptyPlan(), bank, seasoning, client, NOW))).toEqual([]);
    expect(dayNotesCellsLeftOut({})).toEqual([]);

    const rest = Object.fromEntries(Object.entries(writes["Low Day"]).filter(([address]) => address !== "M11" && address !== "P103"));
    const partial = { ...writes, "Low Day": rest };
    expect(dayNotesCellsLeftOut(partial)).toEqual(["Low Day!M11", "Low Day!P103"]);
    expect(() => assertManagedFormulasComplete(partial)).toThrow(/day-tab notes and water are written only in part; 2 of their cells are left out \(first: Low Day!M11\)/);
    // A day notes cell given a formula is not written as a value either.
    expect(dayNotesCellsLeftOut({ ...writes, "High Day": { ...writes["High Day"], P26: { formula: "=1" } } })).toEqual(["High Day!P26"]);
    // One tab written whole is not enough.
    expect(dayNotesCellsLeftOut({ "High Day": planToDayNotesCells(managedPlan())["High Day"] })).toHaveLength(34);
  });
});
