import { describe, expect, it } from "vitest";
import { INTAKE_FORM_VERSION, LONG_MAX, QUESTIONS, QUESTIONS_V1, QUESTIONS_V2, QUESTIONS_V3, questionsFor, SHORT_MAX, STEPS, stepOfField } from "./questions";
import { stepErrors, validateIntake as validate } from "./validate";

// 20 Dec 2026, noon UTC: already 21 Dec at UTC+14.
const NOW = new Date("2026-12-20T12:00:00Z");
const validateIntake = (raw: Record<string, unknown>) => validate(raw, NOW);

/** The date of birth's three menus as a form sends them. */
const born = (month: string, day: string, year: string) => ({ "birthDate-month": month, "birthDate-day": day, "birthDate-year": year });

// A made-up payer's answers, the required ones only.
const REQUIRED = { goal: "Build muscle", ...born("3", "14", "2001"), height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4", call: "no", agree: "on", signedName: "Avery Test" };

describe("validateIntake", () => {
  it("asked 15 questions in version 1, kept as they were for the intakes answered under it", () => {
    expect(questionsFor(1)).toBe(QUESTIONS_V1);
    expect(QUESTIONS_V1.map((q) => q.id)).toEqual([
      "checkinDay", "about", "goal", "meals", "protein", "carbs", "fats", "fruits", "liftDays", "restDays", "lagging", "height", "weight", "health", "questions",
    ]);
    expect(QUESTIONS_V1.filter((q) => q.required).map((q) => q.id)).toEqual(["checkinDay", "goal", "height", "weight", "health"]);
  });

  it("asked version 2: version 1 with the date of birth, required, before the height", () => {
    expect(questionsFor(2)).toBe(QUESTIONS_V2);
    expect(QUESTIONS_V2.map((q) => q.id)).toEqual([
      "checkinDay", "about", "goal", "meals", "protein", "carbs", "fats", "fruits", "liftDays", "restDays", "lagging", "birthDate", "height", "weight", "health", "questions",
    ]);
    expect(QUESTIONS_V2.find((q) => q.id === "birthDate")).toEqual({ id: "birthDate", kind: "date", label: "Date of birth", required: true });
  });

  it("asks version 3 now: version 2 in three steps, with the video call and, if wanted, when they are free", () => {
    expect(INTAKE_FORM_VERSION).toBe(3);
    expect(QUESTIONS).toBe(QUESTIONS_V3);
    expect(questionsFor(3)).toBe(QUESTIONS_V3);
    expect(questionsFor(4)).toBeNull();
    expect(STEPS.map((s) => s.title)).toEqual(["About you", "Food and training", "Wrapping up"]);
    expect(QUESTIONS_V3.map((q) => q.id)).toEqual([
      "checkinDay", "birthDate", "height", "weight", "goal", "about", "meals", "protein", "carbs", "fats", "fruits", "liftDays", "restDays", "lagging", "health", "call", "callTimes", "questions",
    ]);
    // Version 2's questions unchanged, only moved.
    for (const q of QUESTIONS_V2) expect(QUESTIONS_V3.find((x) => x.id === q.id), q.id).toBe(q);
    expect(QUESTIONS_V3.find((q) => q.id === "call")).toMatchObject({ kind: "choice", required: true, options: [{ value: "yes" }, { value: "no" }] });
    expect(QUESTIONS_V3.find((q) => q.id === "callTimes")).toMatchObject({ kind: "long", required: true, showIf: { id: "call", value: "yes" } });
  });

  it("puts every question of the current form on exactly one step, in the form's order", () => {
    const onSteps = STEPS.flatMap((s) => s.ids);
    expect(onSteps).toEqual(QUESTIONS.map((q) => q.id));
    expect(new Set(onSteps).size).toBe(onSteps.length);
    for (const s of STEPS) expect(s.ids.length, s.title).toBeGreaterThan(0);
  });

  it("only makes a question depend on an earlier one, on one of its options", () => {
    for (const [i, q] of QUESTIONS.entries()) {
      if (!q.showIf) continue;
      const on = QUESTIONS.findIndex((x) => x.id === q.showIf!.id);
      expect(on, q.id).toBeGreaterThanOrEqual(0);
      expect(on, q.id).toBeLessThan(i);
      const by = QUESTIONS[on];
      expect(by.kind === "choice" && by.options.some((o) => o.value === q.showIf!.value), q.id).toBe(true);
    }
  });

  it("finds the step of each field: a question, a date menu, the waiver", () => {
    expect(["checkinDay", "birthDate", "birthDate-day", "about"].map(stepOfField)).toEqual([0, 0, 0, 0]);
    expect(["meals", "health"].map(stepOfField)).toEqual([1, 1]);
    expect(["call", "callTimes", "questions", "agree", "signedName"].map(stepOfField)).toEqual([2, 2, 2, 2, 2]);
    expect(stepOfField("clientId")).toBe(-1);
  });

  it("accepts the required answers alone, tidied, and gives the check-in weekday", () => {
    const r = validateIntake({ ...REQUIRED, goal: "  Build muscle\r\n ", signedName: "  Avery   Test " });
    expect(r).toEqual({
      ok: true,
      value: { answers: { goal: "Build muscle", birthDate: "2001-03-14", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4", call: "no" }, checkinWeekday: 4, signedName: "Avery Test" },
    });
  });

  it("needs each required answer, the agree tick and the typed name", () => {
    const r = validateIntake({});
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(["agree", "birthDate", "birthDate-day", "birthDate-month", "birthDate-year", "call", "checkinDay", "goal", "health", "height", "signedName", "weight"]);
  });

  it("keeps optional answers, choices and days in the form's order", () => {
    const r = validateIntake({ ...REQUIRED, meals: "5", liftDays: "4", restDays: ["0", "3"], about: "Lifting 2 years", questions: "" });
    expect(r.ok && r.value.answers).toMatchObject({ meals: "5", liftDays: "4", restDays: ["3", "0"], about: "Lifting 2 years" });
    expect(r.ok && "questions" in r.value.answers).toBe(false);
  });

  it("caps long answers at about 2000 characters and short ones at 40", () => {
    expect(validateIntake({ ...REQUIRED, goal: "x".repeat(LONG_MAX) }).ok).toBe(true);
    expect(validateIntake({ ...REQUIRED, goal: "x".repeat(LONG_MAX + 1) })).toEqual({ ok: false, errors: { goal: expect.any(String) } });
    expect(validateIntake({ ...REQUIRED, height: "x".repeat(SHORT_MAX + 1) })).toEqual({ ok: false, errors: { height: expect.any(String) } });
    expect(validateIntake({ ...REQUIRED, signedName: "x".repeat(81) })).toEqual({ ok: false, errors: { signedName: expect.any(String) } });
  });

  it("takes only weekdays 0-6 and the listed choices", () => {
    for (const day of ["0", "6"]) expect(validateIntake({ ...REQUIRED, checkinDay: day }).ok).toBe(true);
    for (const day of ["7", "-1", "1.0", "Monday", ["1", "2"]]) {
      expect(validateIntake({ ...REQUIRED, checkinDay: day }), String(day)).toEqual({ ok: false, errors: { checkinDay: expect.any(String) } });
    }
    expect(validateIntake({ ...REQUIRED, restDays: ["1", "8"] })).toEqual({ ok: false, errors: { restDays: expect.any(String) } });
    expect(validateIntake({ ...REQUIRED, meals: "7" })).toEqual({ ok: false, errors: { meals: expect.any(String) } });
    expect(validateIntake({ ...REQUIRED, liftDays: "2" })).toEqual({ ok: false, errors: { liftDays: expect.any(String) } });
  });

  it("drops control characters other than newlines and tabs", () => {
    const r = validateIntake({ ...REQUIRED, goal: "Build\u0000 muscle\u0007\n\tand\u001b\u007f lean", signedName: "Avery\u0000 Test" });
    expect(r.ok && r.value.answers.goal).toBe("Build muscle\n\tand lean");
    expect(r.ok && r.value.signedName).toBe("Avery Test");
    expect(validateIntake({ ...REQUIRED, height: "\u0000\u0001" })).toEqual({ ok: false, errors: { height: expect.any(String) } });
  });

  it("ignores fields that are not questions", () => {
    const r = validateIntake({ ...REQUIRED, clientId: "x", seenAt: "now" });
    expect(r.ok && Object.keys(r.value.answers)).not.toContain("clientId");
  });
});

describe("the video call", () => {
  it("needs a yes or no", () => {
    expect(validateIntake({ ...REQUIRED, call: "" })).toEqual({ ok: false, errors: { call: "Pick one." } });
    expect(validateIntake({ ...REQUIRED, call: "maybe" })).toEqual({ ok: false, errors: { call: expect.any(String) } });
  });

  it("asks when they are free only on a yes, and needs it then", () => {
    expect(validateIntake({ ...REQUIRED, call: "yes" })).toEqual({ ok: false, errors: { callTimes: "Answer this question." } });
    const r = validateIntake({ ...REQUIRED, call: "yes", callTimes: " Weekday evenings, Eastern " });
    expect(r.ok && r.value.answers).toMatchObject({ call: "yes", callTimes: "Weekday evenings, Eastern" });
    expect(validateIntake({ ...REQUIRED, call: "yes", callTimes: "x".repeat(LONG_MAX + 1) })).toEqual({ ok: false, errors: { callTimes: expect.any(String) } });
  });

  it("drops the times on a no, even when they were sent, and never faults them", () => {
    for (const callTimes of ["Mornings", "x".repeat(LONG_MAX + 1)]) {
      const r = validateIntake({ ...REQUIRED, call: "no", callTimes });
      expect(r.ok, callTimes.slice(0, 10)).toBe(true);
      expect(r.ok && "callTimes" in r.value.answers).toBe(false);
    }
    // Nor with no valid answer to the call question.
    expect(validateIntake({ ...REQUIRED, call: "", callTimes: "" })).toEqual({ ok: false, errors: { call: expect.any(String) } });
  });
});

describe("stepErrors", () => {
  const step = (raw: Record<string, unknown>, i: number) => stepErrors(raw, NOW, i);

  it("gives only the errors of the fields on that step, as validateIntake words them", () => {
    expect(Object.keys(step({}, 0)).sort()).toEqual(["birthDate", "birthDate-day", "birthDate-month", "birthDate-year", "checkinDay", "goal", "height", "weight"]);
    expect(step({}, 1)).toEqual({ health: "Answer this question." });
    expect(Object.keys(step({}, 2)).sort()).toEqual(["agree", "call", "signedName"]);
  });

  it("passes a step whose own answers are fine, whatever is missing elsewhere", () => {
    const first = { checkinDay: "4", ...born("3", "14", "2001"), height: "5 ft 10", weight: "185 lb", goal: "Build muscle" };
    expect(step(first, 0)).toEqual({});
    expect(step({ health: "None", meals: "4" }, 1)).toEqual({});
    expect(step({ health: "None", meals: "9" }, 1)).toEqual({ meals: expect.any(String) });
    expect(step({ call: "yes", agree: "on", signedName: "Avery Test" }, 2)).toEqual({ callTimes: expect.any(String) });
    expect(step({ call: "no", agree: "on", signedName: "Avery Test" }, 2)).toEqual({});
  });

  it("marks the date menus at fault on the first step", () => {
    expect(step({ ...born("2", "30", "2001") }, 0)).toMatchObject({ birthDate: expect.stringContaining("28 days"), "birthDate-day": expect.any(String) });
  });
});

describe("the date of birth", () => {
  const dob = (month: string, day: string, year: string) => validateIntake({ ...REQUIRED, ...born(month, day, year) });
  /** The error and the menus it marks, which carry the same message. */
  const fault = (r: ReturnType<typeof validateIntake>) => {
    if (r.ok) return null;
    const parts = (["month", "day", "year"] as const).filter((p) => `birthDate-${p}` in r.errors);
    for (const p of parts) expect(r.errors[`birthDate-${p}`]).toBe(r.errors.birthDate);
    return [r.errors.birthDate, parts];
  };

  it("is stored as an ISO date, whatever the menus' leading zeros", () => {
    expect(dob("12", "5", "1990")).toMatchObject({ ok: true, value: { answers: { birthDate: "1990-12-05" } } });
    expect(dob("01", "09", "1990")).toMatchObject({ ok: true, value: { answers: { birthDate: "1990-01-09" } } });
  });

  it("needs all three parts, marking the ones missing", () => {
    const pick = "Pick the month, day and year.";
    expect(fault(dob("", "", ""))).toEqual([pick, ["month", "day", "year"]]);
    expect(fault(dob("", "14", "2001"))).toEqual([pick, ["month"]]);
    expect(fault(dob("3", "", "2001"))).toEqual([pick, ["day"]]);
    expect(fault(dob("3", "", ""))).toEqual([pick, ["day", "year"]]);
    const noDay: Record<string, unknown> = { ...REQUIRED };
    delete noDay["birthDate-day"];
    expect(validateIntake(noDay)).toEqual({ ok: false, errors: { birthDate: pick, "birthDate-day": pick } });
  });

  it("takes only what the menus offer, marking the menu that does not", () => {
    for (const [m, d, y, part] of [["13", "1", "2001", "month"], ["0", "1", "2001", "month"], ["March", "1", "2001", "month"], ["3", "32", "2001", "day"], ["3", "0", "2001", "day"], ["3", "1.5", "2001", "day"], ["3", "-1", "2001", "day"], ["3", "1", "x", "year"]]) {
      expect(fault(dob(m, d, y)), `${m}/${d}/${y}`).toEqual(["Pick from the menus.", [part]]);
    }
    expect(fault(validateIntake({ ...REQUIRED, "birthDate-month": ["3", "4"] }))).toEqual(["Pick the month, day and year.", ["month"]]);
  });

  it("refuses a day the month does not have, 29 February only in a leap year, marking the day", () => {
    expect(fault(dob("2", "31", "2001"))).toEqual(["February 2001 has 28 days. Check the day.", ["day"]]);
    expect(fault(dob("4", "31", "2001"))).toEqual(["April 2001 has 30 days. Check the day.", ["day"]]);
    expect(fault(dob("2", "29", "2001"))).toEqual(["February 2001 has 28 days. Check the day.", ["day"]]);
    expect(dob("2", "29", "2000")).toMatchObject({ ok: true, value: { answers: { birthDate: "2000-02-29" } } });
    expect(dob("2", "29", "2004").ok).toBe(true);
  });

  it("refuses a date in the future anywhere on Earth, and a year over 100 years back, marking the year", () => {
    // NOW is 20 Dec UTC, but already 21 Dec at UTC+14: that is today somewhere, 22 Dec is not.
    expect(dob("12", "21", "2026").ok).toBe(true);
    expect(fault(dob("12", "22", "2026"))).toEqual(["That date is in the future. Check the year.", ["year"]]);
    expect(fault(dob("1", "1", "2027"))).toEqual(["Pick a year from 1926 to 2026.", ["year"]]);
    expect(dob("1", "1", "1926").ok).toBe(true);
    expect(fault(dob("12", "31", "1925"))).toEqual(["Pick a year from 1926 to 2026.", ["year"]]);
  });

  it("accepts someone under 18: they have already paid, and the coach's view flags it", () => {
    expect(dob("6", "1", "2012")).toMatchObject({ ok: true, value: { answers: { birthDate: "2012-06-01" } } });
  });
});
