import { describe, expect, it } from "vitest";
import { LONG_MAX, QUESTIONS_V1, SHORT_MAX } from "./questions";
import { validateIntake } from "./validate";

// A made-up payer's answers, the required ones only.
const REQUIRED = { goal: "Build muscle", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4", agree: "on", signedName: "Avery Test" };

describe("validateIntake", () => {
  it("asks the 15 questions in the form's order", () => {
    expect(QUESTIONS_V1.map((q) => q.id)).toEqual([
      "checkinDay", "about", "goal", "meals", "protein", "carbs", "fats", "fruits", "liftDays", "restDays", "lagging", "height", "weight", "health", "questions",
    ]);
    expect(QUESTIONS_V1.filter((q) => q.required).map((q) => q.id)).toEqual(["checkinDay", "goal", "height", "weight", "health"]);
  });

  it("accepts the required answers alone, tidied, and gives the check-in weekday", () => {
    const r = validateIntake({ ...REQUIRED, goal: "  Build muscle\r\n ", signedName: "  Avery   Test " });
    expect(r).toEqual({
      ok: true,
      value: { answers: { goal: "Build muscle", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4" }, checkinWeekday: 4, signedName: "Avery Test" },
    });
  });

  it("needs each required answer, the agree tick and the typed name", () => {
    const r = validateIntake({});
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(["agree", "checkinDay", "goal", "health", "height", "signedName", "weight"]);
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
