import { describe, expect, it } from "vitest";
import { validateTemplate } from "./questionnaire-template";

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
