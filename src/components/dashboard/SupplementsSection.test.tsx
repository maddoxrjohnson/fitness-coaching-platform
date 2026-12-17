import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan, MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type Plan } from "@/lib/plan/types";
import PlanForm from "./PlanForm";
import SupplementsSection from "./SupplementsSection";

/** The section as the plan form mounts it, with a field like the form's: an input named by its path, its error below. */
function renderSection(opts: { values?: Record<string, string>; saved?: Record<string, string>; errors?: Record<string, string>; names?: string[] }) {
  const values = opts.values ?? {};
  const errors = opts.errors ?? {};
  return renderToStaticMarkup(
    <SupplementsSection
      get={(path) => values[path] ?? ""}
      set={() => {}}
      field={(path, label, extra) => (
        <>
          <input
            name={path}
            aria-label={label}
            list={extra?.list}
            value={values[path] ?? ""}
            readOnly
            data-changed={(opts.saved?.[path] ?? "") !== (values[path] ?? "") ? true : undefined}
          />
          {errors[path] ? <div id={`err-${path}`}>{errors[path]}</div> : null}
        </>
      )}
      errors={errors}
      supplementNames={opts.names ?? []}
    />,
  );
}

const inputNames = (html: string) => [...html.matchAll(/<input[^>]*name="([^"]+)"/g)].map((m) => m[1]);
/** The opening tag of the one element with this attribute, whatever order React writes the attributes in. */
const tagWith = (html: string, attribute: string) => html.match(new RegExp(`<[a-z]+ [^>]*${attribute.replace(/[.[\]]/g, "\\$&")}[^>]*>`))?.[0] ?? "";

/** Where a plan editor section's header starts, found by its title. */
const headingAt = (html: string, title: string) => html.search(new RegExp(`<h2[^>]*><button[^>]*>(?:(?!</h2>).)*?<span>${title}</span>`));
describe("SupplementsSection", () => {
  it("shows the switch, fifteen rows of the tab's six columns with Up / Down / Clear, and the name suggestions", () => {
    const html = renderSection({ values: { "supplements.rows.0.name": "Test powder" }, names: ["Test powder", "Test capsule"] });
    expect(html).toContain("Write this list to the client&#x27;s sheet");
    expect(tagWith(html, 'type="checkbox"')).not.toContain("checked");
    expect(html).toContain("Off: the sheet&#x27;s Supplements tab is left alone");
    for (const heading of ["Supplement", "Daily dosage", "Timing", "With / without food", "Notes", "Link"]) expect(html).toContain(`<th scope="col">${heading}</th>`);
    // Every field the plan has, and nothing else, so the form posts the whole list.
    const leaves = Array.from({ length: MAX_SUPPLEMENTS }, (_, i) => SUPPLEMENT_FIELDS.map((f) => `supplements.rows.${i}.${f}`)).flat();
    expect(inputNames(html)).toEqual(leaves);
    expect(html.match(/list="supplement-names"/g)).toHaveLength(MAX_SUPPLEMENTS);
    expect(html).toContain('<datalist id="supplement-names"><option value="Test powder"></option><option value="Test capsule"></option></datalist>');
    expect(html.match(/>Up</g)).toHaveLength(MAX_SUPPLEMENTS);
    expect(html.match(/>Down</g)).toHaveLength(MAX_SUPPLEMENTS);
    expect(html.match(/>Clear</g)).toHaveLength(MAX_SUPPLEMENTS);
    // Up is off on the first row, Down on the last, and Clear on an empty row.
    expect(tagWith(html, 'id="supplements-move-up-0"')).toContain('disabled=""');
    expect(tagWith(html, 'id="supplements-move-up-1"')).not.toContain("disabled");
    expect(tagWith(html, 'id="supplements-move-down-14"')).toContain('disabled=""');
    expect(tagWith(html, 'aria-label="Clear supplement 2"')).toContain('disabled=""');
    expect(tagWith(html, 'aria-label="Clear supplement 1"')).not.toContain("disabled");
    expect(tagWith(html, 'name="supplements.rows.0.name"')).toContain('aria-label="Supplement 1 name"');
    // The table scrolls inside its own box on a phone, as the training table does.
    expect(html).toContain('<div class="overflow-x-auto"><table class="dash-table min-w-[960px]">');
  });

  it("says what the switch does: writing the tab when on, leaving it alone when off", () => {
    const on = renderSection({ values: { "supplements.managed": "true" } });
    expect(tagWith(on, 'type="checkbox"')).toContain('checked=""');
    expect(on).toContain("On: Update sheet writes this to the Supplements tab.");
  });

  it("shows an error for the switch and for a cell, and marks an edited cell", () => {
    const html = renderSection({
      values: { "supplements.rows.2.dosage": "5" },
      errors: { "supplements.managed": "Choose on or off", "supplements.rows.2.name": "Enter the supplement name" },
    });
    expect(html).toContain('<div id="err-supplements.managed" class="dash-err">Choose on or off</div>');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-invalid="true"');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-describedby="supplements-managed-note err-supplements.managed"');
    expect(html).toContain('<div id="err-supplements.rows.2.name">Enter the supplement name</div>');
    expect(tagWith(html, 'name="supplements.rows.2.dosage"')).toContain('data-changed="true"');
    expect(tagWith(html, 'name="supplements.rows.2.name"')).not.toContain("data-changed");
  });
});

describe("PlanForm with supplements", () => {
  const render = (plan: Plan) =>
    renderToStaticMarkup(
      <PlanForm
        clientId="test"
        initial={plan}
        foods={[]}
        seasoning={{ seasonings: [], tspOptions: [] }}
        exerciseNames={[]}
        supplementNames={["Test powder"]}
        contact={{ name: "Test Client", email: null, phone: null }}
        standardTextDefaults={MASTER_STANDARD_TEXTS}
        today="2026-11-13"
        action={async () => ({ status: "idle" })}
      />,
    );

  it("mounts the section after Training, with the saved list and the suggestions", () => {
    const plan = emptyPlan();
    plan.supplements.managed = true;
    plan.supplements.rows[0] = { name: "Test powder", dosage: "5", timing: "Morning", withFood: "With food", notes: "", link: "" };
    const html = render(plan);
    const at = (heading: string) => headingAt(html, heading);
    expect(at("Training")).toBeGreaterThan(0);
    expect(at("Supplements")).toBeGreaterThan(at("Training"));
    expect(at("Cardio and steps")).toBeGreaterThan(at("Supplements"));
    expect(tagWith(html, 'name="supplements.rows.0.name"')).toContain('value="Test powder"');
    expect(tagWith(html, 'name="supplements.rows.0.name"')).toContain('class="dash-input"');
    expect(html).toContain('<datalist id="supplement-names"><option value="Test powder"></option></datalist>');
    expect(html).toContain("On: Update sheet writes this to the Supplements tab.");
  });

  it("shows the validation errors of a list that would not save, the switch's included", () => {
    const plan = emptyPlan();
    plan.supplements.managed = "maybe" as unknown as boolean;
    plan.supplements.rows[1].dosage = "5";
    const html = render(plan);
    expect(html).toContain('<div id="err-supplements.managed" class="dash-err">Choose on or off</div>');
    expect(html).toContain('<div id="err-supplements.rows.1.name" class="dash-err">Enter the supplement name</div>');
    expect(html).toContain("Fix the fields marked in Supplements first.");
  });
});
