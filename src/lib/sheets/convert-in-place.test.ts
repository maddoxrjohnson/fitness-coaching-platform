import { describe, expect, it } from "vitest";
import { type ConversionInput, type SheetFormulasMeta, conversionFindings, conversionInputFrom, formulaRefs, rectA1, refsFoodMenu } from "./convert-in-place";
import { fakeConversionWrites, fakeFileMeta, fakeHandBuiltFile } from "./test-grid";
import { SUPPLEMENT_CELL_ADDRESSES } from "./supplement-cells";
import { DAY_NOTES_CELL_ADDRESSES } from "./day-notes-cells";
import { STANDARD_TEXTS_CELL_ADDRESSES } from "./standard-texts-cells";
import { DASHBOARD_CELL_ADDRESSES } from "./dashboard-cells";

const FM = "'Coach - Food Menu'";
const now = new Date("2026-11-10T09:00:00Z");
const WEEKS = Array.from({ length: 52 }, (_, i) => i + 1);

/** The dry run's input for the fake hand-built file (see `fakeHandBuiltFile`) and writes that convert it. */
function file(over: Partial<ConversionInput> = {}): ConversionInput {
  return { ...conversionInputFrom(fakeFileMeta(fakeHandBuiltFile(), true, true) as SheetFormulasMeta, fakeConversionWrites(now), WEEKS), ...over };
}
/** The same input with formulas added to (or, as undefined, removed from) its tabs. */
function withFormulas(extra: Record<string, Record<string, string | undefined>>, over: Partial<ConversionInput> = {}): ConversionInput {
  const base = file(over);
  const formulas = { ...base.formulas };
  for (const [tab, cells] of Object.entries(extra)) {
    formulas[tab] = { ...formulas[tab] };
    for (const [cell, formula] of Object.entries(cells)) {
      if (formula === undefined) delete formulas[tab][cell];
      else formulas[tab][cell] = formula;
    }
  }
  return { ...base, formulas };
}

describe("formula references", () => {
  it("reads cells, ranges, anchors, whole columns and rows, with or without a sheet", () => {
    const refs = formulaRefs(`=SUM(A1:B2)+$C$3+Coaching!D:D+'Daily Tracker'!5:5+${FM}!A2:A+'It''s'!z9`);
    expect(refs.map((r) => [r.sheet, rectA1(r.rect)])).toEqual([
      [null, "A1:B2"],
      [null, "C3"],
      ["Coaching", "D:D"],
      ["Daily Tracker", "5:5"],
      ["Coach - Food Menu", "A2:A"],
      ["It's", "Z9"],
    ]);
  });
  it("reads a range whose end repeats the sheet as one range", () => {
    expect(formulaRefs("=SUM(Coaching!A17:Coaching!E70)").map((r) => [r.sheet, rectA1(r.rect)])).toEqual([["Coaching", "A17:E70"]]);
    expect(formulaRefs("=SUM('Low Day'!$A$1:'Low Day'!B2)").map((r) => [r.sheet, rectA1(r.rect)])).toEqual([["Low Day", "A1:B2"]]);
  });
  it("skips string literals and function names", () => {
    expect(formulaRefs(`=LOG10(A1)+ATAN2(1,2)+LEN("B2 and Coaching!C3")`).map((r) => rectA1(r.rect))).toEqual(["A1"]);
  });
  it("finds the Food Menu quoted, in any case, and inside INDIRECT text", () => {
    expect(refsFoodMenu("='coach - food menu'!A1")).toBe(true);
    expect(refsFoodMenu(`=INDIRECT("${FM}!A"&ROW())`)).toBe(true);
    expect(refsFoodMenu("=Coaching!A1")).toBe(false);
  });
});

describe("conversion findings", () => {
  it("passes a file the conversion handles, and counts what it replaces", () => {
    const f = conversionFindings(file());
    expect(f.blockers).toEqual([]);
    expect(f.warnings).toEqual([
      'the file time zone is not Etc/UTC and will be set to it; "today" in the app\'s formulas carries the client\'s own offset',
      "the file locale is not en_US and will be set to it, so dates, numbers and currency without a format of their own may show differently",
    ]);
    expect(f.warnings.join(" ")).not.toMatch(/London|en_GB/);
    // 358 template formulas read Coaching (42 of them, the intra K and L cells, read the Food Menu too), plus one food lookup.
    expect(f.summary).toEqual({ tabs: 11, formulas: 359, foodMenuFormulas: 43, foodMenuFormulasReplaced: 43, coachingReaders: 358, coachingReadersReplaced: 358, writtenCells: 316 + 42 + 3, formulasOverwritten: 359, timeZoneIsUtc: false, localeIsEnUs: false });
    expect(conversionFindings(file({ timeZone: "Etc/UTC", locale: "en_US" }))).toMatchObject({ warnings: [], summary: { timeZoneIsUtc: true, localeIsEnUs: true } });
  });

  it("blocks on a missing or extra tab, an old Plan tab among them, naming an unknown tab by position only", () => {
    const base = file();
    const locked = [{ warningOnly: false }];
    const tabs = [...base.tabs.filter((t) => t.title !== "Logbook"), { title: "Plan", sheetId: 90, hidden: false, protectedRanges: locked }, { title: "Notes for someone", sheetId: 91, hidden: false, protectedRanges: locked }];
    expect(conversionFindings({ ...base, tabs }).blockers).toEqual([
      'missing client tab "Logbook"',
      'unexpected "Plan": the converted file may hold only the client tabs',
      "unexpected tab #12: the converted file may hold only the client tabs",
    ]);
    const noCoach = conversionFindings({ ...base, tabs: base.tabs.filter((t) => t.title !== "Coaching" && t.title !== "Coach - Food Menu") }).blockers;
    expect(noCoach.slice(0, 2)).toEqual(['there is no "Coaching" tab to delete: the file is not a hand-built client sheet', 'there is no "Coach - Food Menu" tab to delete: the file is not a hand-built client sheet']);
  });

  it("blocks on Food Menu lookups the app does not write over, on the tabs that stay only", () => {
    const f = conversionFindings(withFormulas({ "Low Day": { H21: `=${FM}!B2`, H22: `=${FM}!B3` }, Coaching: { D20: `=${FM}!A1` }, "Coach - Food Menu": { B2: "=A2*2" } }));
    expect(f.blockers).toEqual(['formulas that read the Food Menu (deleted) and are not written over on "Low Day" (2 cells): H21, H22']);
    expect(f.summary).toMatchObject({ formulas: 361, foodMenuFormulas: 45, foodMenuFormulasReplaced: 43 });
  });

  it("caps the addresses it lists", () => {
    const cells = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`H${21 + i}`, `=${FM}!B2`]));
    expect(conversionFindings(withFormulas({ "Low Day": cells })).blockers[0]).toMatch(/\(12 cells\): H21, H22, .*, H30 and 2 more$/);
  });

  it("blocks on a formula that reads Coaching in a cell the app's table does not have, by reference or in text, in any case", () => {
    const f = conversionFindings(withFormulas({
      Dashboard: { A1: "=Coaching!I20", A2: "=SUM('COACHING'!$D:$D)", A3: '=INDIRECT("Coaching!F"&ROW())', A4: '=LEN("Coaching call Friday")' },
      Supplements: { C9: "=OFFSET(coaching!A18,1,0)" },
    }));
    expect(f.blockers).toEqual([
      'formulas that read "Coaching" (deleted) in cells the app\'s formula table does not have on "Dashboard" (3 cells): A1, A2, A3',
      'formulas that read "Coaching" (deleted) in cells the app\'s formula table does not have on "Supplements" (1 cell): C9',
    ]);
    expect(f.summary).toMatchObject({ coachingReaders: 362, coachingReadersReplaced: 358 });
    // Only addresses: a client's formula may hold typed text.
    expect(f.blockers.join(" ")).not.toMatch(/I20|ROW\(\)/);
  });

  it("blocks on a cell of the table that holds another formula or none, saying only where", () => {
    const f = conversionFindings(withFormulas({ Dashboard: { I5: '=IF(Coaching!$O$10="","Sunday",Coaching!$O$10)', B18: undefined }, "Daily Tracker": { J13: "=I13-150" } }));
    expect(f.blockers).toEqual([
      'formulas the app would replace that differ from the template\'s, so the app\'s formula would be built from the wrong original on "Dashboard" (1 cell): I5',
      'formulas the app would replace that differ from the template\'s, so the app\'s formula would be built from the wrong original on "Daily Tracker" (1 cell): J13',
      'cells with no formula where the template has one that reads "Coaching", which the app would write a formula over on "Dashboard" (1 cell): B18',
    ]);
    expect(f.blockers.join(" ")).not.toContain("Sunday");
  });

  it("blocks on a value written over a formula that is not a Food Menu lookup", () => {
    const f = conversionFindings(withFormulas({ "High Day": { D21: "=C3*40" } }));
    expect(f.blockers).toEqual(['the app would write a value over formulas that are not Food Menu lookups on "High Day" (1 cell): D21']);
  });

  it("blocks when the Coaching cells the app's formulas stand in for do not hold the template's formulas or week numbers", () => {
    const f = conversionFindings(withFormulas({ Coaching: { B11: "=ROUND(B9/B10,0)", S10: undefined, F20: "='Daily Tracker'!$E$29" } }, { weekNumbers: [1, 2, 4, ...WEEKS.slice(3, 50), "51"] }));
    expect(f.blockers).toEqual([
      'cells on "Coaching" that the app\'s formulas stand in for do not hold the template\'s formula (3 cells): S10, B11, F20',
      'the week numbers on "Coaching" are not 1 to 52, as the app\'s formulas write them (3 cells): A20, A68, A69',
    ]);
  });

  it("blocks on writes outside the client-file rules, or that leave a managed formula out", () => {
    const writes = fakeConversionWrites(now);
    const dashboard = Object.fromEntries(Object.entries(writes.Dashboard).filter(([cell]) => cell !== "I5"));
    const f = conversionFindings(file({ writes: { ...writes, Dashboard: dashboard, Coaching: { B5: 1800 }, "Food Swaps": { A1: 1 } } }));
    expect(f.blockers.slice(0, 3)).toEqual([
      'writes to coach-only tab "Coaching"',
      'writes to unexpected tab "Food Swaps"',
      "the app's writes leave out 1 of the formula cells it manages (first: Dashboard!I5)",
    ]);
  });

  it("blocks on a supplement list written only in part, and passes one written whole", () => {
    const writes = fakeConversionWrites(now);
    const whole = Object.fromEntries([...SUPPLEMENT_CELL_ADDRESSES].map((address) => [address, ""]));
    expect(conversionFindings(file({ writes: { ...writes, Supplements: whole } })).blockers).toEqual([]);
    const part = Object.fromEntries(Object.entries(whole).filter(([address]) => address !== "A4"));
    expect(conversionFindings(file({ writes: { ...writes, Supplements: part } })).blockers).toEqual([
      "the app's writes hold the supplement list only in part: 1 of its cells are left out (first: Supplements!A4)",
    ]);
  });

  it("blocks on day notes written only in part, and passes them written whole", () => {
    const writes = fakeConversionWrites(now);
    const notes = Object.fromEntries([...DAY_NOTES_CELL_ADDRESSES].map((address) => [address, ""]));
    const whole = { ...writes, "High Day": { ...writes["High Day"], ...notes }, "Low Day": { ...writes["Low Day"], ...notes }, "Refeed Day": { ...writes["Refeed Day"], ...notes } };
    expect(conversionFindings(file({ writes: whole })).blockers).toEqual([]);
    // The Low Day tab's notes are left out: the other two tabs' are not enough.
    const part = { ...whole, "Low Day": writes["Low Day"] };
    expect(conversionFindings(file({ writes: part })).blockers).toEqual([
      "the app's writes hold the day-tab notes and water only in part: 17 of their cells are left out (first: Low Day!M11)",
    ]);
  });

  it("blocks on Dashboard details written only in part, and passes them written whole", () => {
    const writes = fakeConversionWrites(now);
    const details = Object.fromEntries([...DASHBOARD_CELL_ADDRESSES].map((address) => [address, ""]));
    const whole = { ...writes, Dashboard: { ...writes.Dashboard, ...details } };
    expect(conversionFindings(file({ writes: whole })).blockers).toEqual([]);
    const rest = Object.fromEntries(Object.entries(whole.Dashboard).filter(([address]) => address !== "B8"));
    expect(conversionFindings(file({ writes: { ...whole, Dashboard: rest } })).blockers).toEqual([
      "the app's writes hold the Dashboard details only in part: 1 of their cells are left out (first: Dashboard!B8)",
    ]);
  });

  it("blocks on standard texts written only in part, and passes them written whole", () => {
    const writes = fakeConversionWrites(now);
    const whole = { ...writes };
    for (const [tab, addresses] of STANDARD_TEXTS_CELL_ADDRESSES) whole[tab] = { ...writes[tab], ...Object.fromEntries([...addresses].map((address) => [address, ""])) };
    expect(conversionFindings(file({ writes: whole })).blockers).toEqual([]);
    // The Daily Tracker's boxes are left out: the Dashboard's and the day tabs' are not enough.
    expect(conversionFindings(file({ writes: { ...whole, "Daily Tracker": writes["Daily Tracker"] } })).blockers).toEqual([
      "the app's writes hold the standard texts only in part: 3 of their cells are left out (first: Daily Tracker!L7)",
    ]);
  });

  it("checks validation, conditional formats and named ranges on the tabs that stay", () => {
    const base = file();
    const f = conversionFindings({
      ...base,
      validations: {
        ...base.validations,
        Coaching: { O14: [`=${FM}!A2:A9`], B9: ["=$I$18:$I$20"] },
        "Daily Tracker": { C5: [`=${FM}!A2:A9`], C6: ["=Coaching!$A$18:$A$20"], C7: ['=INDIRECT("Coaching!A1:A3")'], C8: ['=INDIRECT("B1:B3")'], C9: ["=Supplements!A1:A3"] },
      },
      conditionalFormats: {
        // A conditional format reads another tab only through INDIRECT.
        Dashboard: [{ ranges: [{ c1: 1, r1: 1, c2: 3, r2: 9 }], formulas: ['=INDIRECT("Coaching!I"&ROW())>0'] }, { ranges: [{ c1: 1, r1: 1, c2: 1, r2: 1 }], formulas: ['=INDIRECT("B"&ROW())>0'] }, { ranges: [{ c1: 2, r1: 2, c2: 2, r2: 9 }], formulas: ["=$B2>0"] }],
        Coaching: [{ ranges: [{ c1: 9, r1: 18, c2: 23, r2: 69 }], formulas: [`=COUNTIF(${FM}!A:A,I18)>0`] }],
      },
      namedRanges: [{ tab: "Coach - Food Menu", rect: { c1: 1, r1: 2, c2: 1, r2: Infinity } }, { tab: "Coaching", rect: { c1: 12, r1: 12, c2: 12, r2: 12 } }, { tab: "Dashboard", rect: { c1: 1, r1: 18, c2: 1, r2: 69 } }],
    });
    expect(f.blockers).toEqual([
      'data validation that reads the Food Menu or "Coaching" (both deleted) on "Daily Tracker" (3 cells): C5, C6, C7',
      'conditional format 1 on "Dashboard" (A1:C9) reads the Food Menu or "Coaching" (both deleted)',
      'a named range points at A2:A on "Coach - Food Menu", which is deleted',
      'a named range points at L12 on "Coaching", which is deleted',
    ]);
    expect(f.warnings).toContain('data validation whose references cannot be checked (INDIRECT or OFFSET) on "Daily Tracker" (1 cell): C8');
    expect(f.warnings).toContain('conditional format 2 on "Dashboard" (A1) has references that cannot be checked (INDIRECT or OFFSET)');
  });

  it("does not block on the day-tab dropdowns the conversion removes (food cells and salt boxes)", () => {
    const base = file();
    const f = conversionFindings({
      ...base,
      validations: {
        "High Day": { C21: [`=${FM}!$A$6:$A$21`], C108: [`=${FM}!$A$6:$A$21`], P27: [`=${FM}!$A$98:$A$105`], D21: [`=${FM}!$A$6:$A$21`], C109: [`=${FM}!$A$6:$A$21`] },
        "Refeed Day": { P105: [`=${FM}!$A$98:$A$105`] },
        Dashboard: { C21: [`=${FM}!$A$6:$A$21`] },
      },
    });
    expect(f.blockers).toEqual([
      'data validation that reads the Food Menu or "Coaching" (both deleted) on "High Day" (2 cells): D21, C109',
      'data validation that reads the Food Menu or "Coaching" (both deleted) on "Dashboard" (1 cell): C21',
    ]);
  });

  it("blocks array formulas that may spill on a tab the app writes, and warns elsewhere; the deleted tabs do not count", () => {
    const f = conversionFindings(withFormulas(
      { Coaching: { Z1: "=ARRAYFORMULA(A18:A69*2)" }, "High Day": { Y1: "={1,2}", Y2: "=vstack(A1,A2)" }, Supplements: { A9: "=sort(B2:B9)", A10: '="{not an array}"' } },
      { sources: [{ kind: "pivot table", on: "Coaching", reads: { tab: "Coaching", rect: { c1: 1, r1: 1, c2: 3, r2: 5 } } }, { kind: "pivot table", on: "Logbook", reads: { tab: "Logbook", rect: { c1: 1, r1: 1, c2: 3, r2: 5 } } }] },
    ));
    expect(f.blockers).toEqual([
      'array formulas that may spill into a cell the app writes on "High Day" (2 cells): Y1, Y2',
      'a pivot table on "Logbook" reads A1:C5 on "Logbook" and fills cells from its anchor, which may land in a cell the app writes',
    ]);
    expect(f.warnings).toContain('array formulas that may spill (only their first cell is seen) on "Supplements" (1 cell): A9');
  });

  it("blocks charts, pivot tables and tables that read a deleted tab, and structured references", () => {
    const f = conversionFindings(withFormulas(
      { Supplements: { A9: "=SUM(Table1[Amount])", A10: "=SUM(B1:B9)" } },
      {
        sources: [
          { kind: "chart", on: "Dashboard", reads: { tab: "Coach - Food Menu", rect: { c1: 1, r1: 1, c2: 2, r2: 9 } } },
          { kind: "pivot table", on: "Supplements", reads: { tab: "Coaching", rect: { c1: 9, r1: 18, c2: 9, r2: 20 } } },
          { kind: "table", on: "Coaching", reads: { tab: "Coaching", rect: { c1: 12, r1: 12, c2: 13, r2: 13 } } },
          { kind: "chart", on: "Coach - Food Menu", reads: { tab: "Coach - Food Menu", rect: { c1: 1, r1: 1, c2: 1, r2: 1 } } },
          { kind: "chart", on: "Dashboard", reads: { tab: "Dashboard", rect: { c1: 27, r1: 1, c2: 28, r2: 53 } } },
        ],
      },
    ));
    expect(f.blockers).toEqual([
      'formulas with a structured table reference, which cannot be checked on "Supplements" (1 cell): A9',
      'a chart on "Dashboard" reads A1:B9 on "Coach - Food Menu", which is deleted',
      'a pivot table on "Supplements" reads I18:I20 on "Coaching", which is deleted',
    ]);
  });

  it("blocks on INDIRECT whose text names a deleted tab without a reference, which no read-back would see", () => {
    const base = withFormulas({
      Supplements: {
        A9: '=IFERROR(INDIRECT(ADDRESS(9,2,1,TRUE,"Coaching")),"")',
        A10: '=IFERROR(INDIRECT("coaching"&"!B9"),"")',
        A11: `=IFERROR(INDIRECT("'Coach - Food Menu'"&"!B9"),"")`,
        A12: '=IF(B1="Coaching call","x",INDIRECT("B"&2))',
        A13: '=LEN("Coaching")',
      },
    });
    const f = conversionFindings({
      ...base,
      validations: { ...base.validations, "Daily Tracker": { C5: ['=INDIRECT("Coaching"&"!A1:A3")'] } },
      conditionalFormats: { Logbook: [{ ranges: [{ c1: 1, r1: 1, c2: 2, r2: 9 }], formulas: ['=INDIRECT("Coach - Food Menu"&"!A1")>0'] }] },
    });
    expect(f.blockers).toEqual([
      'formulas that use INDIRECT with text naming "Coaching" or the Food Menu (both deleted) on "Supplements" (4 cells): A9, A10, A11, A12',
      'data validation that reads the Food Menu or "Coaching" (both deleted) on "Daily Tracker" (1 cell): C5',
      'conditional format 1 on "Logbook" (A1:B9) reads the Food Menu or "Coaching" (both deleted)',
    ]);
  });

  it("blocks when a tab that stays has no real lock, as Update sheet would; the deleted tabs need none", () => {
    const base = file();
    const tabs = base.tabs.map((t) => (t.title === "Logbook" ? { ...t, protectedRanges: [{ warningOnly: true }] } : t.title === "Coaching" || t.title === "Dashboard" ? { ...t, protectedRanges: [] } : t));
    expect(conversionFindings({ ...base, tabs }).blockers).toEqual([
      'tab "Dashboard" has no real protection yet; protect it, then convert (Update sheet then sets the app\'s)',
      'tab "Logbook" is only warning-protected; protect it, then convert (Update sheet then sets the app\'s)',
    ]);
  });

  it("warns on references it cannot check", () => {
    const f = conversionFindings(withFormulas({ Supplements: { A9: '=INDIRECT("B"&2)', A10: "=OFFSET(B2,1,0)", A11: `=OFFSET(${FM}!A1,1,0)` } }, { timeZone: "Etc/UTC", locale: "en_US" }));
    expect(f.blockers).toEqual(['formulas that read the Food Menu (deleted) and are not written over on "Supplements" (1 cell): A11']);
    expect(f.warnings).toEqual(['formulas whose references cannot be checked (INDIRECT, or OFFSET on the Food Menu) on "Supplements" (2 cells): A9, A11']);
  });
});

describe("conversion input from a spreadsheets.get response", () => {
  it("places cells by the block offsets and keeps only formulas and range rules", () => {
    const input = conversionInputFrom(
      {
        properties: { timeZone: "Etc/UTC", locale: "en_GB" },
        namedRanges: [{ range: { sheetId: 7, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 } }],
        sheets: [
          {
            properties: { sheetId: 7, title: "Coach - Food Menu", hidden: true },
            data: [{ startRow: 2, startColumn: 1, rowData: [{ values: [{}, { userEnteredValue: { formulaValue: "=A1" } }] }, { values: [{ dataValidation: { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: "Coaching!A1:A3" }] } } }] }] }],
          },
          {
            properties: { sheetId: 3, title: "Dashboard" },
            protectedRanges: [{ warningOnly: true }, {}],
            charts: [{ spec: { title: "t", basicChart: { domains: [{ domain: { sourceRange: { sources: [{ sheetId: 7, startRowIndex: 0, endRowIndex: 5, startColumnIndex: 0, endColumnIndex: 1 }] } } }] } } }],
            tables: [{ range: { sheetId: 3, startRowIndex: 10, endRowIndex: 12, startColumnIndex: 0, endColumnIndex: 2 } }],
            conditionalFormats: [{ ranges: [{ sheetId: 3, startRowIndex: 0, endRowIndex: 9, startColumnIndex: 0, endColumnIndex: 3 }], booleanRule: { condition: { values: [{ userEnteredValue: "=A1>0" }, { userEnteredValue: "5" }] } } }],
            data: [{ rowData: [{ values: [{ dataValidation: { condition: { type: "ONE_OF_LIST", values: [{ userEnteredValue: "High" }] } } }, { pivotTable: { source: { sheetId: 7, startRowIndex: 0, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 4 } } }] }] }],
          },
        ],
      },
      {},
      [1, 2],
    );
    expect(input.formulas).toEqual({ "Coach - Food Menu": { C3: "=A1" }, Dashboard: {} });
    expect(input.validations).toEqual({ "Coach - Food Menu": { B4: ["=Coaching!A1:A3"] }, Dashboard: {} });
    expect(input.conditionalFormats.Dashboard).toEqual([{ ranges: [{ r1: 1, r2: 9, c1: 1, c2: 3 }], formulas: ["=A1>0"] }]);
    expect(input.namedRanges).toEqual([{ tab: "Coach - Food Menu", rect: { r1: 2, r2: Infinity, c1: 1, c2: 1 } }]);
    expect(input.tabs[1]).toEqual({ title: "Dashboard", sheetId: 3, hidden: false, protectedRanges: [{ warningOnly: true }, { warningOnly: false }] });
    expect(input.weekNumbers).toEqual([1, 2]);
    expect(input.locale).toBe("en_GB");
    expect(input.sources.map((s) => `${s.kind} on ${s.on} reads ${s.reads.tab}!${rectA1(s.reads.rect)}`)).toEqual([
      "pivot table on Dashboard reads Coach - Food Menu!A1:D3",
      "chart on Dashboard reads Coach - Food Menu!A1:A5",
      "table on Dashboard reads Dashboard!A11:B12",
    ]);
  });
});
