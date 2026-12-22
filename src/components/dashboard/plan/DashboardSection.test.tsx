import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan, type Plan } from "@/lib/plan/types";
import DashboardSection from "./DashboardSection";
import PlanForm from "./PlanForm";

const CONTACT = { name: "Test Client", email: "test@example.com", phone: null };

/** The section as the plan form mounts it, reading values by path and marking a value that differs from the saved one. */
function renderSection(opts: { values?: Record<string, string>; saved?: Record<string, string>; errors?: Record<string, string> }) {
  const values = opts.values ?? {};
  return renderToStaticMarkup(
    <DashboardSection
      get={(path) => values[path] ?? ""}
      set={() => {}}
      edited={(path) => ((opts.saved?.[path] ?? "") !== (values[path] ?? "") ? true : undefined)}
      errors={opts.errors ?? {}}
      contact={CONTACT}
      clientId="00000000-0000-4000-8000-000000000001"
    />,
  );
}

const fieldNames = (html: string) => [...html.matchAll(/<(?:input|textarea)[^>]*name="([^"]+)"/g)].map((m) => m[1]);
/** The opening tag of the one element with this attribute, whatever order React writes the attributes in. */
const tagWith = (html: string, attribute: string) => html.match(new RegExp(`<[a-z]+ [^>]*${attribute.replace(/[.[\]()]/g, "\\$&")}[^>]*>`))?.[0] ?? "";
const keyDateRows = [0, 1, 2, 3, 4, 5];
/** The main day tabs' labels, without the markers React puts between text parts. */
const tabs = (html: string) => [...(html.match(/aria-label="Day types".*?<\/div>/)?.[0] ?? "").matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replaceAll("<!-- -->", ""));

/** Where a plan editor section's header starts, found by its title. */
const headingAt = (html: string, title: string) => html.search(new RegExp(`<h2[^>]*><button[^>]*>(?:(?!</h2>).)*?<span>${title}</span>`));
describe("DashboardSection", () => {
  it("shows the switch, the record's contact details read-only, the detail boxes and six key-date rows", () => {
    const html = renderSection({
      values: { "dashboard.dob": "1990-04-07", "dashboard.heightIn": "9.5", "dashboard.keyDates.1.event": "Test check-in" },
    });
    // The heading is the plan form's section toggle, not the section's own.
    expect(html).not.toContain("<h2");
    expect(html).toContain("Write these details to the client&#x27;s sheet");
    expect(tagWith(html, 'type="checkbox"')).not.toContain("checked");
    expect(html).toContain("Off: the sheet&#x27;s Dashboard tab is left alone");
    expect(html).toContain("<dd class=\"m-0 \">Test Client</dd>");
    expect(html).toContain("<dd class=\"m-0 \">test@example.com</dd>");
    expect(html).toContain("<dd class=\"m-0 dash-muted\">not set</dd>");
    expect(html).toContain('href="/app/clients/00000000-0000-4000-8000-000000000001/checkins/settings#contact">Edit in Check-in settings</a>');
    expect(fieldNames(html)).toEqual([
      "dashboard.dob",
      "dashboard.heightFt",
      "dashboard.heightIn",
      "dashboard.prevStageWeight",
      "dashboard.endDate",
      "dashboard.division",
      ...keyDateRows.flatMap((i) => [`dashboard.keyDates.${i}.date`, `dashboard.keyDates.${i}.event`]),
    ]);
    // The contact details are the record's, never posted with the plan.
    expect(html).not.toMatch(/name="(?:name|email|phone)"/);
    for (const path of ["dashboard.dob", "dashboard.endDate", "dashboard.keyDates.0.date"]) expect(tagWith(html, `name="${path}"`)).toContain('type="date"');
    expect(tagWith(html, 'name="dashboard.dob"')).toContain('value="1990-04-07"');
    expect(tagWith(html, 'name="dashboard.heightFt"')).toContain('inputMode="numeric"');
    expect(tagWith(html, 'name="dashboard.heightIn"')).toContain('inputMode="decimal"');
    expect(tagWith(html, 'name="dashboard.prevStageWeight"')).toContain('inputMode="decimal"');
    expect(tagWith(html, 'name="dashboard.prevStageWeight"')).toContain('aria-label="Previous stage weight (lbs)"');
    // A native number box would block the whole form's save on a value it does not like; validation is the app's.
    for (const path of ["dashboard.heightFt", "dashboard.heightIn", "dashboard.prevStageWeight"]) {
      for (const a of ['type="number"', "step=", "min=", "max="]) expect(tagWith(html, `name="${path}"`)).not.toContain(a);
    }
    expect(tagWith(html, 'name="dashboard.keyDates.1.event"')).toContain('aria-label="Key date 2 event"');
    expect(tagWith(html, 'aria-label="Move key date 1 up"')).toContain("disabled");
    expect(tagWith(html, 'aria-label="Move key date 6 down"')).toContain("disabled");
    expect(tagWith(html, 'aria-label="Move key date 2 up"')).not.toContain("disabled");
    // Clear is offered only for a row with something in it.
    expect(tagWith(html, 'aria-label="Clear key date 1"')).toContain("disabled");
    expect(tagWith(html, 'aria-label="Clear key date 2"')).not.toContain("disabled");
  });

  it("says what the switch does: writing the cells when on, leaving them alone when off", () => {
    const on = renderSection({ values: { "dashboard.managed": "true" } });
    expect(tagWith(on, 'type="checkbox"')).toContain('checked=""');
    expect(on).toContain("On: Update sheet writes these to the Dashboard tab.");
  });

  it("shows errors by path for the switch, a detail and a key date, and marks an edited box", () => {
    const html = renderSection({
      values: { "dashboard.division": "Test division" },
      errors: {
        "dashboard.managed": "Choose on or off",
        "dashboard.heightFt": "Enter a whole number from 3 to 8",
        "dashboard.keyDates.3.event": "Enter the event",
      },
    });
    expect(html).toContain('<div id="err-dashboard.managed" class="dash-err">Choose on or off</div>');
    expect(tagWith(html, 'type="checkbox"')).toContain('aria-describedby="dashboard-managed-note err-dashboard.managed"');
    const ft = tagWith(html, 'name="dashboard.heightFt"');
    expect(ft).toContain('aria-invalid="true"');
    expect(ft).toContain('aria-describedby="err-dashboard.heightFt"');
    expect(html).toContain('<div id="err-dashboard.keyDates.3.event" class="dash-err">Enter the event</div>');
    expect(tagWith(html, 'name="dashboard.division"')).toContain('data-changed="true"');
    expect(tagWith(html, 'name="dashboard.dob"')).not.toContain("data-changed");
  });
});

describe("PlanForm with Dashboard details", () => {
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
        contact={CONTACT}
        standardTextDefaults={MASTER_STANDARD_TEXTS}
        today="2026-11-13"
        action={async () => ({ status: "idle" })}
      />,
    );

  it("mounts the section after Day notes, with the saved details and the record's contact", () => {
    const plan = emptyPlan();
    plan.dashboard = { ...plan.dashboard, managed: true, heightFt: 5, division: "Test division" };
    plan.dashboard.keyDates[2] = { date: "2027-02-14", event: "Test check-in" };
    const html = render(plan);
    const at = (heading: string) => headingAt(html, heading);
    expect(at("Dashboard details")).toBeGreaterThan(at("Day notes and water"));
    expect(at("Cardio and steps")).toBeGreaterThan(at("Dashboard details"));
    expect(tagWith(html, 'name="dashboard.heightFt"')).toContain('value="5"');
    expect(tagWith(html, 'name="dashboard.division"')).toContain('value="Test division"');
    expect(tagWith(html, 'name="dashboard.keyDates.2.date"')).toContain('value="2027-02-14"');
    expect(tagWith(html, 'name="dashboard.keyDates.0.date"')).toContain('value=""');
    expect(html).toContain("test@example.com");
  });

  it("puts the active day's free meal box in its targets card, with a hint while the details are not managed", () => {
    const plan = emptyPlan();
    plan.days.high.name = "Test high";
    plan.dashboard.freeMeal = { high: "Test high meal", low: "Test low meal", refeed: "Test refeed meal" };
    const off = render(plan);
    const box = tagWith(off, 'name="dashboard.freeMeal.high"');
    expect(box).toContain('value="Test high meal"');
    expect(box).toContain('aria-label="Test high free meal"');
    expect(box).toContain('inputMode="text"');
    // One box: the other days' free meals are kept in state and posted, but shown only on their own tab.
    expect(fieldNames(off).filter((n) => n.startsWith("dashboard.freeMeal."))).toEqual(["dashboard.freeMeal.high"]);
    expect(off.indexOf('name="dashboard.freeMeal.high"')).toBeGreaterThan(off.indexOf("Macro targets for Test high"));
    expect(off.indexOf('name="dashboard.freeMeal.high"')).toBeLessThan(headingAt(off, "Weekly rotation"));
    expect(off).toContain("Written only when Dashboard details are on.");

    plan.dashboard.managed = true;
    expect(render(plan)).not.toContain("Written only when Dashboard details are on");
  });

  it("shows the validation errors of details that would not save, the switch's included", () => {
    const plan = emptyPlan();
    plan.dashboard.managed = "maybe" as unknown as boolean;
    plan.dashboard.heightFt = 9;
    const html = render(plan);
    expect(html).toContain('<div id="err-dashboard.managed" class="dash-err">Choose on or off</div>');
    expect(html).toMatch(/<div id="err-dashboard\.heightFt" class="dash-err">[^<]+<\/div>/);
    expect(html).toContain("Fix the fields marked in Dashboard details first.");
  });
  it("refuses a date of birth after the client's today in the editor, as the save does", () => {
    const plan = emptyPlan();
    plan.dashboard.dob = "2026-11-14";
    const html = render(plan);
    expect(html).toContain('<div id="err-dashboard.dob" class="dash-err">Enter a date that is not in the future</div>');
    expect(html).toContain("Fix the fields marked in Dashboard details first.");
    plan.dashboard.dob = "2026-11-13";
    expect(render(plan)).not.toContain('id="err-dashboard.dob"');
  });

  it("opens the targets card and flags the day's tab when its free meal needs a fix, and links the hint and the error", () => {
    const plan = emptyPlan();
    plan.dashboard.freeMeal.high = "x".repeat(61);
    const html = render(plan);
    expect(tabs(html)).toEqual(["High day (needs a fix)", "Low day", "Refeed day"]);
    expect(html).toMatch(/<details (?=[^>]*open="")[^>]*><summary[^>]*>Macro targets for High day/);
    expect(tagWith(html, 'name="dashboard.freeMeal.high"')).toContain('aria-describedby="free-meal-note err-dashboard.freeMeal.high"');
    expect(html).toContain('<span id="free-meal-note" class="dash-muted text-[13px]">Written only when Dashboard details are on');
    // Without an error the card stays as it was: closed in a meal plan.
    expect(render(emptyPlan())).toMatch(/<details class="max-w-\[720px\]"><summary[^>]*>Macro targets for High day/);
  });

  it("keeps a hidden third day's tab while its free meal needs a fix, so the box can be reached", () => {
    const plan = emptyPlan();
    plan.days.refeed.enabled = false;
    expect(tabs(render(plan))).toEqual(["High day", "Low day"]);
    plan.dashboard.freeMeal.refeed = "x".repeat(61);
    expect(tabs(render(plan))).toEqual(["High day", "Low day", "Refeed day (needs a fix)"]);
  });
});
