import { describe, expect, it } from "vitest";
import { buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Plan, emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { CLIENT_TABS, checkClientFileWrites, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { SUPPLEMENTS_TAB, SUPPLEMENT_CELL_ADDRESSES, planToSupplementsTab, supplementCell, supplementCellsLeftOut } from "./supplement-cells";
import { applyCellWrites } from "./test-grid";

const bank = buildFoodBank([]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};
const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-09-07", showDate: null, contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
const NOW = new Date("2026-11-11T15:00:00Z");

/** A fictional managed list: rows 1 and 3 (a gap between them) and the last row. */
function managedPlan(): Plan {
  const p = emptyPlan();
  p.supplements.managed = true;
  p.supplements.rows[0] = { name: "Test powder", dosage: "5", timing: "Morning", withFood: "With food", notes: "Test note", link: "https://example.com/test" };
  p.supplements.rows[2] = { name: "Test capsule", dosage: "2 capsules", timing: "Evening", withFood: "", notes: "", link: "" };
  p.supplements.rows[14] = { name: "Test drops", dosage: "08", timing: "", withFood: "", notes: "=SUM(A1)", link: "" };
  return p;
}

describe("supplement cell addresses", () => {
  it("are the 90 cells of A4:F18, on the template's Supplements tab", () => {
    expect(CLIENT_TABS).toContain(SUPPLEMENTS_TAB);
    expect(SUPPLEMENT_CELL_ADDRESSES.size).toBe(90);
    const range = "ABCDEF".split("").flatMap((col) => Array.from({ length: 15 }, (_, i) => `${col}${4 + i}`));
    expect(new Set(SUPPLEMENT_CELL_ADDRESSES)).toEqual(new Set(range));
    expect(supplementCell(0, "name")).toBe("A4");
    expect(supplementCell(0, "dosage")).toBe("B4");
    expect(supplementCell(2, "withFood")).toBe("D6");
    expect(supplementCell(14, "link")).toBe("F18");
    // The title, the empty row, the headings and the cells around the block are not supplement cells.
    for (const other of ["A1", "A2", "A3", "F3", "G4", "A19"]) expect(SUPPLEMENT_CELL_ADDRESSES.has(other)).toBe(false);
  });

  it("have no formula cell the app manages on the tab", () => {
    expect(MANAGED_FORMULA_ADDRESSES.has(SUPPLEMENTS_TAB)).toBe(false);
  });
});

describe("planToSupplementsTab", () => {
  it("writes nothing for a plan whose supplements are not managed, even if it holds a list", () => {
    const p = managedPlan();
    p.supplements.managed = false;
    expect(planToSupplementsTab(p)).toEqual({});
    expect(planToClientFile(p, bank, seasoning, client, NOW)).not.toHaveProperty(SUPPLEMENTS_TAB);
    expect(planToClientFile(emptyPlan(), bank, seasoning, client, NOW)).not.toHaveProperty(SUPPLEMENTS_TAB);
  });

  it("gives all 90 cells for a managed plan as plain values, empty fields as empty text", () => {
    const cells = planToSupplementsTab(managedPlan())[SUPPLEMENTS_TAB];
    expect(new Set(Object.keys(cells))).toEqual(new Set(SUPPLEMENT_CELL_ADDRESSES));
    expect(Object.values(cells).every((v) => typeof v === "string" || typeof v === "number")).toBe(true);
    expect([cells.A4, cells.B4, cells.C4, cells.D4, cells.E4, cells.F4]).toEqual(["Test powder", 5, "Morning", "With food", "Test note", "https://example.com/test"]);
    // The gap row and the rest stay empty, so a removed supplement leaves the sheet too.
    expect([cells.A5, cells.F5, cells.D6, cells.A17]).toEqual(["", "", "", ""]);
  });

  it("writes a dosage as a number only when it is a plain number, and everything else as text", () => {
    const cells = planToSupplementsTab(managedPlan())[SUPPLEMENTS_TAB];
    expect([cells.B4, cells.B6, cells.B18]).toEqual([5, "2 capsules", "08"]);
    expect(cells.E18).toBe("=SUM(A1)");
    const p = managedPlan();
    p.supplements.rows[0].timing = "2";
    expect(planToSupplementsTab(p)[SUPPLEMENTS_TAB].C4).toBe("2");
  });
});

describe("client-file rules for supplements", () => {
  it("pass a managed plan's whole file and send each cell as its own type", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(checkClientFileWrites(writes)).toEqual([]);
    expect(() => assertManagedFormulasComplete(writes)).not.toThrow();
    expect(Object.keys(writes[SUPPLEMENTS_TAB])).toHaveLength(90);

    const sent = new Map<string, unknown>();
    applyCellWrites(buildCellWrites({ [SUPPLEMENTS_TAB]: 6 }, { [SUPPLEMENTS_TAB]: writes[SUPPLEMENTS_TAB] }), () => SUPPLEMENTS_TAB, (key, value) => sent.set(key, value));
    const at = (address: string) => sent.get(`${quoted(SUPPLEMENTS_TAB)}!${address}`);
    expect([at("A4"), at("B4"), at("F4"), at("E18")]).toEqual(["Test powder", 5, "https://example.com/test", "=SUM(A1)"]);
    // An empty field is sent as a cell with no value.
    expect(sent.has(`${quoted(SUPPLEMENTS_TAB)}!A5`)).toBe(true);
    expect(at("A5")).toBeUndefined();
  });

  it("refuse a formula, or a plain value outside A4:F18", () => {
    expect(checkClientFileWrites({ [SUPPLEMENTS_TAB]: { A1: "x", A3: "x", G4: "x", A19: 1 } })).toEqual([
      "Supplements!A1 is not a cell the app may write",
      "Supplements!A3 is not a cell the app may write",
      "Supplements!G4 is not a cell the app may write",
      "Supplements!A19 is not a cell the app may write",
    ]);
    expect(checkClientFileWrites({ [SUPPLEMENTS_TAB]: { A4: { formula: '=HYPERLINK("https://example.com")' } } })).toEqual(["Supplements!A4 is not a cell the app may write a formula to"]);
    expect(checkClientFileWrites({ [SUPPLEMENTS_TAB]: { B4: Number.NaN } })).toEqual(["Supplements!B4 holds a value that is not a finite number or text"]);
    // A supplement address is no cell of another tab.
    expect(checkClientFileWrites({ "Food Swaps": { A4: "x" } })).toEqual(['writes to unexpected tab "Food Swaps"']);
  });

  it("refuse a list written only in part, and accept all of it or none of it", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(supplementCellsLeftOut(writes)).toEqual([]);
    expect(supplementCellsLeftOut(planToClientFile(emptyPlan(), bank, seasoning, client, NOW))).toEqual([]);
    expect(supplementCellsLeftOut({})).toEqual([]);

    const rest = Object.fromEntries(Object.entries(writes[SUPPLEMENTS_TAB]).filter(([address]) => address !== "A4" && address !== "F18"));
    const partial = { ...writes, [SUPPLEMENTS_TAB]: rest };
    expect(supplementCellsLeftOut(partial)).toEqual(["Supplements!A4", "Supplements!F18"]);
    expect(() => assertManagedFormulasComplete(partial)).toThrow(/supplement list is written only in part; 2 of its cells are left out \(first: Supplements!A4\)/);
    // A supplement cell given a formula is not written as a value either.
    expect(supplementCellsLeftOut({ ...writes, [SUPPLEMENTS_TAB]: { ...writes[SUPPLEMENTS_TAB], B4: { formula: "=1" } } })).toEqual(["Supplements!B4"]);
    expect(supplementCellsLeftOut({ [SUPPLEMENTS_TAB]: { A4: "only this" } })).toHaveLength(89);
  });
});
