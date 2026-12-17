import { describe, expect, it } from "vitest";
import {
  MAX_MESSAGE_CHARS,
  type QuestionField,
  fillQuestionnaire,
  isQuestionnaire,
  parseAnswer,
  questionKey,
  questionnaireThreshold,
  validateTemplate,
} from "./questionnaire";

const field = (over: Partial<QuestionField> & Pick<QuestionField, "key" | "question" | "type">): QuestionField => ({
  optional: false,
  min: null,
  max: null,
  units: [],
  ...over,
});

const fields: QuestionField[] = [
  field({ key: "weight", question: "Average weight (lbs):", type: "number", min: 50, max: 700, units: ["lb", "lbs"] }),
  field({ key: "change", question: "Weight change", type: "number" }),
  field({ key: "sleep", question: "How was your sleep? (1-10)", type: "scale", min: 1, max: 10 }),
  field({ key: "wins", question: "Wins this week", type: "text" }),
  field({ key: "other", question: "Anything else?", type: "text", optional: true }),
];

const byKey = (text: string) => Object.fromEntries(fillQuestionnaire(fields, text).fields.map((f) => [f.key, f]));
const one = (q: Partial<QuestionField> & Pick<QuestionField, "question">, line: string) =>
  fillQuestionnaire([field({ key: "x", type: "number", ...q })], line).fields[0];

describe("questionKey", () => {
  it("ignores case, punctuation, emoji, marks, list numbers and apostrophes", () => {
    expect(questionKey("How was your sleep? (1-10)")).toBe("how was your sleep 1 10");
    expect(questionKey("  2) *HOW WAS YOUR SLEEP?* (1–10)")).toBe("how was your sleep 1 10");
    expect(questionKey("\u200e⚖️ Average   weight (lbs):")).toBe("average weight lbs");
    expect(questionKey("How’s training?")).toBe(questionKey("Hows training"));
    expect(questionKey("10 day average")).toBe("10 day average");
    expect(questionKey("?!")).toBe("");
  });
});

describe("fillQuestionnaire", () => {
  it("splits a copied template into fields, answers on the same line or below", () => {
    const text = [
      "Hi coach! Here is this week",
      "Average weight (lbs): 182.4 lbs",
      "Weight change: -1.2",
      "How was your sleep? (1-10)",
      "7/10",
      "Wins this week:",
      "Hit every session.",
      "",
      "Steps were up too",
      "Anything else?",
    ].join("\n");
    const r = fillQuestionnaire(fields, text);
    expect(r.preamble).toBe("Hi coach! Here is this week");
    expect(r.matched).toBe(5);
    expect(r.fields.map((f) => [f.key, f.raw, f.value, f.unit, f.flag])).toEqual([
      ["weight", "182.4 lbs", 182.4, "lbs", null],
      ["change", "-1.2", -1.2, null, null],
      ["sleep", "7/10", 7, null, null],
      ["wins", "Hit every session.\n\nSteps were up too", "Hit every session.\n\nSteps were up too", null, null],
      ["other", "", null, null, null],
    ]);
  });

  it("matches a tidied copy: case, bold, numbering, emoji, direction marks, CRLF", () => {
    const text = "\u200e1. *AVERAGE WEIGHT (LBS)* 181\r\n2) weight change - +0.4\r\n😴 how was your sleep 1-10 = 8\r\nwins this week - PR on squat";
    const f = byKey(text);
    expect(f.weight).toMatchObject({ value: 181, flag: null });
    expect(f.change).toMatchObject({ value: 0.4, flag: null });
    expect(f.sleep).toMatchObject({ value: 8, flag: null });
    expect(f.wins).toMatchObject({ value: "PR on squat", flag: null });
  });

  it("takes the longest question, so 'Weight change' is not read as part of another question", () => {
    const f = fillQuestionnaire(
      [field({ key: "w", question: "Weight", type: "number" }), field({ key: "c", question: "Weight change", type: "number" })],
      "Weight: 180\nWeight change: -2",
    ).fields;
    expect(f.map((x) => x.value)).toEqual([180, -2]);
  });

  it("needs the whole question word for word, at the start of a line", () => {
    const f = fillQuestionnaire([field({ key: "w", question: "Weight", type: "number" })], "Weightlifting went well\nMy weight: 180");
    expect(f.fields[0]).toMatchObject({ raw: null, flag: "missing" });
    expect(f.preamble).toBe("Weightlifting went well\nMy weight: 180");
  });

  it("flags missing, empty, invalid and repeated answers and keeps the raw text", () => {
    const text = "Average weight (lbs): 18O\nWeight change:\nWins this week: ok\nWins this week: also ok";
    const f = byKey(text);
    expect(f.weight).toMatchObject({ raw: "18O", value: null, flag: "invalid" });
    expect(f.change).toMatchObject({ raw: "", value: null, flag: "empty" });
    expect(f.sleep).toMatchObject({ raw: null, value: null, flag: "missing" });
    expect(f.wins).toMatchObject({ raw: "ok", value: null, flag: "repeated" });
    expect(f.other).toMatchObject({ raw: null, flag: null });
  });

  it("never strips characters that belong to a number from a same-line answer", () => {
    const q = { question: "Weight change" };
    expect(one(q, "Weight change: .5")).toMatchObject({ raw: ".5", flag: "invalid" });
    expect(one(q, "Weight change:\n.5")).toMatchObject({ raw: ".5", flag: "invalid" });
    expect(one(q, "Weight change: - 1.2")).toMatchObject({ raw: "- 1.2", flag: "invalid" });
    expect(one(q, "Weight change: – 1.2")).toMatchObject({ flag: "invalid" });
    expect(one(q, "Weight change: -1.2")).toMatchObject({ value: -1.2, flag: null });
    expect(one(q, "Weight change -1.2")).toMatchObject({ value: -1.2, flag: null });
    expect(one(q, "Weight change - 1.2")).toMatchObject({ value: 1.2, flag: null });
    expect(one(q, "Weight change -> 1.2")).toMatchObject({ value: 1.2, flag: null });
    expect(one({ question: "Steps" }, "Steps: >10000")).toMatchObject({ raw: ">10000", flag: "invalid" });
    expect(one({ question: "Steps" }, "Steps: <1800")).toMatchObject({ raw: "<1800", flag: "invalid" });
  });

  it("skips the template's own punctuation or emoji after the question", () => {
    const energy = { question: "Energy ⚡️:", type: "scale" as const, min: 1, max: 10 };
    expect(one(energy, "Energy ⚡️: 7")).toMatchObject({ value: 7, flag: null });
    expect(one(energy, "Energy ⚡: 7")).toMatchObject({ value: 7, flag: null });
    expect(one(energy, "energy: 7")).toMatchObject({ value: 7, flag: null });
    expect(one({ question: "Body fat %:" }, "Body fat %: 12")).toMatchObject({ value: 12, flag: null });
    expect(one({ question: "Adherence (%):" }, "Adherence (%): 90")).toMatchObject({ value: 90, flag: null });
    expect(one({ question: "Wins this week!", type: "text" }, "Wins this week! PR")).toMatchObject({ value: "PR", flag: null });
    expect(one({ question: "Wins:", type: "text" }, "*Wins:* *PR on squat*")).toMatchObject({ value: "*PR on squat*" });
    expect(one({ question: "Weight change -" }, "Weight change -1.2")).toMatchObject({ value: -1.2, flag: null });
  });

  it("drops a closing bold, italic or strike mark right after the question", () => {
    expect(one({ question: "Weight:" }, "*Weight*: 180")).toMatchObject({ raw: "180", value: 180, flag: null });
    expect(one({ question: "Weight:" }, "*Weight*:180")).toMatchObject({ value: 180, flag: null });
    expect(one({ question: "Weight:" }, "_Weight_: 180")).toMatchObject({ value: 180, flag: null });
    expect(one({ question: "Weight:" }, "*Weight:* 180")).toMatchObject({ value: 180, flag: null });
    expect(one({ question: "Weight:" }, "*Weight* 180")).toMatchObject({ value: 180, flag: null });
    expect(one({ question: "Wins:", type: "text" }, "*Wins*: PR on squat")).toMatchObject({ value: "PR on squat", flag: null });
    expect(one({ question: "Wins:", type: "text" }, "_Wins_ - PR")).toMatchObject({ value: "PR", flag: null });
    expect(one({ question: "Wins:", type: "text" }, "~Wins~: *PR*")).toMatchObject({ value: "*PR*", flag: null });
    expect(one({ question: "Diet", type: "text" }, "*Diet* was harder")).toMatchObject({ raw: null, flag: "missing" });
  });

  it("keeps a leading ellipsis in a text answer", () => {
    expect(one({ question: "Notes:", type: "text" }, "Notes: ...not much")).toMatchObject({ value: "...not much" });
    expect(one({ question: "Notes:", type: "text" }, "Notes: …not much")).toMatchObject({ value: "…not much" });
  });

  it("does not read prose that starts with a question's words as a question line", () => {
    const t = ["Weight", "Training", "Diet", "Notes"].map((question, i) => field({ key: `k${i}`, question, type: i === 0 ? "number" : "text" }));
    const r = fillQuestionnaire(t, "Weight: 181\nTraining:\nGood week overall.\nDiet was harder, ate out twice\n1. Training PRs\nNotes: none");
    expect(r.fields.map((f) => [f.raw, f.flag])).toEqual([
      ["181", null],
      ["Good week overall.\nDiet was harder, ate out twice\n1. Training PRs", null],
      [null, "missing"],
      ["none", null],
    ]);
    expect(isQuestionnaire(t, "Training was brutal today\nDiet on point though")).toBe(false);
    expect(isQuestionnaire(t, "Training 💪 hard\nDiet: ok")).toBe(true);
  });

  it("matches composed and decomposed accents, keycap numbering, and characters outside the BMP", () => {
    const text = { type: "text" as const };
    expect(one({ ...text, question: "Café visits" }, "Cafe\u0301 visits: 2")).toMatchObject({ value: "2" });
    expect(one({ ...text, question: "Cafe\u0301 visits" }, "Café visits: 2")).toMatchObject({ value: "2" });
    expect(one({ ...text, question: "Weight" }, "1\ufe0f\u20e3 Weight: 180")).toMatchObject({ value: "180" });
    expect(one({ ...text, question: "\u{20000}\u{20000} test" }, "\u{20000}\u{20000} test: answer")).toMatchObject({ value: "answer" });
  });

  it("accepts questions in any order", () => {
    const f = byKey("Wins this week: slept more\nHow was your sleep? (1-10): 9\nAverage weight (lbs): 180");
    expect([f.wins.value, f.sleep.value, f.weight.value]).toEqual(["slept more", 9, 180]);
  });
});

describe("parseAnswer", () => {
  const weight = fields[0];
  const sleep = fields[2];
  it("reads numbers with the field's units, signs, thousands and light decoration", () => {
    expect(parseAnswer(weight, "182")).toEqual({ value: 182, unit: null, flag: null });
    expect(parseAnswer(weight, "*182.4lbs*")).toEqual({ value: 182.4, unit: "lbs", flag: null });
    expect(parseAnswer(weight, "~182 LB.")).toEqual({ value: 182, unit: "lb", flag: null });
    expect(parseAnswer(fields[1], "\u22121.5")).toEqual({ value: -1.5, unit: null, flag: null });
    expect(parseAnswer(fields[1], "10,000")).toEqual({ value: 10000, unit: null, flag: null });
    expect(parseAnswer(fields[1], "1,234,567.5")).toEqual({ value: 1234567.5, unit: null, flag: null });
  });
  it("refuses other units, extra words, decimal commas, and values out of range", () => {
    for (const bad of ["82kg", "182 lbs avg", "182,4", "1,00", "about 182", "18O", "1.2.3", ".5", "- 1", ">180", "0,500", "00,000", "40", "701"])
      expect(parseAnswer(weight, bad)).toEqual({ value: null, unit: null, flag: "invalid" });
  });
  it("reads a decimal score", () => {
    for (const [raw, value] of [["7.5", 7.5], ["5.5/10", 5.5], ["5.5 out of 10", 5.5], ["10", 10]] as const) {
      expect(parseAnswer(sleep, raw)).toEqual({ value, unit: null, flag: null });
    }
    for (const bad of ["10.5", "0.5", ".5", "7.5.5"]) {
      expect(parseAnswer(sleep, bad)).toMatchObject({ value: null, flag: "invalid" });
    }
  });
  it("reads a score followed by a comment", () => {
    const comments = [
      ["7 woke up a lot", 7],
      ["7. Woke up twice", 7],
      ["8 (pretty good)", 8],
      ["8(pretty good)", 8],
      ["6.5 - rough week", 6.5],
      ["7/10 woke up a lot", 7],
      ["7 out of 10, rough", 7],
    ] as const;
    for (const [raw, value] of comments) expect(parseAnswer(sleep, raw)).toEqual({ value, unit: null, flag: null });
  });
  it("does not take a measure, a range or an out-of-range number for a score", () => {
    for (const bad of ["8 hours", "8 hrs of sleep", "8 hour night", "7 or 8", "7 to 8", "7-8", "7, 8", "8hrs", "11 great", "3 times", "good 7",
      "10k steps", "5x a week", "7th", "7good", "8h30", "8 a.m.", "8 pm", "7 through 8", "4 of 5", "4 out of five", "3 of 7 days",
      "7 seconds", "7 months", "7 pounds", "6 kilos", "7\nwoke up a lot"]) {
      expect(parseAnswer(sleep, bad)).toMatchObject({ value: null, flag: "invalid" });
    }
  });
  it("reads a scale with /max or 'out of max'", () => {
    expect(parseAnswer(sleep, "8")).toEqual({ value: 8, unit: null, flag: null });
    expect(parseAnswer(sleep, "8 out of 10")).toEqual({ value: 8, unit: null, flag: null });
    for (const bad of ["8/5", "0", "11", "good"]) expect(parseAnswer(sleep, bad)).toMatchObject({ value: null, flag: "invalid" });
  });
  it("treats a blank answer as empty unless the question is optional", () => {
    expect(parseAnswer(weight, " \u200e ")).toMatchObject({ value: null, flag: "empty" });
    expect(parseAnswer(fields[4], "")).toMatchObject({ value: null, flag: null });
    expect(parseAnswer(fields[3], "  as written  ")).toMatchObject({ value: "as written", flag: null });
  });
  it("keeps joiners and marks inside a text answer, trimming only the ends", () => {
    const inner = "lifted \u{1f3cb}\ufe0f\u200d\u2640\ufe0f and \u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
    expect(parseAnswer(fields[3], `\u200e${inner}\u200f `)).toMatchObject({ value: inner });
  });
});

describe("fillQuestionnaire: small typos", () => {
  const HUNGER = "Hunger (1-10: 1 being stuffed, 10 being starving):";
  const typo = [
    field({ key: "hunger", question: HUNGER, type: "scale", min: 1, max: 10 }),
    field({ key: "diet", question: "Diet", type: "text", optional: true }),
  ];
  const hunger = (text: string) => fillQuestionnaire(typo, text).fields[0];

  it("matches a template sent with a typo in it, in bold, with the answer on the next line", () => {
    const f = hunger("*Hunger (1-10: 1 being suffed, 10 being starving):*\n4");
    expect(f).toMatchObject({ raw: "4", value: 4, flag: null });
  });

  it("works out the answer on the same line from the original text", () => {
    expect(hunger("1. *Hunger (1-10: 1 being suffed, 10 being starving):* 6")).toMatchObject({ value: 6, flag: null });
    expect(fillQuestionnaire([field({ key: "x", question: "How are your energy levels now", type: "text" })], "How are your enrgy levels now: fine").fields[0].raw).toBe("fine");
  });

  it("takes a typo in any long enough word, one letter added, removed or changed", () => {
    const q = [field({ key: "x", question: "How hard were your workouts", type: "text" })];
    for (const line of ["How hardd were your workouts: ok", "How hard were your workuts: ok", "How hard wxre your workouts: ok", "How hard were your workoutss: ok"]) {
      expect(fillQuestionnaire(q, line).fields[0].raw).toBe("ok");
    }
  });

  it("an exact question always wins over a typo match", () => {
    const q = [field({ key: "a", question: "How was your diet today", type: "text" }), field({ key: "b", question: "How was your dirt today", type: "text" })];
    const [a, b] = fillQuestionnaire(q, "How was your diet today: fine").fields;
    expect([a.raw, b.raw]).toEqual(["fine", null]);
  });

  it("two questions tying on a typo match is no match", () => {
    const q = [field({ key: "a", question: "How was your diet today", type: "text" }), field({ key: "b", question: "How was your dirt today", type: "text" })];
    expect(fillQuestionnaire(q, "How was your dizt today: fine").matched).toBe(0);
  });

  it("the longer of two questions takes a typo match, as with exact matches", () => {
    const q = [field({ key: "a", question: "How was your diet today", type: "text" }), field({ key: "b", question: "How was your diet today (1-10)", type: "text" })];
    // Each question matches on its own: what follows the shorter one is a bracket, not a letter.
    expect(fillQuestionnaire(q.slice(0, 1), "How was your dieet today (1-10): 7").matched).toBe(1);
    const [a, b] = fillQuestionnaire(q, "How was your dieet today (1-10): 7").fields;
    expect([a.raw, b.raw]).toEqual([null, "7"]);
  });

  it("stays prose when two words differ, the edit is larger, a word is too short, or a letter follows", () => {
    const q = [field({ key: "x", question: "How hard were your workouts", type: "text" })];
    for (const line of [
      "How hard wxre your workuts: ok", // two words
      "How hard were your wrokouts: ok", // swapped letters are two edits
      "How hard were your exercises: ok",
      "How hard wer your workouts: ok", // "wer" is under four letters
      "How hard were your workuts today",
    ]) {
      expect(fillQuestionnaire(q, line).matched).toBe(0);
    }
  });

  it("never reads a different number as a typo", () => {
    const q = [field({ key: "x", question: "Hunger rated from 1-10 today", type: "text" })];
    expect(fillQuestionnaire(q, "Hunger rated from 1-20 today: 4").matched).toBe(0);
    expect(fillQuestionnaire(q, "Hunger rated from 1-1 today: 4").matched).toBe(0);
  });

  it("leaves short questions and short words exact-only", () => {
    expect(fillQuestionnaire([field({ key: "d", question: "Diet", type: "text" })], "Dieet: fine").matched).toBe(0);
    expect(fillQuestionnaire([field({ key: "d", question: "Rate your diet this", type: "text" })], "Rate your dieet this: fine").matched).toBe(0);
    expect(fillQuestionnaire([field({ key: "d", question: "How was the gym this week", type: "text" })], "How was the gyms this week: fine").matched).toBe(0);
  });
});

describe("isQuestionnaire", () => {
  it("needs at least half the questions (at least two), or all of a one- or two-question template", () => {
    expect([1, 2, 3, 4, 5, 10].map(questionnaireThreshold)).toEqual([1, 2, 2, 2, 3, 5]);
    expect(isQuestionnaire(fields, "Average weight (lbs): 180\nWins this week: x\nWeight change: 1")).toBe(true);
    expect(isQuestionnaire(fields, "Average weight (lbs): 180\nWins this week: x")).toBe(false);
    expect(isQuestionnaire(fields, "Wins this week: x\nWins this week: y\nWins this week: z")).toBe(false);
    expect(isQuestionnaire(fields, "   ")).toBe(false);
    expect(isQuestionnaire([], "anything")).toBe(false);
  });

  it("counts a question with a typo towards the threshold", () => {
    const long = [
      field({ key: "a", question: "How was your sleep this week", type: "text" }),
      field({ key: "b", question: "How hard were your workouts", type: "text" }),
      field({ key: "c", question: "Anything else to tell me", type: "text" }),
    ];
    expect(isQuestionnaire(long, "How was your sleep this week: ok\nHow hard were your workouts: ok")).toBe(true);
    expect(isQuestionnaire(long, "How was your sleep this week: ok\nHow hard were your workuts: ok")).toBe(true);
    expect(isQuestionnaire(long, "How was your sleep this week: ok\nHow hard wre yor workouts: ok")).toBe(false);
  });
});

describe("long messages", () => {
  const ms = (f: () => void) => {
    const start = performance.now();
    f();
    return performance.now() - start;
  };
  const read = (text: string) => {
    fillQuestionnaire(fields, text);
    isQuestionnaire(fields, text);
  };

  it("reads a long run of spaces quickly", () => {
    const spaces = " ".repeat(65_000);
    expect(ms(() => read(spaces))).toBeLessThan(200);
    expect(ms(() => read(`${spaces}x`))).toBeLessThan(200);
    // Under the length cap the matching itself runs, so it must be linear too.
    const under = " \u200b".repeat(MAX_MESSAGE_CHARS / 4 - 10);
    const answer = `Wins this week: x${under}y${under}`;
    expect(answer.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
    expect(ms(() => read(answer))).toBeLessThan(200);
    expect(ms(() => read(`a${under}x`))).toBeLessThan(200);
    expect(ms(() => parseAnswer(fields[0], `x${"*".repeat(MAX_MESSAGE_CHARS)}x`))).toBeLessThan(200);
  });

  it("leaves a message over the cap unread, every question unfound", () => {
    const text = `Average weight (lbs): 180\nWins this week: x\nWeight change: 1\n${"a".repeat(MAX_MESSAGE_CHARS)}`;
    expect(isQuestionnaire(fields, text)).toBe(false);
    const r = fillQuestionnaire(fields, text);
    expect(r.matched).toBe(0);
    expect(r.preamble).toBe("");
    expect(r.fields.map((f) => [f.key, f.raw, f.flag])).toEqual([
      ["weight", null, "missing"],
      ["change", null, "missing"],
      ["sleep", null, "missing"],
      ["wins", null, "missing"],
      ["other", null, null],
    ]);
  });

  it("still trims spaces, direction marks and bold marks from answers", () => {
    expect(byKey("Wins this week: \u200e  PR  \u2069\n\n").wins.raw).toBe("PR");
    expect(one({ question: "Weight" }, "Weight: *180*").value).toBe(180);
    expect(one({ question: "Weight" }, "Weight: **").flag).toBe("invalid");
  });
});

describe("validateTemplate", () => {
  let n = 0;
  const newKey = () => `new-${++n}`;
  const q = (over: Record<string, unknown> = {}) => ({ question: "Weight", type: "number", ...over });
  const errs = (fs: unknown[]) => {
    const r = validateTemplate({ name: "A", fields: fs }, newKey);
    return r.ok ? {} : r.errors;
  };

  it("accepts a form template, giving new questions keys and keeping existing ones", () => {
    const r = validateTemplate(
      {
        name: "  Standard ",
        fields: [
          q({ key: "weight", min: "50", max: "700", units: "LB, lbs lb" }),
          { question: "Sleep", type: "scale", min: "1", max: "10", optional: "on" },
          { question: "Notes", type: "text", min: "3", units: "x" },
        ],
      },
      newKey,
    );
    expect(r).toEqual({
      ok: true,
      value: {
        name: "Standard",
        fields: [
          { key: "weight", question: "Weight", type: "number", optional: false, min: 50, max: 700, units: ["lb", "lbs"] },
          { key: "new-1", question: "Sleep", type: "scale", optional: true, min: 1, max: 10, units: [] },
          { key: "new-2", question: "Notes", type: "text", optional: false, min: null, max: null, units: [] },
        ],
      },
    });
  });

  it("rejects a missing name, no questions, and too many", () => {
    expect(validateTemplate({ name: " ", fields: [q()] }, newKey)).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
    expect(validateTemplate({ name: "x".repeat(81), fields: [q()] }, newKey)).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
    expect(validateTemplate({ name: "A", fields: [] }, newKey)).toMatchObject({ ok: false, errors: { fields: expect.any(String) } });
    expect(validateTemplate({ name: "A", fields: "x" }, newKey)).toMatchObject({ ok: false, errors: { fields: expect.any(String) } });
    const many = Array.from({ length: 41 }, (_, i) => q({ question: `Q${i} x` }));
    expect(validateTemplate({ name: "A", fields: many }, newKey)).toMatchObject({ ok: false, errors: { fields: expect.any(String) } });
  });

  it("rejects blank, punctuation-only, overlong, multi-line and same-reading questions", () => {
    expect(errs([q({ question: "" })])).toHaveProperty(["fields.0.question"]);
    expect(errs([q({ question: "???" })])).toHaveProperty(["fields.0.question"]);
    expect(errs([q({ question: "a".repeat(201) })])).toHaveProperty(["fields.0.question"]);
    expect(errs([q({ question: "Weight\nchange" })])).toHaveProperty(["fields.0.question"]);
    expect(errs([q(), q({ question: "WEIGHT?" })])).toHaveProperty(["fields.1.question"]);
  });

  it("rejects bad keys, shared keys and unknown types", () => {
    const r = errs([q({ key: "Bad Key" }), q({ question: "B", key: "k" }), q({ question: "C", key: "k" }), q({ question: "D", type: "date" })]);
    expect(Object.keys(r).sort()).toEqual(["fields.0.key", "fields.2.key", "fields.3.type"]);
  });

  it("checks number bounds and units, and scale bounds", () => {
    expect(errs([q({ min: "x" })])).toHaveProperty(["fields.0.min"]);
    expect(errs([q({ min: true })])).toHaveProperty(["fields.0.min"]);
    expect(errs([q({ max: [5] })])).toHaveProperty(["fields.0.max"]);
    expect(errs([q({ min: 5, max: "" })])).toEqual({});
    expect(errs([q({ min: "10", max: "5" })])).toHaveProperty(["fields.0.max"]);
    expect(errs([q({ units: "lb kg st oz g mg" })])).toHaveProperty(["fields.0.units"]);
    expect(errs([q({ units: ["l.b"] })])).toHaveProperty(["fields.0.units"]);
    expect(errs([{ question: "S", type: "scale", max: "10" }])).toHaveProperty(["fields.0.min"]);
    expect(errs([{ question: "S", type: "scale", min: "1.5", max: "10" }])).toHaveProperty(["fields.0.min"]);
    expect(errs([{ question: "S", type: "scale", min: "5", max: "5" }])).toHaveProperty(["fields.0.max"]);
    expect(errs([{ question: "S", type: "scale", min: "0", max: "101" }])).toHaveProperty(["fields.0.max"]);
    expect(errs([{ question: "S", type: "scale", min: "0", max: "100" }])).toEqual({});
  });
});
