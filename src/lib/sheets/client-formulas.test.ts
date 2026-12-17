import { describe, expect, it } from "vitest";
import fixture from "./fixtures/client-formulas.json";
import { MANAGED_FORMULA_ADDRESSES, clientFormulaCells, coachingExpressions, sheetNumber, templateCoachingFormulas } from "./client-formulas";
import { emptyPlan } from "../plan/types";

const at = new Date("2026-10-26T18:00:00Z");
const monday = { effectiveFrom: "2026-09-07", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 };
const client = { timezone: "America/New_York", rules: [monday], startDate: "2026-09-07", showDate: "2027-01-01", contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };

describe("client formula table", () => {
  it("matches every original Coaching reference in the independently extracted blank master", () => {
    expect(templateCoachingFormulas()).toEqual(fixture);
  });

  it("replaces all Coaching references while leaving Food Menu nutrient cells to the resolved-value writer", () => {
    const cells = clientFormulaCells(emptyPlan(), client, at);
    const expected = Object.fromEntries(Object.entries(fixture).map(([tab, entries]) => [tab,
      Object.keys(entries).filter((a) => !["High Day", "Low Day", "Refeed Day"].includes(tab) || !/^[KL](30|41|52|63|74|85|96)$/.test(a)).sort(),
    ]));
    expect(Object.fromEntries(Object.entries(cells).map(([tab, entries]) => [tab, Object.keys(entries).sort()]))).toEqual(expected);
    for (const entries of Object.values(cells)) for (const formula of Object.values(entries)) {
      expect(formula).toMatch(/^=/);
      expect(formula).not.toMatch(/Coaching|Coach - Food Menu|#REF!/i);
    }
    expect(cells["High Day"].K30).toBeUndefined();
    expect(cells["High Day"].L96).toBeUndefined();
  });

  it("exports the 316 managed addresses without a plan: the cells it writes, and none of the 42 intra K/L cells", () => {
    const cells = clientFormulaCells(emptyPlan(), client, at);
    expect(Object.fromEntries([...MANAGED_FORMULA_ADDRESSES].map(([tab, addresses]) => [tab, [...addresses].sort()]))).toEqual(
      Object.fromEntries(Object.entries(cells).map(([tab, entries]) => [tab, Object.keys(entries).sort()])),
    );
    expect([...MANAGED_FORMULA_ADDRESSES.values()].reduce((n, addresses) => n + addresses.size, 0)).toBe(316);
    const valueOwned = ["High Day", "Low Day", "Refeed Day"].flatMap((tab) => [1, 2, 3, 4, 5, 6, 7].flatMap((meal) => [`K${19 + 11 * meal}`, `L${19 + 11 * meal}`].map((address) => ({ tab, address }))));
    expect(valueOwned).toHaveLength(42);
    for (const { tab, address } of valueOwned) {
      expect(templateCoachingFormulas()[tab][address]).toContain("'Coach - Food Menu'!");
      expect(MANAGED_FORMULA_ADDRESSES.get(tab)!.has(address)).toBe(false);
    }
    // Only those 42 read the Food Menu, so the explicit list leaves out exactly what the old content test did.
    const readsFoodMenu = Object.values(templateCoachingFormulas()).flatMap((entries) => Object.values(entries)).filter((formula) => formula.includes("'Coach - Food Menu'!"));
    expect(readsFoodMenu).toHaveLength(42);
  });

  it("keeps the chart tied to all 52 tracker averages and the sheet's original fallback formulas", () => {
    const cells = clientFormulaCells(emptyPlan(), client, at);
    expect(cells.Dashboard.AA2).toBe("=(1)");
    expect(cells.Dashboard.AA53).toBe("=(52)");
    expect(cells.Dashboard.AB2).toBe('=IF(OR((\'Daily Tracker\'!$E$13)="",$B$10=""),NA(),(\'Daily Tracker\'!$E$13)-$B$10)');
    expect(cells.Dashboard.AB53).toBe('=IF(OR((\'Daily Tracker\'!$E$421)="",$B$10=""),NA(),(\'Daily Tracker\'!$E$421)-$B$10)');
    expect(cells["Daily Tracker"].C3).toBe('=IF((46272)="","",(46272))');
  });

  it("quotes text literally, including quotes, newlines, formula-like text and reference-looking notes", () => {
    const plan = emptyPlan();
    plan.cardio.notes = 'Say "easy"\n=Coaching!$B$9';
    const cells = clientFormulaCells(plan, client, at);
    expect(cells.Dashboard.A29).toBe('=IF(("Say ""easy""\n=Coaching!$B$9")="","",("Say ""easy""\n=Coaching!$B$9"))');
    expect(plan.cardio.notes).toBe('Say "easy"\n=Coaching!$B$9');
  });

  it("maps targets, rotation and intra switches to the right day and row", () => {
    const plan = emptyPlan();
    plan.targets.high = { ...plan.targets.high, protein: 200, carbs: 300, fat: 60, water: 4.5, intraOn: true, intraCarbs: 25 };
    plan.rotation.mon = { diet: "high", training: "train" };
    plan.intra = { afterMeal: 3, salt: "1/4", noSalt: "1/2" };
    const expressions = coachingExpressions(plan, client, at);
    expect(expressions.G5).toBe("2540");
    expect(expressions.J5).toBe("4.5");
    expect(expressions.J6).toBe('""');
    expect(expressions.M5).toBe('"High"');
    expect(expressions.M8).toBe('"Train"');
    const cells = clientFormulaCells(plan, client, at);
    expect(cells["High Day"].D52).toBe('=IF(AND(("On")="On",(3)=3,$C$3>=3),IF((25)="","",(25)),"")');
    expect(cells["Low Day"].Z1).toBe('=("Off")');
    expect(cells["Refeed Day"].M6).toBe('=IF(("")="","",(""))');
    expect(cells["Training Plan"].N1).toBe('=("Train")');
    expect(cells.Logbook.NH7).toBe('=("Rest")');
    expect(cells["High Day"].O52).toContain('("1/4")');
  });

  it("computes cardio minutes from weekly minutes and sessions, with no goal when sessions are zero", () => {
    const plan = emptyPlan();
    plan.cardio = { weeklyMinutes: 100, sessionsPerWeek: 3, minutesPerSession: 999, stepGoal: 8000, notes: "" };
    expect(coachingExpressions(plan, client, at).B11).toBe("33.3");
    plan.cardio.weeklyMinutes = 150; plan.cardio.sessionsPerWeek = 4;
    expect(coachingExpressions(plan, client, at).B11).toBe("37.5");
    plan.cardio.sessionsPerWeek = 0;
    expect(coachingExpressions(plan, client, at).B11).toBe('""');
  });

  it("shows the sheet's own \"not set\" text for a goal of 0", () => {
    const plan = emptyPlan();
    plan.cardio = { weeklyMinutes: 0, sessionsPerWeek: 0, minutesPerSession: 0, stepGoal: 0, notes: "" };
    const expressions = coachingExpressions(plan, client, at);
    expect([expressions.B9, expressions.B10, expressions.B11, expressions.B12]).toEqual(['""', '""', '""', '""']);
    const cells = clientFormulaCells(plan, client, at);
    expect(cells["Daily Tracker"].H4).toMatch(/^=IF\(\(""\)="","STEPS: not set"/);
    expect(cells["Daily Tracker"].D4).toMatch(/^=IF\(OR\(\(""\)="",\(""\)=""\),"CARDIO: not set"/);
    plan.cardio = { weeklyMinutes: 120, sessionsPerWeek: 3, minutesPerSession: 40, stepGoal: 9000, notes: "" };
    const set = coachingExpressions(plan, client, at);
    expect([set.B9, set.B10, set.B11, set.B12]).toEqual(["120", "3", "40", "9000"]);
  });

  it("leaves a target of 0 blank on the day tab and Dashboard, but never the meal count or intra carbs", () => {
    const plan = emptyPlan();
    plan.targets.low = { ...plan.targets.low, meals: 0, protein: 180, carbs: 0, fiber: 0, fat: 0, sodiumMg: 0, potassiumMg: 3000, intraOn: true, intraCarbs: 0 };
    const expressions = coachingExpressions(plan, client, at);
    expect(["C6", "D6", "E6", "F6", "G6", "H6", "I6"].map((cell) => expressions[cell])).toEqual(["180", '""', '""', '""', "720", '""', "3000"]);
    expect([expressions.B6, expressions.K6]).toEqual(["0", "0"]);
    // The untouched High and Refeed rows (all 0): every target blank, calories included.
    expect(["C5", "D5", "E5", "F5", "G5", "H5", "I5", "C7", "G7", "I7"].map((cell) => expressions[cell])).toEqual(Array(10).fill('""'));
    const cells = clientFormulaCells(plan, client, at);
    expect(cells["Low Day"].G6).toBe('=IF((180)="","",(180))');
    expect(cells["Low Day"].H6).toBe('=IF(("")="","",(""))');
    expect(cells["Low Day"].F6).toBe('=IF((720)="","",(720))');
    expect(cells.Dashboard.C23).toBe('=IF((180)="","",(180))');
    expect(cells["Low Day"].C3).toBe("=(0)");
    expect(cells["Low Day"].D41).toContain("IF((0)=\"\",\"\",(0))");
  });

  it("preserves missing setup and show-date fallbacks rather than substituting date zero", () => {
    const cells = clientFormulaCells(emptyPlan(), { ...client, startDate: null, showDate: null, rules: [] }, at);
    expect(cells.Dashboard.B18).toBe('=IF(("")="","TBD",(""))');
    expect(cells.Dashboard.I5).toBe('=IF(("")="","",(""))');
    expect(cells["Daily Tracker"].C3).toBe('=IF(("")="","",(""))');
    expect(coachingExpressions(emptyPlan(), client, at).R11).toBe("46388");
  });

  it("uses the client's current schedule and UTC offset, including DST and fractional hours", () => {
    expect(coachingExpressions(emptyPlan(), client, at).S10).toBe("INT(NOW()+(-4)/24)");
    expect(coachingExpressions(emptyPlan(), client, new Date("2026-12-01T18:00:00Z")).S10).toBe("INT(NOW()+(-5)/24)");
    expect(coachingExpressions(emptyPlan(), { ...client, timezone: "Asia/Kolkata" }, at).S10).toBe("INT(NOW()+(5.5)/24)");
    const changed = { ...client, rules: [monday, { ...monday, effectiveFrom: "2026-10-27", days: [2, 5], mainWeekday: 5 }] };
    expect(coachingExpressions(emptyPlan(), changed, new Date("2026-10-27T03:30:00Z")).O10).toBe('"Monday"');
    expect(coachingExpressions(emptyPlan(), changed, new Date("2026-10-27T04:30:00Z")).O10).toBe('"Friday"');
  });

  it("refuses non-finite plan numbers before they can become invalid sheet formulas", () => {
    const plan = emptyPlan();
    plan.targets.high.water = NaN;
    expect(() => clientFormulaCells(plan, client, at)).toThrow("finite (Coaching J5)");
  });

  it("keeps float noise out of formula text", () => {
    const plan = emptyPlan();
    plan.targets.high = { ...plan.targets.high, protein: 150.1, carbs: 200.2, fat: 55.5 };
    expect(150.1 * 4 + 200.2 * 4 + 55.5 * 9).not.toBe(1900.7);
    expect(coachingExpressions(plan, client, at).G5).toBe("1900.7");
    expect(sheetNumber(0.1 + 0.2)).toBe(0.3);
    expect(String(sheetNumber(100 / 3))).toBe("33.3333333333333");
  });
});
