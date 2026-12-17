import { describe, expect, it } from "vitest";
import { diffPlans } from "../plan/diff";
import { DIETS, MAX_KEY_DATES, type Plan, emptyPlan } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { type ClientContact, DASHBOARD_CELL_ADDRESSES, FREE_MEAL_CELL, keyDateCell, keyEventCell, planToDashboardCells } from "./dashboard-cells";
import {
  DASHBOARD_READ_RANGE,
  type DashboardReadCell,
  type DashboardTabRead,
  dashboardCellDiffs,
  dashboardFromSheet,
  dashboardLayoutProblems,
  dashboardPathCell,
  dashboardSaveRefusals,
  dashboardTabFromResponse,
  dobFromText,
} from "./dashboard-read";
import { dateSerial } from "./setup-cells";
import { cellIndex } from "./sheet-write";

// All data here is made up.

const TODAY = "2026-11-13";
const CONTACT: ClientContact = { name: "Test Client", email: "test@example.com", phone: "555-0100" };

const text = (value: string): DashboardReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
/** A number in an unformatted (General) cell. */
const plain = (value: number): DashboardReadCell => ({ userEnteredValue: { numberValue: value }, effectiveValue: { numberValue: value }, formattedValue: String(value) });
/** A number as the template's weight box holds it: formatted `0.0`. */
const weight = (value: number, shown = value.toFixed(1)): DashboardReadCell => ({ ...plain(value), formattedValue: shown, effectiveFormat: { numberFormat: { type: "NUMBER", pattern: "0.0" } } });
/** A date serial in a date-formatted cell. */
const date = (iso: string): DashboardReadCell => ({ ...plain(dateSerial(iso)), formattedValue: iso, effectiveFormat: { numberFormat: { type: "DATE", pattern: "ddd m/d/yyyy" } } });
const formula = (source: string, shown: string): DashboardReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });

/** The template's labels, and the managed formulas in the read range the reader must ignore. */
function templateCells(): Record<string, DashboardReadCell> {
  return {
    A5: text("Name"),
    A6: text("Email"),
    A7: text("Phone"),
    A8: text("DOB (mm/dd/yy)"),
    A9: text("Height"),
    C9: text("ft"),
    E9: text("in"),
    A11: text("Prev. stage wt (lbs)"),
    A16: text("End date"),
    A17: text("Division"),
    G11: text("KEY DATES"),
    G12: text("Date"),
    H12: text("Event"),
    J21: text("Free meal"),
    I5: formula("=TODAY()", "Test"),
    B10: formula("='Daily Tracker'!B5", "180"),
    B15: formula("=B16-TODAY()", "10"),
    B22: formula("=1", "1"),
    I22: formula("=1", "1"),
  };
}

/** The Dashboard as the reader takes it: the template's cells plus `over` (A1 address to cell). */
function fakeTab(over: Record<string, DashboardReadCell> = {}): DashboardTabRead {
  const rows: DashboardReadCell[][] = [];
  for (const [a1, cell] of Object.entries({ ...templateCells(), ...over })) {
    const { row, column } = cellIndex(a1);
    (rows[row] ??= [])[column] = cell;
  }
  return { rows };
}

/** Managed details: every kind of cell filled, two key dates (one an event with no date yet) and two free meals. */
function details(): Plan {
  const p = emptyPlan();
  p.dashboard = {
    ...p.dashboard,
    managed: true,
    dob: "1995-03-01",
    heightFt: 5,
    heightIn: 10.5,
    prevStageWeight: 180.4,
    endDate: "2027-05-01",
    division: "Test division",
    freeMeal: { high: "Test meal", low: "", refeed: "Test refeed meal" },
  };
  p.dashboard.keyDates[0] = { date: "2027-01-15", event: "Test event" };
  p.dashboard.keyDates[2] = { date: null, event: "Test later event" };
  return p;
}

const DATE_CELLS = new Set(["B16", ...Array.from({ length: MAX_KEY_DATES }, (_, i) => keyDateCell(i + 1))]);

/** The tab holding exactly what the app would write for `plan` and `contact`. */
const tabOf = (plan: Plan, over: Record<string, DashboardReadCell> = {}, contact = CONTACT) => {
  const app = planToDashboardCells(plan, contact).Dashboard ?? {};
  const cells = Object.entries(app)
    .filter(([, v]) => v !== "")
    .map(([a1, v]): [string, DashboardReadCell] => {
      if (typeof v !== "number") return [a1, text(String(v))];
      if (DATE_CELLS.has(a1)) return [a1, { ...date("2000-01-01"), userEnteredValue: { numberValue: v }, effectiveValue: { numberValue: v } }];
      return [a1, a1 === "B11" ? weight(v) : plain(v)];
    });
  return fakeTab({ ...Object.fromEntries(cells), ...over });
};

describe("dashboardTabFromResponse", () => {
  it("places the grid at its cells from A4", () => {
    const tab = dashboardTabFromResponse({ sheets: [{ properties: { title: "Dashboard" }, data: [{ startRow: 3, startColumn: 0, rowData: [{}, { values: [text("Name"), text("Test Client")] }] }] }] });
    expect(tab.rows[4][0].effectiveValue?.stringValue).toBe("Name");
    expect(tab.rows[4][1].effectiveValue?.stringValue).toBe("Test Client");
  });

  it("refuses a read without the tab or not from A4", () => {
    expect(() => dashboardTabFromResponse({ sheets: [] })).toThrow(/no Dashboard tab/);
    expect(() => dashboardTabFromResponse({ sheets: [{ properties: { title: "Dashboard" }, data: [{ startRow: 0, startColumn: 0 }] }] })).toThrow(/did not return the Dashboard tab from A4/);
  });

  it("asks for A4:J24", () => {
    expect(DASHBOARD_READ_RANGE).toBe("'Dashboard'!A4:J24");
  });
});

describe("dashboardLayoutProblems", () => {
  it("passes the template's labels, spaces around them included", () => {
    expect(dashboardLayoutProblems(fakeTab())).toEqual([]);
    expect(dashboardLayoutProblems(fakeTab({ A8: text(" DOB (mm/dd/yy) ") }))).toEqual([]);
  });

  it("names each label that differs", () => {
    expect(dashboardLayoutProblems(fakeTab({ A5: text("Client"), E9: text("inches"), J21: text("FREE MEAL") }))).toEqual(["Dashboard!A5", "Dashboard!E9", "Dashboard!J21"]);
  });

  it("fails every label on an empty tab", () => {
    expect(dashboardLayoutProblems({ rows: [] })).toHaveLength(14);
  });
});

describe("dobFromText", () => {
  it("takes M/D/YY, MM/DD/YY and MM/DD/YYYY", () => {
    expect(dobFromText("3/1/95", TODAY)).toBe("1995-03-01");
    expect(dobFromText("03/01/95", TODAY)).toBe("1995-03-01");
    expect(dobFromText(" 03/01/1995 ", TODAY)).toBe("1995-03-01");
    expect(dobFromText("12/31/2001", TODAY)).toBe("2001-12-31");
  });

  it("reads yy as 20yy only when that makes the client at least 10 on the read date", () => {
    expect(dobFromText("11/13/16", TODAY)).toBe("2016-11-13");
    expect(dobFromText("11/14/16", TODAY)).toBe("1916-11-14");
    expect(dobFromText("03/01/25", TODAY)).toBe("1925-03-01");
    expect(dobFromText("01/01/00", TODAY)).toBe("2000-01-01");
    expect(dobFromText("06/15/99", TODAY)).toBe("1999-06-15");
  });

  it("refuses other forms and dates that do not exist", () => {
    for (const s of ["1995-03-01", "03-01-95", "3/1", "03/01/995", "02/30/95", "13/01/95", "March 1 1995", ""]) expect(dobFromText(s, TODAY)).toBeNull();
    expect(dobFromText("02/29/96", TODAY)).toBe("1996-02-29");
    expect(dobFromText("02/29/95", TODAY)).toBeNull();
  });

  it("round-trips what the app writes", () => {
    for (const iso of ["1995-03-01", "2010-01-05", "1930-12-31"]) {
      const [y, m, d] = iso.split("-");
      expect(dobFromText(`${m}/${d}/${y.slice(-2)}`, TODAY)).toBe(iso);
    }
  });
});

describe("dashboardFromSheet", () => {
  it("reads back exactly the details the app would write, and ignores the labels and managed formulas", () => {
    const plan = details();
    const read = dashboardFromSheet(tabOf(plan), TODAY);
    expect(read.problems).toEqual([]);
    expect(read.dashboard).toEqual(plan.dashboard);
    expect(read.sheet.B8).toBe("03/01/95");
    expect(read.sheet.B16).toBe(dateSerial("2027-05-01"));
    expect(read.sheet.B11).toBe(180.4);
    expect(Object.keys(read.sheet)).toHaveLength(24);
    expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: [], sameText: [], filled: [] });
  });

  it("reads back a full set: six key dates, three free meals, a DOB in 2010 and no email or phone on the record", () => {
    const plan = details();
    plan.dashboard.dob = "2010-01-05";
    plan.dashboard.keyDates = Array.from({ length: MAX_KEY_DATES }, (_, i) => ({ date: `2027-0${i + 1}-1${i}`, event: `Test event ${i + 1}` }));
    plan.dashboard.freeMeal = { high: "Test high meal", low: "Test low meal", refeed: "Test refeed meal" };
    const contact = { name: "Test Client", email: null, phone: null };
    const read = dashboardFromSheet(tabOf(plan, {}, contact), TODAY);
    expect(read.problems).toEqual([]);
    expect(read.dashboard).toEqual(plan.dashboard);
    expect(read.sheet.B8).toBe("01/05/10");
    expect([read.sheet.B6, read.sheet.B7]).toEqual(["", ""]);
    expect(dashboardCellDiffs(plan, contact, read)).toEqual({ differ: [], sameText: [], filled: [] });
  });

  it("reads an empty tab as blank managed details", () => {
    const read = dashboardFromSheet(fakeTab(), TODAY);
    expect(read.problems).toEqual([]);
    expect(read.dashboard).toEqual({ ...emptyPlan().dashboard, managed: true });
  });

  it("refuses a formula, an error, TRUE/FALSE and a date in a text cell by address, without the cell's content", () => {
    const read = dashboardFromSheet(
      fakeTab({
        B5: formula('="Secret name"', "Secret name"),
        B17: { userEnteredValue: { errorValue: { type: "REF" } } },
        H13: { userEnteredValue: { boolValue: true } },
        J23: { ...date("2026-08-10"), formattedValue: "10-Aug" },
      }),
      TODAY,
    );
    expect(read.problems).toEqual([
      "Dashboard!B5 holds a formula",
      "Dashboard!B17 holds an error value",
      "Dashboard!H13 holds TRUE or FALSE, not text",
      expect.stringMatching(/^Dashboard!J23 is a date or time/),
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|10-Aug/);
    expect(read.sheet.B5).toBe("");
  });

  it("refuses a link behind other text and a smart chip, and takes a link that is its own text or its mailto", () => {
    const chip = { chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] };
    const read = dashboardFromSheet(
      fakeTab({
        B6: { ...text("test@example.com"), hyperlink: "mailto:test@example.com" },
        B17: { ...text("Secret page"), hyperlink: "https://example.com/secret" },
        H13: { ...text("See the secret page"), textFormatRuns: [{}, { format: { link: { uri: "https://example.com/secret" } } }] },
        H14: { ...text("https://example.com/test"), hyperlink: "https://example.com/test" },
        G15: { ...date("2027-01-01"), ...chip },
        B9: { ...plain(5), hyperlink: "https://example.com/secret" },
      }),
      TODAY,
    );
    expect(read.problems).toEqual([
      "Dashboard!B9 holds a link behind other text; type the address itself on the sheet",
      "Dashboard!B17 holds a link behind other text; type the address itself on the sheet",
      "Dashboard!H13 holds a link behind other text; type the address itself on the sheet",
      "Dashboard!G15 holds a smart chip (a link, date or person shown as a chip); type the value itself on the sheet",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|secret page|example/);
    expect(read.sheet.B6).toBe("test@example.com");
    expect(read.dashboard.keyDates[1].event).toBe("https://example.com/test");
    expect(read.dashboard.heightFt).toBeNull();
  });

  it("takes an address or email Sheets linked inside a sentence, and refuses a sentence whose linked run says something else", () => {
    const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri === undefined ? {} : { link: { uri }, underline: true } });
    const mail = "Email test@example.com first";
    const site = "See https://example.com/test today";
    const read = dashboardFromSheet(
      fakeTab({
        H13: { ...text(mail), textFormatRuns: [{ format: {} }, run(6, "mailto:test@example.com"), run(22)] },
        H14: { ...text(site), hyperlink: "https://example.com/test", textFormatRuns: [{ format: {} }, run(4, "https://example.com/test"), run(28)] },
        H15: { ...text(site), textFormatRuns: [{ format: {} }, run(4, "mailto:test@example.com"), run(28)] },
      }),
      TODAY,
    );
    expect(read.problems).toEqual(["Dashboard!H15 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.dashboard.keyDates[0].event).toBe(mail);
    expect(read.dashboard.keyDates[1].event).toBe(site);
    expect(read.dashboard.keyDates[2].event).toBe("");
  });

  it("refuses text formatted in part, and takes a linked run with Sheets' own styling and runs with no format of their own", () => {
    const read = dashboardFromSheet(
      fakeTab({
        B17: { ...text("Secret bold words"), textFormatRuns: [{ format: {} }, { startIndex: 7, format: { bold: true } }] },
        B6: { ...text("test@example.com"), hyperlink: "mailto:test@example.com", textFormatRuns: [{ startIndex: 0, format: { link: { uri: "mailto:test@example.com" }, underline: true, foregroundColorStyle: { rgbColor: { blue: 1 } } } }] },
        H14: { ...text("Test plain"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: {} }] },
      }),
      TODAY,
    );
    const part = (at: string) => `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
    expect(read.problems).toEqual([part("Dashboard!B17")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.dashboard.division).toBe("");
    expect(read.sheet.B6).toBe("test@example.com");
    expect(read.dashboard.keyDates[1].event).toBe("Test plain");
  });

  it("refuses text over the caps, counted after trimming, and takes name, email and phone of any length", () => {
    const read = dashboardFromSheet(
      fakeTab({ B17: text(`  ${"d".repeat(60)}  `), H13: text("e".repeat(61)), J22: text("m".repeat(61)), B5: text("n".repeat(200)), B6: text("e".repeat(400)) }),
      TODAY,
    );
    expect(read.problems).toEqual(["Dashboard!H13 holds more than 60 characters; shorten it on the sheet", "Dashboard!J22 holds more than 60 characters; shorten it on the sheet"]);
    expect(read.dashboard.division).toHaveLength(60);
  });

  it("takes heights and the weight in bounds, an empty cell as null and only spaces as empty", () => {
    const read = dashboardFromSheet(fakeTab({ B9: plain(8), D9: plain(0), B11: weight(600) }), TODAY);
    expect(read.problems).toEqual([]);
    expect([read.dashboard.heightFt, read.dashboard.heightIn, read.dashboard.prevStageWeight]).toEqual([8, 0, 600]);
    const blank = dashboardFromSheet(fakeTab({ B9: text("  ") }), TODAY);
    expect(blank.problems).toEqual([]);
    expect(blank.dashboard.heightFt).toBeNull();
    expect(blank.sheet.B9).toBe("  ");
  });

  it("refuses numbers out of bounds, with too many decimals, as text, as dates or shown another way", () => {
    const read = dashboardFromSheet(
      fakeTab({
        B9: plain(5.5),
        D9: plain(10.25),
        B11: weight(49.9),
        B17: plain(5),
        H13: text("Test"),
      }),
      TODAY,
    );
    expect(read.problems).toEqual([
      "Dashboard!B9 is not a whole number; retype it on the sheet",
      "Dashboard!D9 has more than one decimal; retype it on the sheet with one decimal",
      "Dashboard!B11 is not a weight in lbs from 50 to 600",
    ]);
    const other = dashboardFromSheet(
      fakeTab({
        B9: plain(9),
        D9: text("10"),
        B11: plain(180),
        H13: text("Test"),
      }),
      TODAY,
    );
    expect(other.problems).toEqual([
      "Dashboard!B9 is not a number of feet from 3 to 8",
      "Dashboard!D9 holds text, not a number of inches; retype it on the sheet",
      "Dashboard!B11 is a number not shown in the template's 0.0 format; give the cell that format on the sheet",
    ]);
    const shown = dashboardFromSheet(fakeTab({ B9: { ...plain(5), formattedValue: "5.0" }, D9: date("1900-01-05"), B11: weight(180.45, "180.5") }), TODAY);
    expect(shown.problems).toEqual([
      expect.stringMatching(/^Dashboard!B9 is a number shown through a number format/),
      "Dashboard!D9 is a date or time, not a number of inches; retype it on the sheet as a number",
      "Dashboard!B11 has more than one decimal; retype it on the sheet with one decimal",
    ]);
  });

  it("refuses anything but a whole-day date in the end date and key date cells", () => {
    const read = dashboardFromSheet(
      fakeTab({
        B16: text("05/01/2027"),
        G13: plain(46000),
        G14: { ...date("2027-01-01"), userEnteredValue: { numberValue: dateSerial("2027-01-01") + 0.5 } },
        G15: { ...date("2027-01-01"), effectiveFormat: { numberFormat: { type: "DATE_TIME" } } },
        G16: { ...date("2027-01-01"), effectiveFormat: { numberFormat: { type: "TIME" } } },
        G17: { ...date("2027-01-01"), userEnteredValue: { numberValue: dateSerial("2101-01-01") } },
        G18: formula("=TODAY()", "Test"),
        H13: text("Test"),
      }),
      TODAY,
    );
    expect(read.problems).toEqual([
      "Dashboard!B16 holds text, not a date; retype it on the sheet",
      expect.stringMatching(/^Dashboard!G13 is not a date/),
      "Dashboard!G14 holds a date with a time of day; retype it on the sheet as a date alone",
      expect.stringMatching(/^Dashboard!G15 is not a date/),
      expect.stringMatching(/^Dashboard!G16 is not a date/),
      "Dashboard!G17 is a date outside 1900 to 2100; retype it on the sheet",
      "Dashboard!G18 holds a formula",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/05\/01|46000/);
    expect(read.dashboard.endDate).toBeNull();
    expect(read.dashboard.keyDates.every((k) => k.date === null)).toBe(true);
  });

  it("takes a date of birth as text in each form or as a date cell, and refuses any other", () => {
    for (const [cell, iso] of [
      [text("3/1/95"), "1995-03-01"],
      [text("03/01/1995"), "1995-03-01"],
      [date("1995-03-01"), "1995-03-01"],
      [text("03/01/25"), "1925-03-01"],
    ] as const) {
      const read = dashboardFromSheet(fakeTab({ B8: cell }), TODAY);
      expect(read.problems).toEqual([]);
      expect(read.dashboard.dob).toBe(iso);
    }
    // A date cell 10 years back to the day is taken; one a day later is refused, as Sheets may have picked the century.
    expect(dashboardFromSheet(fakeTab({ B8: date("2016-11-13") }), TODAY).dashboard.dob).toBe("2016-11-13");
    const young = dashboardFromSheet(fakeTab({ B8: date("2025-03-01") }), TODAY);
    expect(young.problems).toEqual(["Dashboard!B8 is a date of birth that makes the client under 10, so the year of birth is ambiguous; type it with four digits on the sheet"]);
    expect(young.dashboard.dob).toBeNull();
    expect(young.sheet.B8).toBe("");
    expect(dashboardFromSheet(fakeTab({ B8: date("2016-11-14") }), TODAY).problems).toHaveLength(1);
    for (const cell of [text("1995-03-01"), text("02/30/95"), plain(34759), { ...date("1995-03-01"), effectiveFormat: { numberFormat: { type: "DATE_TIME" } } }]) {
      const read = dashboardFromSheet(fakeTab({ B8: cell }), TODAY);
      expect(read.problems).toHaveLength(1);
      expect(read.problems[0]).toMatch(/^Dashboard!B8 /);
      expect(read.problems[0]).not.toMatch(/1995|02\/30|34759/);
      expect(read.dashboard.dob).toBeNull();
    }
  });

  it("refuses anything in a merged box's other cells, by address, and leaves the labels and formulas alone", () => {
    const read = dashboardFromSheet(
      tabOf(details(), {
        C5: text("Secret name"),
        E8: plain(1),
        D11: text("Secret"),
        C17: { chipRuns: [{ startIndex: 0, chip: {} }] },
        J18: text("Secret event"),
      }),
      TODAY,
    );
    const merged = (a1: string) => `Dashboard!${a1} holds something inside a details box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`;
    expect(read.problems).toEqual([merged("C5"), merged("E8"), merged("D11"), merged("C17"), merged("J18")]);
    expect(dashboardFromSheet(tabOf(details()), TODAY).problems).toEqual([]);
  });

  it("takes a plain number in a text cell as its text", () => {
    const read = dashboardFromSheet(fakeTab({ J24: plain(2) }), TODAY);
    expect(read.problems).toEqual([]);
    expect(read.dashboard.freeMeal.refeed).toBe("2");
    expect(read.sheet.J24).toBe(2);
  });
});

describe("dashboardCellDiffs", () => {
  /** The plan as the script builds it: the read details through validatePlan. */
  const validated = (tab: DashboardTabRead) => {
    const read = dashboardFromSheet(tab, TODAY);
    const checked = validatePlan({ ...emptyPlan(), dashboard: read.dashboard }, { today: TODAY });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return { read, plan: checked.plan };
  };

  it("compares the date of birth by the date, wherever it is stored another way", () => {
    for (const cell of [text("3/1/95"), text("03/01/1995"), date("1995-03-01"), text(" 03/01/95 ")]) {
      const { read, plan } = validated(tabOf(details(), { B8: cell }));
      expect(plan.dashboard.dob).toBe("1995-03-01");
      expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: [], sameText: ["Dashboard!B8"], filled: [] });
    }
  });

  it("counts a name, email or phone that differs from the record as a change", () => {
    const { read, plan } = validated(tabOf(details(), { B5: text("Other Client"), B6: text("other@example.com"), B7: text("") }));
    expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: ["Dashboard!B5", "Dashboard!B6"], sameText: [], filled: ["Dashboard!B7"] });
    expect(dashboardCellDiffs(plan, { name: "Other Client", email: null, phone: null }, read).differ).toEqual(["Dashboard!B6"]);
  });

  it("lists a blank name, email or phone the record fills as filled, not a change, and a detail the record lacks as a change", () => {
    const { read, plan } = validated(tabOf(details(), { B5: text(" "), B6: text(""), B7: text("") }));
    expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: [], sameText: [], filled: ["Dashboard!B5", "Dashboard!B6", "Dashboard!B7"] });
    expect(dashboardSaveRefusals({ read, hasPlan: true, alreadyManaged: false, valid: true, diffs: dashboardCellDiffs(plan, CONTACT, read), otherChanges: 0 })).toEqual([]);
    // Both blank: nothing to do. The sheet has it and the record does not: Update sheet would clear it.
    expect(dashboardCellDiffs(plan, { ...CONTACT, phone: null }, read).filled).toEqual(["Dashboard!B5", "Dashboard!B6"]);
    const held = validated(tabOf(details())).read;
    expect(dashboardCellDiffs(plan, { ...CONTACT, phone: null }, held)).toEqual({ differ: ["Dashboard!B7"], sameText: [], filled: [] });
    // A cell the reader could not take (here a formula) is a read problem, not an empty cell to fill.
    const unread = dashboardFromSheet(tabOf(details(), { B7: formula("=B6", "x") }), TODAY);
    expect(unread.problems).toEqual([expect.stringMatching(/^Dashboard!B7 /)]);
    expect(dashboardCellDiffs(plan, CONTACT, unread)).toMatchObject({ differ: ["Dashboard!B7"], filled: [] });
  });

  it("cleans name, email and phone as the contact form does, on both sides", () => {
    const { read, plan } = validated(tabOf(details(), { B5: text("  Test   Client "), B6: text(" Test@Example.COM"), B7: text("555-0100 ") }));
    expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: [], sameText: ["Dashboard!B5", "Dashboard!B6", "Dashboard!B7"], filled: [] });
    expect(dashboardCellDiffs(plan, { ...CONTACT, email: "TEST@example.com" }, validated(tabOf(details())).read)).toEqual({ differ: [], sameText: ["Dashboard!B6"], filled: [] });
    // Spaces inside a phone are kept by the form, so they count.
    expect(dashboardCellDiffs(plan, CONTACT, validated(tabOf(details(), { B7: text("555 0100") })).read).differ).toEqual(["Dashboard!B7"]);
  });

  it("counts a number held as text and padded text as reading the same", () => {
    const { read, plan } = validated(tabOf(details(), { B17: text(" Test division "), J24: plain(2) }));
    expect(plan.dashboard.freeMeal.refeed).toBe("2");
    expect(dashboardCellDiffs(plan, CONTACT, read)).toEqual({ differ: [], sameText: ["Dashboard!B17", "Dashboard!J24"], filled: [] });
  });

  it("reports a cell the app would write differently", () => {
    const { read, plan } = validated(tabOf(details()));
    const edited = structuredClone(plan);
    edited.dashboard.dob = "1995-03-02";
    edited.dashboard.keyDates[0].date = "2027-01-16";
    edited.dashboard.freeMeal.low = "Test other";
    expect(dashboardCellDiffs(edited, CONTACT, read).differ).toEqual(["Dashboard!B8", "Dashboard!G13", "Dashboard!J23"]);
  });

  it("compares all 24 cells, and every cell of a plan whose details are not managed counts as compared with nothing", () => {
    const { read, plan } = validated(tabOf(details()));
    expect(DASHBOARD_CELL_ADDRESSES.size).toBe(24);
    const unmanaged = { ...plan, dashboard: { ...plan.dashboard, managed: false } };
    expect(dashboardCellDiffs(unmanaged, CONTACT, read).differ).toHaveLength(24);
  });

  it("adds only Dashboard details fields to a plan", () => {
    const { plan } = validated(tabOf(details()));
    expect(diffPlans(emptyPlan(), plan).every((c) => c.fieldPath.startsWith("dashboard."))).toBe(true);
  });
});

describe("dashboardPathCell", () => {
  it("maps Dashboard details paths to their cells and nothing else", () => {
    expect(dashboardPathCell("dashboard.dob")).toBe("Dashboard!B8");
    expect(dashboardPathCell("dashboard.heightIn")).toBe("Dashboard!D9");
    expect(dashboardPathCell("dashboard.keyDates.2.event")).toBe("Dashboard!H15");
    expect(dashboardPathCell("dashboard.keyDates.5.date")).toBe("Dashboard!G18");
    expect(dashboardPathCell("dashboard.freeMeal.low")).toBe("Dashboard!J23");
    for (const path of ["dashboard.managed", "dashboard.keyDates.6.date", "dashboard.freeMeal.rest", "dayNotes.sensitivities"]) expect(dashboardPathCell(path)).toBeNull();
  });

  it("covers every plan cell, all but name, email and phone", () => {
    const paths = [
      ...["dob", "heightFt", "heightIn", "prevStageWeight", "endDate", "division"].map((f) => `dashboard.${f}`),
      ...Array.from({ length: MAX_KEY_DATES }, (_, i) => [`dashboard.keyDates.${i}.date`, `dashboard.keyDates.${i}.event`]).flat(),
      ...DIETS.map((d) => `dashboard.freeMeal.${d}`),
    ];
    const expected = [...DASHBOARD_CELL_ADDRESSES].filter((a1) => !["B5", "B6", "B7"].includes(a1)).map((a1) => `Dashboard!${a1}`);
    expect(new Set(paths.map(dashboardPathCell))).toEqual(new Set(expected));
    expect(expected).toContain(`Dashboard!${keyEventCell(1)}`);
    expect(expected).toContain(`Dashboard!${FREE_MEAL_CELL.refeed}`);
  });
});

describe("dashboardSaveRefusals", () => {
  const read = dashboardFromSheet(tabOf(details()), TODAY);
  const ok = { read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: ["Dashboard!B8"], filled: ["Dashboard!B7"] }, otherChanges: 0 };

  it("allows a clean read, cells stored another way and blank contact cells the record fills included", () => {
    expect(dashboardSaveRefusals(ok)).toEqual([]);
  });

  it("refuses each condition on its own", () => {
    expect(dashboardSaveRefusals({ ...ok, hasPlan: false })).toEqual([expect.stringMatching(/no saved plan/)]);
    expect(dashboardSaveRefusals({ ...ok, alreadyManaged: true })).toEqual([expect.stringMatching(/already manages/)]);
    expect(dashboardSaveRefusals({ ...ok, read: { ...read, problems: ["Dashboard!B17 holds a formula"] } })).toEqual([expect.stringMatching(/1 Dashboard details problem\(s\)/)]);
    expect(dashboardSaveRefusals({ ...ok, valid: false })).toEqual([expect.stringMatching(/does not validate/)]);
    expect(dashboardSaveRefusals({ ...ok, diffs: { differ: ["Dashboard!B5"], sameText: [], filled: [] } })).toEqual([expect.stringMatching(/1 Dashboard details cell\(s\) would change/)]);
    expect(dashboardSaveRefusals({ ...ok, otherChanges: 2 })).toEqual([expect.stringMatching(/2 plan field\(s\) outside the Dashboard details/)]);
  });
});
