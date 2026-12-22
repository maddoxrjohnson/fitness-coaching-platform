import { describe, expect, it } from "vitest";
import { CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES, templateCoachingFormulas } from "./client-formulas";
import { type TypedCells, assertClientFileWrites, assertManagedFormulasComplete, buildCellWrites, buildTemplatePrep, preparedTemplateWrites, templateFormulaProblems } from "./sheet-write";

/** The config tab of files made by the superseded Plan-tab pipeline; a client file may not have it. */
const PLAN_TAB = "Plan";
const checkInDay = '=IF(("Monday")="","",("Monday"))';
const writes = { Dashboard: { I5: { formula: checkInDay } }, "High Day": { C21: "Rice", D21: 200, E21: "g" } };
const now = new Date("2026-11-10T09:00:00Z");
/** The master template's tabs with the sheet ids the fakes give them: the two coach tabs, then the nine client tabs. */
const MASTER_TABS = [COACHING_TAB, FOOD_MENU_TAB, ...CLIENT_TABS];
const masterTabIds: Record<string, number> = Object.fromEntries(MASTER_TABS.map((title, i) => [title, 100 + i]));

describe("buildTemplatePrep", () => {
  const prep = buildTemplatePrep(masterTabIds, now);
  const cellWrites = prep.slice(7, -2) as { updateCells: { range: { sheetId: number }; rows: { values: { userEnteredValue?: { formulaValue?: string } }[] }[] } }[];

  it("sets the file's time zone and locale first, in one request", () => {
    expect(prep[0]).toEqual({ updateSpreadsheetProperties: { properties: { timeZone: "Etc/UTC", locale: "en_US" }, fields: "timeZone,locale" } });
  });

  it("then removes the Food Menu dropdowns from every day tab's food cells and salt boxes (C21:C108, P21:P108), with no rule", () => {
    expect(prep.slice(1, 7)).toEqual(["High Day", "Low Day", "Refeed Day"].flatMap((tab) => [
      { setDataValidation: { range: { sheetId: masterTabIds[tab], startRowIndex: 20, endRowIndex: 108, startColumnIndex: 2, endColumnIndex: 3 } } },
      { setDataValidation: { range: { sheetId: masterTabIds[tab], startRowIndex: 20, endRowIndex: 108, startColumnIndex: 15, endColumnIndex: 16 } } },
    ]));
  });

  it("then writes the 316 managed formulas for an empty plan and an empty client, as typed formulas that name no coach-only tab", () => {
    expect(cellWrites).toEqual(buildCellWrites(masterTabIds, preparedTemplateWrites(now)));
    expect(cellWrites).toHaveLength(316);
    const formulas = cellWrites.map((r) => r.updateCells.rows[0].values[0].userEnteredValue?.formulaValue);
    expect(formulas.every((f) => typeof f === "string" && f.startsWith("=") && !/coaching|coach - food menu|#REF!/i.test(f))).toBe(true);
    expect(cellWrites.some((r) => r.updateCells.range.sheetId === masterTabIds[COACHING_TAB] || r.updateCells.range.sheetId === masterTabIds[FOOD_MENU_TAB])).toBe(false);
    expect(new Set(cellWrites.map((r) => r.updateCells.range.sheetId)).size).toBe(7);
  });

  it("deletes the Coaching tab and then the Food Menu tab last, and sends nothing else: no rename, no range clear, no dropdown", () => {
    expect(prep.slice(-2)).toEqual([{ deleteSheet: { sheetId: masterTabIds[COACHING_TAB] } }, { deleteSheet: { sheetId: masterTabIds[FOOD_MENU_TAB] } }]);
    expect(prep).toHaveLength(1 + 6 + 316 + 2);
    expect(prep.map((r) => Object.keys(r).join())).toEqual(["updateSpreadsheetProperties", ...Array(6).fill("setDataValidation"), ...Array(316).fill("updateCells"), "deleteSheet", "deleteSheet"]);
    expect(prep.some((r) => "rule" in ((r.setDataValidation as object | undefined) ?? {}))).toBe(false);
  });

  it("writes the template's own blanks: no check-in day, start date or show date, and today in the file's own time zone, whenever it is made", () => {
    const made = preparedTemplateWrites(now);
    expect(Object.fromEntries(Object.entries(made).map(([tab, cells]) => [tab, Object.keys(cells).sort()]))).toEqual(
      Object.fromEntries([...MANAGED_FORMULA_ADDRESSES].map(([tab, cells]) => [tab, [...cells].sort()])),
    );
    expect(made.Dashboard.I5).toEqual({ formula: '=IF(("")="","",(""))' });
    expect(made.Dashboard.B18).toEqual({ formula: '=IF(("")="","TBD",(""))' });
    expect(made["Daily Tracker"].C3).toEqual({ formula: '=IF(("")="","",(""))' });
    expect(made["Daily Tracker"].I3).toEqual({ formula: '=IF((INT(NOW()+(0)/24))="","",(INT(NOW()+(0)/24)))' });
    expect(preparedTemplateWrites(new Date("2026-07-01T23:30:00Z"))).toEqual(made);
  });

  it("refuses a file that lacks a tab it writes to or deletes", () => {
    const without = (tab: string) => Object.fromEntries(Object.entries(masterTabIds).filter(([title]) => title !== tab));
    expect(() => buildTemplatePrep(without("Logbook"), now)).toThrow('the file has no "Logbook" tab');
    expect(() => buildTemplatePrep(without("Refeed Day"), now)).toThrow('the file has no "Refeed Day" tab');
    expect(() => buildTemplatePrep(without(COACHING_TAB), now)).toThrow('the file has no "Coaching" tab');
    expect(() => buildTemplatePrep(without(FOOD_MENU_TAB), now)).toThrow('the file has no "Coach - Food Menu" tab');
  });
});

describe("templateFormulaProblems", () => {
  const table = templateCoachingFormulas();
  /** The table's own formulas as a file holds them, with `over` changing cells by tab and address (undefined empties one). */
  const typed = (over: TypedCells = {}): TypedCells => {
    const cells: TypedCells = Object.fromEntries(Object.entries(table).map(([tab, formulas]) => [tab, { ...formulas }]));
    for (const [tab, changes] of Object.entries(over)) cells[tab] = { ...cells[tab], ...changes };
    return cells;
  };
  const otherI5 = '=IF(Coaching!$O$10="","-",Coaching!$O$10)';

  it("passes a template whose 358 Coaching-reading cells hold exactly the table's formulas, whatever else it holds", () => {
    expect(Object.values(table).reduce((n, cells) => n + Object.keys(cells).length, 0)).toBe(358);
    expect(templateFormulaProblems(typed())).toEqual([]);
    expect(templateFormulaProblems(typed({ Supplements: { A1: "SUPPLEMENTS", B2: 3, C3: "=SUM(B2:B9)" }, "High Day": { E21: "=IFERROR(INDEX('Coach - Food Menu'!$C:$C,MATCH(C21,'Coach - Food Menu'!$A:$A,0)),\"\")" } }))).toEqual([]);
  });

  it("reports a formula that reads Coaching in a cell the table does not have as unknown, with its text", () => {
    expect(templateFormulaProblems(typed({ Dashboard: { A30: "=Coaching!$B$14" }, Supplements: { D4: "=IF('Coaching'!A1=1,2,3)" } }))).toEqual([
      'Dashboard!A30 is unknown: the template holds "=Coaching!$B$14", which reads Coaching, but the app\'s formula table has no such cell',
      "Supplements!D4 is unknown: the template holds \"=IF('Coaching'!A1=1,2,3)\", which reads Coaching, but the app's formula table has no such cell",
    ]);
  });

  it("matches the tab name whatever its case, since Sheets does", () => {
    expect(templateFormulaProblems(typed({ Logbook: { A1: "=coaching!$M$8", A2: "=COACHING!M8" } })).map((p) => p.split(" is ")[0])).toEqual(["Logbook!A1", "Logbook!A2"]);
  });

  it("does not take a text literal, or a cell of plain text, that mentions Coaching for a reader", () => {
    expect(templateFormulaProblems(typed({ Supplements: { A1: '="Ask on the ""Coaching"" call"', A2: "Coaching!$B$9", A3: "Coaching notes" } }))).toEqual([]);
    // A Coaching cell named inside a literal is an INDIRECT target: it would go blank, not #REF!, under IFERROR.
    expect(templateFormulaProblems(typed({ Supplements: { A1: '=IFERROR(INDIRECT("Coaching!B9"),"")', A2: `=INDIRECT("'coaching'!B9")` } }))).toHaveLength(2);
    // A reference after such a literal is still found.
    expect(templateFormulaProblems(typed({ Supplements: { A1: '="Coaching call"&Coaching!$B$13' } }))).toHaveLength(1);
  });

  it("reports a table cell that holds other text as different, with both texts: another formula, another case of the tab name, or a plain value", () => {
    expect(templateFormulaProblems(typed({ Dashboard: { I5: otherI5 } }))).toEqual([`Dashboard!I5 is different: the template holds ${JSON.stringify(otherI5)} but the app's formula table has ${JSON.stringify(table.Dashboard.I5)}`]);
    expect(templateFormulaProblems(typed({ Logbook: { NH1: "=coaching!$M$8" } }))).toEqual(['Logbook!NH1 is different: the template holds "=coaching!$M$8" but the app\'s formula table has "=Coaching!$M$8"']);
    expect(templateFormulaProblems(typed({ Logbook: { NH1: "Rest" } }))).toEqual(['Logbook!NH1 is different: the template holds "Rest" but the app\'s formula table has "=Coaching!$M$8"']);
  });

  it("accepts a table formula Sheets wrapped as ARRAY_CONSTRAIN(ARRAYFORMULA(x), 1, 1), but no other wrapper", () => {
    const k30 = table["High Day"].K30;
    const wrap = (inner: string, rest = ", 1, 1") => `=ARRAY_CONSTRAIN(ARRAYFORMULA(${inner.slice(1)})${rest})`;
    expect(templateFormulaProblems(typed({ "High Day": { K30: wrap(k30), L96: wrap(table["High Day"].L96, ",1,1") }, Dashboard: { I5: wrap(table.Dashboard.I5) } }))).toEqual([]);
    // Another size, another function, or the wrapper around another formula still differs.
    const other = typed({ "High Day": { K30: wrap(k30, ", 2, 1") }, "Low Day": { K30: `=ARRAYFORMULA(${k30.slice(1)})` }, Dashboard: { I5: wrap(otherI5) } });
    expect(templateFormulaProblems(other).map((p) => p.split(" is ")[0])).toEqual(["Dashboard!I5", "High Day!K30", "Low Day!K30"]);
  });

  it("reports a table cell that is empty as missing, the intra K and L cells that also read the Food Menu included, and a whole tab that was not read", () => {
    expect(templateFormulaProblems(typed({ "High Day": { K30: undefined, L96: "" } }))).toEqual([
      "High Day!K30 is missing: the template holds nothing where the app's formula table has a formula",
      "High Day!L96 is missing: the template holds nothing where the app's formula table has a formula",
    ]);
    const noLogbook = typed();
    delete noLogbook.Logbook;
    expect(templateFormulaProblems(noLogbook)).toHaveLength(7);
  });

  it("lists unknown cells before the table's own, each in the order read", () => {
    expect(templateFormulaProblems(typed({ Dashboard: { I5: otherI5 }, "Food Swaps": { B2: "=Coaching!A1" } })).map((p) => p.split(" is ")[0])).toEqual(["Food Swaps!B2", "Dashboard!I5"]);
  });
});

describe("assertClientFileWrites", () => {
  it("passes writes the app may make", () => {
    expect(() => assertClientFileWrites(writes)).not.toThrow();
  });

  it("refuses writes to coach-only tabs, to a Plan tab, to cells the app may not fill and formulas where none is managed", () => {
    expect(() => assertClientFileWrites({ [COACHING_TAB]: { B5: 1 } })).toThrow(/^cannot build the sheet write: .*coach-only/);
    expect(() => assertClientFileWrites({ [FOOD_MENU_TAB]: { A1: "x" } })).toThrow(/coach-only/);
    expect(() => assertClientFileWrites({ [PLAN_TAB]: { B5: 1800 } })).toThrow(/^cannot build the sheet write: writes to unexpected tab "Plan"$/);
    expect(() => assertClientFileWrites({ "High Day": { A1: "x" } })).toThrow(/not a cell the app may write/);
    expect(() => assertClientFileWrites({ Dashboard: { A1: { formula: "=1" } } })).toThrow(/Dashboard!A1 is not a cell the app may write a formula to/);
  });
});

describe("assertManagedFormulasComplete", () => {
  it("passes writes that hold a formula for every managed cell", () => {
    expect(() => assertManagedFormulasComplete(preparedTemplateWrites(now))).not.toThrow();
  });

  it("refuses writes that leave managed formula cells out, with a count and the first five", () => {
    const made = preparedTemplateWrites(now);
    const without = (tab: string, drop: (address: string) => boolean) => ({ ...made, [tab]: Object.fromEntries(Object.entries(made[tab]).filter(([address]) => !drop(address))) });
    expect(() => assertManagedFormulasComplete(without("Dashboard", (address) => address === "I5"))).toThrow(/^cannot build the sheet write: 1 managed formula cell is not written as a formula: Dashboard!I5$/);
    expect(() => assertManagedFormulasComplete(without("Logbook", () => true))).toThrow(/^cannot build the sheet write: 7 managed formula cells are not written as a formula: Logbook!NH1, Logbook!NH2, Logbook!NH3, Logbook!NH4, Logbook!NH5 and 2 more$/);
    expect(() => assertManagedFormulasComplete(writes)).toThrow(/315 managed formula cells are not written/);
  });
});

describe("buildCellWrites", () => {
  const tabIds = { Dashboard: 7, "High Day": 1 };
  const cell = (sheetId: number, row: number, column: number, value: unknown) => ({
    updateCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: column, endColumnIndex: column + 1 }, rows: [{ values: [value] }], fields: "userEnteredValue,userEnteredFormat.textFormat.link" },
  });

  it("writes one updateCells per cell, by sheet id and in the writes' order, formulas as formulas, numbers as numbers and text as text", () => {
    expect(buildCellWrites(tabIds, writes)).toEqual([
      cell(7, 4, 8, { userEnteredValue: { formulaValue: checkInDay } }),
      cell(1, 20, 2, { userEnteredValue: { stringValue: "Rice" } }),
      cell(1, 20, 3, { userEnteredValue: { numberValue: 200 } }),
      cell(1, 20, 4, { userEnteredValue: { stringValue: "g" } }),
    ]);
  });

  it("keeps text that looks like a formula, a date or a number as text", () => {
    expect(buildCellWrites(tabIds, { "High Day": { C21: "=1+1", C22: "1/4", C23: "200" } })).toEqual([
      cell(1, 20, 2, { userEnteredValue: { stringValue: "=1+1" } }),
      cell(1, 21, 2, { userEnteredValue: { stringValue: "1/4" } }),
      cell(1, 22, 2, { userEnteredValue: { stringValue: "200" } }),
    ]);
  });

  it("sends an empty string as a cell with no value, which clears it", () => {
    expect(buildCellWrites(tabIds, { "High Day": { D21: "" } })).toEqual([cell(1, 20, 3, {})]);
  });

  it("links text that is one address on the cell's own format, and an email in the Dashboard's email cell as mailto:", () => {
    const link = (uri: string) => ({ userEnteredFormat: { textFormat: { link: { uri } } } });
    expect(buildCellWrites({ Supplements: 6, Dashboard: 7 }, { Supplements: { F4: "https://example.com/test", F5: "https://example.com", F6: "See https://example.com/test", A4: "Creatine", B6: "test@example.com" }, Dashboard: { B5: "test@example.com", B6: "test@example.com" } })).toEqual([
      cell(6, 3, 5, { userEnteredValue: { stringValue: "https://example.com/test" }, ...link("https://example.com/test") }),
      cell(6, 4, 5, { userEnteredValue: { stringValue: "https://example.com" }, ...link("https://example.com/") }),
      cell(6, 5, 5, { userEnteredValue: { stringValue: "See https://example.com/test" } }),
      cell(6, 3, 0, { userEnteredValue: { stringValue: "Creatine" } }),
      // B6 is the email cell on the Dashboard only.
      cell(6, 5, 1, { userEnteredValue: { stringValue: "test@example.com" } }),
      // Only B6 is the email cell: an address elsewhere on the Dashboard stays plain text.
      cell(7, 4, 1, { userEnteredValue: { stringValue: "test@example.com" } }),
      cell(7, 5, 1, { userEnteredValue: { stringValue: "test@example.com" }, ...link("mailto:test@example.com") }),
    ]);
  });

  it("clears the link on the cell's own format with every other write, and touches nothing else in the format", () => {
    const built = buildCellWrites(tabIds, { ...writes, "High Day": { C21: "Rice", D21: "", D22: 200 } }) as { updateCells: { rows: { values: Record<string, unknown>[] }[]; fields: string } }[];
    expect(built).toHaveLength(4);
    for (const { updateCells } of built) {
      // The link is in the mask and never in the cell sent, so Sheets clears it; bold, colour, underline and wrap are not in the mask.
      expect(updateCells.fields.split(",")).toEqual(["userEnteredValue", "userEnteredFormat.textFormat.link"]);
      expect(Object.keys(updateCells.rows[0].values[0]).filter((k) => k !== "userEnteredValue")).toEqual([]);
    }
  });

  it("refuses a tab the file does not have", () => {
    expect(() => buildCellWrites({ Dashboard: 7 }, writes)).toThrow('the file has no "High Day" tab');
  });

  it("adds one request per span of rows to show, after the cells, that only clears the hidden flag", () => {
    const ids = { ...tabIds, "Training Plan": 4, Logbook: 5 };
    const rows = [{ tab: "Training Plan", first: 78, last: 89 }, { tab: "Logbook", first: 69, last: 80 }];
    const built = buildCellWrites(ids, writes, rows);
    expect(built.slice(0, -2)).toEqual(buildCellWrites(ids, writes));
    expect(built.slice(-2)).toEqual([
      { updateDimensionProperties: { range: { sheetId: 4, dimension: "ROWS", startIndex: 77, endIndex: 89 }, properties: { hiddenByUser: false }, fields: "hiddenByUser" } },
      { updateDimensionProperties: { range: { sheetId: 5, dimension: "ROWS", startIndex: 68, endIndex: 80 }, properties: { hiddenByUser: false }, fields: "hiddenByUser" } },
    ]);
  });

  it("refuses to show rows on any other tab, rows out of order, or rows of a tab the file lacks", () => {
    expect(() => buildCellWrites(tabIds, {}, [{ tab: "Dashboard", first: 1, last: 2 }])).toThrow("Dashboard rows 1-2 are not rows the app may show");
    expect(() => buildCellWrites({ Logbook: 5 }, {}, [{ tab: "Logbook", first: 80, last: 69 }])).toThrow(/not rows the app may show/);
    expect(() => buildCellWrites({ Logbook: 5 }, {}, [{ tab: "Logbook", first: 0, last: 3 }])).toThrow(/not rows the app may show/);
    expect(() => buildCellWrites(tabIds, {}, [{ tab: "Logbook", first: 69, last: 80 }])).toThrow('the file has no "Logbook" tab');
  });

  it("refuses bad writes before building anything, whatever the tab ids", () => {
    expect(() => buildCellWrites({}, { [COACHING_TAB]: { B5: 1 } })).toThrow(/^cannot build the sheet write: .*coach-only/);
    expect(() => buildCellWrites(tabIds, { "High Day": { C21: "Rice", A1: "x" } })).toThrow(/not a cell the app may write/);
    expect(() => buildCellWrites(tabIds, { "High Day": { D21: Number.NaN } })).toThrow(/^cannot build the sheet write: /);
    expect(() => buildCellWrites({ ...tabIds, [PLAN_TAB]: 9 }, { [PLAN_TAB]: { B5: 1800 } })).toThrow(/unexpected tab "Plan"/);
    expect(() => buildCellWrites(tabIds, { Dashboard: { I5: { formula: "=Coaching!$O$10" } } })).toThrow(/mentions "Coaching" outside a text literal/);
  });
});
