import { describe, expect, it } from "vitest";
import { type Values, dayNameIn, formToObject, getAt, mealCountIn, setAt, shownDays, toStrings } from "./form";
import { blankDashboard, blankStandardTexts, emptyPlan } from "./types";
import { validatePlan } from "./validate";

describe("formToObject", () => {
  it("nests dotted paths and skips non-plan and framework fields", () => {
    const o = formToObject([
      ["clientId", "abc"],
      ["reason", "why"],
      ["$ACTION_ID_x", "1"],
      ["targets.high.protein", "220"],
      ["targets.high.carbs", "380"],
      ["cardio.stepGoal", "9000"],
    ]);
    expect(o).toEqual({ targets: { high: { protein: "220", carbs: "380" } }, cardio: { stepGoal: "9000" } });
  });
  it("ignores paths that could pollute prototypes", () => {
    const o = formToObject([
      ["__proto__.polluted", "1"],
      ["a.constructor.prototype.x", "1"],
      ["a..b", "1"],
      ["ok.field", "yes"],
    ]);
    expect(o).toEqual({ ok: { field: "yes" } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("carries a whole plan, the training programme, supplement list, day notes, Dashboard details and standard texts included, through the editor's dotted fields", () => {
    const plan = emptyPlan();
    plan.training = { ...plan.training, managed: true, program: "Test programme", phase: "Block 1", span: "4 weeks" };
    plan.training.days.mon.session = "Test push";
    plan.training.days.mon.exercises[0] = { name: "Test press", warmupSets: "2", workingSets: "3", repRange: "8-10", rir: "1-2", notes: "Test note" };
    plan.training.days.sun.exercises[8] = { name: "Test walk", warmupSets: "", workingSets: "1", repRange: "20-30", rir: "", notes: "" };
    plan.supplements.managed = true;
    plan.supplements.rows[0] = { name: "Test powder", dosage: "5", timing: "Morning", withFood: "With food", notes: "Test note", link: "https://example.com/test" };
    plan.supplements.rows[14] = { name: "Test capsule", dosage: "", timing: "", withFood: "", notes: "", link: "" };
    plan.dayNotes = { ...plan.dayNotes, managed: true, sensitivities: "Test sensitivity" };
    plan.dayNotes.meals.high[0] = { notes: "Test note", water: 0.5 };
    plan.dayNotes.meals.refeed[7] = { notes: "", water: 1 };
    // Every Dashboard field, a gap in the key dates and the free meal of each day type, a hidden third day's included.
    plan.days.refeed.enabled = false;
    plan.dashboard = { ...plan.dashboard, managed: true, dob: "1990-04-07", heightFt: 5, heightIn: 9.5, prevStageWeight: 180.4, endDate: "2027-05-01", division: "Test division" };
    plan.dashboard.keyDates[0] = { date: "2027-02-14", event: "Test check-in" };
    plan.dashboard.keyDates[2] = { date: "2027-03-01", event: "Test break" };
    plan.dashboard.keyDates[5] = { date: null, event: "Test event" };
    plan.dashboard.freeMeal = { high: "Test high meal", low: "Test low meal", refeed: "Test free meal" };
    // Standard texts with a gap, multi-line boxes and lines starting with "- " and "=".
    plan.standardTexts = {
      managed: true,
      expectations: ["Test expectation one", "", "Test expectation three", "Test expectation four", "Test expectation five"],
      disclaimer: "Test disclaimer.",
      trackerNotes: { log: "- Test log one\n  >> Test sub-line\n\n- Test log two", meals: "Test meal notes", activity: "" },
      overview: "Test overview one\n\nTest overview two",
      noteLines: ["=Test note", "- Test dash", "", "", "", "", "Test last note"],
    };
    // As the plan editor posts it: every leaf as text under its dotted path, arrays by index, an unset number as "".
    const leaves = (value: unknown, path: string): [string, string][] =>
      value !== null && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k)) : [[path, value === null ? "" : String(value)]];
    const checked = validatePlan(formToObject(leaves(plan, "")), { knownFoods: new Set(), knownTsp: new Map() });
    expect(checked.ok && checked.plan).toEqual(plan);
  });

  it("validates a form that posts no Dashboard details section to blank, unmanaged ones", () => {
    const leaves = (value: unknown, path: string): [string, string][] =>
      value !== null && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k)) : [[path, value === null ? "" : String(value)]];
    const fields = leaves(emptyPlan(), "").filter(([path]) => !path.startsWith("dashboard."));
    const checked = validatePlan(formToObject(fields), { knownFoods: new Set(), knownTsp: new Map() });
    expect(checked.ok ? checked.plan.dashboard : checked.errors).toEqual(blankDashboard());
  });

  it("validates a form that posts no standard texts section to blank, unmanaged ones", () => {
    const leaves = (value: unknown, path: string): [string, string][] =>
      value !== null && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k)) : [[path, value === null ? "" : String(value)]];
    const fields = leaves(emptyPlan(), "").filter(([path]) => !path.startsWith("standardTexts."));
    const checked = validatePlan(formToObject(fields), { knownFoods: new Set(), knownTsp: new Map() });
    expect(checked.ok ? checked.plan.standardTexts : checked.errors).toEqual(blankStandardTexts());
  });
});

describe("the editor's day types", () => {
  const start = toStrings(emptyPlan()) as Values;
  const read = (...pairs: [string, string][]) => {
    const values = setAt(start, ...pairs);
    return (path: string) => getAt(values, path);
  };

  it("names a day as the coach typed it, or by its default while the box is empty", () => {
    expect(dayNameIn(read(["days.high.name", " Test day "]), "high")).toBe("Test day");
    expect(dayNameIn(read(["days.high.name", "  "]), "high")).toBe("High day");
    // The values given are left as they were.
    expect(getAt(start, "days.high.name")).toBe("High day");
  });

  it("hides the third day when it is off, unless it needs a fix", () => {
    expect(shownDays(read(), () => false)).toEqual(["high", "low", "refeed"]);
    expect(shownDays(read(["days.refeed.enabled", "false"]), () => false)).toEqual(["high", "low"]);
    expect(shownDays(read(["days.refeed.enabled", "false"]), (d) => d === "refeed")).toEqual(["high", "low", "refeed"]);
  });

  it("counts a day's meals from whatever is typed: whole, from 0 to 8", () => {
    const counts = ["3", "", "abc", "2.5", "-1", "12"].map((text) => mealCountIn(read(["targets.low.meals", text]), "low"));
    expect(counts).toEqual([3, 0, 0, 2, 0, 8]);
  });
});
