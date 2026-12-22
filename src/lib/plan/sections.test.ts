import { describe, expect, it } from "vitest";
import { flattenValues, toStrings } from "./form";
import { SECTIONS, dayHasError, editedSections, errorSections, listTitles, revealTarget, sectionOf, sectionTitle } from "./sections";
import { emptyPlan } from "./types";
import { validatePlan } from "./validate";

type Values = Record<string, unknown>;

/** A plan with every kind of value set, the optional numbers and the rows of every list included. */
function fullPlan() {
  const plan = emptyPlan();
  plan.mode = "macros";
  plan.targets.high.water = 3;
  plan.meals.high[0].carb1 = { food: "Test rice", amount: 100 };
  plan.training.managed = true;
  plan.training.days.mon.session = "Test legs";
  plan.training.days.mon.exercises[0] = { name: "Test squat", warmupSets: "2", workingSets: "3", repRange: "6-8", rir: "1", notes: "Test" };
  plan.supplements.rows[0] = { name: "Test fish oil", dosage: "1", timing: "AM", withFood: "Yes", notes: "", link: "" };
  plan.dayNotes.meals.high[0] = { notes: "Test note", water: 0.5 };
  plan.dashboard.dob = "1990-01-01";
  plan.dashboard.heightFt = 5;
  plan.dashboard.keyDates[0] = { date: "2027-01-01", event: "Test show" };
  plan.dashboard.freeMeal.high = "Test meal";
  plan.standardTexts.expectations[0] = "Test expectation";
  return plan;
}

/** Every value of the editor's form replaced by one that fails its check: not a number, not on or off, too long. */
function invalidInput(): Values {
  const out: Values = {};
  for (const [path] of flattenValues(toStrings(emptyPlan()) as Values)) {
    const parts = path.split(".");
    let n = out;
    for (const p of parts.slice(0, -1)) n = (n[p] ??= {}) as Values;
    n[parts[parts.length - 1]] = `x${"\n".repeat(2)}${"x".repeat(5000)}`;
  }
  return out;
}

describe("sectionOf", () => {
  it("maps every path the editor posts, for an empty plan and a filled one, to a section", () => {
    for (const plan of [emptyPlan(), fullPlan()]) {
      const unmapped = flattenValues(toStrings(plan) as Values)
        .map(([path]) => path)
        .filter((path) => sectionOf(path) === null);
      expect(unmapped).toEqual([]);
    }
  });

  it("maps every error key the save can return to a section", () => {
    const r = validatePlan(invalidInput());
    expect(r.ok).toBe(false);
    const keys = r.ok ? [] : Object.keys(r.errors);
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((k) => sectionOf(k) === null)).toEqual([]);
    // Every section has something that can fail.
    expect(errorSections(r.ok ? {} : r.errors)).toEqual([...SECTIONS]);
  });

  it("puts the day settings, meals, targets, intra-workout and free meals in Meals and macros, the other details in their own sections", () => {
    const at = (input: Values) => {
      const r = validatePlan(input);
      return r.ok ? {} : r.errors;
    };
    const cases: [Values, string, string][] = [
      [{ mode: "both" }, "mode", "meals"],
      [{ days: { high: { name: "" } } }, "days.high.name", "meals"],
      [{ targets: { low: { protein: "x" } } }, "targets.low.protein", "meals"],
      [{ intra: { afterMeal: "99" } }, "intra.afterMeal", "meals"],
      [{ dashboard: { freeMeal: { refeed: "x".repeat(61) } } }, "dashboard.freeMeal.refeed", "meals"],
      [{ rotation: { mon: { diet: "x" } } }, "rotation.mon.diet", "rotation"],
      [{ training: { managed: "maybe" } }, "training.managed", "training"],
      [{ supplements: { managed: "maybe" } }, "supplements.managed", "supplements"],
      [{ dayNotes: { meals: { high: { 0: { water: "11" } } } } }, "dayNotes.meals.high.0.water", "dayNotes"],
      [{ dashboard: { heightFt: "9" } }, "dashboard.heightFt", "dashboard"],
      [{ standardTexts: { expectations: { 2: "a\nb" } } }, "standardTexts.expectations.2", "standardTexts"],
      [{ cardio: { notes: "x".repeat(5000) } }, "cardio.notes", "cardio"],
    ];
    for (const [input, key, section] of cases) {
      expect(Object.keys(at(input))).toContain(key);
      expect(sectionOf(key)).toBe(section);
    }
    expect(sectionOf("reason")).toBeNull();
  });
});

describe("editedSections and errorSections", () => {
  it("marks the sections whose values differ from the saved ones, as saving compares them", () => {
    const saved = toStrings(emptyPlan()) as Values;
    expect(editedSections(saved, saved)).toEqual(new Set());
    const values = structuredClone(saved) as { targets: { high: Values }; dashboard: Values & { freeMeal: Values }; cardio: Values };
    values.targets.high.protein = " 0.0 ";
    expect(editedSections(saved, values)).toEqual(new Set());
    values.dashboard.freeMeal.high = "Test meal";
    values.cardio.notes = "Test";
    expect(editedSections(saved, values)).toEqual(new Set(["meals", "cardio"]));
    values.dashboard.division = "Test";
    expect(editedSections(saved, values)).toEqual(new Set(["meals", "dashboard", "cardio"]));
  });

  it("marks text retyped as another way to write the same number, which saving records, but not a number box", () => {
    const saved = toStrings(fullPlan()) as Values;
    const values = structuredClone(saved) as Record<string, Record<string, Record<string, Record<string, string>>>>;
    values.supplements.rows[0].dosage = "1.0";
    expect(editedSections(saved, values)).toEqual(new Set(["supplements"]));
    (values.dayNotes.meals.high[0] as unknown as Record<string, string>).water = "0.50";
    expect(editedSections(saved, values)).toEqual(new Set(["supplements"]));
  });

  it("lists the sections with an error in on-screen order, and names them as a sentence does", () => {
    const ids = errorSections({ "cardio.notes": "x", "training.managed": "x", "targets.high.fat": "x", "unknown.path": "x" });
    expect(ids).toEqual(["meals", "training", "cardio"]);
    expect(listTitles(ids, "meals")).toBe("Meals and macros, Training and Cardio and steps");
    expect(listTitles(["supplements", "training"], "meals")).toBe("Supplements and Training");
    expect(listTitles(["meals"], "macros")).toBe("Macros");
    expect(listTitles([], "meals")).toBe("");
    expect(sectionTitle("meals", "meals")).toBe("Meals and macros");
  });
});

describe("revealTarget", () => {
  const days = ["high", "low", "refeed"] as const;

  it("opens every section with an error, in on-screen order, and keeps the shown day when it has one", () => {
    const errors = { "cardio.notes": "x", "training.days.mon.0.sets": "x", "targets.high.protein": "x", "meals.low.0.carb1.amount": "x" };
    expect(revealTarget(errors, "high", days)).toEqual({ open: ["meals", "training", "cardio"], day: "high" });
  });

  it("shows the first day tab with an error when the shown one has none", () => {
    expect(revealTarget({ "meals.low.0.carb1.amount": "x", "dashboard.freeMeal.refeed": "x" }, "high", days).day).toBe("low");
    expect(revealTarget({ "days.refeed.name": "x" }, "high", days).day).toBe("refeed");
  });

  it("keeps the shown day when no day on screen has the error, or the error is not in Meals and macros", () => {
    expect(revealTarget({ "days.refeed.name": "x" }, "high", ["high", "low"] as const).day).toBe("high");
    expect(revealTarget({ "supplements.0.name": "x" }, "low", days)).toEqual({ open: ["supplements"], day: "low" });
  });
});

describe("dayHasError", () => {
  it("counts a day's name, targets, meals and free meal, and nothing of another day", () => {
    for (const key of ["days.low.name", "targets.low.protein", "meals.low.2.fat.food", "dashboard.freeMeal.low"])
      expect(dayHasError({ [key]: "x" }, "low")).toBe(true);
    expect(dayHasError({ "targets.high.protein": "x", "dashboard.name": "x", "intra.afterMeal": "x" }, "low")).toBe(false);
  });
});
