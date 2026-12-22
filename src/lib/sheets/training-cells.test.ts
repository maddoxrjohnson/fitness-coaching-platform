import { describe, expect, it } from "vitest";
import { buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Plan, emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { checkClientFileWrites, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { applyCellWrites } from "./test-grid";
import { LOGBOOK_TAB, TRAINING_CELL_ADDRESSES, TRAINING_TAB, exerciseCell, planToTrainingTab, sessionCell, trainingCellsLeftOut, trainingRowsToShow } from "./training-cells";

const bank = buildFoodBank([]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};
const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-09-07", showDate: null, contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
const NOW = new Date("2026-11-11T15:00:00Z");

/** A fictional managed programme: Monday rows 1 and 3, a Sunday last row, and the top fields. */
function managedPlan(): Plan {
  const p = emptyPlan();
  p.training.managed = true;
  p.training.program = "Test programme";
  p.training.phase = "Block 1";
  p.training.span = "4 weeks";
  p.training.days.mon.session = "Test push";
  p.training.days.mon.exercises[0] = { name: "Test press", warmupSets: "2", workingSets: "3", repRange: "8-10", rir: "1-2", notes: "Test note" };
  p.training.days.mon.exercises[2] = { name: "Test fly", warmupSets: "", workingSets: "2.5", repRange: "12", rir: "0", notes: "" };
  p.training.days.sun.exercises[8] = { name: "Test walk", warmupSets: "08", workingSets: "1e3", repRange: "", rir: "2.0", notes: "=SUM(A1)" };
  return p;
}

describe("training cell addresses", () => {
  it("are the 388 programme cells of the template: top fields, a session name and nine rows of six columns per weekday", () => {
    expect(TRAINING_CELL_ADDRESSES.size).toBe(3 + 7 * (1 + 9 * 6));
    for (const top of ["B10", "B11", "E11"]) expect(TRAINING_CELL_ADDRESSES.has(top)).toBe(true);
    // Monday's block starts at row 13, Sunday's at row 91; the exercise rows are A16:F24 and A94:F102.
    expect(sessionCell("mon")).toBe("A14");
    expect(sessionCell("sun")).toBe("A92");
    expect(exerciseCell("mon", 0, "name")).toBe("A16");
    expect(exerciseCell("mon", 8, "notes")).toBe("F24");
    expect(exerciseCell("tue", 0, "warmupSets")).toBe("B29");
    expect(exerciseCell("sat", 0, "repRange")).toBe("D81");
    expect(exerciseCell("sun", 8, "rir")).toBe("E102");
    // The banner, the heading row, the spacer and the helper column are not programme cells.
    for (const other of ["A13", "A15", "B14", "A25", "G16", "N1", "A103"]) expect(TRAINING_CELL_ADDRESSES.has(other)).toBe(false);
  });

  it("never overlap the formula cells the app manages on the tab", () => {
    const managed = MANAGED_FORMULA_ADDRESSES.get(TRAINING_TAB);
    expect(managed?.size).toBe(21);
    for (const address of managed ?? []) expect(TRAINING_CELL_ADDRESSES.has(address)).toBe(false);
  });
});

describe("planToTrainingTab", () => {
  it("writes nothing for a plan whose training is not managed, even if it holds a programme", () => {
    const p = managedPlan();
    p.training.managed = false;
    expect(planToTrainingTab(p)).toEqual({});
    expect(planToClientFile(p, bank, seasoning, client, NOW)[TRAINING_TAB]).not.toHaveProperty("A16");
    expect(Object.keys(planToClientFile(emptyPlan(), bank, seasoning, client, NOW)[TRAINING_TAB])).toHaveLength(21);
  });

  it("gives every programme cell for a managed plan, empty fields as empty text", () => {
    const cells = planToTrainingTab(managedPlan())[TRAINING_TAB];
    expect(new Set(Object.keys(cells))).toEqual(new Set(TRAINING_CELL_ADDRESSES));
    expect(cells).toMatchObject({ B10: "Test programme", B11: "Block 1", E11: "4 weeks", A14: "Test push", A27: "", A17: "", F18: "", B18: "" });
  });

  it("writes whole and decimal sets as numbers, and ranges, rep ranges, names and notes as text", () => {
    const cells = planToTrainingTab(managedPlan())[TRAINING_TAB];
    expect([cells.A16, cells.B16, cells.C16, cells.D16, cells.E16, cells.F16]).toEqual(["Test press", 2, 3, "8-10", "1-2", "Test note"]);
    // Rep range stays text even when it is a plain number; 2.5 sets is a number.
    expect([cells.C18, cells.D18, cells.E18]).toEqual([2.5, "12", 0]);
    // Text that a number would not print back the same stays text.
    expect([cells.B102, cells.C102, cells.E102, cells.F102]).toEqual(["08", "1e3", "2.0", "=SUM(A1)"]);
  });
});

describe("client-file rules for training", () => {
  it("pass a managed plan's whole file and send each cell as its own type", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(checkClientFileWrites(writes)).toEqual([]);
    expect(() => assertManagedFormulasComplete(writes)).not.toThrow();
    expect(Object.keys(writes[TRAINING_TAB])).toHaveLength(388 + 21);

    const sent = new Map<string, unknown>();
    applyCellWrites(buildCellWrites({ [TRAINING_TAB]: 5 }, { [TRAINING_TAB]: writes[TRAINING_TAB] }), () => TRAINING_TAB, (key, value) => sent.set(key, value));
    const at = (address: string) => sent.get(`${quoted(TRAINING_TAB)}!${address}`);
    expect([at("A16"), at("B16"), at("D16"), at("D18")]).toEqual(["Test press", 2, "8-10", "12"]);
    // An empty field is sent as a cell with no value, and a note that looks like a formula as text.
    expect(sent.has(`${quoted(TRAINING_TAB)}!A17`)).toBe(true);
    expect(at("A17")).toBeUndefined();
    expect(at("F102")).toBe("=SUM(A1)");
    expect(at("A13")).toMatchObject({ formula: expect.stringMatching(/^=/) });
  });

  it("refuse a plain value outside the programme cells, on the Logbook, or over a managed formula", () => {
    expect(checkClientFileWrites({ [TRAINING_TAB]: { A15: "x", G16: "x", A103: 1 } })).toEqual([
      "Training Plan!A15 is not a cell the app may write",
      "Training Plan!G16 is not a cell the app may write",
      "Training Plan!A103 is not a cell the app may write",
    ]);
    expect(checkClientFileWrites({ Logbook: { B7: "x" } })).toEqual(["Logbook!B7 is not a cell the app may write"]);
    expect(checkClientFileWrites({ [TRAINING_TAB]: { A13: "x" } })).toEqual(["Training Plan!A13 is a formula cell the app manages, so it may not hold a plain value"]);
    expect(checkClientFileWrites({ [TRAINING_TAB]: { A16: { formula: "=1" } } })).toEqual(["Training Plan!A16 is not a cell the app may write a formula to"]);
    // A day-tab address is no programme cell, and a programme address is no day-tab cell.
    expect(checkClientFileWrites({ [TRAINING_TAB]: { C25: "x" } })).toEqual(["Training Plan!C25 is not a cell the app may write"]);
    expect(checkClientFileWrites({ "High Day": { A16: "x" } })).toEqual(["High Day!A16 is not a cell the app may write"]);
  });

  it("refuse a programme written only in part, and accept all of it or none of it", () => {
    const writes = planToClientFile(managedPlan(), bank, seasoning, client, NOW);
    expect(trainingCellsLeftOut(writes)).toEqual([]);
    expect(trainingCellsLeftOut(planToClientFile(emptyPlan(), bank, seasoning, client, NOW))).toEqual([]);
    expect(trainingCellsLeftOut({})).toEqual([]);

    const rest = Object.fromEntries(Object.entries(writes[TRAINING_TAB]).filter(([address]) => address !== "A16" && address !== "F102"));
    const partial = { ...writes, [TRAINING_TAB]: rest };
    expect(trainingCellsLeftOut(partial)).toEqual(["Training Plan!A16", "Training Plan!F102"]);
    expect(() => assertManagedFormulasComplete(partial)).toThrow(/training programme is written only in part; 2 of its cells are left out \(first: Training Plan!A16\)/);
    // A programme cell given a formula is not written as a value either.
    expect(trainingCellsLeftOut({ ...writes, [TRAINING_TAB]: { ...writes[TRAINING_TAB], B10: { formula: "=1" } } })).toEqual(["Training Plan!B10"]);
    expect(trainingCellsLeftOut({ [TRAINING_TAB]: { B10: "only this" } })).toHaveLength(387);
  });
});

describe("trainingRowsToShow", () => {
  it("shows nothing for a programme the app does not manage, whatever it holds", () => {
    const p = managedPlan();
    p.training.managed = false;
    p.rotation.sat.training = "train";
    expect(trainingRowsToShow(p)).toEqual([]);
  });

  it("shows the Training Plan and Logbook block of each weekday that trains or holds anything in a slot, and no other", () => {
    const p = managedPlan(); // Monday and Sunday hold exercises; every day rests
    p.rotation.sat.training = "train"; // trains, with no exercise yet
    p.training.days.wed.session = "Test name only"; // a session name alone is not an exercise
    expect(trainingRowsToShow(p)).toEqual([
      { tab: TRAINING_TAB, first: 13, last: 24 },
      { tab: LOGBOOK_TAB, first: 4, last: 15 },
      { tab: TRAINING_TAB, first: 78, last: 89 },
      { tab: LOGBOOK_TAB, first: 69, last: 80 },
      { tab: TRAINING_TAB, first: 91, last: 102 },
      { tab: LOGBOOK_TAB, first: 82, last: 93 },
    ]);
  });

  it("covers the rows the template hides (Training Plan 80-89 and 93-102, Logbook 70-80) and every programme row of the day", () => {
    const p = managedPlan();
    p.rotation.sat.training = "train";
    const rows = trainingRowsToShow(p);
    const covered = (tab: string, row: number) => rows.some((r) => r.tab === tab && r.first <= row && row <= r.last);
    for (const row of [80, 89, 93, 102]) expect(covered(TRAINING_TAB, row)).toBe(true);
    for (const row of [70, 80]) expect(covered(LOGBOOK_TAB, row)).toBe(true);
    expect(covered(TRAINING_TAB, Number(exerciseCell("sun", 8, "name").slice(1)))).toBe(true);
    expect(covered(TRAINING_TAB, Number(sessionCell("sat").slice(1)))).toBe(true);
    // The empty row under a block is left alone.
    expect(covered(TRAINING_TAB, 90)).toBe(false);
  });

  it("shows a slot that holds only a note or a rep range", () => {
    const p = emptyPlan();
    p.training.managed = true;
    p.training.days.tue.exercises[4].notes = "Test note";
    expect(trainingRowsToShow(p)).toEqual([{ tab: TRAINING_TAB, first: 26, last: 37 }, { tab: LOGBOOK_TAB, first: 17, last: 28 }]);
  });
});
