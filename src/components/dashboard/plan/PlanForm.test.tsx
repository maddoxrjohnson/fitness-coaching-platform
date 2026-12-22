import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SECTIONS } from "@/lib/plan/sections";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan, type Plan } from "@/lib/plan/types";
import { runHook } from "../test-hook";
import PlanForm from "./PlanForm";

// A static render cannot edit a value, so this lets a test change the saved copy the editor compares with instead. A
// render converts the plan once for its values and then once for the saved copy, so every second call is the saved one.
const savedEdit = vi.hoisted(() => ({ edit: null as null | ((saved: Record<string, Record<string, unknown>>) => void), calls: 0 }));
vi.mock("@/lib/plan/form", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/plan/form")>();
  return {
    ...m,
    toStrings: (v: unknown) => {
      const out = m.toStrings(v);
      if (savedEdit.edit && savedEdit.calls++ % 2 === 1) savedEdit.edit(out as Record<string, Record<string, unknown>>);
      return out;
    },
  };
});

const form = (plan: Plan, intakeDob: string | null = null) => (
  <PlanForm
    clientId="test"
    stamp="1-test"
    initial={plan}
    foods={[{ name: "Test rice", category: "carb", proteinPer100: 3, carbsPer100: 28, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0, gramsPerUnit: null, unitName: null }]}
    seasoning={{ seasonings: [], tspOptions: [] }}
    exerciseNames={[]}
    supplementNames={[]}
    contact={{ name: "Test Client", email: null, phone: null }}
    standardTextDefaults={MASTER_STANDARD_TEXTS}
    today="2026-11-13"
    intakeDob={intakeDob}
    action={async () => ({ status: "idle" })}
  />
);
const render = (plan: Plan, intakeDob: string | null = null) => renderToStaticMarkup(form(plan, intakeDob));

/** The header button of a section, found by the content it controls. */
const header = (html: string, id: string) => html.match(new RegExp(`<button[^>]*aria-controls="plan-section-${id}"[^>]*>.*?</button>`))?.[0] ?? "";
const titles = (html: string) => [...html.matchAll(/<h2[^>]*><button[^>]*>(?:(?!<\/h2>).)*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
const saveButton = (html: string) => html.match(/<button type="submit"[^>]*>/)?.[0] ?? "";

describe("PlanForm sections", () => {
  it("opens with every section closed and its fields still in the markup, the plan type, change list and Save outside them", () => {
    const html = render(emptyPlan());
    expect(titles(html)).toEqual([
      "Meals and macros",
      "Weekly rotation",
      "Training",
      "Supplements",
      "Day notes and water",
      "Dashboard details",
      "Standard texts",
      "Cardio and steps",
    ]);
    for (const id of SECTIONS) {
      const button = header(html, id);
      expect(button).toContain('type="button"');
      expect(button).toContain('aria-expanded="false"');
      expect(html).toMatch(new RegExp(`<div id="plan-section-${id}" hidden="">`));
    }
    for (const name of ["targets.high.protein", "rotation.mon.diet", "training.program", "supplements.rows.0.name", "dayNotes.sensitivities", "dashboard.division", "standardTexts.disclaimer", "cardio.stepGoal"]) {
      expect(html).toContain(`name="${name}"`);
    }
    // The chevron is decoration; no badge on a saved plan with nothing wrong.
    expect(header(html, "training")).toMatch(/^<button[^>]*><svg [^>]*aria-hidden="true"/);
    expect(html).not.toContain(">Edited<");
    expect(html).not.toContain("Needs a fix");
    expect(html.indexOf('aria-label="Plan type"')).toBeLessThan(html.indexOf('aria-controls="plan-section-meals"'));
    expect(html.indexOf(">What will change</h2>")).toBeGreaterThan(html.indexOf('id="plan-section-cardio"'));
    expect(saveButton(html)).toContain("disabled");
  });

  it("calls the meals section Macros in a macros-only plan", () => {
    const plan = emptyPlan();
    plan.mode = "macros";
    expect(titles(render(plan))[0]).toBe("Macros");
  });

  it("marks a section holding a value that differs from the saved plan as Edited", () => {
    savedEdit.calls = 0;
    savedEdit.edit = (saved) => {
      saved.cardio.notes = "Test old notes";
    };
    try {
      const html = render(emptyPlan());
      expect(header(html, "cardio")).toContain('<span class="dash-badge font-normal">Edited</span>');
      expect(header(html, "cardio")).toContain('aria-expanded="false"');
      for (const id of SECTIONS.filter((s) => s !== "cardio")) expect(header(html, id)).not.toContain("Edited");
    } finally {
      savedEdit.edit = null;
    }
  });

  it("marks a section with an invalid value as needing a fix, leaves it closed, and keeps Save enabled to show where", () => {
    const plan = emptyPlan();
    plan.supplements.managed = "maybe" as unknown as boolean;
    plan.cardio.stepGoal = -1;
    const html = render(plan);
    const supplements = header(html, "supplements");
    expect(supplements).toMatch(/<span class="dash-badge inline-flex items-center gap-1.5 font-normal"><svg [^>]*aria-hidden="true"><path [^>]*><\/path><\/svg>Needs a fix<\/span>/);
    expect(supplements).toContain('aria-expanded="false"');
    expect(supplements).toContain('data-needs-fix="true"');
    expect(header(html, "cardio")).toContain("Needs a fix");
    expect(header(html, "training")).not.toContain("Needs a fix");
    expect(html).toContain('<div id="err-supplements.managed" class="dash-err">Choose on or off</div>');
    expect(html).toContain("Fix the fields marked in Supplements and Cardio and steps first.");
    expect(saveButton(html)).not.toContain("disabled");
  });
});

describe("PlanForm foods the food bank changed", () => {
  /** The food menu of high day's first meal, in the slot given, as the plan holds `food` there. */
  const menu = (slot: "carb1" | "protein1", food: string) => {
    const plan = emptyPlan();
    plan.meals.high[0][slot] = { food, amount: 100 };
    return render(plan).match(new RegExp(`<select[^>]*name="meals\\.high\\.0\\.${slot}\\.food"[^>]*>.*?</select>`))?.[0] ?? "";
  };
  const chosen = (html: string) => html.match(/<option [^>]*selected=""[^>]*>([^<]*(?:<!-- -->[^<]*)*)<\/option>/)?.[1].replaceAll("<!-- -->", "");

  it("keeps a food the food bank no longer has as the choice, and says so", () => {
    expect(chosen(menu("carb1", "Test oats"))).toBe("Test oats (not in food bank)");
  });

  it("says where a food in another category is now", () => {
    expect(chosen(menu("protein1", "Test rice"))).toBe("Test rice (under carb in food bank)");
  });

  it("shows a food whose capitals changed as the food bank writes it, and adds nothing for one it has", () => {
    expect(chosen(menu("carb1", "test RICE"))).toBe("Test rice");
    expect(chosen(menu("carb1", "Test rice"))).toBe("Test rice");
    expect(menu("carb1", "Test rice")).not.toContain("food bank");
    expect(menu("carb1", "")).not.toContain("food bank");
  });
});

describe("PlanForm on a page Next keeps", () => {
  it("shows a version saved somewhere else since, with nothing to save", () => {
    const newer = emptyPlan();
    newer.cardio.notes = "Test newer notes";
    const [, back] = runHook([emptyPlan(), newer], (plan) => PlanForm(form(plan).props)).map((el) => renderToStaticMarkup(el));
    expect(back).toContain('value="Test newer notes"');
    expect(back).not.toContain(">Edited<");
    expect(saveButton(back)).toContain("disabled");
  });
});

describe("PlanForm errors", () => {
  it("ties every marked field to its message, for screen readers", () => {
    const plan = emptyPlan();
    plan.days.refeed.enabled = false;
    plan.rotation.sat.diet = "refeed";
    plan.meals.high[0].carb1 = { food: "Test rice", amount: 99999 };
    plan.meals.high[0].carb2 = { food: "Test gone", amount: 1 };
    plan.targets.high.intraOn = "maybe" as unknown as boolean;
    plan.intra.afterMeal = 99;
    const html = render(plan);
    const marked = [...html.matchAll(/<(?:input|select|textarea)[^>]*aria-invalid="true"[^>]*>/g)].map((m) => m[0]);
    expect(marked.map((tag) => tag.match(/ name="([^"]+)"/)?.[1]).sort()).toEqual([
      "intra.afterMeal",
      "meals.high.0.carb1.amount",
      "meals.high.0.carb2.food",
      "rotation.sat.diet",
      "targets.high.intraOn",
    ]);
    for (const tag of marked) {
      const id = `err-${tag.match(/ name="([^"]+)"/)?.[1]}`;
      expect(tag).toContain(`aria-describedby="${id}"`);
      expect(html).toContain(`<div id="${id}" class="dash-err">`);
    }
  });
});

describe("a meal that needs a fix but is not in use", () => {
  const mealTitles = (html: string) => [...html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map((m) => m[1].replaceAll("<!-- -->", ""));
  const withBadMeal = () => {
    const plan = emptyPlan();
    plan.targets.high.meals = 2;
    plan.meals.high[4].carb1 = { food: "Test rice", amount: 99999 };
    return plan;
  };

  it("shows a meal past the day's count while it has an error, so the save is not blocked unseen", () => {
    const html = render(withBadMeal());
    expect(mealTitles(html)).toEqual(["Meal 1", "Meal 2", "Meal 5 (not in use)"]);
    expect(html).toMatch(/<input(?=[^>]*name="meals.high.4.carb1.amount")[^>]*aria-invalid="true"/);
    expect(mealTitles(render({ ...withBadMeal(), meals: emptyPlan().meals }))).toEqual(["Meal 1", "Meal 2"]);
  });

  it("does the same in a macros-only plan, which shows no other meals", () => {
    expect(mealTitles(render({ ...withBadMeal(), mode: "macros" }))).toEqual(["Meal 5 (not in use)"]);
    expect(mealTitles(render({ ...emptyPlan(), mode: "macros" }))).toEqual([]);
  });
});

describe("the date of birth from the intake", () => {
  const dobInput = (html: string) => html.match(/<input[^>]*name="dashboard.dob"[^>]*>/)?.[0] ?? "";

  it("fills an empty date of birth as an unsaved edit, with a note saying where it came from", () => {
    const html = render(emptyPlan(), "2001-03-14");
    expect(dobInput(html)).toContain('value="2001-03-14"');
    expect(dobInput(html)).toContain('data-changed="true"');
    expect(dobInput(html)).toContain('aria-describedby="dashboard-dob-note"');
    expect(html).toContain('id="dashboard-dob-note"');
    expect(header(html, "dashboard")).toContain(">Edited<");
  });

  it("never replaces a date already in the plan, and skips one after today", () => {
    const plan = emptyPlan();
    plan.dashboard.dob = "1999-01-02";
    const kept = render(plan, "2001-03-14");
    expect(dobInput(kept)).toContain('value="1999-01-02"');
    expect(kept).not.toContain("dashboard-dob-note");
    expect(kept).not.toContain(">Edited<");
    expect(dobInput(render(emptyPlan(), "2026-11-14"))).toContain('value=""');
    expect(dobInput(render(emptyPlan()))).toContain('value=""');
  });
});

describe("PlanForm wording", () => {
  it("uses the short plan type options, change-list line and Why label, with no placeholder", () => {
    const html = render(emptyPlan());
    expect(html).toContain(">Meal plan</option>");
    expect(html).toContain(">Macros only</option>");
    expect(html).toContain("No changes.");
    expect(html).toContain("(optional, private)");
    expect(html).not.toContain("weight stalled two weeks");
  });

  it("says in one line what the Training switch does, on or off", () => {
    const off = emptyPlan();
    off.training.managed = false;
    expect(render(off)).toContain("Off: the sheet&#x27;s Training Plan tab is left alone. Saved here, not written.");
    const on = emptyPlan();
    on.training.managed = true;
    expect(render(on)).toContain("On: Update sheet writes this to the Training Plan tab.");
  });
});
