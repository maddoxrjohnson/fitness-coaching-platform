import { describe, expect, it } from "vitest";
import { diffPlans } from "../plan/diff";
import { STANDARD_TEXT_FIELDS, textAt } from "../plan/standard-texts";
import { DIETS, type Plan, emptyPlan } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { DASHBOARD_TAB } from "./dashboard-cells";
import { DAY_TAB } from "./day-tab-cells";
import { cellIndex } from "./sheet-write";
import { DAILY_TRACKER_TAB, STANDARD_TEXTS_CELL_ADDRESSES, planToStandardTextsCells } from "./standard-texts-cells";
import {
  STANDARD_TEXTS_READ_RANGES,
  type StandardTextsReadCell,
  type StandardTextsTabsRead,
  standardTextsCellDiffs,
  standardTextsFromSheet,
  standardTextsLayoutProblems,
  standardTextsPathCell,
  standardTextsSaveRefusals,
  standardTextsTabsFromResponse,
} from "./standard-texts-read";

// All data here is made up.

const text = (value: string): StandardTextsReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
const plain = (value: number): StandardTextsReadCell => ({ userEnteredValue: { numberValue: value }, effectiveValue: { numberValue: value }, formattedValue: String(value) });
const formula = (source: string, shown: string): StandardTextsReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });
const DAY_TABS = DIETS.map((diet) => DAY_TAB[diet]);

type Over = Record<string, Record<string, StandardTextsReadCell>>;

/** The template's headings, and what else the read boxes hold that the reader must ignore: the expectation numbers and the day tabs' rotation box. */
function templateCells(): Over {
  const dayTab = { A10: text("MEAL PLAN OVERVIEW"), H10: text("NOTES"), E10: text("DIET ROTATION"), E11: text("MON"), F12: formula('=IF(TRUE,"Low","")', "Low") };
  return {
    [DASHBOARD_TAB]: { A31: text("EXPECTATIONS"), A38: text("DISCLAIMER"), ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`A${31 + n}`, text(`${n}.0`)])) },
    [DAILY_TRACKER_TAB]: { L6: text("DAILY LOG & METRICS"), P6: text("MEAL PLAN NOTES"), T6: text("ACTIVITY NOTES") },
    ...Object.fromEntries(DAY_TABS.map((tab) => [tab, { ...dayTab }])),
  };
}

/** The five tabs as the reader takes them: the template's cells plus `over[tab]` (A1 address to cell). */
function fakeTabs(over: Over = {}): StandardTextsTabsRead {
  const base = templateCells();
  const tabs: StandardTextsTabsRead = {};
  for (const tab of Object.keys(base)) {
    const rows: StandardTextsReadCell[][] = [];
    for (const [a1, cell] of Object.entries({ ...base[tab], ...over[tab] })) {
      const { row, column } = cellIndex(a1);
      (rows[row] ??= [])[column] = cell;
    }
    tabs[tab] = { rows };
  }
  return tabs;
}

/** Managed texts: a multi-line box, a line starting "- ", one starting "=", and empty boxes. */
function texts(): Plan {
  const p = emptyPlan();
  p.standardTexts = {
    managed: true,
    expectations: ["Test expectation one", "Test expectation two", "", "= Test starts with equals", "Test expectation five"],
    disclaimer: "Test disclaimer\nsecond line",
    trackerNotes: { log: "- Test weigh in\n- Test steps", meals: "Test meals note", activity: "" },
    overview: "Test overview\n- line two\n- line three",
    noteLines: ["Test note one", "- Test note two", "", "", "", "", "Test note seven"],
  };
  return p;
}

/** The tabs holding exactly what the app would write for `plan`. */
const tabsOf = (plan: Plan, over: Over = {}) => {
  const app = planToStandardTextsCells(plan);
  const filled: Over = {};
  for (const [tab, cells] of Object.entries(app)) filled[tab] = Object.fromEntries(Object.entries(cells).filter(([, v]) => v !== "").map(([a1, v]) => [a1, text(String(v))]));
  for (const [tab, cells] of Object.entries(over)) filled[tab] = { ...filled[tab], ...cells };
  return fakeTabs(filled);
};

const onDayTabs = (cells: Record<string, StandardTextsReadCell>): Over => Object.fromEntries(DAY_TABS.map((tab) => [tab, cells]));

describe("standardTextsTabsFromResponse", () => {
  const sheetOf = (title: string, startRow: number, startColumn: number, rowData: { values?: StandardTextsReadCell[] }[]) => ({ properties: { title }, data: [{ startRow, startColumn, rowData }] });
  const all = () => [
    sheetOf(DASHBOARD_TAB, 30, 0, [{ values: [text("EXPECTATIONS")] }, { values: [text("1.0"), text("Test expectation")] }]),
    sheetOf(DAILY_TRACKER_TAB, 5, 11, [{ values: [text("DAILY LOG & METRICS")] }, { values: [text("Test log")] }]),
    ...DAY_TABS.map((tab) => sheetOf(tab, 9, 0, [{ values: [text("MEAL PLAN OVERVIEW")] }, { values: [text("Test overview")] }])),
  ];

  it("places each tab's box at its cells", () => {
    const tabs = standardTextsTabsFromResponse({ sheets: all() });
    expect(tabs[DASHBOARD_TAB].rows[31][1].effectiveValue?.stringValue).toBe("Test expectation");
    expect(tabs[DAILY_TRACKER_TAB].rows[6][11].effectiveValue?.stringValue).toBe("Test log");
    expect(tabs["Refeed Day"].rows[10][0].effectiveValue?.stringValue).toBe("Test overview");
  });

  it("refuses a read without a tab or without its box", () => {
    expect(() => standardTextsTabsFromResponse({ sheets: all().filter((s) => s.properties.title !== "Low Day") })).toThrow(/no Low Day tab/);
    const moved = all().map((s) => (s.properties.title === DAILY_TRACKER_TAB ? sheetOf(DAILY_TRACKER_TAB, 5, 12, []) : s));
    expect(() => standardTextsTabsFromResponse({ sheets: moved })).toThrow(/did not return the Daily Tracker tab from L6/);
  });

  it("asks for one box on each of the five tabs", () => {
    expect(STANDARD_TEXTS_READ_RANGES).toEqual(["'Dashboard'!A31:J42", "'Daily Tracker'!L6:V20", "'High Day'!A10:L17", "'Low Day'!A10:L17", "'Refeed Day'!A10:L17"]);
  });
});

describe("standardTextsLayoutProblems", () => {
  it("passes the template's headings, spaces around them included", () => {
    expect(standardTextsLayoutProblems(fakeTabs())).toEqual([]);
    expect(standardTextsLayoutProblems(fakeTabs({ [DAILY_TRACKER_TAB]: { P6: text(" MEAL PLAN NOTES ") } }))).toEqual([]);
  });

  it("names each heading that differs, by tab", () => {
    expect(standardTextsLayoutProblems(fakeTabs({ [DASHBOARD_TAB]: { A38: text("Disclaimer") }, [DAILY_TRACKER_TAB]: { T6: text("ACTIVITY") }, "Low Day": { H10: text("") } }))).toEqual([
      "Dashboard!A38",
      "Daily Tracker!T6",
      "Low Day!H10",
    ]);
  });

  it("fails every heading on empty tabs", () => {
    expect(standardTextsLayoutProblems({})).toHaveLength(11);
  });
});

describe("standardTextsFromSheet", () => {
  it("reads back exactly the texts the app would write, on all 17 boxes, and ignores the numbers and rotation box", () => {
    const plan = texts();
    const read = standardTextsFromSheet(tabsOf(plan));
    expect(read.problems).toEqual([]);
    expect(read.standardTexts).toEqual(plan.standardTexts);
    for (const field of STANDARD_TEXT_FIELDS) expect(textAt(read.standardTexts, field)).toBe(textAt(plan.standardTexts, field));
    expect(STANDARD_TEXT_FIELDS).toHaveLength(17);
    expect(read.sheet["Dashboard!B35"]).toBe("= Test starts with equals");
    expect(read.sheet["Low Day!A11"]).toBe("Test overview\n- line two\n- line three");
    expect(Object.keys(read.sheet)).toHaveLength(33);
    expect(standardTextsCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: [] });
  });

  it("reads empty tabs as blank managed texts", () => {
    const read = standardTextsFromSheet(fakeTabs());
    expect(read.problems).toEqual([]);
    expect(read.standardTexts).toEqual({ ...emptyPlan().standardTexts, managed: true });
    expect(Object.values(read.sheet).every((v) => v === "")).toBe(true);
  });

  it("keeps multi-line text, normalises CRLF and trims, and lists the cell as stored another way", () => {
    const plan = texts();
    const read = standardTextsFromSheet(tabsOf(plan, { [DASHBOARD_TAB]: { A39: text("  Test disclaimer\r\nsecond line ") }, [DAILY_TRACKER_TAB]: { L7: text("- Test weigh in\r- Test steps") } }));
    expect(read.problems).toEqual([]);
    expect(read.standardTexts.disclaimer).toBe("Test disclaimer\nsecond line");
    expect(read.standardTexts.trackerNotes.log).toBe("- Test weigh in\n- Test steps");
    expect(standardTextsCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["Dashboard!A39", "Daily Tracker!L7"] });
  });

  it("refuses a formula, an error, TRUE/FALSE, a date and a number by address, without the cell's content", () => {
    const read = standardTextsFromSheet(
      fakeTabs({
        [DASHBOARD_TAB]: { B32: formula('="Secret line"', "Secret line"), A39: { userEnteredValue: { errorValue: { type: "REF" } } } },
        [DAILY_TRACKER_TAB]: { P7: { userEnteredValue: { boolValue: true } }, T7: { ...plain(46244), effectiveFormat: { numberFormat: { type: "DATE" } }, formattedValue: "10-Aug" } },
        ...onDayTabs({ H12: plain(4217) }),
      }),
    );
    expect(read.problems).toEqual([
      "Dashboard!B32 holds a formula",
      "Dashboard!A39 holds an error value",
      "Daily Tracker!P7 holds TRUE or FALSE, not text",
      expect.stringMatching(/^Daily Tracker!T7 is a date or time/),
      ...DAY_TABS.map((tab) => `${tab}!H12 holds a number, not text; retype it on the sheet as text`),
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|46244|4217|10-Aug/);
    expect(read.standardTexts.expectations[0]).toBe("");
    expect(read.sheet["Dashboard!B32"]).toBe("");
  });

  it("refuses a link behind other text and a smart chip, and takes a link that is its own text", () => {
    const read = standardTextsFromSheet(
      fakeTabs({
        [DASHBOARD_TAB]: {
          B32: { ...text("Secret page"), hyperlink: "https://example.com/secret" },
          B33: { ...text("See the secret page"), textFormatRuns: [{}, { format: { link: { uri: "https://example.com/secret" } } }] },
          B34: { ...text("https://example.com/test"), hyperlink: "https://example.com/test" },
        },
        [DAILY_TRACKER_TAB]: { T7: { ...text("https://example.com/secret"), chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] } },
      }),
    );
    expect(read.problems).toEqual([
      "Dashboard!B32 holds a link behind other text; type the address itself on the sheet",
      "Dashboard!B33 holds a link behind other text; type the address itself on the sheet",
      "Daily Tracker!T7 holds a smart chip (a link or person shown as a chip); type the address itself on the sheet",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|secret page|example/);
    expect(read.standardTexts.expectations[2]).toBe("https://example.com/test");
  });

  it("takes an address Sheets linked inside a sentence, with its link styling, and refuses a link behind other words of the sentence", () => {
    const sentence = "See https://example.com/test today";
    // Sheets underlines and colours the runs it links; that styling is not the coach's own formatting.
    const linkStyle = { underline: true, foregroundColor: { blue: 0.8 }, foregroundColorStyle: { rgbColor: { blue: 0.8 } } };
    const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri ? { link: { uri }, ...linkStyle } : {} });
    const read = standardTextsFromSheet(
      fakeTabs({
        [DASHBOARD_TAB]: {
          B32: { ...text(sentence), hyperlink: "https://example.com/test", textFormatRuns: [{ format: {} }, run(4, "https://example.com/test"), run(28)] },
          B33: { ...text("See the secret page today"), textFormatRuns: [{ format: {} }, run(4, "https://example.com/secret"), run(19)] },
        },
      }),
    );
    expect(read.problems).toEqual(["Dashboard!B33 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.standardTexts.expectations[0]).toBe(sentence);
  });

  it("refuses text formatted in part, and takes runs with no format of their own", () => {
    const read = standardTextsFromSheet(
      fakeTabs({
        [DASHBOARD_TAB]: { A39: { ...text("Secret bold words"), textFormatRuns: [{ format: {} }, { startIndex: 7, format: { bold: true } }] } },
        [DAILY_TRACKER_TAB]: { P7: { ...text("Secret red"), textFormatRuns: [{ startIndex: 7, format: { foregroundColorStyle: { rgbColor: { red: 1 } } } }] }, T7: { ...text("Test plain"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: {} }] } },
      }),
    );
    const part = (at: string) => `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
    expect(read.problems).toEqual([part("Dashboard!A39"), part("Daily Tracker!P7")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.standardTexts.trackerNotes.activity).toBe("Test plain");
  });

  it("refuses text over each cap, counted after trimming", () => {
    const at = (n: number) => `  ${"x".repeat(n)}  `;
    const fits = standardTextsFromSheet(
      fakeTabs({ [DASHBOARD_TAB]: { B32: text(at(200)), A39: text(at(1000)) }, [DAILY_TRACKER_TAB]: { L7: text(at(1000)) }, ...onDayTabs({ A11: text(at(600)), H11: text(at(150)) }) }),
    );
    expect(fits.problems).toEqual([]);
    const over = standardTextsFromSheet(
      fakeTabs({ [DASHBOARD_TAB]: { B32: text("x".repeat(201)), A39: text("x".repeat(1001)) }, [DAILY_TRACKER_TAB]: { P7: text("x".repeat(1001)) }, ...onDayTabs({ A11: text("x".repeat(601)), H11: text("x".repeat(151)) }) }),
    );
    const cap = (at: string, max: number) => `${at} holds more than ${max} characters; shorten it on the sheet`;
    expect(over.problems).toEqual([
      cap("Dashboard!B32", 200),
      cap("Dashboard!A39", 1000),
      cap("Daily Tracker!P7", 1000),
      ...DAY_TABS.map((tab) => cap(`${tab}!A11`, 600)),
      ...DAY_TABS.map((tab) => cap(`${tab}!H11`, 150)),
    ]);
  });

  it("refuses a line break in a one-line cell and takes it in the multi-line boxes", () => {
    const read = standardTextsFromSheet(
      fakeTabs({ [DASHBOARD_TAB]: { B36: text("Secret one\nSecret two"), A39: text("Test\nlines") }, [DAILY_TRACKER_TAB]: { T7: text("Test\nlines") }, ...onDayTabs({ H17: text("Secret\r\nline"), A11: text("Test\nlines") }) }),
    );
    expect(read.problems).toEqual([
      "Dashboard!B36 holds more than one line; keep it on one line on the sheet",
      ...DAY_TABS.map((tab) => `${tab}!H17 holds more than one line; keep it on one line on the sheet`),
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.standardTexts.overview).toBe("Test\nlines");
  });

  it("lists each day-tab cell that differs between the tabs, and takes padded copies as the same", () => {
    const read = standardTextsFromSheet(
      fakeTabs({
        "High Day": { A11: text("Secret one"), H12: text("Test note"), H14: text("Secret a") },
        "Low Day": { A11: text("Secret one"), H12: text(" Test note "), H14: text("Secret a") },
        "Refeed Day": { A11: text("Secret two"), H12: text("Test note") },
      }),
    );
    const differ = (a1: string) => `High Day!${a1}, Low Day!${a1}, Refeed Day!${a1} hold different text; make the three day tabs the same on the sheet (a hidden day tab counts too)`;
    expect(read.problems).toEqual([differ("A11"), differ("H14")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.standardTexts.noteLines[1]).toBe("Test note");
    expect(standardTextsSaveRefusals({ read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: [] }, otherChanges: 0 })).toEqual([expect.stringMatching(/2 standard texts problem\(s\)/)]);
  });

  it("leaves an unreadable day-tab cell out of the comparison, and the save is still refused", () => {
    const read = standardTextsFromSheet(fakeTabs({ "High Day": { A11: formula('="Secret"', "Secret") }, "Low Day": { A11: text("Test overview") }, "Refeed Day": { A11: text("Test overview") } }));
    expect(read.problems).toEqual(["High Day!A11 holds a formula"]);
    expect(read.standardTexts.overview).toBe("Test overview");
    expect(standardTextsSaveRefusals({ read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: [] }, otherChanges: 0 })).toEqual([expect.stringMatching(/1 standard texts problem\(s\)/)]);
  });

  it("refuses anything in a merged box's other cells, by address, every note line's I:L included", () => {
    const read = standardTextsFromSheet(
      tabsOf(texts(), {
        [DASHBOARD_TAB]: { C32: text("Secret spill"), J42: plain(3) },
        [DAILY_TRACKER_TAB]: { M7: { chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] }, R20: text("Secret"), O7: text("Test outside a box") },
        "Low Day": { B11: text("Secret"), I11: text("Secret"), I12: text("Secret"), A12: { ...text(""), userEnteredValue: undefined } },
        "Refeed Day": { L17: text("Secret"), E11: text("Test outside a box") },
      }),
    );
    const merged = (at: string) => `${at} holds something inside a text box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`;
    expect(read.problems).toEqual([merged("Dashboard!C32"), merged("Dashboard!J42"), merged("Daily Tracker!M7"), merged("Daily Tracker!R20"), merged("Low Day!B11"), merged("Low Day!I11"), merged("Low Day!I12"), merged("Refeed Day!L17")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|example/);
    expect(standardTextsFromSheet(tabsOf(texts())).problems).toEqual([]);
  });
});

describe("standardTextsCellDiffs", () => {
  /** The plan as the script builds it: the read texts through validatePlan. */
  const validated = (tabs: StandardTextsTabsRead) => {
    const read = standardTextsFromSheet(tabs);
    const checked = validatePlan({ ...emptyPlan(), standardTexts: read.standardTexts });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return { read, plan: checked.plan };
  };

  it("finds no cell that would change after a round trip through validation", () => {
    const { read, plan } = validated(tabsOf(texts()));
    expect(plan.standardTexts).toEqual(texts().standardTexts);
    expect(standardTextsCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: [] });
  });

  it("counts padded text as reading the same", () => {
    const { read, plan } = validated(tabsOf(texts(), { [DASHBOARD_TAB]: { B32: text("  Test expectation one ") }, ...onDayTabs({ H13: text("  ") }) }));
    expect(standardTextsCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["Dashboard!B32", ...DAY_TABS.map((tab) => `${tab}!H13`)] });
  });

  it("reports a cell the app would write differently", () => {
    const { read, plan } = validated(tabsOf(texts()));
    const edited = structuredClone(plan);
    edited.standardTexts.trackerNotes.activity = "Test other";
    edited.standardTexts.noteLines[0] = "Test other";
    expect(standardTextsCellDiffs(edited, read.sheet).differ).toEqual(["Daily Tracker!T7", ...DAY_TABS.map((tab) => `${tab}!H11`)]);
  });

  it("compares all 33 cells, and every cell of a plan whose texts are not managed counts as compared with nothing", () => {
    const { read, plan } = validated(tabsOf(texts()));
    expect([...STANDARD_TEXTS_CELL_ADDRESSES.values()].reduce((n, s) => n + s.size, 0)).toBe(33);
    const unmanaged = { ...plan, standardTexts: { ...plan.standardTexts, managed: false } };
    expect(standardTextsCellDiffs(unmanaged, read.sheet).differ).toHaveLength(33);
  });

  it("adds only standard texts fields to a plan", () => {
    const { plan } = validated(tabsOf(texts()));
    expect(diffPlans(emptyPlan(), plan).every((c) => c.fieldPath.startsWith("standardTexts."))).toBe(true);
  });
});

describe("standardTextsPathCell", () => {
  it("maps standard texts paths to their cells and nothing else", () => {
    expect(standardTextsPathCell("standardTexts.expectations.0")).toBe("Dashboard!B32");
    expect(standardTextsPathCell("standardTexts.expectations.4")).toBe("Dashboard!B36");
    expect(standardTextsPathCell("standardTexts.disclaimer")).toBe("Dashboard!A39");
    expect(standardTextsPathCell("standardTexts.trackerNotes.meals")).toBe("Daily Tracker!P7");
    expect(standardTextsPathCell("standardTexts.overview")).toBe("High Day!A11, Low Day!A11, Refeed Day!A11");
    expect(standardTextsPathCell("standardTexts.noteLines.6")).toBe("High Day!H17, Low Day!H17, Refeed Day!H17");
    for (const path of ["standardTexts.managed", "standardTexts.expectations.5", "standardTexts.noteLines.7", "standardTexts.trackerNotes.other", "dayNotes.sensitivities"]) expect(standardTextsPathCell(path)).toBeNull();
  });

  it("covers every one of the 33 cells", () => {
    const cells = STANDARD_TEXT_FIELDS.flatMap((field) => (standardTextsPathCell(`standardTexts.${field}`) ?? "").split(", "));
    expect(new Set(cells)).toEqual(new Set([...STANDARD_TEXTS_CELL_ADDRESSES].flatMap(([tab, addresses]) => [...addresses].map((a1) => `${tab}!${a1}`))));
  });
});

describe("standardTextsSaveRefusals", () => {
  const read = standardTextsFromSheet(tabsOf(texts()));
  const ok = { read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: ["Dashboard!B32"] }, otherChanges: 0 };

  it("allows a clean read, cells stored another way included", () => {
    expect(standardTextsSaveRefusals(ok)).toEqual([]);
  });

  it("refuses each condition on its own", () => {
    expect(standardTextsSaveRefusals({ ...ok, hasPlan: false })).toEqual([expect.stringMatching(/no saved plan/)]);
    expect(standardTextsSaveRefusals({ ...ok, alreadyManaged: true })).toEqual([expect.stringMatching(/already manages/)]);
    expect(standardTextsSaveRefusals({ ...ok, read: { ...read, problems: ["Dashboard!B32 holds a formula"] } })).toEqual([expect.stringMatching(/1 standard texts problem\(s\)/)]);
    expect(standardTextsSaveRefusals({ ...ok, valid: false })).toEqual([expect.stringMatching(/does not validate/)]);
    expect(standardTextsSaveRefusals({ ...ok, diffs: { differ: ["Dashboard!B32"], sameText: [] } })).toEqual([expect.stringMatching(/1 standard texts cell\(s\) would change/)]);
    expect(standardTextsSaveRefusals({ ...ok, otherChanges: 2 })).toEqual([expect.stringMatching(/2 plan field\(s\) outside the standard texts/)]);
  });
});
