import { describe, expect, it } from "vitest";
import { diffPlans } from "./diff";
import { firstPlan } from "./first-plan";
import { fieldLabel, valueLabel } from "./labels";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { rowClearPairs, rowSwapPairs } from "./rows";
import { supplementsWarnings } from "./supplements";
import { emptyPlan, MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, withDefaults, type Plan, type Supplement } from "./types";
import { SUPPLEMENT_MAX, validatePlan } from "./validate";

/** A plan as stored or posted before supplements existed: no supplements key at all. */
const withoutSupplements = (plan: Plan): Omit<Plan, "supplements"> => {
  const copy: Partial<Plan> = { ...plan };
  delete copy.supplements;
  return copy as Omit<Plan, "supplements">;
};

const withRow = (plan: Plan, row: number, over: Partial<Supplement>): Plan => {
  const next = structuredClone(plan);
  Object.assign(next.supplements.rows[row], over);
  return next;
};

describe("supplement defaults", () => {
  it("gives an empty plan an unmanaged list of fifteen blank rows", () => {
    const s = emptyPlan().supplements;
    expect(s.managed).toBe(false);
    expect(s.rows).toHaveLength(MAX_SUPPLEMENTS);
    for (const row of s.rows) expect(row).toEqual({ name: "", dosage: "", timing: "", withFood: "", notes: "", link: "" });
  });

  it("reads a plan saved before supplements existed as not managed with fifteen blank rows, and keeps a saved list", () => {
    const old = withDefaults(withoutSupplements(emptyPlan()));
    expect(old.supplements).toEqual(emptyPlan().supplements);

    const saved = withRow(emptyPlan(), 4, { name: "Test powder", dosage: "5 g" });
    saved.supplements.managed = true;
    expect(withDefaults(JSON.parse(JSON.stringify(saved))).supplements).toEqual(saved.supplements);
  });

  it("records no supplement change when a plan saved before supplements existed gets an unrelated edit from a form without them", () => {
    const form = withoutSupplements(emptyPlan());
    const edited = validatePlan({ ...form, cardio: { ...form.cardio, stepGoal: 9000 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const paths = diffPlans(withDefaults(JSON.parse(JSON.stringify(withoutSupplements(emptyPlan())))), edited.plan).map((c) => c.fieldPath);
    expect(paths).toEqual(["cardio.stepGoal"]);
  });
});

describe("validatePlan with supplements", () => {
  it("defaults a missing supplements section to a blank, unmanaged list", () => {
    const r = validatePlan(withoutSupplements(emptyPlan()));
    expect(r.ok && r.plan.supplements).toEqual(emptyPlan().supplements);
  });

  it("trims text, keeps gaps between rows, and takes the switch as a form sends it", () => {
    const input = withRow(emptyPlan(), 3, { name: "  Test capsule ", dosage: " 2 ", timing: " Evening", withFood: "With food ", notes: " test note ", link: " https://example.com/test " });
    const r = validatePlan({ ...input, supplements: { ...input.supplements, managed: "true" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.supplements.managed).toBe(true);
    expect(r.plan.supplements.rows[0].name).toBe("");
    expect(r.plan.supplements.rows[3]).toEqual({ name: "Test capsule", dosage: "2", timing: "Evening", withFood: "With food", notes: "test note", link: "https://example.com/test" });
  });

  it("accepts rows keyed by index, as a posted form has them", () => {
    const r = validatePlan({ ...emptyPlan(), supplements: { rows: { "14": { name: "Test tablet" } } } });
    expect(r.ok && r.plan.supplements.rows[14].name).toBe("Test tablet");
  });

  it("refuses any other field on a row with no name", () => {
    for (const field of SUPPLEMENT_FIELDS.filter((f) => f !== "name")) {
      const r = validatePlan(withRow(emptyPlan(), 2, { [field]: "x" }));
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.errors).toEqual({ "supplements.rows.2.name": "Enter the supplement name" });
    }
  });

  it("caps each field and refuses non-text values and a bad switch", () => {
    expect(SUPPLEMENT_MAX).toEqual({ name: 80, dosage: 60, timing: 60, withFood: 60, notes: 300, link: 500 });
    const input = withRow(emptyPlan(), 0, { name: "x".repeat(81), dosage: "d".repeat(61), timing: "t".repeat(61), withFood: "w".repeat(61), notes: "n".repeat(301), link: "l".repeat(501) });
    const raw = JSON.parse(JSON.stringify(input));
    raw.supplements.managed = "maybe";
    raw.supplements.rows[1].name = 12;
    const r = validatePlan(raw);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      "supplements.managed": "Choose on or off",
      "supplements.rows.0.name": "Keep it under 80 characters",
      "supplements.rows.0.dosage": "Keep it under 60 characters",
      "supplements.rows.0.timing": "Keep it under 60 characters",
      "supplements.rows.0.withFood": "Keep it under 60 characters",
      "supplements.rows.0.notes": "Keep it under 300 characters",
      "supplements.rows.0.link": "Keep it under 500 characters",
      "supplements.rows.1.name": "Must be text",
    });
  });

  it("accepts text exactly at the limits", () => {
    const input = withRow(emptyPlan(), 14, { name: "x".repeat(80), dosage: "d".repeat(60), timing: "t".repeat(60), withFood: "w".repeat(60), notes: "n".repeat(300), link: "l".repeat(500) });
    expect(validatePlan(input).ok).toBe(true);
  });
});

describe("supplements in the change log", () => {
  it("records each changed supplement field and names it in plain words", () => {
    const before = withRow(emptyPlan(), 2, { name: "Test powder", dosage: "5 g" });
    const after = withRow(before, 2, { dosage: "10 g", link: "https://example.com/test" });
    after.supplements.managed = true;
    const lines = diffPlans(before, after).map((c) => `${fieldLabel(c.fieldPath)}: ${valueLabel(c.fieldPath, c.oldValue)} to ${valueLabel(c.fieldPath, c.newValue)}`);
    expect(lines).toEqual([
      "Supplements managed by the app: off to on",
      "Supplement 3 daily dosage: 5 g to 10 g",
      "Supplement 3 link: none to https://example.com/test",
    ]);
  });

  it("labels every supplement field and leaves an unknown supplements path as it is", () => {
    expect(fieldLabel("supplements.rows.0.name")).toBe("Supplement 1");
    expect(fieldLabel("supplements.rows.14.dosage")).toBe("Supplement 15 daily dosage");
    expect(fieldLabel("supplements.rows.2.timing")).toBe("Supplement 3 timing");
    expect(fieldLabel("supplements.rows.2.withFood")).toBe("Supplement 3 with / without food");
    expect(fieldLabel("supplements.rows.2.notes")).toBe("Supplement 3 notes");
    expect(fieldLabel("supplements.rows.2.link")).toBe("Supplement 3 link");
    expect(fieldLabel("supplements.managed")).toBe("Supplements managed by the app");
    expect(fieldLabel("supplements.rows.x.name")).toBe("supplements.rows.x.name");
    expect(fieldLabel("supplements.rows.0.brand")).toBe("supplements.rows.0.brand");
    expect(fieldLabel("supplements.constructor")).toBe("supplements.constructor");
  });

  it("shows supplement text as typed, without changing its case", () => {
    expect(valueLabel("supplements.rows.0.name", "test DHA")).toBe("test DHA");
    expect(valueLabel("supplements.rows.0.notes", "")).toBe("none");
  });
});

describe("supplements in the editor", () => {
  it("starts a client's first plan with the list managed only when they have no linked sheet, as training", () => {
    expect([firstPlan(false, MASTER_STANDARD_TEXTS).supplements.managed, firstPlan(false, MASTER_STANDARD_TEXTS).training.managed]).toEqual([true, true]);
    expect([firstPlan(true, MASTER_STANDARD_TEXTS).supplements.managed, firstPlan(true, MASTER_STANDARD_TEXTS).training.managed]).toEqual([false, false]);
    expect(firstPlan(true, MASTER_STANDARD_TEXTS).supplements.rows).toEqual(emptyPlan().supplements.rows);
  });

  it("adds one line to what will change when the switch goes on, and none otherwise", () => {
    const off = emptyPlan();
    const on = structuredClone(off);
    on.supplements.managed = true;
    expect(supplementsWarnings(off, on)).toEqual([
      "The list on the sheet's Supplements tab is replaced by this one at the next Update sheet, empty rows included.",
    ]);
    // Already on, turned off, or left off with a row edited: the change list says it all.
    const edited = withRow(on, 0, { name: "Test powder" });
    expect(supplementsWarnings(on, edited)).toEqual([]);
    expect(supplementsWarnings(on, off)).toEqual([]);
    expect(supplementsWarnings(off, withRow(off, 0, { name: "Test powder" }))).toEqual([]);
  });
});

describe("moving and clearing supplement rows", () => {
  // A form's values by path, with every field of row i holding "<field> <i>".
  const values = (): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: MAX_SUPPLEMENTS }, (_, i) => SUPPLEMENT_FIELDS.map((f) => [`supplements.rows.${i}.${f}`, `${f} ${i}`])).flat(),
    );
  const apply = (v: Record<string, string>, pairs: [string, string][]) => ({ ...v, ...Object.fromEntries(pairs) });

  it.each([
    [0, 1],
    [13, 14],
    [5, 4],
  ])("swaps all six fields of rows %i and %i and touches nothing else", (i, j) => {
    const before = values();
    const pairs = rowSwapPairs((p) => before[p], "supplements.rows", SUPPLEMENT_FIELDS, i, j);
    expect(pairs).toHaveLength(12);
    const after = apply(before, pairs);
    for (const f of SUPPLEMENT_FIELDS) {
      expect(after[`supplements.rows.${i}.${f}`]).toBe(`${f} ${j}`);
      expect(after[`supplements.rows.${j}.${f}`]).toBe(`${f} ${i}`);
    }
    const untouched = Object.keys(before).filter((k) => !k.startsWith(`supplements.rows.${i}.`) && !k.startsWith(`supplements.rows.${j}.`));
    for (const k of untouched) expect(after[k]).toBe(before[k]);
  });

  it("clears all six fields of one row only", () => {
    const before = values();
    const after = apply(before, rowClearPairs("supplements.rows", SUPPLEMENT_FIELDS, 7));
    for (const f of SUPPLEMENT_FIELDS) expect(after[`supplements.rows.7.${f}`]).toBe("");
    expect(Object.keys(after).filter((k) => after[k] !== before[k])).toHaveLength(SUPPLEMENT_FIELDS.length);
  });
});
