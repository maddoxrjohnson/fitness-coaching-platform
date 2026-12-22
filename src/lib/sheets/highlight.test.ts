import { describe, expect, it } from "vitest";
import { type Plan, emptyPlan } from "../plan/types";
import { VEG_PLACEHOLDER, slotRowShown } from "./day-tab-cells";
import { type ConditionalFormatRule, HIGHLIGHT_FILL, HIGHLIGHT_MARKER, changedFoodRows, highlightProblems, highlightRequests, isAppHighlightRule } from "./highlight";
import { RESTYLE_MAP } from "./restyle-rules";

/** Two copies of a blank plan (four meals a day, no foods), the second changed by `change`. */
function pair(change: (plan: Plan) => void, setUp: (plan: Plan) => void = () => {}): [Plan, Plan] {
  const base = emptyPlan();
  setUp(base);
  const current = structuredClone(base);
  change(current);
  return [base, current];
}
const changedHigh = (base: Plan, current: Plan) => changedFoodRows(base, current).high;

describe("slotRowShown", () => {
  it("shows the food and amount of a meal in use, the Veg placeholder for its empty Veg slot, and nothing past the meal count", () => {
    const plan = emptyPlan();
    plan.meals.high[0].carb1 = { food: "Oats", amount: 60 };
    plan.meals.high[5].carb1 = { food: "Rice", amount: 100 };
    plan.meals.high[0].protein1 = { food: "", amount: 30 };
    expect(slotRowShown(plan, "high", 1, "carb1")).toEqual({ food: "Oats", amount: 60 });
    expect(slotRowShown(plan, "high", 1, "protein1")).toEqual({ food: "", amount: "" });
    expect(slotRowShown(plan, "high", 1, "veg")).toEqual({ food: VEG_PLACEHOLDER, amount: "" });
    expect(slotRowShown(plan, "high", 6, "carb1")).toEqual({ food: "", amount: "" });
    expect(slotRowShown(plan, "high", 6, "veg")).toEqual({ food: "", amount: "" });
  });
});

describe("changedFoodRows", () => {
  const withOats = (plan: Plan) => void (plan.meals.high[0].carb1 = { food: "Oats", amount: 60 });

  it("finds nothing between a plan and itself", () => {
    const [base, current] = pair(() => {}, withOats);
    expect(changedFoodRows(base, current)).toEqual({ high: [], low: [], refeed: [] });
  });

  it("counts a food swap and an amount change, each on its own row", () => {
    expect(changedHigh(...pair((p) => void (p.meals.high[0].carb1.food = "Rice"), withOats))).toEqual([21]);
    expect(changedHigh(...pair((p) => void (p.meals.high[0].carb1.amount = 70), withOats))).toEqual([21]);
    // Meal 2's Protein 1 is the third row of the second block.
    expect(changedHigh(...pair((p) => void (p.meals.high[1].protein1 = { food: "Chicken", amount: 150 })))).toEqual([34]);
  });

  it("counts a food added to an empty row and one removed, which leaves the row empty", () => {
    expect(changedHigh(...pair((p) => void (p.meals.high[0].fat1 = { food: "Butter", amount: 10 })))).toEqual([25]);
    expect(changedHigh(...pair((p) => void (p.meals.high[0].carb1 = { food: "", amount: 0 }), withOats))).toEqual([21]);
  });

  it("does not count an amount stored on a row that shows no food", () => {
    expect(changedHigh(...pair((p) => void (p.meals.high[0].protein1.amount = 40)))).toEqual([]);
  });

  it("counts a Veg slot that goes from the placeholder to a vegetable, but not one empty in both", () => {
    expect(changedHigh(...pair((p) => void (p.meals.high[2].veg = { food: "Broccoli", amount: 100 })))).toEqual([21 + 22 + 7]);
  });

  it("counts the rows of a meal that comes into use, but none of a meal that goes out of it, which the sheet hides", () => {
    const stored = (p: Plan) => {
      p.meals.high[4].carb1 = { food: "Rice", amount: 100 };
      p.meals.high[3].protein1 = { food: "Fish", amount: 120 };
    };
    // Meal 5 comes into use: its stored food and its Veg placeholder show now.
    expect(changedHigh(...pair((p) => void (p.targets.high.meals = 5), stored))).toEqual([65, 72]);
    // Meal 4 goes out of use: its rows are blanked, but the template's own rules hide them, so none is highlighted.
    expect(changedHigh(...pair((p) => void (p.targets.high.meals = 3), stored))).toEqual([]);
    // A meal still in use whose food was removed counts as before.
    expect(changedHigh(...pair((p) => {
      p.targets.high.meals = 4;
      p.meals.high[3].protein1 = { food: "", amount: 0 };
    }, stored))).toEqual([56]);
  });

  it("never counts rows blank in both, even when the meal's stored foods past the meal count differ", () => {
    expect(changedHigh(...pair((p) => void (p.meals.high[6].carb1 = { food: "Pasta", amount: 90 }), (p) => void (p.meals.high[6].carb1 = { food: "Rice", amount: 100 })))).toEqual([]);
  });

  it("keeps each day to its own rows", () => {
    const [base, current] = pair((p) => {
      p.meals.low[1].fruit = { food: "Apple", amount: 1 };
      p.meals.refeed[7].carb1 = { food: "Rice", amount: 1 };
    });
    // Refeed meal 8 is past the four meals in use, so it shows nothing in either plan.
    expect(changedFoodRows(base, current)).toEqual({ high: [], low: [38], refeed: [] });
  });
});

describe("HIGHLIGHT_FILL", () => {
  it("stands out from the cells it is drawn on", () => {
    const light = (hex: string) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
        return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
    const cell = RESTYLE_MAP.rows.find((r) => r.cells === "Cells written in")!.fill;
    // The first colour, #EAEEFC, was 1.03 here and could not be seen.
    expect((light(cell) + 0.05) / (light(HIGHLIGHT_FILL) + 0.05)).toBeGreaterThan(1.25);
  });
});

describe("highlightRequests", () => {
  const tabIds = { "High Day": 2, "Low Day": 3, "Refeed Day": 7 };
  const none = { high: [], low: [], refeed: [] };
  const app: ConditionalFormatRule = { ranges: [{ sheetId: 2 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] } } };
  const other = (formula: string, type = "CUSTOM_FORMULA"): ConditionalFormatRule => ({ ranges: [{ sheetId: 2 }], booleanRule: { condition: { type, values: [{ userEnteredValue: formula }] } } });

  it("knows the app's rule by its marker formula only", () => {
    expect(isAppHighlightRule(app)).toBe(true);
    expect(isAppHighlightRule(other("=A1>0"))).toBe(false);
    expect(isAppHighlightRule(other(HIGHLIGHT_MARKER, "TEXT_CONTAINS"))).toBe(false);
    expect(isAppHighlightRule({ booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }, { userEnteredValue: "x" }] } } })).toBe(false);
    expect(isAppHighlightRule({ gradientRule: {} })).toBe(false);
  });

  it("deletes only the app's rules, highest index first, and adds nothing when no row changed", () => {
    const existing = { "High Day": [other("=A1>0"), app, other("=B1"), app], "Refeed Day": [app], "Low Day": [other("=C1")] };
    expect(highlightRequests(tabIds, existing, none)).toEqual([
      { deleteConditionalFormatRule: { sheetId: 2, index: 3 } },
      { deleteConditionalFormatRule: { sheetId: 2, index: 1 } },
      { deleteConditionalFormatRule: { sheetId: 7, index: 0 } },
    ]);
    expect(highlightRequests(tabIds, {}, none)).toEqual([]);
  });

  it("adds one rule per tab with changed rows, last, after the deletes, merging adjacent rows into one C:E range", () => {
    const fill = { red: 0xc9 / 255, green: 0xd5 / 255, blue: 0xff / 255 };
    const range = (sheetId: number, start: number, end: number) => ({ sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 2, endColumnIndex: 5 });
    // High Day: two template rules and two old app rules, so the new rule goes in at 2, past the rules left.
    // Refeed Day: three template rules and no app rule, so it goes in at 3. Low Day: no rule at all, so at 0.
    const existing = { "High Day": [other("=A1"), app, other("=B1"), app], "Refeed Day": [other("=A1"), other("=B1"), other("=C1")] };
    expect(highlightRequests(tabIds, existing, { high: [21, 22, 23, 25, 34], low: [30], refeed: [72] })).toEqual([
      { deleteConditionalFormatRule: { sheetId: 2, index: 3 } },
      { deleteConditionalFormatRule: { sheetId: 2, index: 1 } },
      { addConditionalFormatRule: { index: 2, rule: { ranges: [range(2, 20, 23), range(2, 24, 25), range(2, 33, 34)], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: fill } } } } },
      { addConditionalFormatRule: { index: 0, rule: { ranges: [range(3, 29, 30)], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: fill } } } } },
      { addConditionalFormatRule: { index: 3, rule: { ranges: [range(7, 71, 72)], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: fill } } } } },
    ]);
  });

  it("throws when the file has no day tab to highlight", () => {
    expect(() => highlightRequests({ "High Day": 2, "Low Day": 3 }, {}, none)).toThrow('the file has no "Refeed Day" tab to highlight');
  });
});

describe("highlightProblems", () => {
  const changed = { high: [21, 22, 25], low: [], refeed: [] };
  // What the write sends for those rows, read back as Google gives it: High Day is sheet 0, so with no sheet id.
  const [add] = highlightRequests({ "High Day": 0, "Low Day": 1, "Refeed Day": 2 }, {}, changed) as { addConditionalFormatRule: { rule: ConditionalFormatRule } }[];
  const sent = add.addConditionalFormatRule.rule;
  const highRule: ConditionalFormatRule = { ...sent, ranges: sent.ranges!.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== 0))) };
  const tabs = (high: ConditionalFormatRule[], low: ConditionalFormatRule[] = []) => ({ "High Day": { sheetId: 0, rules: high }, "Low Day": { sheetId: 1, rules: low }, "Refeed Day": { sheetId: 2, rules: [] } });
  const other: ConditionalFormatRule = { ranges: [{ startRowIndex: 1 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: "=A1" }] }, format: { backgroundColor: { red: 1, green: 1, blue: 1 } } } };
  const hide: ConditionalFormatRule = { ranges: [{ startRowIndex: 64, endRowIndex: 72, endColumnIndex: 16 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: "=$C$3<5" }] } } };
  /** The check, with the tabs' other rules before the write taken as the same as after unless `before` says otherwise. */
  const check = (high: ConditionalFormatRule[], low: ConditionalFormatRule[] = [], before?: Record<string, ConditionalFormatRule[]>) =>
    highlightProblems(tabs(high, low), changed, before ?? { "High Day": high.filter((r) => !isAppHighlightRule(r)), "Low Day": low.filter((r) => !isAppHighlightRule(r)) });

  it("passes exactly the rule written, last, after the tab's other rules, with the fill rounded as Google may", () => {
    expect(check([other, hide, highRule])).toEqual([]);
    const rounded = structuredClone(highRule);
    rounded.booleanRule!.format!.backgroundColor = { red: 0.7882353, green: 0.8352941, blue: 1 };
    expect(check([rounded])).toEqual([]);
  });

  it("reports a missing rule, a second rule, a rule where none should be, other cells, a wrong colour, a rule not last and a tab not read", () => {
    expect(check([other])).toEqual(['tab "High Day" has 0 change highlights, not one']);
    expect(check([highRule, highRule])).toEqual(['tab "High Day" has 2 change highlights, not one']);
    expect(check([highRule], [highRule])).toEqual(['tab "Low Day" still has a change highlight, but no food row changed']);
    const shifted = { ...highRule, ranges: [{ startRowIndex: 20, endRowIndex: 23, startColumnIndex: 2, endColumnIndex: 5 }] };
    expect(check([shifted])).toEqual(['tab "High Day" highlights other cells than the 3 changed food rows']);
    const green = { ...highRule, booleanRule: { ...highRule.booleanRule, format: { backgroundColor: { red: 0.85, green: 0.92, blue: 0.83 } } } };
    expect(check([green])).toEqual(['tab "High Day" has its change highlight in the wrong colour']);
    expect(check([highRule, hide])).toEqual(['tab "High Day" has its change highlight before other rules, not last']);
    expect(highlightProblems({ "High Day": { sheetId: 0, rules: [highRule] }, "Low Day": { sheetId: 1, rules: [] } }, changed, {})).toEqual(['tab "Refeed Day" was not read back for its change highlight']);
  });

  it("reports when the tab's other rules are not the ones it had before the write, whatever the app's own rules did", () => {
    // A template hide rule deleted (say, a rule added in the sheet between the read and the write shifted the indexes).
    expect(check([other, highRule], [], { "High Day": [other, hide] })).toEqual([`tab "High Day"'s other conditional formats changed during the update (2 before, 1 after)`]);
    // One added in the sheet, so the old app rule's index pointed at it: an old app rule held before is not counted.
    expect(check([other, hide, highRule], [], { "High Day": [other, highRule] })).toEqual([`tab "High Day"'s other conditional formats changed during the update (1 before, 2 after)`]);
    // Same count, other order or other content.
    expect(check([hide, other, highRule], [], { "High Day": [other, hide] })).toEqual([`tab "High Day"'s other conditional formats changed during the update (2 before and after, changed or reordered)`]);
    expect(check([], [{ ...other, ranges: [{ startRowIndex: 2 }] }], { "Low Day": [other] })).toEqual([`tab "Low Day"'s other conditional formats changed during the update (1 before and after, changed or reordered)`, 'tab "High Day" has 0 change highlights, not one'].reverse());
    // The same rule read twice, once with Google's zeros left out and once with them given, is the same rule.
    expect(check([{ ...other, ranges: [{ sheetId: 0, startRowIndex: 1, startColumnIndex: 0 }] }, highRule], [], { "High Day": [other] })).toEqual([]);
  });
});
