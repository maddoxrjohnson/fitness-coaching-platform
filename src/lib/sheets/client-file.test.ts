import { describe, expect, it } from "vitest";
import { type Food, buildFoodBank } from "../nutrition/calc";
import type { SeasoningSet } from "../foodbank/seasoning";
import { dayTotals } from "../plan/totals";
import { type Plan, emptyPlan } from "../plan/types";
import { CLIENT_FILE_TIME_ZONE, CLIENT_TABS, COACH_ONLY_TABS, type CellWrite, checkClientFileWrites, managedFormulasLeftOut, mergeClientFileWrites, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES, clientFormulaCells } from "./client-formulas";
import { BLOCK_ROWS, DAY_TAB, FIRST_MEAL_ROW, VEG_PLACEHOLDER, intraRow, mealFirstRow, planToDayTabCells } from "./day-tab-cells";

const food = (name: string, o: Partial<Food> = {}): Food => ({
  name, proteinPer100: 0, carbsPer100: 0, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0, gramsPerUnit: null, unitName: null, ...o,
});
const bank = buildFoodBank([
  food("Rice", { carbsPer100: 28, proteinPer100: 2.5, fiberPer100: 0.4, sodiumMgPer100: 1, potassiumMgPer100: 35 }),
  food("Chicken", { proteinPer100: 31, fatPer100: 3.6 }),
  food("Egg", { proteinPer100: 12.5, fatPer100: 9.5, gramsPerUnit: 50, unitName: "egg" }),
  food("Spinach", { fiberPer100: 2.2, carbsPer100: 3.6 }),
  food("Carbs from intraworkout", { carbsPer100: 100 }),
]);
const seasoning: SeasoningSet = {
  tspOptions: [{ label: "0", teaspoons: 0 }, { label: "1/4", teaspoons: 0.25 }, { label: "1/2", teaspoons: 0.5 }],
  salt: { sodiumMgPerQuarterTsp: 590, potassiumMgPerQuarterTsp: 0 },
  noSalt: { sodiumMgPerQuarterTsp: 0, potassiumMgPerQuarterTsp: 640 },
};

function plan(): Plan {
  const p = emptyPlan();
  p.targets.high.meals = 3;
  p.targets.high.intraOn = true;
  p.targets.high.intraCarbs = 40;
  p.intra = { afterMeal: 2, salt: "1/4", noSalt: "1/2" };
  p.meals.high[0].carb1 = { food: "Rice", amount: 200 };
  p.meals.high[0].protein1 = { food: "Egg", amount: 3 };
  p.meals.high[0].salt = "1/4";
  p.meals.high[1].protein1 = { food: "Chicken", amount: 150 };
  p.meals.high[1].veg = { food: "Spinach", amount: 80 };
  p.meals.high[1].noSalt = "1/2";
  p.meals.high[3] = { ...p.meals.high[3], carb1: { food: "Rice", amount: 999 } }; // past the meal count
  return p;
}

describe("planToDayTabCells", () => {
  const c = planToDayTabCells(plan(), "high", bank, seasoning);

  it("lays meals out 11 rows apart from row 21, with the intra row 9 below a meal's first row", () => {
    expect([mealFirstRow(1), mealFirstRow(2), mealFirstRow(8)]).toEqual([21, 32, 98]);
    expect([intraRow(1), intraRow(2), intraRow(7)]).toEqual([30, 41, 96]);
    expect(FIRST_MEAL_ROW).toBe(21);
    expect(BLOCK_ROWS).toBe(11);
  });
  it("writes the food and amount, and resolves the unit and nutrients from the food bank", () => {
    expect([c.C21, c.D21, c.E21]).toEqual(["Rice", 200, "g"]);
    expect([c.G21, c.H21, c.J21]).toEqual([5, 56, 0.8]);
    expect([c.C23, c.D23, c.E23]).toEqual(["Egg", 3, "egg"]);
    expect(c.G23).toBeCloseTo(18.75);
  });
  it("leaves empty slots empty, and an empty Veg slot shows the template's placeholder", () => {
    expect([c.C22, c.D22, c.E22, c.G22]).toEqual(["", "", "", 0]);
    expect([c.C28, c.D28, c.E28, c.G28]).toEqual([VEG_PLACEHOLDER, "", "g", 0]);
    expect([c.C39, c.D39]).toEqual(["Spinach", 80]);
  });
  it("writes the Na and K meal totals including the salt boxes, and the boxes themselves", () => {
    // meal 1: rice 2 mg Na + 3 eggs 0 + 1/4 tsp salt 590
    expect(c.N26).toBeCloseTo(2 + 590);
    expect(c.N27).toBeCloseTo(70);
    expect([c.P27, c.P28]).toEqual(["1/4", "0"]);
    // meal 2: no sodium from foods or salt; 1/2 tsp no-salt box is two quarters of 640 mg potassium
    expect([c.N37, c.N38]).toEqual([0, 1280]);
    expect([c.P38, c.P39]).toEqual(["0", "1/2"]);
  });
  it("puts the intra values only on the row the plan places, including its salt boxes", () => {
    expect([c.E41, c.H41, c.G41]).toEqual(["g", 40, 0]);
    expect(c.K41).toBe(590 * 1);
    expect(c.L41).toBe(640 * 2);
    expect([c.H30, c.K30, c.H52]).toEqual([0, 0, 0]);
  });
  it("blanks meals past the day's meal count", () => {
    expect([c.C54, c.D54, c.G54, c.N59, c.P60, c.P61]).toEqual(["", "", 0, 0, "0", "0"]);
  });
  it("turns the intra row off when the day has it off or too few meals", () => {
    const p = plan();
    p.targets.high.intraOn = false;
    const off = planToDayTabCells(p, "high", bank, seasoning);
    expect([off.H41, off.K41, off.L41]).toEqual([0, 0, 0]);
    const q = plan();
    q.intra.afterMeal = 4;
    expect(planToDayTabCells(q, "high", bank, seasoning).H63).toBe(0);
  });
  it("adds up, with the template's formulas, to the plan's own day total", () => {
    const sum = (col: string, rows: number[]) => rows.reduce((a, r) => a + Number(c[`${col}${r}`] ?? 0), 0);
    const meals = [1, 2, 3].flatMap((n) => Array.from({ length: 8 }, (_, i) => mealFirstRow(n) + i));
    const t = dayTotals(plan(), "high", bank, seasoning);
    expect(sum("G", [...meals, intraRow(2)])).toBeCloseTo(t.protein);
    expect(sum("H", [...meals, intraRow(2)])).toBeCloseTo(t.carbs);
    expect(sum("I", [...meals, intraRow(2)])).toBeCloseTo(t.fat);
    expect(sum("J", [...meals, intraRow(2)])).toBeCloseTo(t.fiber);
    const k = [1, 2, 3].reduce((a, n) => a + Number(c[`N${mealFirstRow(n) + 6}`]), 0) + Number(c.L41);
    expect(k).toBeCloseTo(t.potassiumMg);
    const na = [1, 2, 3].reduce((a, n) => a + Number(c[`N${mealFirstRow(n) + 5}`]), 0) + Number(c.K41);
    expect(na).toBeCloseTo(t.sodiumMg);
  });
});

describe("other day tabs", () => {
  it("read their own meal count and intra switch, not the High day's", () => {
    const p = plan();
    p.targets.low = { ...p.targets.low, meals: 1, intraOn: true, intraCarbs: 25 };
    p.meals.low[0].carb1 = { food: "Rice", amount: 100 };
    p.meals.low[1].carb1 = { food: "Rice", amount: 100 };
    p.intra.afterMeal = 1;
    const low = planToDayTabCells(p, "low", bank, seasoning);
    expect([low.C21, low.C32, low.H30]).toEqual(["Rice", "", 25]);
    expect(planToDayTabCells(p, "refeed", bank, seasoning).H30).toBe(0);
  });
});

const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-09-07", showDate: "2027-01-01", contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
const at = new Date("2026-10-26T18:10:00Z");
const isFormula = (value: CellWrite): value is { formula: string } => typeof value === "object";

describe("planToClientFile and checkClientFileWrites", () => {
  const writes = planToClientFile(plan(), bank, seasoning, client, at);

  it("writes exactly the 316 managed formula cells plus the day-tab values, and no Plan tab", () => {
    expect(Object.keys(writes).sort()).toEqual([...MANAGED_FORMULA_ADDRESSES.keys()].sort());
    expect(Object.keys(writes).sort()).toEqual(["Daily Tracker", "Dashboard", "High Day", "Logbook", "Low Day", "Refeed Day", "Training Plan"]);
    expect(writes.Plan).toBeUndefined();
    for (const t of COACH_ONLY_TABS) expect(writes[t]).toBeUndefined();
    for (const t of Object.keys(writes)) expect(CLIENT_TABS).toContain(t);
    expect(CLIENT_TABS).toHaveLength(9);

    const formulas = clientFormulaCells(plan(), client, at);
    const dayValues: Record<string, unknown> = Object.fromEntries((["high", "low", "refeed"] as const).map((d) => [DAY_TAB[d], planToDayTabCells(plan(), d, bank, seasoning)]));
    let formulaCount = 0;
    for (const [tab, cells] of Object.entries(writes)) {
      const written = Object.entries(cells).filter(([, value]) => isFormula(value));
      formulaCount += written.length;
      expect(written.map(([address]) => address).sort()).toEqual([...MANAGED_FORMULA_ADDRESSES.get(tab)!].sort());
      expect(Object.fromEntries(written.map(([address, value]) => [address, (value as { formula: string }).formula]))).toEqual(formulas[tab]);
      expect(Object.fromEntries(Object.entries(cells).filter(([, value]) => !isFormula(value)))).toEqual(dayValues[tab] ?? {});
    }
    expect(formulaCount).toBe(316);
  });
  it("writes the client's setup into the formulas the Dashboard and Daily Tracker hold", () => {
    expect(writes.Dashboard.I5).toEqual({ formula: '=IF(("Monday")="","",("Monday"))' });
    expect(writes.Dashboard.B18).toEqual({ formula: '=IF((46388)="","TBD",(46388))' });
    expect(writes["Daily Tracker"].C3).toEqual({ formula: '=IF((46272)="","",(46272))' });
    expect(writes["Daily Tracker"].I3).toEqual({ formula: '=IF((INT(NOW()+(-4)/24))="","",(INT(NOW()+(-4)/24)))' });
  });
  it("passes the shape check", () => {
    expect(checkClientFileWrites(writes)).toEqual([]);
  });
  it("refuses the Plan tab, coach-only tabs and tabs with nothing the app manages", () => {
    expect(checkClientFileWrites({ Plan: { B5: 1 } })).toEqual(['writes to unexpected tab "Plan"']);
    expect(checkClientFileWrites({ Plan: { B5: { formula: "=1" } } })).toEqual(['writes to unexpected tab "Plan"']);
    expect(checkClientFileWrites({ Coaching: { B5: 1 } })).toEqual(['writes to coach-only tab "Coaching"']);
    expect(checkClientFileWrites({ "Coach - Food Menu": { A1: "x" } })).toEqual(['writes to coach-only tab "Coach - Food Menu"']);
    expect(checkClientFileWrites({ "Food Swaps": { A1: "x" } })).toEqual(['writes to unexpected tab "Food Swaps"']);
  });
  it("allows a formula only at a managed address", () => {
    expect(checkClientFileWrites({ Dashboard: { A1: { formula: "=1" } } })).toEqual(["Dashboard!A1 is not a cell the app may write a formula to"]);
    // A day-tab input cell and one of the intra K/L cells the value writer owns.
    expect(checkClientFileWrites({ "High Day": { C21: { formula: "=1" }, K30: { formula: "=1" } } })).toEqual([
      "High Day!C21 is not a cell the app may write a formula to",
      "High Day!K30 is not a cell the app may write a formula to",
    ]);
    expect(checkClientFileWrites({ "High Day": { D30: { formula: "=1" } }, Logbook: { NH1: { formula: '=("Rest")' } } })).toEqual([]);
  });
  it("allows a plain value only at a day tab's input and lookup cells, never at a managed formula address", () => {
    expect(checkClientFileWrites({ Dashboard: { I5: "Monday" } })).toEqual(["Dashboard!I5 is a formula cell the app manages, so it may not hold a plain value"]);
    expect(checkClientFileWrites({ Logbook: { A1: "x" } })).toEqual(["Logbook!A1 is not a cell the app may write"]);
    const bad = { F21: 1, A21: "x", C29: "x", D30: 1, O30: "x", C3: 1, G20: 1, N21: 1, P25: "x", E106: "x", Z1: 1 };
    const problems = checkClientFileWrites({ "High Day": bad });
    expect(problems.map((p) => p.split(" is ")[0])).toEqual(Object.keys(bad).map((a) => `High Day!${a}`));
    expect(problems.filter((p) => p.includes("is a formula cell the app manages")).map((p) => p.split(" is ")[0])).toEqual(["High Day!D30", "High Day!O30", "High Day!C3", "High Day!Z1"]);
  });
  it("refuses a formula that does not start with = or that names a coach-only tab outside a text literal", () => {
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "Monday" } } })).toEqual(['Dashboard!I5 holds a formula that does not start with "="']);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "" } } })).toHaveLength(1);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: '=IF(Coaching!$O$10="","",Coaching!$O$10)' } } })).toEqual(['Dashboard!I5 holds a formula that mentions "Coaching" outside a text literal']);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "=coaching!O10" } } })).toHaveLength(1);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "=Plan!$O$10" } } })).toEqual(['Dashboard!I5 holds a formula that reads the "Plan" tab']);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "=IF('plan'!O10=\"\",\"\",1)" } } })).toEqual(['Dashboard!I5 holds a formula that reads the "Plan" tab']);
    expect(checkClientFileWrites({ Dashboard: { I5: { formula: "='Training Plan'!A1&\"Plan!B5\"" } } })).toEqual([]);
    expect(checkClientFileWrites({ "High Day": { O30: { formula: "=INDEX('Coach - Food Menu'!$B$98:$B$105,1)" } } })).toEqual(['High Day!O30 holds a formula that mentions "Coach - Food Menu" outside a text literal']);
    // A reference after a text literal, and one after a literal that ends in a doubled quote, are still found.
    expect(checkClientFileWrites({ Dashboard: { A29: { formula: '="Coaching call"&Coaching!$B$13' } } })).toHaveLength(1);
    expect(checkClientFileWrites({ Dashboard: { A29: { formula: '="say ""hi"""&Coaching!$B$13' } } })).toHaveLength(1);
  });
  it("accepts a quoted note that mentions Coaching or the Food Menu, doubled quotes included", () => {
    const p = plan();
    p.cardio.notes = 'Coaching call Friday: say "Coaching!$B$9" and \'Coach - Food Menu\'!A1';
    const noted = planToClientFile(p, bank, seasoning, client, at);
    expect(noted.Dashboard.A29).toEqual({ formula: expect.stringContaining('("Coaching call Friday: say ""Coaching!$B$9"" and \'Coach - Food Menu\'!A1")') });
    expect(checkClientFileWrites(noted)).toEqual([]);
  });
  it("refuses a value that is not a finite number or text", () => {
    expect(checkClientFileWrites({ "High Day": { C21: Number.NaN } })).toEqual(["High Day!C21 holds a value that is not a finite number or text"]);
    expect(checkClientFileWrites({ "High Day": { D21: Number.POSITIVE_INFINITY } })).toHaveLength(1);
  });
});

describe("CLIENT_FILE_TIME_ZONE", () => {
  it("is UTC", () => {
    expect(CLIENT_FILE_TIME_ZONE).toBe("Etc/UTC");
  });
});

describe("mergeClientFileWrites", () => {
  it("puts values and formulas side by side, on shared and separate tabs", () => {
    expect(mergeClientFileWrites({ "High Day": { C21: "Rice" } }, { "High Day": { Z1: "=1" }, Dashboard: { I5: "=2" } })).toEqual({
      "High Day": { C21: "Rice", Z1: { formula: "=1" } },
      Dashboard: { I5: { formula: "=2" } },
    });
  });
  it("throws when a value and a formula land on the same cell", () => {
    expect(() => mergeClientFileWrites({ "High Day": { C21: "Rice" } }, { "High Day": { C21: "=1" } })).toThrow("High Day!C21 would be written as both a value and a formula");
  });
});

describe("managedFormulasLeftOut", () => {
  const complete = () => planToClientFile(plan(), bank, seasoning, client, at);

  it("finds nothing left out of a whole client file's writes", () => {
    expect(managedFormulasLeftOut(complete())).toEqual([]);
  });
  it("names every managed cell that is left out or holds a plain value, in the table's order", () => {
    const writes = complete();
    delete writes["Daily Tracker"].J13;
    writes.Dashboard.I5 = "Monday";
    delete writes.Logbook;
    expect(managedFormulasLeftOut(writes)).toEqual(["Dashboard!I5", "Daily Tracker!J13", ...[1, 2, 3, 4, 5, 6, 7].map((n) => `Logbook!NH${n}`)]);
  });
  it("names all 316 for writes that hold no formula, and does not count the intra K and L cells the value writer owns", () => {
    const valuesOnly = Object.fromEntries(Object.entries(complete()).map(([tab, cells]) => [tab, Object.fromEntries(Object.entries(cells).filter(([, value]) => !isFormula(value)))]));
    expect(managedFormulasLeftOut(valuesOnly)).toHaveLength(316);
    expect(managedFormulasLeftOut({})).toHaveLength(316);
    expect(managedFormulasLeftOut(valuesOnly)).not.toContain("High Day!K30");
  });
});
