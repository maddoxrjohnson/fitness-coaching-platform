import { describe, expect, it } from "vitest";
import { dashboardWarnings } from "./dashboard";
import { diffPlans } from "./diff";
import { firstPlan } from "./first-plan";
import { fieldLabel, valueLabel } from "./labels";
import { rowClearPairs, rowSwapPairs } from "./rows";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { KEY_DATE_FIELDS, MAX_KEY_DATES, blankDashboard, emptyPlan, withDefaults, type Plan } from "./types";
import { DIVISION_MAX, FREE_MEAL_MAX, KEY_DATE_EVENT_MAX, validatePlan } from "./validate";

/** A plan as stored or posted before Dashboard details existed: no dashboard key at all. */
const withoutDashboard = (plan: Plan): Omit<Plan, "dashboard"> => {
  const copy: Partial<Plan> = { ...plan };
  delete copy.dashboard;
  return copy as Omit<Plan, "dashboard">;
};

/** A plan posted with `dashboard` fields over the blank ones. */
const posting = (dashboard: Record<string, unknown>) => ({ ...emptyPlan(), dashboard: { ...blankDashboard(), ...dashboard } });

describe("Dashboard details defaults", () => {
  it("gives an empty plan unmanaged, blank details with six key dates and no free meals", () => {
    const d = emptyPlan().dashboard;
    expect(d).toEqual(blankDashboard());
    expect(d).toEqual({
      managed: false,
      dob: null,
      heightFt: null,
      heightIn: null,
      prevStageWeight: null,
      endDate: null,
      division: "",
      keyDates: Array.from({ length: MAX_KEY_DATES }, () => ({ date: null, event: "" })),
      freeMeal: { high: "", low: "", refeed: "" },
    });
  });

  it("reads a plan saved before Dashboard details existed as not managed and blank, and keeps saved details", () => {
    expect(withDefaults(withoutDashboard(emptyPlan())).dashboard).toEqual(blankDashboard());

    const saved = emptyPlan();
    saved.dashboard = {
      ...saved.dashboard,
      managed: true,
      dob: "1990-04-07",
      heightFt: 5,
      heightIn: 9.5,
      prevStageWeight: 180.4,
      endDate: "2027-05-01",
      division: "Test division",
    };
    saved.dashboard.keyDates[0] = { date: "2027-02-14", event: "Test check-in" };
    saved.dashboard.keyDates[3] = { date: null, event: "Test event" };
    saved.dashboard.freeMeal.low = "Test free meal";
    expect(withDefaults(JSON.parse(JSON.stringify(saved))).dashboard).toEqual(saved.dashboard);
  });

  it("reads a saved date that is not ISO text as not set", () => {
    const raw = JSON.parse(JSON.stringify(emptyPlan()));
    raw.dashboard.dob = 33000;
    raw.dashboard.endDate = "05/01/2027";
    raw.dashboard.keyDates[1] = { date: 46000, event: "Test event" };
    raw.dashboard.keyDates[2] = { date: "next spring", event: "Test event" };
    raw.dashboard.keyDates[3] = { date: "2027-02-14", event: "Test event" };
    const d = withDefaults(raw).dashboard;
    expect([d.dob, d.endDate]).toEqual([null, null]);
    expect(d.keyDates.slice(1, 4).map((k) => k.date)).toEqual([null, null, "2027-02-14"]);
  });

  it("records no Dashboard change when a plan saved before them gets an unrelated edit from a form without them", () => {
    const form = withoutDashboard(emptyPlan());
    const edited = validatePlan({ ...form, cardio: { ...form.cardio, stepGoal: 9000 } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const paths = diffPlans(withDefaults(JSON.parse(JSON.stringify(withoutDashboard(emptyPlan())))), edited.plan).map((c) => c.fieldPath);
    expect(paths).toEqual(["cardio.stepGoal"]);
  });
});

describe("validatePlan with Dashboard details", () => {
  it("defaults a missing Dashboard section to blank, unmanaged details", () => {
    const r = validatePlan(withoutDashboard(emptyPlan()));
    expect(r.ok && r.plan.dashboard).toEqual(blankDashboard());
  });

  it("reads the fields as a form sends them, trims text, and reads empty values as not set", () => {
    const r = validatePlan({
      ...emptyPlan(),
      dashboard: {
        managed: "true",
        dob: " 1990-04-07 ",
        heightFt: "5",
        heightIn: "9.5",
        prevStageWeight: "180.4",
        endDate: "",
        division: "  Test division ",
        keyDates: { "0": { date: "2027-02-14", event: " Test check-in " }, "2": { date: "", event: "Test event" }, "5": { date: "  ", event: "" } },
        freeMeal: { high: " Test free meal ", refeed: "" },
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const d = r.plan.dashboard;
    expect(d.managed).toBe(true);
    expect([d.dob, d.heightFt, d.heightIn, d.prevStageWeight, d.endDate, d.division]).toEqual(["1990-04-07", 5, 9.5, 180.4, null, "Test division"]);
    expect(d.keyDates[0]).toEqual({ date: "2027-02-14", event: "Test check-in" });
    expect(d.keyDates[1]).toEqual({ date: null, event: "" });
    expect(d.keyDates[2]).toEqual({ date: null, event: "Test event" });
    expect(d.keyDates[5]).toEqual({ date: null, event: "" });
    expect(d.freeMeal).toEqual({ high: "Test free meal", low: "", refeed: "" });
  });

  it("refuses a key date with no event, and allows an event with no date", () => {
    const keyDates = blankDashboard().keyDates;
    keyDates[1] = { date: "2027-02-14", event: "  " };
    keyDates[2] = { date: null, event: "Test event" };
    const r = validatePlan(posting({ keyDates }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({ "dashboard.keyDates.1.event": "Enter the event" });
  });

  it("refuses text over the caps, non-text, a bad switch and dates that are not real ISO dates", () => {
    expect([DIVISION_MAX, KEY_DATE_EVENT_MAX, FREE_MEAL_MAX]).toEqual([60, 60, 60]);
    const keyDates = blankDashboard().keyDates;
    keyDates[0] = { date: "2027-02-30", event: "Test event" };
    keyDates[4] = { date: null, event: "e".repeat(61) };
    const r = validatePlan(
      posting({
        managed: "maybe",
        dob: "04/07/1990",
        endDate: 46000,
        division: "d".repeat(61),
        keyDates,
        freeMeal: { high: "f".repeat(61), low: 12, refeed: "" },
      }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      "dashboard.managed": "Choose on or off",
      "dashboard.dob": "Enter a date",
      "dashboard.endDate": "Enter a date",
      "dashboard.division": "Keep it under 60 characters",
      "dashboard.keyDates.0.date": "Enter a date",
      "dashboard.keyDates.4.event": "Keep it under 60 characters",
      "dashboard.freeMeal.high": "Keep it under 60 characters",
      "dashboard.freeMeal.low": "Must be text",
    });
  });

  it("refuses a date of birth on or before 1900-01-01, and takes one the day after", () => {
    for (const dob of ["1900-01-01", "1899-12-31"]) {
      const r = validatePlan(posting({ dob }));
      expect(r.ok ? null : r.errors).toEqual({ "dashboard.dob": "Enter a date after 1900" });
    }
    expect(validatePlan(posting({ dob: "1900-01-02" })).ok).toBe(true);
  });

  it("refuses a date of birth after the given today, and does no future check without one", () => {
    const after = validatePlan(posting({ dob: "2026-11-14" }), { today: "2026-11-13" });
    expect(after.ok ? null : after.errors).toEqual({ "dashboard.dob": "Enter a date that is not in the future" });
    expect(validatePlan(posting({ dob: "2026-11-13" }), { today: "2026-11-13" }).ok).toBe(true);
    expect(validatePlan(posting({ dob: "2030-01-01" })).ok).toBe(true);
  });

  it("refuses an end date or key date before 1900 or after 2100, and takes the bounds", () => {
    const keyDates = blankDashboard().keyDates;
    keyDates[0] = { date: "1899-12-31", event: "Test event" };
    keyDates[1] = { date: "2101-01-01", event: "Test event" };
    const r = validatePlan(posting({ endDate: "2101-01-01", keyDates }));
    expect(r.ok ? null : r.errors).toEqual({
      "dashboard.endDate": "Enter a date from 1900 to 2100",
      "dashboard.keyDates.0.date": "Enter a date from 1900 to 2100",
      "dashboard.keyDates.1.date": "Enter a date from 1900 to 2100",
    });
    const edges = blankDashboard().keyDates;
    edges[0] = { date: "1900-01-01", event: "Test event" };
    edges[1] = { date: "2100-12-31", event: "Test event" };
    expect(validatePlan(posting({ endDate: "2100-12-31", keyDates: edges })).ok).toBe(true);
  });

  it("refuses heights and weights out of bounds, a part foot, and more than one decimal", () => {
    const bad = (field: string, value: unknown) => {
      const r = validatePlan(posting({ [field]: value }));
      return r.ok ? null : r.errors[`dashboard.${field}`];
    };
    expect(bad("heightFt", 2)).toBe("Must be between 3 and 8");
    expect(bad("heightFt", 9)).toBe("Must be between 3 and 8");
    expect(bad("heightFt", 5.5)).toBe("Must be a whole number");
    expect(bad("heightIn", -0.1)).toBe("Must be between 0 and 11.9");
    expect(bad("heightIn", 12)).toBe("Must be between 0 and 11.9");
    expect(bad("heightIn", "9.25")).toBe("Use at most one decimal");
    expect(bad("prevStageWeight", 49.9)).toBe("Must be between 50 and 600");
    expect(bad("prevStageWeight", 600.1)).toBe("Must be between 50 and 600");
    expect(bad("prevStageWeight", 180.45)).toBe("Use at most one decimal");
    expect(bad("prevStageWeight", "heavy")).toBe("Enter a number");
  });

  it("accepts text exactly at the caps and values at the bounds", () => {
    const keyDates = blankDashboard().keyDates;
    keyDates[5] = { date: "2027-12-31", event: "e".repeat(60) };
    const input = posting({
      heightFt: 3,
      heightIn: 11.9,
      prevStageWeight: 600,
      division: "d".repeat(60),
      keyDates,
      freeMeal: { high: "f".repeat(60), low: "", refeed: "" },
    });
    expect(validatePlan(input).ok).toBe(true);
    expect(validatePlan(posting({ heightFt: 8, heightIn: 0, prevStageWeight: 50 })).ok).toBe(true);
  });
});

describe("Dashboard details in the change log", () => {
  it("records each changed field and names it in plain words, with the coach's day names", () => {
    const before = emptyPlan();
    const after = structuredClone(before);
    after.dashboard.managed = true;
    after.dashboard.prevStageWeight = 180.4;
    after.dashboard.keyDates[2] = { date: "2027-02-14", event: "Test check-in" };
    after.dashboard.freeMeal.high = "Test free meal";
    const names = { high: "Training day" };
    const lines = diffPlans(before, after).map((c) => `${fieldLabel(c.fieldPath, names)}: ${valueLabel(c.fieldPath, c.oldValue, names)} to ${valueLabel(c.fieldPath, c.newValue, names)}`);
    expect(lines).toEqual([
      "Training day free meal: none to Test free meal",
      "Key date 3 date: none to 2027-02-14",
      "Key date 3 event: none to Test check-in",
      "Dashboard details managed by the app: off to on",
      "Previous stage weight: none to 180.4 lbs",
    ]);
  });

  it("labels every Dashboard details field and leaves an unknown Dashboard path as it is", () => {
    expect(fieldLabel("dashboard.managed")).toBe("Dashboard details managed by the app");
    expect(fieldLabel("dashboard.dob")).toBe("Date of birth");
    expect(fieldLabel("dashboard.heightFt")).toBe("Height (ft)");
    expect(fieldLabel("dashboard.heightIn")).toBe("Height (in)");
    expect(fieldLabel("dashboard.prevStageWeight")).toBe("Previous stage weight");
    expect(fieldLabel("dashboard.endDate")).toBe("End date");
    expect(fieldLabel("dashboard.division")).toBe("Division");
    expect(fieldLabel("dashboard.keyDates.2.date")).toBe("Key date 3 date");
    expect(fieldLabel("dashboard.keyDates.2.event")).toBe("Key date 3 event");
    expect(fieldLabel("dashboard.freeMeal.high")).toBe("High day free meal");
    expect(fieldLabel("dashboard.freeMeal.refeed", { refeed: "Cheat day" })).toBe("Cheat day free meal");
    expect(fieldLabel("dashboard.freeMeal.other")).toBe("dashboard.freeMeal.other");
    expect(fieldLabel("dashboard.keyDates.x.date")).toBe("dashboard.keyDates.x.date");
    expect(fieldLabel("dashboard.keyDates.0.time")).toBe("dashboard.keyDates.0.time");
    expect(fieldLabel("dashboard.constructor")).toBe("dashboard.constructor");
  });

  it("shows text as typed, the weight in lbs and heights as bare numbers", () => {
    expect(valueLabel("dashboard.division", "test DIVISION")).toBe("test DIVISION");
    expect(valueLabel("dashboard.freeMeal.high", "")).toBe("none");
    expect(valueLabel("dashboard.prevStageWeight", 180)).toBe("180 lbs");
    expect(valueLabel("dashboard.heightFt", 5)).toBe("5");
    expect(valueLabel("dashboard.dob", "1990-04-07")).toBe("1990-04-07");
  });
});

describe("Dashboard details in the editor", () => {
  it("starts a client's first plan with Dashboard details managed only when they have no linked sheet, as the other parts", () => {
    expect([firstPlan(false, MASTER_STANDARD_TEXTS).dashboard.managed, firstPlan(false, MASTER_STANDARD_TEXTS).dayNotes.managed]).toEqual([true, true]);
    expect([firstPlan(true, MASTER_STANDARD_TEXTS).dashboard.managed, firstPlan(true, MASTER_STANDARD_TEXTS).dayNotes.managed]).toEqual([false, false]);
    expect({ ...firstPlan(false, MASTER_STANDARD_TEXTS).dashboard, managed: false }).toEqual(blankDashboard());
  });

  it("adds one line to what will change when the switch goes on, and none otherwise", () => {
    const off = emptyPlan();
    const on = structuredClone(off);
    on.dashboard.managed = true;
    expect(dashboardWarnings(off, on)).toEqual([
      "The client details, key dates and free meals on the sheet's Dashboard tab are replaced by these at the next Update sheet, empty boxes included, with the name, email and phone from the client record.",
    ]);
    // Already on, turned off, or left off with a detail edited: the change list says it all.
    const edited = structuredClone(on);
    edited.dashboard.division = "Test division";
    expect(dashboardWarnings(on, edited)).toEqual([]);
    expect(dashboardWarnings(on, off)).toEqual([]);
    const offEdited = structuredClone(off);
    offEdited.dashboard.freeMeal.high = "Test free meal";
    expect(dashboardWarnings(off, offEdited)).toEqual([]);
  });

  it("swaps two key-date rows, date and event together, from the form's values", () => {
    const values: Record<string, string> = {
      "dashboard.keyDates.1.date": "2027-02-14",
      "dashboard.keyDates.1.event": "Test check-in",
      "dashboard.keyDates.2.date": "",
      "dashboard.keyDates.2.event": "Test event",
    };
    const get = (path: string) => values[path] ?? "";
    expect(rowSwapPairs(get, "dashboard.keyDates", KEY_DATE_FIELDS, 1, 2)).toEqual([
      ["dashboard.keyDates.1.date", ""],
      ["dashboard.keyDates.2.date", "2027-02-14"],
      ["dashboard.keyDates.1.event", "Test event"],
      ["dashboard.keyDates.2.event", "Test check-in"],
    ]);
    // Applying the pairs and swapping back gives the rows as they were.
    const swapped = Object.fromEntries(rowSwapPairs(get, "dashboard.keyDates", KEY_DATE_FIELDS, 1, 2));
    const back = Object.fromEntries(rowSwapPairs((p) => swapped[p] ?? values[p] ?? "", "dashboard.keyDates", KEY_DATE_FIELDS, 2, 1));
    expect(back).toEqual(Object.fromEntries(Object.entries(values)));
  });

  it("clears both boxes of one key-date row and nothing else", () => {
    expect(rowClearPairs("dashboard.keyDates", KEY_DATE_FIELDS, MAX_KEY_DATES - 1)).toEqual([
      [`dashboard.keyDates.${MAX_KEY_DATES - 1}.date`, ""],
      [`dashboard.keyDates.${MAX_KEY_DATES - 1}.event`, ""],
    ]);
  });
});
