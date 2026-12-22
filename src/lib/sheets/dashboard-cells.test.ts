import { describe, expect, it } from "vitest";
import { buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Plan, emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { checkClientFileWrites, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { DASHBOARD_CELL_ADDRESSES, DASHBOARD_TAB, dashboardCellsLeftOut, dobText, planToDashboardCells } from "./dashboard-cells";
import { assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { applyCellWrites } from "./test-grid";

const bank = buildFoodBank([]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};
const contact = { name: "Test Client", email: "test.client@example.com", phone: "5550100" };
const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-09-07", showDate: "2027-05-01", contact };
const NOW = new Date("2026-11-11T15:00:00Z");
const ALL_24 = ["B5", "B6", "B7", "B8", "B9", "D9", "B11", "B16", "B17", "G13", "G14", "G15", "G16", "G17", "G18", "H13", "H14", "H15", "H16", "H17", "H18", "J22", "J23", "J24"];

/** Fictional managed Dashboard details: two key dates (one with an event only), a free meal on one day, a hidden third day's free meal. */
function managedPlan(): Plan {
  const p = emptyPlan();
  p.dashboard = {
    ...p.dashboard,
    managed: true,
    dob: "1990-04-07",
    heightFt: 5,
    heightIn: 9.5,
    prevStageWeight: 180.4,
    endDate: "2027-05-01",
    division: "212",
  };
  p.dashboard.keyDates[0] = { date: "2027-02-14", event: "Test check-in" };
  p.dashboard.keyDates[2] = { date: null, event: "Test event, date to come" };
  p.dashboard.freeMeal.high = "Test free meal";
  p.days.refeed.enabled = false;
  p.dashboard.freeMeal.refeed = "Test hidden free meal";
  return p;
}

describe("Dashboard details cell addresses", () => {
  it("are the 24 cells of the details, key dates and free meals", () => {
    expect(DASHBOARD_CELL_ADDRESSES.size).toBe(24);
    expect(new Set(DASHBOARD_CELL_ADDRESSES)).toEqual(new Set(ALL_24));
  });

  it("hold no formula cell the app manages", () => {
    for (const address of DASHBOARD_CELL_ADDRESSES) expect(MANAGED_FORMULA_ADDRESSES.get(DASHBOARD_TAB)?.has(address)).toBe(false);
  });
});

describe("planToDashboardCells", () => {
  it("writes nothing for a plan whose Dashboard details are not managed, even if it holds details", () => {
    const p = managedPlan();
    p.dashboard.managed = false;
    expect(planToDashboardCells(p, contact)).toEqual({});
    const writes = planToClientFile(p, bank, seasoning, client, NOW);
    for (const address of DASHBOARD_CELL_ADDRESSES) expect(writes[DASHBOARD_TAB]).not.toHaveProperty(address);
  });

  it("gives all 24 cells for a managed plan: contact and text as text, the date of birth as MM/DD/YY, dates as serials", () => {
    const cells = planToDashboardCells(managedPlan(), contact)[DASHBOARD_TAB];
    expect(new Set(Object.keys(cells))).toEqual(new Set(ALL_24));
    expect([cells.B5, cells.B6, cells.B7]).toEqual(["Test Client", "test.client@example.com", "5550100"]);
    expect(cells.B8).toBe("04/07/90");
    expect([cells.B9, cells.D9, cells.B11]).toEqual([5, 9.5, 180.4]);
    // 2027-05-01 and 2027-02-14 as Sheets date serials (days since 1899-12-30).
    expect(cells.B16).toBe(46508);
    expect(cells.G13).toBe(46432);
    // A division that looks like a number stays text; only the listed numeric cells are numbers.
    expect(cells.B17).toBe("212");
    expect([cells.H13, cells.G15, cells.H15]).toEqual(["Test check-in", "", "Test event, date to come"]);
    for (const n of [14, 16, 17, 18]) expect([cells[`G${n}`], cells[`H${n}`]]).toEqual(["", ""]);
    // All three day types' free meals as stored, the hidden third day's too.
    expect([cells.J22, cells.J23, cells.J24]).toEqual(["Test free meal", "", "Test hidden free meal"]);
    for (const value of Object.values(cells)) expect(["string", "number"]).toContain(typeof value);
    const numeric = Object.entries(cells).filter(([, v]) => typeof v === "number").map(([a]) => a).sort();
    expect(numeric).toEqual(["B11", "B16", "B9", "D9", "G13"]);
  });

  it("zero-pads the date of birth and keeps a two-digit year", () => {
    expect([dobText("1990-04-07"), dobText("2001-12-25"), dobText("1905-01-09")]).toEqual(["04/07/90", "12/25/01", "01/09/05"]);
  });

  it("clears every empty value with empty text, and takes contact values from the client, '' for none", () => {
    const p = emptyPlan();
    p.dashboard.managed = true;
    const cells = planToDashboardCells(p, { name: "Test Client", email: null, phone: null })[DASHBOARD_TAB];
    expect(cells.B5).toBe("Test Client");
    for (const address of ALL_24.filter((a) => a !== "B5")) expect(cells[address]).toBe("");
  });
});

describe("merging Dashboard details into the client file", () => {
  it("keeps the Dashboard's managed formulas beside the details", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    const managed = MANAGED_FORMULA_ADDRESSES.get(DASHBOARD_TAB) ?? new Set<string>();
    for (const address of ["I5", "B15", "B18", "B22", "I22", "B24", "I24", "A28", "B28", "D28", "A29"]) {
      expect(managed.has(address)).toBe(true);
      expect(writes[DASHBOARD_TAB][address]).toEqual({ formula: expect.stringMatching(/^=/) });
    }
    for (const address of managed) expect(typeof writes[DASHBOARD_TAB][address]).toBe("object");
    expect(writes[DASHBOARD_TAB].B5).toBe("Test Client");
    expect(writes[DASHBOARD_TAB].G13).toBe(46432);
  });
});

describe("client-file rules for Dashboard details", () => {
  it("pass a managed plan's whole file and send the serials as numbers and the text as text", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(checkClientFileWrites(writes)).toEqual([]);
    expect(() => assertManagedFormulasComplete(writes)).not.toThrow();

    const sent = new Map<string, unknown>();
    applyCellWrites(buildCellWrites({ Dashboard: 0 }, { Dashboard: writes.Dashboard }), () => "Dashboard", (key, value) => sent.set(key, value));
    const at = (address: string) => sent.get(`${quoted("Dashboard")}!${address}`);
    expect([at("B7"), at("B8"), at("B16"), at("G13"), at("B17")]).toEqual(["5550100", "04/07/90", 46508, 46432, "212"]);
    expect(sent.has(`${quoted("Dashboard")}!G14`)).toBe(true);
    expect(at("G14")).toBeUndefined();
  });

  it("refuse a formula at the 24 cells, and a value at their neighbours", () => {
    expect(checkClientFileWrites({ Dashboard: Object.fromEntries(ALL_24.map((a) => [a, { formula: "=1" }])) })).toEqual(
      ALL_24.map((a) => `Dashboard!${a} is not a cell the app may write a formula to`),
    );
    expect(checkClientFileWrites({ Dashboard: Object.fromEntries(ALL_24.map((a) => [a, "x"])) })).toEqual([]);
    // Labels and units beside the boxes, cells inside the merges, the tracker-fed B10 and a managed target cell.
    expect(checkClientFileWrites({ Dashboard: { C9: "x", B10: 1, C5: "x", I13: "x", B12: "x", J21: "x", J25: "x" } })).toEqual([
      "Dashboard!C9 is not a cell the app may write",
      "Dashboard!B10 is not a cell the app may write",
      "Dashboard!C5 is not a cell the app may write",
      "Dashboard!I13 is not a cell the app may write",
      "Dashboard!B12 is not a cell the app may write",
      "Dashboard!J21 is not a cell the app may write",
      "Dashboard!J25 is not a cell the app may write",
    ]);
    expect(checkClientFileWrites({ Dashboard: { I22: "x" } })).toEqual(["Dashboard!I22 is a formula cell the app manages, so it may not hold a plain value"]);
    // A Dashboard details address is no cell of another tab.
    expect(checkClientFileWrites({ "Daily Tracker": { B5: "x", J22: "x" } })).toEqual(["Daily Tracker!B5 is not a cell the app may write", "Daily Tracker!J22 is not a cell the app may write"]);
  });

  it("refuse Dashboard details written only in part, and accept all of them or none of them", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(dashboardCellsLeftOut(writes)).toEqual([]);
    expect(dashboardCellsLeftOut(planToClientFile(emptyPlan(), bank, seasoning, client, NOW))).toEqual([]);
    expect(dashboardCellsLeftOut({})).toEqual([]);

    const rest = Object.fromEntries(Object.entries(writes.Dashboard).filter(([address]) => address !== "B8" && address !== "J24"));
    const partial = { ...writes, Dashboard: rest };
    expect(dashboardCellsLeftOut(partial)).toEqual(["Dashboard!B8", "Dashboard!J24"]);
    expect(() => assertManagedFormulasComplete(partial)).toThrow(/Dashboard details are written only in part; 2 of their cells are left out \(first: Dashboard!B8\)/);
    // A details cell given a formula is not written as a value either.
    expect(dashboardCellsLeftOut({ ...writes, Dashboard: { ...writes.Dashboard, G13: { formula: "=1" } } })).toEqual(["Dashboard!G13"]);
    // The managed formulas alone do not count as details.
    expect(dashboardCellsLeftOut({ Dashboard: { I5: { formula: "=1" } } })).toEqual([]);
  });
});
