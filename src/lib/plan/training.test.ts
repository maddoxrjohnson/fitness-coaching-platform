import { describe, expect, it } from "vitest";
import { diffPlans } from "./diff";
import { fieldLabel, valueLabel } from "./labels";
import { loggedRowWarnings, trainingWarnings } from "./training";
import { emptyPlan, EXERCISE_FIELDS, MAX_EXERCISES, WEEKDAYS, withDefaults, type Plan } from "./types";
import { validatePlan } from "./validate";

/** A valid plan as a form would send it: the empty plan with every weekday on an enabled day type. */
const base = (): Plan => emptyPlan();

/** A plan as stored or posted before training existed: no training key at all. */
const withoutTraining = (plan: Plan): Omit<Plan, "training"> => {
  const copy: Partial<Plan> = { ...plan };
  delete copy.training;
  return copy as Omit<Plan, "training">;
};

const withExercise = (plan: Plan, day: (typeof WEEKDAYS)[number], row: number, over: Partial<Plan["training"]["days"]["mon"]["exercises"][number]>): Plan => {
  const next = structuredClone(plan);
  Object.assign(next.training.days[day].exercises[row], over);
  return next;
};

describe("training defaults", () => {
  it("gives an empty plan an unmanaged programme with nine blank rows per weekday", () => {
    const t = emptyPlan().training;
    expect(t.managed).toBe(false);
    expect([t.program, t.phase, t.span]).toEqual(["", "", ""]);
    for (const day of WEEKDAYS) {
      expect(t.days[day].session).toBe("");
      expect(t.days[day].exercises).toHaveLength(MAX_EXERCISES);
      for (const row of t.days[day].exercises) expect(Object.keys(row)).toEqual([...EXERCISE_FIELDS]);
    }
  });

  it("reads a plan saved before training existed as not managed, and keeps a saved programme", () => {
    const old = withDefaults({ cardio: { weeklyMinutes: 120 } });
    expect(old.training.managed).toBe(false);
    expect(old.training.days.sat.exercises).toHaveLength(MAX_EXERCISES);

    const saved = withExercise(base(), "wed", 4, { name: "Test press", repRange: "8-10" });
    saved.training.managed = true;
    saved.training.program = "Test block";
    const back = withDefaults(JSON.parse(JSON.stringify(saved)));
    expect(back.training).toEqual(saved.training);
  });

  it("records no training change when a plan saved before training existed gets an unrelated edit from a form without training", () => {
    const oldJson = withoutTraining(base());
    const form = withoutTraining(base());
    const edited = validatePlan({ ...form, cardio: { ...form.cardio, stepGoal: 9000 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const paths = diffPlans(withDefaults(JSON.parse(JSON.stringify(oldJson))), edited.plan).map((c) => c.fieldPath);
    expect(paths).toEqual(["cardio.stepGoal"]);
  });

  it("keeps a short saved exercise list in its rows and fills the rest", () => {
    const p = withDefaults({ training: { days: { mon: { exercises: [{ name: "Test squat" }] } } } });
    expect(p.training.days.mon.exercises).toHaveLength(MAX_EXERCISES);
    expect(p.training.days.mon.exercises[0]).toEqual({ name: "Test squat", warmupSets: "", workingSets: "", repRange: "", rir: "", notes: "" });
    expect(p.training.days.mon.exercises[1].name).toBe("");
  });
});

describe("validatePlan with training", () => {
  it("defaults a missing training section to an empty, unmanaged programme", () => {
    const r = validatePlan(withoutTraining(base()));
    expect(r.ok && r.plan.training).toEqual(emptyPlan().training);
  });

  it("trims text, keeps gaps between rows, and takes the switch as a form sends it", () => {
    const input = withExercise(base(), "mon", 2, { name: "  Test row  ", warmupSets: " 2 ", workingSets: "2-3", repRange: " 8-10 ", rir: "1", notes: " slow down " });
    input.training.program = "  Test block ";
    input.training.days.mon.session = " Push ";
    const r = validatePlan({ ...input, training: { ...input.training, managed: "true" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.training.managed).toBe(true);
    expect(r.plan.training.program).toBe("Test block");
    expect(r.plan.training.days.mon.session).toBe("Push");
    expect(r.plan.training.days.mon.exercises[0].name).toBe("");
    expect(r.plan.training.days.mon.exercises[2]).toEqual({ name: "Test row", warmupSets: "2", workingSets: "2-3", repRange: "8-10", rir: "1", notes: "slow down" });
  });

  it("accepts rows keyed by index, as a posted form has them", () => {
    const input = { ...base(), training: { days: { tue: { exercises: { "3": { name: "Test curl" } } } } } };
    const r = validatePlan(input);
    expect(r.ok && r.plan.training.days.tue.exercises[3].name).toBe("Test curl");
  });

  it("refuses sets, reps or notes on a row with no exercise name", () => {
    const r = validatePlan(withExercise(base(), "fri", 1, { repRange: "8-10" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({ "training.days.fri.exercises.1.name": "Enter the exercise name" });
  });

  it("refuses text over each field's limit, non-text values and a bad switch", () => {
    const input = withExercise(base(), "mon", 0, { name: "x".repeat(81), repRange: "9".repeat(21), notes: "n".repeat(301) });
    input.training.span = "s".repeat(61);
    input.training.days.sun.session = "p".repeat(81);
    const raw = JSON.parse(JSON.stringify(input));
    raw.training.managed = "maybe";
    raw.training.phase = 4;
    raw.training.days.tue.exercises[0].name = 12;
    const r = validatePlan(raw);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      "training.managed": "Choose on or off",
      "training.phase": "Must be text",
      "training.span": "Keep it under 60 characters",
      "training.days.mon.exercises.0.name": "Keep it under 80 characters",
      "training.days.mon.exercises.0.repRange": "Keep it under 20 characters",
      "training.days.mon.exercises.0.notes": "Keep it under 300 characters",
      "training.days.tue.exercises.0.name": "Must be text",
      "training.days.sun.session": "Keep it under 80 characters",
    });
  });

  it("accepts text exactly at the limits", () => {
    const input = withExercise(base(), "mon", 8, { name: "x".repeat(80), notes: "n".repeat(300), rir: "1".repeat(20) });
    expect(validatePlan(input).ok).toBe(true);
  });
});

describe("training in the change log", () => {
  it("records each changed training field and names it in plain words", () => {
    const before = withExercise(base(), "mon", 2, { name: "Test press", repRange: "8-10" });
    const after = withExercise(before, "mon", 2, { repRange: "10-12", notes: "pause" });
    after.training.managed = true;
    after.training.program = "Test block";
    after.training.days.thu.session = "Pull";
    const lines = diffPlans(before, after).map((c) => `${fieldLabel(c.fieldPath)}: ${valueLabel(c.fieldPath, c.oldValue)} to ${valueLabel(c.fieldPath, c.newValue)}`);
    expect(lines).toEqual([
      "Monday exercise 3 notes: none to pause",
      "Monday exercise 3 rep range: 8-10 to 10-12",
      "Thursday session name: none to Pull",
      "Training programme managed in the dashboard: off to on",
      "Training programme name: none to Test block",
    ]);
  });

  it("labels every training field and leaves an unknown training path as it is", () => {
    expect(fieldLabel("training.days.sun.exercises.8.name")).toBe("Sunday exercise 9");
    expect(fieldLabel("training.days.sat.exercises.0.warmupSets")).toBe("Saturday exercise 1 warmup sets");
    expect(fieldLabel("training.days.sat.exercises.0.workingSets")).toBe("Saturday exercise 1 working sets");
    expect(fieldLabel("training.days.sat.exercises.0.rir")).toBe("Saturday exercise 1 RIR");
    expect(fieldLabel("training.phase")).toBe("Training phase / block");
    expect(fieldLabel("training.span")).toBe("Training span");
    expect(fieldLabel("training.days.xyz.session")).toBe("training.days.xyz.session");
    expect(fieldLabel("training.days.mon.exercises.0.tempo")).toBe("training.days.mon.exercises.0.tempo");
    expect(fieldLabel("training.constructor")).toBe("training.constructor");
    expect(fieldLabel("training.days.mon.exercises.x.name")).toBe("training.days.mon.exercises.x.name");
  });

  it("shows training text as typed, without changing its case", () => {
    expect(valueLabel("training.days.mon.exercises.0.name", "incline DB press")).toBe("incline DB press");
    expect(valueLabel("training.days.mon.session", "")).toBe("none");
  });
});

describe("loggedRowWarnings", () => {
  const before = withExercise(withExercise(base(), "mon", 0, { name: "Test press" }), "mon", 1, { name: "Test row" });

  it("says nothing when names stay, when an empty row gets a name, or when only sets, reps or capitals change", () => {
    expect(loggedRowWarnings(before, before)).toEqual([]);
    expect(loggedRowWarnings(before, withExercise(before, "mon", 2, { name: "Test curl" }))).toEqual([]);
    expect(loggedRowWarnings(before, withExercise(before, "mon", 0, { repRange: "6-8" }))).toEqual([]);
    expect(loggedRowWarnings(before, withExercise(before, "mon", 0, { name: "test Press" }))).toEqual([]);
  });

  it("warns when a row's exercise is replaced or removed", () => {
    const after = withExercise(withExercise(before, "mon", 0, { name: "Test fly" }), "mon", 1, { name: "" });
    expect(loggedRowWarnings(before, after)).toEqual([
      "Monday exercise 1: Test press becomes Test fly. Sets the client logged for Test press stay in that Logbook row, under the new name.",
      "Monday exercise 2: Test row is removed. Sets the client logged for it stay in that Logbook row.",
    ]);
  });

  it("warns for both rows when two exercises swap places", () => {
    const after = withExercise(withExercise(before, "mon", 0, { name: "Test row" }), "mon", 1, { name: "Test press" });
    expect(loggedRowWarnings(before, after)).toHaveLength(2);
  });
});

describe("trainingWarnings", () => {
  it("warns once when the app starts writing the programme, then row by row, and not at all while it does not", () => {
    const off = withExercise(base(), "mon", 0, { name: "Test press" });
    const on = structuredClone(off);
    on.training.managed = true;
    const renamed = withExercise(on, "mon", 0, { name: "Test fly" });
    expect(trainingWarnings(off, renamed)).toEqual([
      "The programme on the sheet's Training Plan tab is replaced by this one at the next Update sheet. Sets the client already logged stay in their Logbook rows.",
    ]);
    expect(trainingWarnings(on, renamed)).toEqual(loggedRowWarnings(on, renamed));
    expect(trainingWarnings(on, renamed)).toHaveLength(1);
    expect(trainingWarnings(on, on)).toEqual([]);
    expect(trainingWarnings(on, { ...renamed, training: { ...renamed.training, managed: false } })).toEqual([]);
  });
});
