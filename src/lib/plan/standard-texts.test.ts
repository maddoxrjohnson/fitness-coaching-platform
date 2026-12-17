import { describe, expect, it } from "vitest";
import { diffPlans } from "./diff";
import { firstPlan } from "./first-plan";
import { changeLabel, fieldLabel } from "./labels";
import { STANDARD_TEXT_FIELDS, applyDefault, fillEmptyFromDefaults, standardTextsWarnings, textAt, textsFrom } from "./standard-texts";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { EXPECTATION_COUNT, NOTE_LINE_COUNT, blankStandardTexts, emptyPlan, withDefaults, type Plan, type StandardTextsContent } from "./types";
import { DISCLAIMER_MAX, EXPECTATION_MAX, NOTE_LINE_MAX, OVERVIEW_MAX, TRACKER_NOTES_MAX, validatePlan, validateStandardTextsContent } from "./validate";

/** A plan as stored or posted before standard texts existed: no standardTexts key at all. */
const withoutStandardTexts = (plan: Plan): Omit<Plan, "standardTexts"> => {
  const copy: Partial<Plan> = { ...plan };
  delete copy.standardTexts;
  return copy as Omit<Plan, "standardTexts">;
};

/** A plan posted with `standardTexts` fields over the blank ones. */
const posting = (standardTexts: Record<string, unknown>) => ({ ...emptyPlan(), standardTexts: { ...blankStandardTexts(), ...standardTexts } });
const errorsOf = (input: unknown) => {
  const r = validatePlan(input);
  return r.ok ? {} : r.errors;
};

describe("standard texts defaults", () => {
  it("gives an empty plan unmanaged, blank texts with five expectations and seven note lines", () => {
    expect(emptyPlan().standardTexts).toEqual({
      managed: false,
      expectations: ["", "", "", "", ""],
      disclaimer: "",
      trackerNotes: { log: "", meals: "", activity: "" },
      overview: "",
      noteLines: ["", "", "", "", "", "", ""],
    });
    expect([EXPECTATION_COUNT, NOTE_LINE_COUNT]).toEqual([5, 7]);
  });

  it("reads a plan saved before standard texts existed as not managed and blank, and keeps saved texts", () => {
    expect(withDefaults(withoutStandardTexts(emptyPlan())).standardTexts).toEqual(blankStandardTexts());

    const saved = emptyPlan();
    saved.standardTexts = { managed: true, ...structuredClone(MASTER_STANDARD_TEXTS) };
    saved.standardTexts.noteLines[6] = "Test last note";
    expect(withDefaults(JSON.parse(JSON.stringify(saved))).standardTexts).toEqual(saved.standardTexts);
  });

  it("records no standard texts change when a plan saved before them gets an unrelated edit from a form without them", () => {
    const form = withoutStandardTexts(emptyPlan());
    const edited = validatePlan({ ...form, cardio: { ...form.cardio, stepGoal: 9000 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const paths = diffPlans(withDefaults(JSON.parse(JSON.stringify(withoutStandardTexts(emptyPlan())))), edited.plan).map((c) => c.fieldPath);
    expect(paths).toEqual(["cardio.stepGoal"]);
  });
});

describe("standard texts validation", () => {
  it("validates a form that posts no standard texts section to blank, unmanaged ones", () => {
    const r = validatePlan(withoutStandardTexts(emptyPlan()));
    expect(r.ok && r.plan.standardTexts).toEqual(blankStandardTexts());
  });

  it("normalises line breaks, trims, keeps line breaks in the paragraph boxes and allows empty boxes", () => {
    const r = validatePlan(
      posting({
        managed: "true",
        expectations: { 0: "  Test expectation  ", 4: "" },
        disclaimer: "Test line one\r\nTest line two\r\n",
        trackerNotes: { log: "- Test log\r\n  >> Test sub-line", meals: "\n Test meals \n", activity: "" },
        overview: "Test overview\r\n\r\nTest more",
        noteLines: { 2: "=Test note", 3: "- Test dash" },
      }),
    );
    expect(r.ok && r.plan.standardTexts).toEqual({
      managed: true,
      expectations: ["Test expectation", "", "", "", ""],
      disclaimer: "Test line one\nTest line two",
      trackerNotes: { log: "- Test log\n  >> Test sub-line", meals: "Test meals", activity: "" },
      overview: "Test overview\n\nTest more",
      noteLines: ["", "", "=Test note", "- Test dash", "", "", ""],
    });
  });

  it("refuses a line break in an expectation or a note line, a non-text box and a bad switch", () => {
    expect(errorsOf(posting({ managed: "maybe", expectations: ["One\nTwo"], noteLines: ["", "One\r\nTwo"], disclaimer: 5 }))).toEqual({
      "standardTexts.managed": "Choose on or off",
      "standardTexts.expectations.0": "Keep this on one line",
      "standardTexts.noteLines.1": "Keep this on one line",
      "standardTexts.disclaimer": "Must be text",
    });
  });

  it("caps each box at its length, and takes text exactly at the cap", () => {
    expect([EXPECTATION_MAX, DISCLAIMER_MAX, TRACKER_NOTES_MAX, OVERVIEW_MAX, NOTE_LINE_MAX]).toEqual([200, 1000, 1000, 600, 150]);
    const at = posting({
      expectations: ["x".repeat(200)],
      disclaimer: "x".repeat(1000),
      trackerNotes: { log: "x".repeat(1000), meals: "x".repeat(1000), activity: "x".repeat(1000) },
      overview: "x".repeat(600),
      noteLines: ["x".repeat(150)],
    });
    expect(errorsOf(at)).toEqual({});
    const over = posting({
      expectations: ["x".repeat(201)],
      disclaimer: "x".repeat(1001),
      trackerNotes: { log: "x".repeat(1001), meals: "x".repeat(1001), activity: "x".repeat(1001) },
      overview: "x".repeat(601),
      noteLines: ["", "", "", "", "", "", "x".repeat(151)],
    });
    expect(errorsOf(over)).toEqual({
      "standardTexts.expectations.0": "Keep it under 200 characters",
      "standardTexts.disclaimer": "Keep it under 1000 characters",
      "standardTexts.trackerNotes.log": "Keep it under 1000 characters",
      "standardTexts.trackerNotes.meals": "Keep it under 1000 characters",
      "standardTexts.trackerNotes.activity": "Keep it under 1000 characters",
      "standardTexts.overview": "Keep it under 600 characters",
      "standardTexts.noteLines.6": "Keep it under 150 characters",
    });
  });

  it("validates the content alone with the caller's key prefix, for the coach's defaults", () => {
    const blank = { ...blankStandardTexts() } as Partial<ReturnType<typeof blankStandardTexts>>;
    delete blank.managed;
    expect(validateStandardTextsContent(undefined)).toEqual({ content: blank, errors: {} });
    expect(validateStandardTextsContent({ overview: "x".repeat(601) }, "defaults.").errors).toEqual({ "defaults.overview": "Keep it under 600 characters" });
  });
});

describe("the blank master's standard texts", () => {
  it("validate unchanged, so the defaults start from the master's text exactly", () => {
    expect(validateStandardTextsContent(MASTER_STANDARD_TEXTS)).toEqual({ content: MASTER_STANDARD_TEXTS, errors: {} });
    expect(MASTER_STANDARD_TEXTS.expectations).toHaveLength(EXPECTATION_COUNT);
    expect(MASTER_STANDARD_TEXTS.noteLines).toHaveLength(NOTE_LINE_COUNT);
    expect(MASTER_STANDARD_TEXTS.noteLines.slice(3)).toEqual(["", "", "", ""]);
    expect(MASTER_STANDARD_TEXTS.trackerNotes.log.split("\n")).toHaveLength(6);
  });
});

describe("standard texts in the change log", () => {
  it("labels every standard texts field and leaves an unknown path as it is", () => {
    expect(fieldLabel("standardTexts.managed")).toBe("Standard texts managed by the app");
    expect(fieldLabel("standardTexts.expectations.2")).toBe("Expectation 3");
    expect(fieldLabel("standardTexts.disclaimer")).toBe("Disclaimer");
    expect(fieldLabel("standardTexts.trackerNotes.log")).toBe("Daily log and metrics notes");
    expect(fieldLabel("standardTexts.trackerNotes.meals")).toBe("Daily Tracker meal plan notes");
    expect(fieldLabel("standardTexts.trackerNotes.activity")).toBe("Activity notes");
    expect(fieldLabel("standardTexts.overview")).toBe("Meal plan overview");
    expect(fieldLabel("standardTexts.noteLines.3")).toBe("Day-tab note 4");
    expect(fieldLabel("standardTexts.noteLines.x")).toBe("standardTexts.noteLines.x");
    expect(fieldLabel("standardTexts.trackerNotes.other")).toBe("standardTexts.trackerNotes.other");
    expect(fieldLabel("standardTexts.constructor")).toBe("standardTexts.constructor");
  });

  it("shows a text's change as added, edited or cleared rather than the texts in full, and the switch as off to on", () => {
    const before = emptyPlan();
    before.standardTexts.disclaimer = "Test old disclaimer";
    before.standardTexts.noteLines[0] = "Test old note";
    const after = structuredClone(before);
    after.standardTexts.managed = true;
    after.standardTexts.disclaimer = "x".repeat(1000);
    after.standardTexts.noteLines[0] = "";
    after.standardTexts.trackerNotes.log = "Test log";
    const lines = diffPlans(before, after).map((c) => `${fieldLabel(c.fieldPath)}: ${changeLabel(c.fieldPath, c.oldValue, c.newValue)}`);
    expect(lines).toEqual([
      "Disclaimer: edited",
      "Standard texts managed by the app: off to on",
      "Day-tab note 1: cleared",
      "Daily log and metrics notes: added",
    ]);
    // Other parts keep "old to new".
    expect(changeLabel("dayNotes.sensitivities", "", "Test sensitivity")).toBe("none to Test sensitivity");
  });
});

/** Made-up defaults, one distinct text per box. */
const DEFAULTS: StandardTextsContent = {
  expectations: ["Default expectation 1", "Default expectation 2", "Default expectation 3", "Default expectation 4", "Default expectation 5"],
  disclaimer: "Default disclaimer",
  trackerNotes: { log: "Default log", meals: "Default meals", activity: "Default activity" },
  overview: "Default overview\nsecond line",
  noteLines: ["Default note 1", "Default note 2", "Default note 3", "Default note 4", "Default note 5", "Default note 6", "Default note 7"],
};

describe("standard texts in the editor", () => {
  it("lists every box once, in the sheet's order, and reads each back", () => {
    expect(STANDARD_TEXT_FIELDS).toHaveLength(EXPECTATION_COUNT + 5 + NOTE_LINE_COUNT);
    expect(STANDARD_TEXT_FIELDS.slice(4, 11)).toEqual(["expectations.4", "disclaimer", "trackerNotes.log", "trackerNotes.meals", "trackerNotes.activity", "overview", "noteLines.0"]);
    expect(textsFrom((f) => textAt(DEFAULTS, f))).toEqual(DEFAULTS);
  });

  it("fills only the empty boxes from the defaults, counting spaces as empty, and keeps managed and the input as they were", () => {
    const texts = { ...blankStandardTexts(), managed: true, expectations: ["Test kept", "", "  ", "", ""] };
    texts.trackerNotes = { log: "", meals: "Test meals kept", activity: "\n" };
    texts.noteLines[6] = "Test last note";
    const filled = fillEmptyFromDefaults(texts, DEFAULTS);
    expect(filled).toEqual({
      managed: true,
      expectations: ["Test kept", "Default expectation 2", "Default expectation 3", "Default expectation 4", "Default expectation 5"],
      disclaimer: "Default disclaimer",
      trackerNotes: { log: "Default log", meals: "Test meals kept", activity: "Default activity" },
      overview: "Default overview\nsecond line",
      noteLines: [...DEFAULTS.noteLines.slice(0, 6), "Test last note"],
    });
    expect(texts.disclaimer).toBe("");
    // Nothing empty: nothing changes.
    expect(fillEmptyFromDefaults(filled, MASTER_STANDARD_TEXTS)).toEqual(filled);
  });

  it("sets just the one box a Use default button names, over any text it held", () => {
    const texts = { managed: true, ...structuredClone(MASTER_STANDARD_TEXTS) };
    for (const [field, check] of [
      ["expectations.2", (t: StandardTextsContent) => t.expectations[2]],
      ["disclaimer", (t: StandardTextsContent) => t.disclaimer],
      ["trackerNotes.activity", (t: StandardTextsContent) => t.trackerNotes.activity],
      ["overview", (t: StandardTextsContent) => t.overview],
      ["noteLines.6", (t: StandardTextsContent) => t.noteLines[6]],
    ] as const) {
      const after = applyDefault(texts, DEFAULTS, field);
      expect(check(after)).toBe(check(DEFAULTS));
      // Every other box is as it was.
      for (const f of STANDARD_TEXT_FIELDS) if (f !== field) expect(textAt(after, f)).toBe(textAt(texts, f));
      expect(after.managed).toBe(true);
    }
    expect(texts).toEqual({ managed: true, ...MASTER_STANDARD_TEXTS });
  });

  it("adds one line to what will change when the switch goes on, and none otherwise", () => {
    const off = emptyPlan();
    const on = structuredClone(off);
    on.standardTexts.managed = true;
    expect(standardTextsWarnings(off, on)).toEqual([
      "The expectations, disclaimer, Daily Tracker note boxes and the day tabs' overview and notes on the sheet are replaced by these at the next Update sheet, empty boxes included.",
    ]);
    const edited = structuredClone(on);
    edited.standardTexts.disclaimer = "Test disclaimer";
    expect([standardTextsWarnings(on, edited), standardTextsWarnings(on, off), standardTextsWarnings(off, off)]).toEqual([[], [], []]);
  });

  it("starts a client's first plan with the defaults' texts, managed, only when they have no linked sheet", () => {
    expect(firstPlan(false, DEFAULTS).standardTexts).toEqual({ managed: true, ...DEFAULTS });
    // A linked hand-built sheet starts blank, so the switch (or the reader) fills it later.
    expect(firstPlan(true, DEFAULTS).standardTexts).toEqual(blankStandardTexts());
    expect([firstPlan(true, DEFAULTS).dashboard.managed, firstPlan(false, DEFAULTS).dashboard.managed]).toEqual([false, true]);
    // A copy: editing the plan never touches the defaults.
    firstPlan(false, DEFAULTS).standardTexts.noteLines[0] = "Test changed";
    expect(DEFAULTS.noteLines[0]).toBe("Default note 1");
    expect(validatePlan(firstPlan(false, MASTER_STANDARD_TEXTS)).ok).toBe(true);
  });
});
