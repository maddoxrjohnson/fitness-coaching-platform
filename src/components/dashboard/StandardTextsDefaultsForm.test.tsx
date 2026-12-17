import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import StandardTextsDefaultsForm from "./StandardTextsDefaultsForm";

// Made-up texts only.
const TEXTS = {
  ...structuredClone(MASTER_STANDARD_TEXTS),
  disclaimer: "Test disclaimer",
  overview: "Test overview line one\nTest overview line two",
};
TEXTS.expectations[0] = "Test expectation one";
TEXTS.noteLines[6] = "Test note seven";

/** Each label's text with the control it wraps, in order. */
const controls = (html: string) =>
  [...html.matchAll(/<label[^>]*><span[^>]*>([^<]+)<\/span><(input|textarea)/g)].map((m) => `${m[1]}: ${m[2]}`);

describe("StandardTextsDefaultsForm", () => {
  it("groups one-line inputs and multi-line boxes under Dashboard, Daily Tracker and Day tabs, filled from the defaults", () => {
    const html = renderToStaticMarkup(<StandardTextsDefaultsForm current={TEXTS} />);
    expect([...html.matchAll(/<legend[^>]*>([^<]+)<\/legend>/g)].map((m) => m[1])).toEqual(["Dashboard", "Daily Tracker", "Day tabs"]);
    expect(controls(html)).toEqual([
      ...[1, 2, 3, 4, 5].map((n) => `Expectation ${n}: input`),
      "Disclaimer: textarea",
      "Daily log and metrics notes: textarea",
      "Daily Tracker meal plan notes: textarea",
      "Activity notes: textarea",
      "Meal plan overview: textarea",
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => `Day-tab note ${n}: input`),
    ]);
    expect(html).toContain('value="Test expectation one"');
    expect(html).toContain('value="Test note seven"');
    expect(html).toContain(">Test overview line one\nTest overview line two</textarea>");
    expect(html).toContain(">Test disclaimer</textarea>");
  });

  it("has one Save and a Reset that is not a submit button, and no field marked invalid before a save", () => {
    const html = renderToStaticMarkup(<StandardTextsDefaultsForm current={TEXTS} />);
    expect(html.match(/type="submit"/g)).toHaveLength(1);
    expect(html).toContain(">Save standard texts</button>");
    expect(html).toMatch(/<button type="button"[^>]*>Reset to master text<\/button>/);
    expect(html).toContain("Reset isn&#x27;t saved until you press Save.");
    expect(html).not.toContain("One copy, written to all three day tabs.");
    expect(html).not.toContain("aria-invalid");
  });
});
