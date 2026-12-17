import { describe, expect, it } from "vitest";
import { dayNotesWarnings, waterAcrossMeals } from "./day-notes";
import { diffPlans } from "./diff";
import { firstPlan } from "./first-plan";
import { fieldLabel, valueLabel } from "./labels";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { DIETS, MAX_MEALS, blankDayNotes, emptyPlan, withDefaults, type Plan } from "./types";
import { MEAL_NOTES_MAX, MEAL_WATER_MAX, SENSITIVITIES_MAX, validatePlan } from "./validate";

/** A plan as stored or posted before day notes existed: no dayNotes key at all. */
const withoutDayNotes = (plan: Plan): Omit<Plan, "dayNotes"> => {
  const copy: Partial<Plan> = { ...plan };
  delete copy.dayNotes;
  return copy as Omit<Plan, "dayNotes">;
};

describe("day notes defaults", () => {
  it("gives an empty plan unmanaged, blank day notes with eight meals per day type", () => {
    const n = emptyPlan().dayNotes;
    expect(n).toEqual(blankDayNotes());
    expect(n.managed).toBe(false);
    expect(n.sensitivities).toBe("");
    for (const diet of DIETS) {
      expect(n.meals[diet]).toHaveLength(MAX_MEALS);
      for (const meal of n.meals[diet]) expect(meal).toEqual({ notes: "", water: null });
    }
  });

  it("reads a plan saved before day notes existed as not managed and blank, and keeps saved notes and water", () => {
    expect(withDefaults(withoutDayNotes(emptyPlan())).dayNotes).toEqual(blankDayNotes());

    const saved = emptyPlan();
    saved.dayNotes.managed = true;
    saved.dayNotes.sensitivities = "Test sensitivity";
    saved.dayNotes.meals.low[3] = { notes: "Test note", water: 0.5 };
    expect(withDefaults(JSON.parse(JSON.stringify(saved))).dayNotes).toEqual(saved.dayNotes);
  });

  it("records no day notes change when a plan saved before day notes existed gets an unrelated edit from a form without them", () => {
    const form = withoutDayNotes(emptyPlan());
    const edited = validatePlan({ ...form, cardio: { ...form.cardio, stepGoal: 9000 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const paths = diffPlans(withDefaults(JSON.parse(JSON.stringify(withoutDayNotes(emptyPlan())))), edited.plan).map((c) => c.fieldPath);
    expect(paths).toEqual(["cardio.stepGoal"]);
  });
});

describe("validatePlan with day notes", () => {
  it("defaults a missing day notes section to blank, unmanaged notes", () => {
    const r = validatePlan(withoutDayNotes(emptyPlan()));
    expect(r.ok && r.plan.dayNotes).toEqual(blankDayNotes());
  });

  it("trims text, reads water as a form sends it, and takes the switch as a form sends it", () => {
    const r = validatePlan({
      ...emptyPlan(),
      dayNotes: {
        managed: "true",
        sensitivities: "  Test sensitivity ",
        meals: { high: { "0": { notes: " Test note ", water: "0.5" }, "7": { notes: "", water: " 10 " } }, refeed: { "2": { water: "" } } },
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.dayNotes.managed).toBe(true);
    expect(r.plan.dayNotes.sensitivities).toBe("Test sensitivity");
    expect(r.plan.dayNotes.meals.high[0]).toEqual({ notes: "Test note", water: 0.5 });
    expect(r.plan.dayNotes.meals.high[7]).toEqual({ notes: "", water: 10 });
    expect(r.plan.dayNotes.meals.refeed[2]).toEqual({ notes: "", water: null });
    expect(r.plan.dayNotes.meals.low).toEqual(blankDayNotes().meals.low);
  });

  it("reads empty, blank, missing and null water as not set, and keeps 0", () => {
    const input = emptyPlan();
    const raw = JSON.parse(JSON.stringify(input));
    raw.dayNotes.meals.high[0].water = "";
    raw.dayNotes.meals.high[1].water = "   ";
    delete raw.dayNotes.meals.high[2].water;
    raw.dayNotes.meals.high[3].water = null;
    raw.dayNotes.meals.high[4].water = 0;
    const r = validatePlan(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.dayNotes.meals.high.slice(0, 5).map((m) => m.water)).toEqual([null, null, null, null, 0]);
  });

  it("refuses water outside 0 to 10 litres or not a number, text over the caps, non-text and a bad switch", () => {
    expect([SENSITIVITIES_MAX, MEAL_NOTES_MAX, MEAL_WATER_MAX]).toEqual([500, 300, 10]);
    const raw = JSON.parse(JSON.stringify(emptyPlan()));
    raw.dayNotes.managed = "maybe";
    raw.dayNotes.sensitivities = "s".repeat(501);
    raw.dayNotes.meals.high[0] = { notes: "n".repeat(301), water: 10.5 };
    raw.dayNotes.meals.low[1] = { notes: 12, water: -0.1 };
    raw.dayNotes.meals.refeed[7] = { notes: "", water: "a lot" };
    const r = validatePlan(raw);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      "dayNotes.managed": "Choose on or off",
      "dayNotes.sensitivities": "Keep it under 500 characters",
      "dayNotes.meals.high.0.notes": "Keep it under 300 characters",
      "dayNotes.meals.high.0.water": "Must be between 0 and 10",
      "dayNotes.meals.low.1.notes": "Must be text",
      "dayNotes.meals.low.1.water": "Must be between 0 and 10",
      "dayNotes.meals.refeed.7.water": "Enter a number",
    });
  });

  it("accepts text exactly at the limits and water from 0 to 10 with decimals", () => {
    const input = emptyPlan();
    input.dayNotes.sensitivities = "s".repeat(500);
    input.dayNotes.meals.high[0] = { notes: "n".repeat(300), water: 0 };
    input.dayNotes.meals.high[1] = { notes: "", water: 10 };
    input.dayNotes.meals.high[2] = { notes: "", water: 0.75 };
    expect(validatePlan(input).ok).toBe(true);
  });
});

describe("day notes in the change log", () => {
  it("records each changed day notes field and names it in plain words, with the coach's day names", () => {
    const before = emptyPlan();
    const after = structuredClone(before);
    after.dayNotes.managed = true;
    after.dayNotes.sensitivities = "Test sensitivity";
    after.dayNotes.meals.high[1] = { notes: "Test note", water: 0.5 };
    const names = { high: "Training day" };
    const lines = diffPlans(before, after).map((c) => `${fieldLabel(c.fieldPath, names)}: ${valueLabel(c.fieldPath, c.oldValue, names)} to ${valueLabel(c.fieldPath, c.newValue, names)}`);
    expect(lines).toEqual([
      "Day notes and water managed by the app: off to on",
      "Training day meal 2 notes: none to Test note",
      "Training day meal 2 water: none to 0.5 L",
      "Food sensitivities: none to Test sensitivity",
    ]);
  });

  it("labels every day notes field and leaves an unknown day notes path as it is", () => {
    expect(fieldLabel("dayNotes.managed")).toBe("Day notes and water managed by the app");
    expect(fieldLabel("dayNotes.sensitivities")).toBe("Food sensitivities");
    expect(fieldLabel("dayNotes.meals.high.0.notes")).toBe("High day meal 1 notes");
    expect(fieldLabel("dayNotes.meals.refeed.7.water")).toBe("Refeed day meal 8 water");
    expect(fieldLabel("dayNotes.meals.low.2.water", { low: "Rest day" })).toBe("Rest day meal 3 water");
    expect(fieldLabel("dayNotes.meals.other.0.notes")).toBe("dayNotes.meals.other.0.notes");
    expect(fieldLabel("dayNotes.meals.high.x.notes")).toBe("dayNotes.meals.high.x.notes");
    expect(fieldLabel("dayNotes.meals.high.0.salt")).toBe("dayNotes.meals.high.0.salt");
    expect(fieldLabel("dayNotes.constructor")).toBe("dayNotes.constructor");
  });

  it("shows day notes text as typed, without changing its case", () => {
    expect(valueLabel("dayNotes.sensitivities", "test NUTS")).toBe("test NUTS");
    expect(valueLabel("dayNotes.meals.high.0.notes", "")).toBe("none");
    expect(valueLabel("dayNotes.meals.high.0.water", 1)).toBe("1 L");
  });
});

describe("day notes in the editor", () => {
  it("starts a client's first plan with day notes managed only when they have no linked sheet, as training and supplements", () => {
    expect([firstPlan(false, MASTER_STANDARD_TEXTS).dayNotes.managed, firstPlan(false, MASTER_STANDARD_TEXTS).supplements.managed]).toEqual([true, true]);
    expect([firstPlan(true, MASTER_STANDARD_TEXTS).dayNotes.managed, firstPlan(true, MASTER_STANDARD_TEXTS).supplements.managed]).toEqual([false, false]);
    expect(firstPlan(false, MASTER_STANDARD_TEXTS).dayNotes.meals).toEqual(blankDayNotes().meals);
  });

  it("adds one line to what will change when the switch goes on, and none otherwise", () => {
    const off = emptyPlan();
    const on = structuredClone(off);
    on.dayNotes.managed = true;
    expect(dayNotesWarnings(off, on)).toEqual([
      "The food sensitivities, meal notes and water on the sheet's day tabs are replaced by these at the next Update sheet, empty boxes included.",
    ]);
    // Already on, turned off, or left off with a note edited: the change list says it all.
    const edited = structuredClone(on);
    edited.dayNotes.meals.high[0].notes = "Test note";
    expect(dayNotesWarnings(on, edited)).toEqual([]);
    expect(dayNotesWarnings(on, off)).toEqual([]);
    const offEdited = structuredClone(off);
    offEdited.dayNotes.sensitivities = "Test sensitivity";
    expect(dayNotesWarnings(off, offEdited)).toEqual([]);
  });

  it("adds up the water of the meals given, to one decimal, skipping empty and unreadable values", () => {
    expect(waterAcrossMeals(["0.5", "1", "", " 0.25 "])).toBe("1.8");
    expect(waterAcrossMeals(["0.1", "0.2"])).toBe("0.3");
    expect(waterAcrossMeals(["abc", "-1", ""])).toBe("0.0");
    expect(waterAcrossMeals([])).toBe("0.0");
    expect(waterAcrossMeals(["1", "11", "1e1"])).toBe("11.0");
  });
});
