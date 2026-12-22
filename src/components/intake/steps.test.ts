import { describe, expect, it } from "vitest";
import { QUESTIONS } from "@/lib/intake/questions";
import { answersFrom, firstStepWithError, nextStep, progress, questionsOn } from "./steps";

describe("questionsOn", () => {
  it("show when they are free right under the call question, only once they want a call", () => {
    const ids = (values: Record<string, string>) => questionsOn(2, values).map((q) => q.id);
    expect(ids({})).toEqual(["call", "questions"]);
    expect(ids({ call: "no", callTimes: "Mornings" })).toEqual(["call", "questions"]);
    expect(ids({ call: "yes" })).toEqual(["call", "callTimes", "questions"]);
  });
});

describe("nextStep", () => {
  const NOW = new Date("2026-12-20T12:00:00Z");
  const FIRST = { checkinDay: "4", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", goal: "Build muscle" };

  it("stays on a step with anything to fix, marking it as the server would", () => {
    const r = nextStep(0, { ...FIRST, goal: "", "birthDate-day": "" }, NOW, {});
    expect(r.step).toBe(0);
    expect(r.errors).toEqual({ goal: "Answer this question.", birthDate: "Pick the month, day and year.", "birthDate-day": "Pick the month, day and year." });
    expect(nextStep(1, { health: "" }, NOW, {})).toEqual({ step: 1, errors: { health: "Answer this question." } });
  });

  it("moves on when the step is fine, whatever is missing later, clearing its own marks and keeping a send's on other steps", () => {
    expect(nextStep(0, FIRST, NOW, { goal: "old", call: "Pick one." })).toEqual({ step: 1, errors: { call: "Pick one." } });
    expect(nextStep(1, { health: "None" }, NOW, {})).toEqual({ step: 2, errors: {} });
  });

  it("finds the earliest step a set of errors names", () => {
    expect(firstStepWithError({ agree: "e", "birthDate-month": "e" })).toBe(0);
    expect(firstStepWithError({ callTimes: "e", health: "e" })).toBe(1);
    expect(firstStepWithError({ signedName: "e" })).toBe(2);
    expect(firstStepWithError({})).toBe(-1);
  });
});

describe("progress", () => {
  const ALL = { checkinDay: "4", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", goal: "Build muscle", health: "None", call: "no" };

  it("is the share of required answers filled in across the form, the waiver's tick and signature included", () => {
    // 7 required questions with no call wanted, plus the tick and the signature: 9, rounded down.
    expect(progress({}, false, "")).toBe(0);
    expect(progress({ goal: "Build muscle" }, false, "")).toBe(11);
    expect(progress({ goal: "   " }, false, "")).toBe(0);
    expect(progress({}, true, "Avery")).toBe(22);
    expect(progress(ALL, true, "Avery Test")).toBe(100);
  });

  it("counts a date only with all three menus, and optional answers never", () => {
    expect(progress({ "birthDate-month": "3", "birthDate-day": "14" }, false, "")).toBe(0);
    expect(progress({ about: "Lifting 2 years", meals: "4", restDays: ["0"] }, false, "")).toBe(0);
  });

  it("counts when they are free once they want a call, so it reaches 100 only with it", () => {
    const yes = { ...ALL, call: "yes" };
    expect(progress(yes, true, "Avery Test")).toBe(90);
    expect(progress({ ...yes, callTimes: "Mornings" }, true, "Avery Test")).toBe(100);
    expect(progress({ ...ALL, callTimes: "Mornings" }, true, "")).toBe(88);
  });
});

describe("answersFrom", () => {
  it("keeps each kind of answer as the form does, and only the form's own questions", () => {
    const one = (kind: string) => QUESTIONS.find((q) => q.kind === kind)!.id;
    const [long, choice, multi] = [one("long"), one("choice"), one("multi")];
    expect(
      answersFrom({ text: { [long]: "Typed early", signedName: "Sam", "birthDate-month": "3", "birthDate-year": "2001", birthDate: "x" }, ticked: { [choice]: ["a"], [multi]: ["b", "c"], agree: ["on"] } }),
    ).toEqual({
      [long]: "Typed early",
      [choice]: "a",
      [multi]: ["b", "c"],
      "birthDate-month": "3",
      "birthDate-year": "2001",
    });
  });
});
