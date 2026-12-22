import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan, type Plan } from "@/lib/plan/types";
import DayNotesSection from "./DayNotesSection";
import PlanForm from "./PlanForm";

/** The section as the plan form mounts it, reading values by path and marking a value that differs from the saved one. */
function renderSection(opts: { values?: Record<string, string>; saved?: Record<string, string>; errors?: Record<string, string> }) {
  const values = opts.values ?? {};
  return renderToStaticMarkup(
    <DayNotesSection
      get={(path) => values[path] ?? ""}
      set={() => {}}
      edited={(path) => ((opts.saved?.[path] ?? "") !== (values[path] ?? "") ? true : undefined)}
      errors={opts.errors ?? {}}
    />,
  );
}

const fieldNames = (html: string) => [...html.matchAll(/<(?:input|textarea)[^>]*name="([^"]+)"/g)].map((m) => m[1]);
/** The opening tag of the one element with this attribute, whatever order React writes the attributes in. */
const tagWith = (html: string, attribute: string) => html.match(new RegExp(`<[a-z]+ [^>]*${attribute.replace(/[.[\]()]/g, "\\$&")}[^>]*>`))?.[0] ?? "";
const tabs = (html: string) => [...html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

/** Where a plan editor section's header starts, found by its title. */
const headingAt = (html: string, title: string) => html.search(new RegExp(`<h2[^>]*><button[^>]*>(?:(?!</h2>).)*?<span>${title}</span>`));
describe("DayNotesSection", () => {
  it("shows the switch, the sensitivities box, the day tabs by name, and one row per meal in use with its water total", () => {
    const html = renderSection({
      values: {
        "days.high.name": "Training day",
        "targets.high.meals": "3",
        "dayNotes.meals.high.0.water": "0.5",
        "dayNotes.meals.high.2.water": "1",
        // Past the day's meal count: kept, but neither shown nor counted.
        "dayNotes.meals.high.3.water": "2",
        "dayNotes.meals.high.3.notes": "Test hidden note",
      },
    });
    // The heading is the plan form's section toggle, not the section's own.
    expect(html).not.toContain("<h2");
    expect(html).toContain("Write these notes and water to the client&#x27;s sheet");
    expect(tagWith(html, 'type="checkbox"')).not.toContain("checked");
    expect(html).toContain("Off: the day tabs&#x27; notes and water are left alone");
    expect(tabs(html)).toEqual(["Training day", "Low day", "Refeed day"]);
    expect(fieldNames(html)).toEqual([
      "dayNotes.sensitivities",
      ...[0, 1, 2].flatMap((i) => [`dayNotes.meals.high.${i}.notes`, `dayNotes.meals.high.${i}.water`]),
    ]);
    expect(html).not.toContain("Test hidden note");
    const water = tagWith(html, 'name="dayNotes.meals.high.0.water"');
    for (const a of ['inputMode="decimal"', 'value="0.5"', 'aria-label="Training day meal 1 water (L)"']) expect(water).toContain(a);
    // A native number box would block the whole form's save on a value such as 0.75 (step mismatch); validation is the app's.
    for (const a of ['type="number"', "step=", "min=", "max="]) expect(water).not.toContain(a);
    expect(tagWith(html, 'name="dayNotes.meals.high.1.notes"')).toContain('aria-label="Training day meal 2 notes"');
    expect(html).toContain("Water across meals: 1.5 L");
    expect(tagWith(html, 'name="dayNotes.sensitivities"')).toContain('class="dash-input h-auto py-2"');
    expect(html).toContain('<div class="overflow-x-auto"><table class="dash-table');
  });

  it("leaves out the third day when it is hidden, and says when a day has no meals yet", () => {
    const html = renderSection({ values: { "days.refeed.enabled": "false" } });
    expect(tabs(html)).toEqual(["High day", "Low day"]);
    expect(fieldNames(html)).toEqual(["dayNotes.sensitivities"]);
    expect(html).toContain("High day has no meals yet.");
    expect(html).toContain("Water across meals: 0.0 L");
  });

  it("keeps a hidden third day's tab while one of its meals needs a fix", () => {
    const html = renderSection({
      values: { "days.refeed.enabled": "false" },
      errors: { "dayNotes.meals.refeed.0.notes": "Use at most 300 characters" },
    });
    expect(tabs(html)).toEqual(["High day", "Low day", "Refeed day (needs a fix)"]);
  });

  it("says what the switch does: writing the boxes when on, leaving them alone when off", () => {
    const on = renderSection({ values: { "dayNotes.managed": "true" } });
    expect(tagWith(on, 'type="checkbox"')).toContain('checked=""');
    expect(on).toContain("On: Update sheet writes these to the day tabs&#x27; notes and water.");
  });

  it("shows errors for the switch, the sensitivities and a meal, flags the day's tab, and marks an edited box", () => {
    const html = renderSection({
      values: { "targets.high.meals": "2", "dayNotes.meals.high.1.notes": "Test note" },
      errors: {
        "dayNotes.managed": "Choose on or off",
        "dayNotes.sensitivities": "Use at most 500 characters",
        "dayNotes.meals.high.0.water": "Enter a number from 0 to 10",
        // A meal past the count that would not save is shown, so its error can be fixed.
        "dayNotes.meals.high.5.notes": "Use at most 300 characters",
      },
    });
    expect(html).toContain('<div id="err-dayNotes.managed" class="dash-err">Choose on or off</div>');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-invalid="true"');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-describedby="day-notes-managed-note err-dayNotes.managed"');
    expect(tagWith(html, 'name="dayNotes.sensitivities"')).toContain('aria-describedby="err-dayNotes.sensitivities"');
    const water = tagWith(html, 'name="dayNotes.meals.high.0.water"');
    expect(water).toContain('aria-invalid="true"');
    expect(water).toContain('aria-describedby="err-dayNotes.meals.high.0.water"');
    expect(html).toContain('<div id="err-dayNotes.meals.high.0.water" class="dash-err">Enter a number from 0 to 10</div>');
    expect(html).toContain("6 (not in use)");
    expect(html).toContain('<div id="err-dayNotes.meals.high.5.notes" class="dash-err">Use at most 300 characters</div>');
    expect(tabs(html)[0]).toBe("High day (needs a fix)");
    expect(tagWith(html, 'name="dayNotes.meals.high.1.notes"')).toContain('data-changed="true"');
    expect(tagWith(html, 'name="dayNotes.meals.high.0.notes"')).not.toContain("data-changed");
  });
});

describe("PlanForm with day notes", () => {
  const render = (plan: Plan) =>
    renderToStaticMarkup(
      <PlanForm
        clientId="test"
        stamp="1-test"
        initial={plan}
        foods={[]}
        seasoning={{ seasonings: [], tspOptions: [] }}
        exerciseNames={[]}
        supplementNames={[]}
        contact={{ name: "Test Client", email: null, phone: null }}
        standardTextDefaults={MASTER_STANDARD_TEXTS}
        today="2026-11-13"
        action={async () => ({ status: "idle" })}
      />,
    );

  it("mounts the section after Supplements, with the saved notes and water, in macros-only plans too", () => {
    const plan = emptyPlan();
    plan.mode = "macros";
    plan.targets.high.meals = 2;
    plan.dayNotes.managed = true;
    plan.dayNotes.sensitivities = "Test sensitivity";
    plan.dayNotes.meals.high[1] = { notes: "Test note", water: 0.5 };
    const html = render(plan);
    const at = (heading: string) => headingAt(html, heading);
    expect(at("Supplements")).toBeGreaterThan(0);
    expect(at("Day notes and water")).toBeGreaterThan(at("Supplements"));
    expect(at("Cardio and steps")).toBeGreaterThan(at("Day notes and water"));
    expect(html).toContain(">Test sensitivity</textarea>");
    expect(html).toContain(">Test note</textarea>");
    expect(tagWith(html, 'name="dayNotes.meals.high.1.water"')).toContain('value="0.5"');
    expect(tagWith(html, 'name="dayNotes.meals.high.0.water"')).toContain('value=""');
    expect(html).toContain("Water across meals: 0.5 L");
    expect(html).toContain("On: Update sheet writes these to the day tabs&#x27; notes and water.");
  });

  it("shows the validation errors of notes that would not save, the switch's included", () => {
    const plan = emptyPlan();
    plan.targets.high.meals = 1;
    plan.dayNotes.managed = "maybe" as unknown as boolean;
    plan.dayNotes.meals.high[0].water = 11;
    const html = render(plan);
    expect(html).toContain('<div id="err-dayNotes.managed" class="dash-err">Choose on or off</div>');
    expect(html).toMatch(/<div id="err-dayNotes\.meals\.high\.0\.water" class="dash-err">[^<]+<\/div>/);
    expect(html).toContain("Fix the fields marked in Day notes and water first.");
  });
});
