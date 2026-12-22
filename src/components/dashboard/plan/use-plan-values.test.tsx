import { describe, expect, it } from "vitest";
import { getAt, setAt, toStrings } from "@/lib/plan/form";
import { DIETS, type Plan, WEEKDAYS, emptyPlan } from "@/lib/plan/types";
import { runHook } from "../test-hook";
import { usePlanValues } from "./use-plan-values";

const TODAY = "2026-11-13";
const DOB = "1990-04-05";

/** A plan with these fields set, by path. */
const plan = (fields: Record<string, string | number | boolean | null> = {}): Plan => setAt(emptyPlan() as never, ...(Object.entries(fields) as [string, string][])) as never;

/** The form's values after each step: the plan saved by then, what the coach types in that step, and whether a save is under way. */
function form(...steps: { saved: Plan; dob?: string | null; typed?: [string, string][] | Plan; pending?: boolean }[]) {
  let typedAt = -1;
  return runHook(
    steps.map((s, i) => ({ ...s, i })),
    ({ saved, dob = null, typed, pending = false, i }) => {
      const { values, setValues, dobFromIntake } = usePlanValues(saved, dob, TODAY, pending);
      if (typed && typedAt < i) {
        typedAt = i;
        setValues((v) => (Array.isArray(typed) ? setAt(v, ...typed) : (toStrings(typed) as never)));
      }
      return { values, dobFromIntake, get: (path: string) => getAt(values, path) };
    },
  );
}

describe("usePlanValues", () => {
  it("shows a version saved somewhere else since, but leaves a part the coach edited whole, as he left it", () => {
    const [, typed, back] = form(
      { saved: plan({ "cardio.stepGoal": 8000 }) },
      { saved: plan({ "cardio.stepGoal": 8000 }), typed: [["cardio.notes", "Test notes"]] },
      { saved: plan({ "cardio.stepGoal": 9000, "training.program": "Test split", "cardio.notes": "From the sheet" }) },
    );
    expect([typed.get("cardio.stepGoal"), typed.get("cardio.notes")]).toEqual(["8000", "Test notes"]);
    expect([back.get("cardio.stepGoal"), back.get("cardio.notes"), back.get("training.program")]).toEqual(["8000", "Test notes", "Test split"]);
  });

  it("keeps a value typed back while the save is under way", () => {
    const saved = (carbs: number) => plan({ "targets.high.carbs": carbs });
    const steps = form(
      { saved: saved(180) },
      { saved: saved(180), typed: [["targets.high.carbs", "190"]] },
      { saved: saved(180), typed: [["targets.high.carbs", "180"]], pending: true },
      { saved: saved(190) },
      // Its own edit from then on, until it is saved or typed back.
      { saved: saved(200) },
    );
    expect(steps.map((s) => s.get("targets.high.carbs"))).toEqual(["180", "190", "180", "180", "180"]);
  });

  it("leaves the form as typed when the coach's own save comes back, the same object, so a refused save's errors still belong to it", () => {
    const [, typed, saved, again] = form(
      { saved: plan() },
      { saved: plan(), typed: [["cardio.stepGoal", "9000.0"]] },
      { saved: plan({ "cardio.stepGoal": 9000 }) },
      { saved: plan({ "cardio.stepGoal": 9000 }) },
    );
    expect(saved.get("cardio.stepGoal")).toBe("9000.0");
    expect(saved.values).toBe(typed.values);
    expect(again.values).toBe(typed.values);
  });

  it("starts an empty date of birth from the intake, and gives it up for one saved since", () => {
    const [first, back] = form({ saved: plan(), dob: DOB }, { saved: plan({ "dashboard.dob": "1991-06-07" }) });
    expect([first.get("dashboard.dob"), first.dobFromIntake]).toEqual([DOB, true]);
    expect([back.get("dashboard.dob"), back.dobFromIntake]).toEqual(["1991-06-07", false]);
  });

  it("does not bring back the intake's date of birth once the coach has cleared it", () => {
    const steps = form({ saved: plan(), dob: DOB }, { saved: plan(), dob: DOB, typed: [["dashboard.dob", ""]] }, { saved: plan({ "cardio.stepGoal": 9000 }), dob: DOB });
    expect(steps.map((s) => s.get("dashboard.dob"))).toEqual([DOB, "", ""]);
  });

  it("never starts from the intake over a date in the plan, or with one after today", () => {
    expect(form({ saved: plan({ "dashboard.dob": "1991-06-07" }), dob: DOB })[0].get("dashboard.dob")).toBe("1991-06-07");
    expect(form({ saved: plan(), dob: "2026-11-14" })[0]).toMatchObject({ dobFromIntake: false });
  });

  it("still shows a later version in the parts not touched, after a save that was refused while the coach typed", () => {
    const [, , , back] = form(
      { saved: plan({ "training.program": "Old split", "cardio.stepGoal": 8000 }) },
      { saved: plan({ "training.program": "Old split", "cardio.stepGoal": 8000 }), typed: [["cardio.stepGoal", "9000"]] },
      { saved: plan({ "training.program": "Old split", "cardio.stepGoal": 8000 }), typed: [["cardio.stepGoal", "8000"]], pending: true },
      { saved: plan({ "training.program": "New split", "cardio.stepGoal": 7000 }) },
    );
    expect([back.get("training.program"), back.get("cardio.stepGoal")]).toEqual(["New split", "8000"]);
  });
});

/** The parts of a plan that one side always writes whole: rows go by position, and these refer to each other's places. */
const parts = ({ mode, days, targets, meals, intra, rotation, training, dayNotes, dashboard, cardio, supplements, standardTexts, ...rest }: Plan) => {
  const { dob, ...details } = dashboard;
  // A part added to the plan must be placed here too.
  expect(rest).toEqual({});
  return { week: { mode, days, targets, meals, intra, rotation, training, dayNotes }, cardio, supplements, details, dob, standardTexts };
};

describe("usePlanValues when both sides changed the plan", () => {
  const rows = (...list: [name: string, dosage: string, timing?: string][]) =>
    plan(Object.fromEntries(list.flatMap(([name, dosage, timing = ""], i) => [[`supplements.rows.${i}.name`, name], [`supplements.rows.${i}.dosage`, dosage], [`supplements.rows.${i}.timing`, timing]])));
  const row = (at: { get: (path: string) => string }, i: number) => ["name", "dosage", "timing"].map((f) => at.get(`supplements.rows.${i}.${f}`));

  it("never gives a row another row's values", () => {
    const [, , swapped] = form(
      { saved: rows(["Creatine", "1 cap"], ["Magnesium", "1 cap"]) },
      { saved: rows(["Creatine", "1 cap"], ["Magnesium", "1 cap"]), typed: rows(["Magnesium", "1 cap"], ["Creatine", "1 cap"]) },
      { saved: rows(["Creatine", "1 cap"], ["Magnesium", "3 caps"]) },
    );
    expect([row(swapped, 0), row(swapped, 1)]).toEqual([["Magnesium", "1 cap", ""], ["Creatine", "1 cap", ""]]);
    const [, , read] = form({ saved: plan() }, { saved: plan(), typed: [["supplements.rows.0.name", "Creatine"]] }, { saved: rows(["Fish oil", "2 caps", "With food"]) });
    expect(row(read, 0)).toEqual(["Creatine", "", ""]);
  });

  it("never gives a food another food's amount", () => {
    const slot = (food: string, amount: number) => plan({ "meals.high.0.carb1.food": food, "meals.high.0.carb1.amount": amount });
    const [, , back] = form({ saved: slot("Rice", 150) }, { saved: slot("Rice", 150), typed: [["meals.high.0.carb1.food", "Sweet potato"]] }, { saved: slot("", 0) });
    expect([back.get("meals.high.0.carb1.food"), back.get("meals.high.0.carb1.amount")]).toEqual(["Sweet potato", "150"]);
  });

  it("brings the free meals along when the Dashboard details were read from the sheet, or an update would blank them there", () => {
    const read = plan({ "dashboard.managed": true, "dashboard.freeMeal.high": "One burger" });
    const [, , back] = form({ saved: plan() }, { saved: plan(), typed: [["meals.high.0.carb1.amount", "180"]] }, { saved: read });
    expect([back.get("dashboard.freeMeal.high"), back.get("meals.high.0.carb1.amount")]).toEqual(["One burger", "180"]);
  });

  it("leaves every part as one side wrote it, whatever either did to it", () => {
    // Fixed numbers, so a failure can be run again (mulberry32).
    let seed = 20261222;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(random() * n);
    const pick = <T,>(from: readonly T[]) => from[int(from.length)];
    // Few words and numbers, so both sides often hold the same ones.
    const word = () => pick(["", "Test A", "Test B", "Test C"]);
    const number = () => pick([0, 1, 100, 180]);
    /** One thing done to a list whose rows go by position; its length never changes. */
    const change = <T,>(list: T[], blank: T, edit: (row: T) => void) => {
      const [i, j] = [int(list.length), int(list.length)];
      pick([
        () => edit(list[i]),
        () => ([list[i], list[j]] = [list[j], list[i]]),
        () => (list.splice(i, 0, structuredClone(blank)), list.pop()),
        () => (list.splice(i, 1), list.push(structuredClone(blank))),
        () => (list[i] = structuredClone(blank)),
        () => list.forEach((_, n) => (list[n] = structuredClone(blank))),
      ])();
    };
    const EMPTY = emptyPlan();
    const edits: ((p: Plan) => void)[] = [
      (p) => change(p.supplements.rows, EMPTY.supplements.rows[0], (r) => void (r[pick(["name", "dosage", "timing"] as const)] = word())),
      (p) => change(p.dashboard.keyDates, EMPTY.dashboard.keyDates[0], (r) => (random() < 0.5 ? (r.event = word()) : (r.date = pick([null, "2026-12-01", "2027-01-01"])))),
      (p) => change(p.training.days[pick(WEEKDAYS)].exercises, EMPTY.training.days.mon.exercises[0], (r) => void (r[pick(["name", "repRange"] as const)] = word())),
      (p) => change(p.meals[pick(DIETS)], EMPTY.meals.high[0], (m) => void (m.carb1 = { ...m.carb1, ...(random() < 0.5 ? { food: word() } : { amount: number() }) })),
      (p) => change(p.dayNotes.meals[pick(DIETS)], EMPTY.dayNotes.meals.high[0], (n) => (random() < 0.5 ? (n.notes = word()) : (n.water = pick([null, 1])))),
      (p) => void (p.targets[pick(DIETS)][pick(["meals", "protein", "carbs"] as const)] = number()),
      (p) => void (p.rotation[pick(WEEKDAYS)] = { diet: pick(DIETS), training: pick(["train", "rest"] as const) }),
      (p) => void (p.dashboard.freeMeal[pick(DIETS)] = word()),
      (p) => void (p.dashboard[pick(["heightFt", "heightIn"] as const)] = pick([null, 5, 6])),
      (p) => void (p.dashboard.dob = pick([null, "1991-06-07", "1992-08-09"])),
      (p) => void (p.cardio[pick(["sessionsPerWeek", "minutesPerSession"] as const)] = number()),
      (p) => void (p.standardTexts.noteLines[int(7)] = word()),
      (p) => void (p.supplements.managed = random() < 0.5),
      (p) => void (p.dashboard.managed = random() < 0.5),
      (p) => void (p.mode = pick(["meals", "macros"] as const)),
    ];
    const after = (from: Plan, times: number) => {
      const next = structuredClone(from);
      for (let n = 0; n < times; n++) pick(edits)(next);
      return next;
    };
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    let [stayed, followed] = [0, 0];
    for (let n = 0; n < 300; n++) {
      const start = after(emptyPlan(), 25);
      const coach = after(start, 1 + int(3));
      const elsewhere = after(start, 1 + int(3));
      const [, , back] = form({ saved: start }, { saved: start, typed: coach }, { saved: elsewhere });
      const got = parts(back.values as Plan);
      const [was, his, now] = [start, coach, elsewhere].map((p) => parts(toStrings(p) as Plan));
      for (const part of Object.keys(got) as (keyof typeof got)[]) {
        const edited = !same(was[part], his[part]);
        expect(got[part], `case ${n}: ${part}, ${edited ? "edited" : "not edited"} by the coach`).toEqual(edited ? his[part] : now[part]);
        if (same(his[part], now[part])) continue;
        if (edited) stayed++;
        else followed++;
      }
    }
    expect(Math.min(stayed, followed)).toBeGreaterThan(100);
  });
});
