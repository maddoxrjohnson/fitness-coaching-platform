import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan, type Plan, type StandardTextsContent } from "@/lib/plan/types";
import PlanForm from "./PlanForm";
import StandardTextsSection from "./StandardTextsSection";

// The editor's change list compares with the saved plan, which a static render cannot change; this flag makes the real
// warning see the saved plan as unmanaged, so the PlanForm test can show the switch going on.
const savedOff = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/plan/standard-texts", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/plan/standard-texts")>();
  return {
    ...m,
    standardTextsWarnings: (before: Plan, after: Plan) =>
      m.standardTextsWarnings(savedOff.on ? { ...before, standardTexts: { ...before.standardTexts, managed: false } } : before, after),
  };
});

/** Made-up defaults, one distinct text per box. */
const DEFAULTS: StandardTextsContent = {
  expectations: ["Default expectation 1", "Default expectation 2", "Default expectation 3", "Default expectation 4", "Default expectation 5"],
  disclaimer: "Default disclaimer",
  trackerNotes: { log: "Default log", meals: "Default meals", activity: "Default activity" },
  overview: "Default overview",
  noteLines: ["Default note 1", "Default note 2", "Default note 3", "", "", "", ""],
};

type Opts = { values?: Record<string, string>; saved?: Record<string, string>; errors?: Record<string, string> };

/** The section's props as the plan form passes them, recording every `set` call. */
function propsFor(opts: Opts) {
  const values = { ...opts.values };
  const sets: [string, string][][] = [];
  return {
    sets,
    props: {
      get: (path: string) => values[path] ?? "",
      set: (...pairs: [string, string][]) => {
        sets.push(pairs);
        for (const [path, v] of pairs) values[path] = v;
      },
      edited: (path: string) => ((opts.saved?.[path] ?? "") !== (values[path] ?? "") ? true : undefined),
      errors: opts.errors ?? {},
      defaults: DEFAULTS,
    },
  };
}
const renderSection = (opts: Opts) => renderToStaticMarkup(<StandardTextsSection {...propsFor(opts).props} />);

/** Every element in the section's tree (it has no hooks, so it can be called as a function) that matches. */
function find(node: ReactNode, match: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, match));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [...(match(node.props) ? [node] : []), ...find(node.props.children as ReactNode, match)];
}
const tree = (props: ReturnType<typeof propsFor>["props"]) => StandardTextsSection(props);

const fieldNames = (html: string) => [...html.matchAll(/<(input|textarea)[^>]*name="([^"]+)"/g)].map((m) => `${m[2]}: ${m[1]}`);
const tagWith = (html: string, attribute: string) => html.match(new RegExp(`<[a-z]+ [^>]*${attribute.replace(/[.[\]()]/g, "\\$&")}[^>]*>`))?.[0] ?? "";

/** Where a plan editor section's header starts, found by its title. */
const headingAt = (html: string, title: string) => html.search(new RegExp(`<h2[^>]*><button[^>]*>(?:(?!</h2>).)*?<span>${title}</span>`));
describe("StandardTextsSection", () => {
  it("shows the switch and the boxes grouped as on the sheet, one-line inputs and multi-line boxes, each labelled with a Use default button", () => {
    const html = renderSection({ values: { "standardTexts.expectations.0": "Test expectation", "standardTexts.overview": "Test line one\nTest line two" } });
    // The heading is the plan form's section toggle, not the section's own.
    expect(html).not.toContain("<h2");
    expect(html).toContain("Write these texts to the client&#x27;s sheet");
    expect(tagWith(html, 'type="checkbox"')).not.toContain("checked");
    expect(html).toContain("Off: these texts on the sheet are left alone");
    expect([...html.matchAll(/<legend[^>]*>([^<]+)<\/legend>/g)].map((m) => m[1])).toEqual(["Dashboard", "Daily Tracker", "Day tabs"]);
    expect(html).not.toContain("standard-texts-day-tabs-note");
    expect(tagWith(html, 'name="standardTexts.disclaimer"')).not.toContain("aria-describedby");
    expect(fieldNames(html)).toEqual([
      ...[0, 1, 2, 3, 4].map((i) => `standardTexts.expectations.${i}: input`),
      "standardTexts.disclaimer: textarea",
      "standardTexts.trackerNotes.log: textarea",
      "standardTexts.trackerNotes.meals: textarea",
      "standardTexts.trackerNotes.activity: textarea",
      "standardTexts.overview: textarea",
      ...[0, 1, 2, 3, 4, 5, 6].map((i) => `standardTexts.noteLines.${i}: input`),
    ]);
    expect(html).toContain('<label for="field-standardTexts.expectations.2" class="dash-muted text-[13px]">Expectation 3</label>');
    expect(tagWith(html, 'name="standardTexts.expectations.2"')).toContain('id="field-standardTexts.expectations.2"');
    expect(html).toContain('<label for="field-standardTexts.noteLines.6" class="dash-muted text-[13px]">Day-tab note 7</label>');
    expect(tagWith(html, 'name="standardTexts.expectations.0"')).toContain('value="Test expectation"');
    expect(html).toContain(">Test line one\nTest line two</textarea>");
    expect(html.match(/>Use default<\/button>/g)).toHaveLength(17);
    expect(tagWith(html, 'aria-label="Use default for Disclaimer"')).toContain('type="button"');
    expect(tagWith(html, 'aria-label="Use default for Daily log and metrics notes"')).toContain('type="button"');
  });

  it("says what the switch does: writing the cells when on, leaving them alone when off", () => {
    expect(renderSection({})).toContain("Turning this on fills empty boxes from your defaults.");
    const on = renderSection({ values: { "standardTexts.managed": "true" } });
    expect(tagWith(on, 'type="checkbox"')).toContain('checked=""');
    expect(on).toContain("On: Update sheet writes these to the Dashboard, Daily Tracker and day tabs.");
  });

  it("turning the switch on fills only the empty boxes from the defaults; turning it off changes no text", () => {
    const { props, sets } = propsFor({
      values: { "standardTexts.expectations.0": "Test kept", "standardTexts.disclaimer": "   ", "standardTexts.trackerNotes.meals": "Test meals kept" },
    });
    const [box] = find(tree(props), (p) => p.type === "checkbox");
    (box.props.onChange as (e: unknown) => void)({ target: { checked: true } });
    const pairs = Object.fromEntries(sets[0]);
    expect(pairs["standardTexts.managed"]).toBe("true");
    expect(pairs["standardTexts.expectations.0"]).toBeUndefined();
    expect(pairs["standardTexts.trackerNotes.meals"]).toBeUndefined();
    expect(pairs["standardTexts.expectations.1"]).toBe("Default expectation 2");
    expect(pairs["standardTexts.disclaimer"]).toBe("Default disclaimer");
    expect(pairs["standardTexts.trackerNotes.log"]).toBe("Default log");
    expect(pairs["standardTexts.overview"]).toBe("Default overview");
    expect(pairs["standardTexts.noteLines.2"]).toBe("Default note 3");
    // An empty default leaves its empty box as it is: no pair at all.
    expect(Object.hasOwn(pairs, "standardTexts.noteLines.3")).toBe(false);

    const off = propsFor({ values: { "standardTexts.managed": "true" } });
    const [onBox] = find(tree(off.props), (p) => p.type === "checkbox");
    (onBox.props.onChange as (e: unknown) => void)({ target: { checked: false } });
    expect(off.sets).toEqual([[["standardTexts.managed", "false"]]]);
  });

  it("on, off and on again fills nothing new the second time", () => {
    const { props, sets } = propsFor({ values: { "standardTexts.disclaimer": "Test kept" } });
    for (const checked of [true, false, true]) {
      const [box] = find(tree(props), (p) => p.type === "checkbox");
      (box.props.onChange as (e: unknown) => void)({ target: { checked } });
    }
    expect(sets[0].length).toBeGreaterThan(1);
    expect(sets.slice(1)).toEqual([[["standardTexts.managed", "false"]], [["standardTexts.managed", "true"]]]);
  });

  it("a Use default button sets just its own box", () => {
    const { props, sets } = propsFor({ values: { "standardTexts.noteLines.1": "Test note", "standardTexts.disclaimer": "Test disclaimer" } });
    // Clicking moves the focus back to the box once the button disables itself.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    try {
      const click = (label: string) => {
        const [button] = find(tree(props), (p) => p["aria-label"] === `Use default for ${label}`);
        (button.props.onClick as () => void)();
      };
      click("Day-tab note 2");
      click("Activity notes");
      expect(sets).toEqual([[["standardTexts.noteLines.1", "Default note 2"]], [["standardTexts.trackerNotes.activity", "Default activity"]]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("disables Use default on a box that already holds its default, an empty one with an empty default included", () => {
    const html = renderSection({ values: { "standardTexts.disclaimer": "Default disclaimer", "standardTexts.overview": "Test overview" } });
    expect(tagWith(html, 'aria-label="Use default for Disclaimer"')).toContain("disabled");
    expect(tagWith(html, 'aria-label="Use default for Day-tab note 4"')).toContain("disabled");
    expect(tagWith(html, 'aria-label="Use default for Meal plan overview"')).not.toContain("disabled");
    expect(tagWith(html, 'aria-label="Use default for Expectation 1"')).not.toContain("disabled");
  });

  it("shows errors by path for the switch and the boxes, and marks an edited box", () => {
    const html = renderSection({
      values: { "standardTexts.noteLines.0": "Test note" },
      errors: {
        "standardTexts.noteLines.2": "Keep this on one line",
        "standardTexts.managed": "Choose on or off",
        "standardTexts.expectations.1": "Keep this on one line",
        "standardTexts.overview": "Keep it under 600 characters",
      },
    });
    expect(html).toContain('<div id="err-standardTexts.managed" class="dash-err">Choose on or off</div>');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-describedby="standard-texts-managed-note err-standardTexts.managed"');
    const line = tagWith(html, 'name="standardTexts.expectations.1"');
    expect(line).toContain('aria-invalid="true"');
    expect(line).toContain('aria-describedby="err-standardTexts.expectations.1"');
    expect(html).toContain('<div id="err-standardTexts.overview" class="dash-err">Keep it under 600 characters</div>');
    expect(tagWith(html, 'name="standardTexts.noteLines.0"')).toContain('data-changed="true"');
    expect(tagWith(html, 'name="standardTexts.noteLines.1"')).not.toContain("data-changed");
    expect(tagWith(html, 'name="standardTexts.noteLines.2"')).toContain('aria-describedby="err-standardTexts.noteLines.2"');
  });
});

describe("PlanForm with standard texts", () => {
  const render = (plan: Plan) =>
    renderToStaticMarkup(
      <PlanForm
        clientId="test"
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

  it("mounts the section after Dashboard details, with the saved texts in its boxes", () => {
    const plan = emptyPlan();
    plan.standardTexts = { ...plan.standardTexts, managed: true, disclaimer: "Test disclaimer" };
    plan.standardTexts.noteLines[4] = "Test note five";
    const html = render(plan);
    const at = (heading: string) => headingAt(html, heading);
    expect(at("Standard texts")).toBeGreaterThan(at("Dashboard details"));
    expect(at("Cardio and steps")).toBeGreaterThan(at("Standard texts"));
    expect(html).toContain(">Test disclaimer</textarea>");
    expect(tagWith(html, 'name="standardTexts.noteLines.4"')).toContain('value="Test note five"');
    expect(html).toContain("On: Update sheet writes these to the Dashboard, Daily Tracker and day tabs.");
  });

  it("shows the switch's error when its value would not save", () => {
    const plan = emptyPlan();
    plan.standardTexts.managed = "maybe" as unknown as boolean;
    const html = render(plan);
    expect(html).toContain('<div id="err-standardTexts.managed" class="dash-err">Choose on or off</div>');
    expect(html).toContain("Fix the fields marked in Standard texts first.");
  });

  it("lists the standard texts warning under what will change when the switch goes on", () => {
    const plan = emptyPlan();
    // Saved as on, with a space the save would trim, so there is a change to show; the flag reads the saved plan as off.
    plan.standardTexts = { ...plan.standardTexts, managed: true, disclaimer: "Test disclaimer " };
    expect(render(plan)).not.toContain('aria-label="Standard texts warnings"');
    savedOff.on = true;
    try {
      expect(render(plan)).toMatch(
        /<ul class="dash-err m-0 mt-3 list-none p-0" aria-label="Standard texts warnings"><li>The expectations, disclaimer, Daily Tracker note boxes and the day tabs&#x27; overview and notes on the sheet are replaced by these at the next Update sheet, empty boxes included.<\/li><\/ul>/,
      );
    } finally {
      savedOff.on = false;
    }
  });

  it("shows the validation errors of texts that would not save", () => {
    const plan = emptyPlan();
    plan.standardTexts.expectations[3] = "Test line one\nTest line two";
    const html = render(plan);
    expect(html).toContain('<div id="err-standardTexts.expectations.3" class="dash-err">Keep this on one line</div>');
    expect(html).toContain("Fix the fields marked in Standard texts first.");
  });
});
