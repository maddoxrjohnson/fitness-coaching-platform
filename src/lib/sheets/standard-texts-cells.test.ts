import { describe, expect, it } from "vitest";
import { buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Plan, DIETS, emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { checkClientFileWrites, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { DAY_TAB } from "./day-tab-cells";
import { assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { STANDARD_TEXTS_CELL_ADDRESSES, planToStandardTextsCells, standardTextsCellsLeftOut } from "./standard-texts-cells";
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
const ALL_TABS = ["Dashboard", "Daily Tracker", ...DAY_TABS];

/** Fictional managed standard texts: a gap in the expectations, a multi-line box, lines starting with "- " and "=". */
function managedPlan(): Plan {
  const p = emptyPlan();
  p.standardTexts = {
    managed: true,
    expectations: ["Test expectation one", "", "Test expectation three", "Test expectation four", "Test expectation five"],
    disclaimer: "Test disclaimer.",
    trackerNotes: { log: "- Test log one\n  >> Test sub-line\n\n- Test log two", meals: "Test meal notes", activity: "" },
    overview: "Test overview one\n\nTest overview two",
    noteLines: ["=Test note like a formula", "- Test note with a dash", "Test note three", "", "", "", ""],
  };
  return p;
}

describe("standard texts cell addresses", () => {
  it("are 33: B32:B36 and A39 on the Dashboard, L7, P7 and T7 on the Daily Tracker, A11 and H11:H17 on each day tab", () => {
    expect([...STANDARD_TEXTS_CELL_ADDRESSES.keys()]).toEqual(ALL_TABS);
    expect([...STANDARD_TEXTS_CELL_ADDRESSES.values()].reduce((n, s) => n + s.size, 0)).toBe(33);
    expect(STANDARD_TEXTS_CELL_ADDRESSES.get("Dashboard")).toEqual(new Set(["B32", "B33", "B34", "B35", "B36", "A39"]));
    expect(STANDARD_TEXTS_CELL_ADDRESSES.get("Daily Tracker")).toEqual(new Set(["L7", "P7", "T7"]));
    for (const tab of DAY_TABS) expect(STANDARD_TEXTS_CELL_ADDRESSES.get(tab)).toEqual(new Set(["A11", "H11", "H12", "H13", "H14", "H15", "H16", "H17"]));
  });

  it("hold no formula cell the app manages", () => {
    for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES) for (const address of addresses) expect(MANAGED_FORMULA_ADDRESSES.get(tab)?.has(address) ?? false).toBe(false);
  });
});

describe("planToStandardTextsCells", () => {
  it("writes nothing for a plan whose standard texts are not managed, even if it holds texts", () => {
    const p = managedPlan();
    p.standardTexts.managed = false;
    expect(planToStandardTextsCells(p)).toEqual({});
    const writes = planToClientFile(p, bank, seasoning, client, NOW);
    for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES) for (const address of addresses) expect(writes[tab] ?? {}).not.toHaveProperty(address);
    expect(planToClientFile(emptyPlan(), bank, seasoning, client, NOW).Dashboard).not.toHaveProperty("A39");
  });

  it("gives all 33 cells for a managed plan as text, the overview and note lines on all three day tabs, a hidden third day's too", () => {
    const p = managedPlan();
    p.days.refeed.enabled = false;
    const cells = planToStandardTextsCells(p);
    expect(Object.keys(cells)).toEqual(ALL_TABS);
    for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES) expect(new Set(Object.keys(cells[tab]))).toEqual(addresses);
    expect([cells.Dashboard.B32, cells.Dashboard.B33, cells.Dashboard.B36, cells.Dashboard.A39]).toEqual(["Test expectation one", "", "Test expectation five", "Test disclaimer."]);
    expect(cells["Daily Tracker"]).toEqual({ L7: "- Test log one\n  >> Test sub-line\n\n- Test log two", P7: "Test meal notes", T7: "" });
    for (const tab of DAY_TABS) {
      expect(cells[tab].A11).toBe("Test overview one\n\nTest overview two");
      expect([cells[tab].H11, cells[tab].H12, cells[tab].H13, cells[tab].H17]).toEqual(["=Test note like a formula", "- Test note with a dash", "Test note three", ""]);
    }
    for (const tab of ALL_TABS) for (const value of Object.values(cells[tab])) expect(typeof value).toBe("string");
  });
});

describe("client-file rules for standard texts", () => {
  it("pass a managed plan's whole file, keep the day tabs' foods beside the texts, and send text starting with \"=\" as a string", () => {
    const p = managedPlan();
    p.meals.high[0].carb1 = { food: "Test oats", amount: 80 };
    const writes = planToClientFile(p, bank, seasoning, client, NOW);
    expect(checkClientFileWrites(writes)).toEqual([]);
    expect(() => assertManagedFormulasComplete(writes)).not.toThrow();
    expect(writes["High Day"].C21).toBe("Test oats");
    expect(writes["High Day"].H11).toBe("=Test note like a formula");

    const requests = buildCellWrites({ "High Day": 3 }, { "High Day": writes["High Day"] });
    expect(JSON.stringify(requests)).toContain(JSON.stringify({ stringValue: "=Test note like a formula" }));
    expect(JSON.stringify(requests)).not.toContain(JSON.stringify({ formulaValue: "=Test note like a formula" }));
    const sent = new Map<string, unknown>();
    applyCellWrites(requests, () => "High Day", (key, value) => sent.set(key, value));
    const at = (address: string) => sent.get(`${quoted("High Day")}!${address}`);
    expect([at("A11"), at("H11"), at("H12")]).toEqual(["Test overview one\n\nTest overview two", "=Test note like a formula", "- Test note with a dash"]);
    expect(sent.has(`${quoted("High Day")}!H17`)).toBe(true);
    expect(at("H17")).toBeUndefined();
  });

  it("refuse a formula at the 33 cells, and a value at their neighbours", () => {
    for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES) {
      expect(checkClientFileWrites({ [tab]: Object.fromEntries([...addresses].map((a) => [a, { formula: "=1" }])) })).toEqual(
        [...addresses].map((a) => `${tab}!${a} is not a cell the app may write a formula to`),
      );
      expect(checkClientFileWrites({ [tab]: Object.fromEntries([...addresses].map((a) => [a, "x"])) })).toEqual([]);
    }
    // The numbers and headings beside the boxes, and cells inside their merges.
    expect(checkClientFileWrites({ Dashboard: { A32: "x", C32: "x", B37: "x", B31: "x", A40: "x", B39: "x" } })).toEqual([
      "Dashboard!A32 is not a cell the app may write",
      "Dashboard!C32 is not a cell the app may write",
      "Dashboard!B37 is not a cell the app may write",
      "Dashboard!B31 is not a cell the app may write",
      "Dashboard!A40 is not a cell the app may write",
      "Dashboard!B39 is not a cell the app may write",
    ]);
    expect(checkClientFileWrites({ "Daily Tracker": { M7: "x", L6: "x", L8: "x", Q7: "x" } })).toEqual([
      "Daily Tracker!M7 is not a cell the app may write",
      "Daily Tracker!L6 is not a cell the app may write",
      "Daily Tracker!L8 is not a cell the app may write",
      "Daily Tracker!Q7 is not a cell the app may write",
    ]);
    expect(checkClientFileWrites({ "Low Day": { A12: "x", G11: "x", A10: "x", H10: "x", H18: "x", I11: "x" } })).toEqual([
      "Low Day!A12 is not a cell the app may write",
      "Low Day!G11 is not a cell the app may write",
      "Low Day!A10 is not a cell the app may write",
      "Low Day!H10 is not a cell the app may write",
      "Low Day!H18 is not a cell the app may write",
      "Low Day!I11 is not a cell the app may write",
    ]);
    // A standard texts address is no cell of another tab.
    expect(checkClientFileWrites({ Supplements: { H11: "x" }, Dashboard: { L7: "x", H11: "x" } })).toEqual([
      "Supplements!H11 is not a cell the app may write",
      "Dashboard!L7 is not a cell the app may write",
      "Dashboard!H11 is not a cell the app may write",
    ]);
  });

  it("refuse standard texts written only in part, and accept all of them or none of them", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(standardTextsCellsLeftOut(writes)).toEqual([]);
    expect(standardTextsCellsLeftOut(planToClientFile(emptyPlan(), bank, seasoning, client, NOW))).toEqual([]);
    expect(standardTextsCellsLeftOut({})).toEqual([]);

    const rest = Object.fromEntries(Object.entries(writes["Refeed Day"]).filter(([address]) => address !== "A11" && address !== "H17"));
    const partial = { ...writes, "Refeed Day": rest };
    expect(standardTextsCellsLeftOut(partial)).toEqual(["Refeed Day!A11", "Refeed Day!H17"]);
    expect(() => assertManagedFormulasComplete(partial)).toThrow(/standard texts are written only in part; 2 of their cells are left out \(first: Refeed Day!A11\)/);
    // A standard texts cell given a formula is not written as a value either.
    expect(standardTextsCellsLeftOut({ ...writes, Dashboard: { ...writes.Dashboard, A39: { formula: "=1" } } })).toEqual(["Dashboard!A39"]);
    // One tab written whole is not enough, and the tabs' other cells do not count.
    expect(standardTextsCellsLeftOut({ Dashboard: planToStandardTextsCells(managedPlan()).Dashboard })).toHaveLength(27);
    expect(standardTextsCellsLeftOut({ Dashboard: { I5: { formula: "=1" } }, "High Day": { C21: "x" } })).toEqual([]);
  });
});
