import { describe, expect, it } from "vitest";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Food, buildFoodBank } from "../nutrition/calc";
import { emptyPlan } from "../plan/types";
import { CLIENT_TABS, planToClientFile } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES, templateCoachingFormulas } from "./client-formulas";
import { checkClientFile, clientFileMeta, copyFile, createClientDraft, errorCells, fileStateProblems, hiddenRowProblems, lostReferenceFormulas, prepareClientTemplate, verifyDraft } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { type ClientTab, type TabProtection, protectionProblems, protectionRequests } from "./protection";
import { ALLOW_EXTERNAL_IMAGES_REQUEST } from "./restyle";
import { COACHING_TAB, FOOD_MENU_TAB, type TypedCells, assertClientFileWrites, assertManagedFormulasComplete, buildCellWrites, buildTemplatePrep, preparedTemplateWrites, quoted, templateFormulaProblems } from "./sheet-write";
import { trainingRowsToShow } from "./training-cells";
import { type FakeCell, type FakeSheetFile, appProtectionRule, applyBatchUpdate, copyFakeFile, fakeFileMeta, fakeTabRules, managedFormulaCells, readFakeFile, readGrid, readRowVisibility, renderCell, rowKey } from "./test-grid";

/** The config tab of files made by the superseded Plan-tab pipeline; a client file may not have it. */
const PLAN_TAB = "Plan";
const ids = { coaching: 616937603, foodMenu: 1034445048, dayTabs: [11, 12, 13] };
const checkInDay = '=IF(("Monday")="","",("Monday"))';
const writes = { Dashboard: { I5: { formula: checkInDay } }, "High Day": { C21: "Rice", D21: 200, E21: "g" } };
const now = new Date("2026-11-10T09:00:00Z");
/** The account the fakes' token acts as, which owns every file they make. */
const OWNER = "owner@example.com";
/** A fake file's client tabs with their protection, as `protectionProblems` takes them. */
const protectionOf = (file: FakeSheetFile): TabProtection[] => file.tabs.map((t) => ({ sheetId: t.sheetId, title: t.title, rules: fakeTabRules(t) }));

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

describe("quoted", () => {
  it("doubles apostrophes in a tab name", () => {
    expect(quoted("Coach's Notes")).toBe("'Coach''s Notes'");
  });
});

const FOOD_LOOKUP = `=IFERROR(INDEX(${quoted(FOOD_MENU_TAB)}!$C:$C,MATCH(C21,${quoted(FOOD_MENU_TAB)}!$A:$A,0)),"")`;

/**
 * A fake of the master template: the two coach tabs and the nine client tabs, every cell of `templateCoachingFormulas()`
 * holding the table's formula, a Food Menu lookup and Food Menu dropdowns on the day tabs, some content on the coach
 * tabs, and a time zone and locale that are not the client file's. Only the Food Menu tab has no protection.
 */
function masterFile(): FakeSheetFile {
  const cells = new Map<string, FakeCell>();
  for (const [tab, formulas] of Object.entries(templateCoachingFormulas())) for (const [address, formula] of Object.entries(formulas)) cells.set(`${quoted(tab)}!${address}`, { formula });
  cells.set("'Coaching'!O10", "Monday");
  cells.set("'Coach - Food Menu'!A6", "Rice");
  cells.set("'High Day'!C21", "Rice");
  cells.set("'High Day'!E21", { formula: FOOD_LOOKUP, value: "g" });
  cells.set("'Supplements'!A1", "SUPPLEMENTS");
  const validation = new Map([
    ["'High Day'!C21", `=${quoted(FOOD_MENU_TAB)}!$A$6:$A$21`],
    ["'Low Day'!P27", `=${quoted(FOOD_MENU_TAB)}!$A$98:$A$105`],
    ["'Refeed Day'!C108", `=${quoted(FOOD_MENU_TAB)}!$A$84:$A$93`],
  ]);
  return { timeZone: "America/New_York", locale: "en_GB", tabs: MASTER_TABS.map((title) => ({ sheetId: masterTabIds[title], title, protection: title === FOOD_MENU_TAB ? "none" : "real" })), cells, validation };
}

type DriveOpts = { master?: FakeSheetFile; failBatch?: boolean; failDelete?: boolean; copyBody?: unknown; afterBatch?: (file: FakeSheetFile) => void; owners?: unknown[]; batchError?: string };
/**
 * A fake Google holding whole files: the master template as "master" and each copy made of a file as "copy1", "copy2"
 * and so on, all owned by `OWNER`. It answers metadata and values reads from a file's state, applies a batchUpdate all or nothing (see
 * `applyBatchUpdate`; `afterBatch` then changes the file, to stand for a write Google applied differently), deletes
 * files, and throws on a call or a file it does not know.
 */
function fakeDrive(opts: DriveOpts = {}) {
  const files = new Map<string, FakeSheetFile>([["master", opts.master ?? masterFile()]]);
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    const id = /\/(?:files|spreadsheets)\/([^/:?]+)/.exec(url)?.[1] ?? "";
    const file = files.get(id);
    if (!file) throw new Error(`fake: no file ${id}`);
    if (method === "DELETE") {
      if (opts.failDelete) throw new Error("delete failed");
      files.delete(id);
      return {};
    }
    if (method === "POST" && url.includes("/copy?")) {
      const copy = `copy${files.size}`;
      files.set(copy, copyFakeFile(file));
      return opts.copyBody ?? { id: copy };
    }
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      if (opts.failBatch) throw new Error(opts.batchError ?? "POST batchUpdate -> 500");
      applyBatchUpdate(file, (body as { requests: unknown }).requests);
      opts.afterBatch?.(file);
      return {};
    }
    if (method !== "GET") throw new Error(`fake: unexpected ${method} ${url}`);
    if (url.includes("/permissions")) return { permissions: [{ type: "user", role: "owner", emailAddress: OWNER }] };
    if (url.includes("fields=owners")) return { owners: opts.owners ?? [{ emailAddress: OWNER, me: true }] };
    if (url.includes("values:batchGet")) {
      const query = new URL(url).searchParams;
      return { valueRanges: query.getAll("ranges").map((r) => ({ values: readFakeFile(file, r, query.get("valueRenderOption")) })) };
    }
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => file.hiddenRows?.has(rowKey(tab, row)) ?? false);
    return fakeFileMeta(file, url.includes("includeGridData"));
  };
  return { api, calls, files };
}

describe("prepareClientTemplate", () => {
  const opts = { sourceId: "master", folderId: "folder", name: "Prepared" };
  const batches = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === "POST" && !c.url.includes("/copy?"));
  /** A prepare that must fail: the error, with the checks every failure shares (the copy is deleted last, and the master is untouched). */
  async function refused(drive: ReturnType<typeof fakeDrive>): Promise<Error> {
    const master = copyFakeFile(drive.files.get("master")!);
    const error = await prepareClientTemplate(drive.api, opts, now).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(drive.calls[drive.calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect(drive.calls[drive.calls.length - 1].url).toContain("/copy1");
    expect([...drive.files.keys()]).toEqual(["master"]);
    expect(drive.files.get("master")).toEqual(master);
    return error;
  }
  const masterWith = (change: (file: FakeSheetFile) => void) => {
    const master = masterFile();
    change(master);
    return master;
  };

  it("copies into the private folder, reads the tabs and every client tab as typed, sends one batch and reads the result back", async () => {
    const { api, calls, files } = fakeDrive();
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    // The master's "Allow access" first (it has none here, so the copy gets no extra batch), then the copy.
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(calls[0].url).toContain("/master?fields=properties(importFunctionsExternalUrlAccessAllowed)");
    expect(calls[1]).toMatchObject({ method: "POST", body: { name: "Prepared", parents: ["folder"] } });
    expect(calls[1].url).toContain("/master/copy");

    // Everything before the one batch is a read of the copy: its metadata, then all nine client tabs as typed.
    const batchAt = calls.findIndex((c) => c.url.endsWith("/copy1:batchUpdate"));
    expect(calls.slice(2, batchAt).every((c) => c.method === "GET" && c.url.includes("/copy1"))).toBe(true);
    const readFirst = calls.slice(2, batchAt).filter((c) => c.url.includes("values:batchGet")).flatMap((c) => {
      const query = new URL(c.url).searchParams;
      return query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`);
    });
    expect(readFirst).toEqual(CLIENT_TABS.map((tab) => `FORMULA ${quoted(tab)}`));
    expect(batches(calls)).toHaveLength(1);
    // The template prep, then each client tab's hand-made rule replaced with the app's (the coach tabs' go with the tabs).
    const master = masterFile();
    const clientTabs = protectionOf(master).filter((t) => (CLIENT_TABS as readonly string[]).includes(t.title));
    expect(calls[batchAt].body).toEqual({ requests: [...buildTemplatePrep(masterTabIds, now), ...protectionRequests(clientTabs, OWNER)] });
    expect(protectionRequests(clientTabs, OWNER).map((r) => Object.keys(r)[0])).toEqual(Array(9).fill(["deleteProtectedRange", "addProtectedRange"]).flat());
    expect(calls.filter((c) => c.url.includes("fields=owners")).map((c) => c.url.split("?")[0].split("/").pop())).toEqual(["copy1"]);
    expect(calls.some((c) => c.url.includes("values:batchClear") || c.method === "DELETE")).toBe(false);
    expect(calls.slice(batchAt + 1).every((c) => c.method === "GET")).toBe(true);

    // The copy is now a client-shaped file; the master is as it was.
    const prepared = files.get("copy1")!;
    expect(prepared.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);
    expect(protectionProblems(protectionOf(prepared), OWNER)).toEqual([]);
    expect([prepared.timeZone, prepared.locale]).toEqual(["Etc/UTC", "en_US"]);
    expect([...prepared.validation]).toEqual([]);
    for (const [tab, cells] of Object.entries(preparedTemplateWrites(now))) for (const [address, formula] of Object.entries(cells)) expect(prepared.cells.get(`${quoted(tab)}!${address}`)).toEqual(formula);
    expect([...prepared.cells.values()].some((cell) => typeof cell === "object" && /coaching/i.test(cell.formula))).toBe(false);
    // What only a draft's values replace still shows a lost reference: the intra K and L cells and the Food Menu lookups.
    expect(prepared.cells.get("'High Day'!K30")).toMatchObject({ value: "#REF!" });
    expect(prepared.cells.get("'High Day'!E21")).toMatchObject({ value: "#REF!" });
    expect(files.get("master")).toEqual(masterFile());
  });

  it.each<[string, (file: FakeSheetFile) => void, RegExp]>([
    ["a formula that reads Coaching and is not in the table", (f) => f.cells.set("'Dashboard'!A30", { formula: "=Coaching!$B$14" }), /\(1 problem: Dashboard!A30 is unknown: .*=Coaching!\$B\$14/],
    ["a table cell that holds a different formula", (f) => f.cells.set("'Daily Tracker'!C3", { formula: "=Coaching!$O$11" }), /\(1 problem: Daily Tracker!C3 is different: .*"=Coaching!\$O\$11" .*"=IF\(Coaching!\$O\$11=/],
    ["a table cell that holds no formula", (f) => f.cells.delete("'Refeed Day'!L41"), /\(1 problem: Refeed Day!L41 is missing: /],
  ])("refuses %s before writing anything, and deletes the copy", async (_name, change, message) => {
    const drive = fakeDrive({ master: masterWith(change) });
    const error = await refused(drive);
    expect(error.message).toMatch(/^the template's formulas that read Coaching do not match the app's formula table, so nothing was written /);
    expect(error.message).toMatch(message);
    expect(batches(drive.calls)).toEqual([]);
  });

  it("gives a count and the first forty when many formulas do not match", async () => {
    const drive = fakeDrive({ master: masterWith((f) => { for (let row = 60; row < 102; row++) f.cells.set(`'Dashboard'!A${row}`, { formula: "=Coaching!$B$14" }); }) });
    const { message } = await refused(drive);
    expect(message).toMatch(/\(42 problems: Dashboard!A60 is unknown/);
    expect(message).toContain("Dashboard!A99 ");
    expect(message).not.toContain("Dashboard!A100");
  });

  it("does not take a text literal or plain text that mentions Coaching for a reader", async () => {
    const master = masterWith((f) => {
      f.cells.set("'Supplements'!B2", { formula: '="Ask on the Coaching call"', value: "Ask on the Coaching call" });
      f.cells.set("'Supplements'!B3", "Coaching!$B$9");
    });
    const { api, files } = fakeDrive({ master });
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    expect(files.get("copy1")!.cells.get("'Supplements'!B2")).toEqual(master.cells.get("'Supplements'!B2"));
  });

  it.each([[COACHING_TAB], [FOOD_MENU_TAB], ["Logbook"], ["Food Swaps"]])("refuses a template with no %s tab before reading its cells or writing", async (tab) => {
    const drive = fakeDrive({ master: masterWith((f) => { f.tabs = f.tabs.filter((t) => t.title !== tab); }) });
    expect((await refused(drive)).message).toBe(`the template has no "${tab}" tab`);
    expect(drive.calls.some((c) => c.url.includes("values:batchGet"))).toBe(false);
    expect(batches(drive.calls)).toEqual([]);
  });

  it.each<[string, DriveOpts, RegExp]>([
    ["the locale was not applied", { afterBatch: (f) => { f.locale = "en_GB"; } }, /\(1 problem: the file locale is en_GB, not en_US\)/],
    ["the time zone was not applied", { afterBatch: (f) => { f.timeZone = "America/New_York"; } }, /the file time zone is America\/New_York, not Etc\/UTC/],
    ["a coach tab is still there", { afterBatch: (f) => { f.tabs.push({ sheetId: 9, title: PLAN_TAB }); } }, /unexpected tab "Plan"/],
    ["a managed formula reads back different", { afterBatch: (f) => { f.cells.set("'Dashboard'!I5", { formula: '=IF(("Monday")="","",("Monday"))' }); } }, /\(1 problem: Dashboard!I5 reads back .* but the formula "=IF\(\(\\"\\"\)=\\"\\",\\"\\",\(\\"\\"\)\)" was written\)/],
    ["a managed formula was stored as text", { afterBatch: (f) => { f.cells.set("'Logbook'!NH1", (f.cells.get("'Logbook'!NH1") as { formula: string }).formula); } }, /\(1 problem: Logbook!NH1 holds the formula as text, not as a formula\)/],
    ["a managed cell is empty", { afterBatch: (f) => { f.cells.delete("'Training Plan'!N7"); } }, /Training Plan!N7 must hold a formula the app manages but is empty/],
    ["a tab's protection lists another editor", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Logbook")!.rules![0].editors!.users!.push("someone@example.com"); } }, /\(1 problem: tab "Logbook" lets someone other than the coaching account edit it\)/],
    ["a tab's protection is only a warning", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Dashboard")!.rules![0].warningOnly = true; } }, /\(1 problem: tab "Dashboard" is only warning-protected\)/],
    ["a tab's open cells are not the client's", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Daily Tracker")!.rules![0].unprotectedRanges!.push({ sheetId: masterTabIds["Daily Tracker"], startRowIndex: 0, endRowIndex: 1 }); } }, /\(1 problem: tab "Daily Tracker" leaves rows 1:1 open, which the app does not\)/],
    ["a Food Menu dropdown is left outside the cleared cells", { master: masterWith((f) => { f.validation.set("'High Day'!Q21", `=${quoted(FOOD_MENU_TAB)}!$A$98:$A$105`); }) }, /data validation that reads a missing tab, the Food Menu or a lost reference on "High Day" \(1 cell\): Q21/],
  ])("deletes the copy when the read-back fails: %s", async (_name, driveOpts, message) => {
    const drive = fakeDrive(driveOpts);
    const error = await refused(drive);
    expect(error.message).toMatch(/^the prepared template did not pass its read-back check /);
    expect(error.message).toMatch(message);
    expect(batches(drive.calls)).toHaveLength(1);
  });

  it("sets the protection whatever the master's tabs had: none, or a warning only", async () => {
    const master = masterWith((f) => {
      f.tabs.find((t) => t.title === "Logbook")!.protection = "none";
      f.tabs.find((t) => t.title === "Dashboard")!.protection = "warning";
    });
    const { api, files } = fakeDrive({ master });
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    expect(protectionProblems(protectionOf(files.get("copy1")!), OWNER)).toEqual([]);
  });

  it("does not hold the lost references a draft's values replace against the prepared template", async () => {
    // The master's Food Menu lookup and intra K/L cells show #REF! once the Food Menu is gone; the read-back passes all the same.
    const { api, files } = fakeDrive();
    const id = await prepareClientTemplate(api, opts, now);
    expect([...(await errorCells(api, id))].filter((key) => key.startsWith("High Day!"))).toEqual(["High Day!R21C5=#REF!", ...[30, 41, 52, 63, 74, 85, 96].flatMap((row) => [`High Day!R${row}C11=#REF!`, `High Day!R${row}C12=#REF!`])]);
    expect(files.has(id)).toBe(true);
  });

  it("deletes the copy without writing when the coaching account does not own it", async () => {
    const drive = fakeDrive({ owners: [{ emailAddress: "someone@example.com", me: false }] });
    expect((await refused(drive)).message).toBe("the coaching account does not own the file, so the app cannot set its protection");
    expect(batches(drive.calls)).toEqual([]);
  });

  it("does not let a batch error that echoes the owner's address show it", async () => {
    const drive = fakeDrive({ failBatch: true, batchError: "POST batchUpdate -> 400 invalid editor Owner@Example.com" });
    expect((await refused(drive)).message).toBe("POST batchUpdate -> 400 invalid editor the coaching account");
  });

  it("deletes the copy and rethrows when the batch fails", async () => {
    const drive = fakeDrive({ failBatch: true });
    expect((await refused(drive)).message).toBe("POST batchUpdate -> 500");
  });

  it("names the left-behind copy when the cleanup delete fails too", async () => {
    const { api } = fakeDrive({ failBatch: true, failDelete: true });
    const err = await prepareClientTemplate(api, opts, now).catch((e) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect(err.message).toMatch(/copy1 could not be deleted/);
    expect(err.errors.map((e: Error) => e.message)).toEqual(["POST batchUpdate -> 500", "delete failed"]);
  });

  it("refuses a copy response without a usable id, without calling DELETE", async () => {
    for (const copyBody of [{}, { id: "" }, { id: "master" }]) {
      const { api, calls } = fakeDrive({ copyBody });
      await expect(prepareClientTemplate(api, opts, now)).rejects.toThrow(/no usable file id/);
      expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    }
  });
});

describe("a draft made from the prepared template", () => {
  const food = (name: string, o: Partial<Food> = {}): Food => ({ name, proteinPer100: 0, carbsPer100: 0, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0, gramsPerUnit: null, unitName: null, ...o });
  const bank = buildFoodBank([food("Rice", { carbsPer100: 28, proteinPer100: 2.5 }), food("Carbs from intraworkout", { carbsPer100: 100 })]);
  const seasoning: SeasoningSet = { tspOptions: [{ label: "0", teaspoons: 0 }, { label: "1/4", teaspoons: 0.25 }] };
  const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-11-02", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-11-02", showDate: "2027-05-01", contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
  const plan = emptyPlan();
  plan.targets.high = { ...plan.targets.high, meals: 3, intraOn: true, intraCarbs: 30 };
  plan.meals.high[0].carb1 = { food: "Rice", amount: 200 };
  const planWrites = planToClientFile(plan, bank, seasoning, client, now);

  it("verifies clean once the plan's values and formulas are written: nine tabs, formulas and numbers read back as written, no lost reference", async () => {
    const { api, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    expect([preparedId, draftId]).toEqual(["copy1", "copy2"]);
    expect(await verifyDraft(api, draftId, planWrites, preparedId)).toEqual([]);
    expect(protectionProblems(protectionOf(files.get(draftId)!), OWNER)).toEqual([]);
    const draft = files.get(draftId)!;
    expect(draft.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);
    expect(draft.cells.get("'Dashboard'!I5")).toEqual({ formula: '=IF(("Monday")="","",("Monday"))' });
    expect([draft.cells.get("'High Day'!C21"), draft.cells.get("'High Day'!D21"), draft.cells.get("'High Day'!E21"), draft.cells.get("'High Day'!K30")]).toEqual(["Rice", 200, "g", 0]);
    // The prepared template itself is not changed by the draft.
    expect(files.get(preparedId)!.cells.get("'Dashboard'!I5")).toEqual({ formula: '=IF(("")="","",(""))' });
  });

  it("sends no protection in the draft's batch when the prepared template already has it right", async () => {
    const { api, calls } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const [batch] = calls.filter((c) => c.method === "POST" && c.url.endsWith(`/${draftId}:batchUpdate`));
    expect((batch.body as { requests: Record<string, unknown>[] }).requests.some((r) => Object.keys(r)[0].endsWith("ProtectedRange"))).toBe(false);
  });

  it("puts the protection in the draft's one batch when the prepared template predates it, and verifies clean", async () => {
    const { api, calls, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    // A prepared template made before the app set protection: one hand-made rule per tab, with the client as an editor.
    for (const tab of files.get(preparedId)!.tabs) tab.rules = [{ protectedRangeId: 500 + tab.sheetId, range: { sheetId: tab.sheetId }, editors: { users: [OWNER, "client@example.com"] } }];
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const batches = calls.filter((c) => c.method === "POST" && c.url.endsWith(`/${draftId}:batchUpdate`));
    expect(batches).toHaveLength(1);
    const kinds = (batches[0].body as { requests: Record<string, unknown>[] }).requests.map((r) => Object.keys(r)[0]);
    expect(kinds.filter((k) => k.endsWith("ProtectedRange"))).toEqual(Array(9).fill(["deleteProtectedRange", "addProtectedRange"]).flat());
    expect(kinds.findIndex((k) => k.endsWith("ProtectedRange"))).toBe(kinds.length - 18);
    expect(await verifyDraft(api, draftId, planWrites, preparedId)).toEqual([]);
    expect(protectionProblems(protectionOf(files.get(draftId)!), OWNER)).toEqual([]);
  });

  it("does not verify a draft whose protection is wrong after its batch, naming the tab and never an email", async () => {
    const { api, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const draft = files.get(draftId)!;
    draft.tabs.find((t) => t.title === "Daily Tracker")!.rules![0].editors = { users: [OWNER], groups: ["clients@example.com"], domainUsersCanEdit: true };
    draft.tabs.find((t) => t.title === "Food Swaps")!.rules!.push({ protectedRangeId: 900, range: { sheetId: masterTabIds["Food Swaps"], startRowIndex: 1, endRowIndex: 6 } });
    const problems = await verifyDraft(api, draftId, planWrites, preparedId);
    expect(problems).toEqual(['tab "Daily Tracker" lets a group edit it', 'tab "Daily Tracker" lets everyone in the domain edit it', 'tab "Food Swaps" has 2 protection rules, not one']);
    expect(problems.join(" ")).not.toContain("@");
  });

  describe("with a programme on a weekend block the template hides", () => {
    const weekend = emptyPlan();
    weekend.targets.high = { ...plan.targets.high };
    weekend.meals.high[0].carb1 = { food: "Rice", amount: 200 };
    weekend.training.managed = true;
    weekend.rotation.sat.training = "train";
    weekend.training.days.sat.exercises[0].name = "Test press";
    const writes = planToClientFile(weekend, bank, seasoning, client, now);
    const rows = trainingRowsToShow(weekend);
    /** The master with the rows the real one hides: Saturday's and Sunday's on the Training Plan, Saturday's on the Logbook. */
    const hidingMaster = () => {
      const hidden = [...Array.from({ length: 10 }, (_, i) => [rowKey("Training Plan", 80 + i), rowKey("Training Plan", 93 + i)]).flat(), ...Array.from({ length: 11 }, (_, i) => rowKey("Logbook", 70 + i))];
      return { ...masterFile(), hiddenRows: new Set(hidden) };
    };

    it("shows Saturday's rows in the draft's one batch, leaves Sunday's hidden, and verifies clean", async () => {
      const { api, files, calls } = fakeDrive({ master: hidingMaster() });
      const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
      const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, writes, rows);
      expect(calls.filter((c) => c.method === "POST" && c.url.includes(`/${draftId}:batchUpdate`))).toHaveLength(1);
      expect(await verifyDraft(api, draftId, writes, preparedId, [], rows)).toEqual([]);
      expect([...files.get(draftId)!.hiddenRows!].sort()).toEqual(Array.from({ length: 10 }, (_, i) => rowKey("Training Plan", 93 + i)).sort());
      // The prepared template keeps its hidden rows.
      expect(files.get(preparedId)!.hiddenRows!.size).toBe(31);
    });

    it("does not verify a draft whose rows were not shown, naming the tab and rows only", async () => {
      const { api } = fakeDrive({ master: hidingMaster() });
      const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
      const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, writes);
      expect(await verifyDraft(api, draftId, writes, preparedId, [], rows)).toEqual(["Training Plan rows 78-89 are still hidden", "Logbook rows 69-80 are still hidden"]);
    });
  });

  it("does not verify when only the formulas are written: the Food Menu lookups the values replace still show a lost reference", async () => {
    const { api } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const formulasOnly = preparedTemplateWrites(now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, formulasOnly);
    const problems = await verifyDraft(api, draftId, formulasOnly, preparedId);
    expect(problems).toHaveLength(1 + 14 * 3);
    expect(problems[0]).toBe("High Day!R21C5=#REF! shows an error value the prepared template did not (or a lost reference)");
  });
});

/** A fake Google for one copy: records calls and answers a tab list, the sheet ids by position. */
function fake(opts: { tabs?: string[] } = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    if (url.includes("/copy?")) return { id: "copy1" };
    if (url.includes("fields=owners")) return { owners: [{ emailAddress: OWNER, me: true }] };
    if (method === "GET") {
      const tabs = opts.tabs ?? [COACHING_TAB, FOOD_MENU_TAB, "High Day", "Low Day", "Refeed Day"];
      return { sheets: tabs.map((title, i) => ({ properties: { sheetId: [ids.coaching, ids.foodMenu, ...ids.dayTabs][i] ?? 99, title } })) };
    }
    return {};
  };
  return { api, calls };
}

describe("createClientDraft", () => {
  const opts = { preparedId: "prep", folderId: "folder", name: "Draft" };

  // The copy's tabs, with the ids the fake gives them by position.
  const draftTabs = [PLAN_TAB, "Dashboard", "High Day"];
  const draftTabIds: Record<string, number> = { [PLAN_TAB]: ids.coaching, Dashboard: ids.foodMenu, "High Day": ids.dayTabs[0] };

  it("copies the prepared template, reads its tabs and owner, and writes the cells and protection in one batchUpdate, nothing else", async () => {
    const { api, calls } = fake({ tabs: draftTabs });
    expect(await createClientDraft(api, opts, writes)).toBe("copy1");
    expect(calls.map((c) => c.method + " " + c.url.split("/copy1")[1]?.split("?")[0])).toEqual(["GET undefined", "POST undefined", "GET ", "GET ", "POST :batchUpdate"]);
    expect(calls[0].url).toContain("/prep?fields=properties(importFunctionsExternalUrlAccessAllowed)");
    expect(calls[1].url).toContain("/prep/copy");
    expect(calls[3].url).toContain("drive/v3/files/copy1?supportsAllDrives=true&fields=owners");
    // The fake's tabs have no rules, so each client tab gets the app's; the Plan tab is not a client tab and gets none.
    const unprotected = draftTabs.map((title) => ({ sheetId: draftTabIds[title], title, rules: [] }));
    expect(calls[4].body).toEqual({ requests: [...buildCellWrites(draftTabIds, writes), ...protectionRequests(unprotected, OWNER)] });
    expect(protectionRequests(unprotected, OWNER)).toHaveLength(2);
  });

  it("deletes the copy without writing anything when the copy lacks a written tab", async () => {
    const { api, calls } = fake({ tabs: [PLAN_TAB, "Dashboard"] });
    await expect(createClientDraft(api, opts, writes)).rejects.toThrow('the file has no "High Day" tab');
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "GET", "GET", "DELETE"]);
  });

  it("deletes the copy without writing anything when the writes are refused", async () => {
    const { api, calls } = fake();
    await expect(createClientDraft(api, opts, { [COACHING_TAB]: { B5: 1 } })).rejects.toThrow(/coach-only/);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "DELETE"]);
  });
});

describe("copyFile", () => {
  /** A fake Google with one source file, "src", whose "Allow access" is `allowed`; its copy is `copyBody` (default "copy1"). */
  function fakeCopy(allowed: boolean | undefined, copyBody: unknown = { id: "copy1" }, fail: { batch?: boolean; delete?: boolean } = {}) {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const api: GoogleApi = async (method, url, body) => {
      calls.push({ method, url, body });
      if (method === "GET" && url.includes("/src?fields=properties(importFunctionsExternalUrlAccessAllowed)")) return { properties: allowed === undefined ? {} : { importFunctionsExternalUrlAccessAllowed: allowed } };
      if (method === "POST" && url.includes("/src/copy?")) return copyBody;
      if (method === "POST" && url.endsWith(":batchUpdate")) {
        if (fail.batch) throw new Error("POST batchUpdate -> 500");
        return {};
      }
      if (method === "DELETE" && url.includes("/files/copy1?")) {
        if (fail.delete) throw new Error("delete failed");
        return {};
      }
      throw new Error(`fake: unexpected ${method} ${url}`);
    };
    return { api, calls };
  }

  it("passes the source's \"Allow access\" on to the copy: one batch on the copy, after the copy, that only switches it on", async () => {
    const { api, calls } = fakeCopy(true);
    expect(await copyFile(api, "src", "folder", "Copy")).toBe("copy1");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "POST"]);
    expect(calls[1].url).toContain("/src/copy?");
    expect(calls[2].url).toMatch(/\/spreadsheets\/copy1:batchUpdate$/);
    expect(calls[2].body).toEqual({ requests: [ALLOW_EXTERNAL_IMAGES_REQUEST] });
  });

  it("sends nothing more for a source without it, whether absent or false", async () => {
    for (const allowed of [undefined, false]) {
      const { api, calls } = fakeCopy(allowed);
      expect(await copyFile(api, "src", "folder", "Copy")).toBe("copy1");
      expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    }
  });

  it("deletes the copy and rethrows when switching it on fails, since a throw means no copy was made", async () => {
    const { api, calls } = fakeCopy(true, undefined, { batch: true });
    await expect(copyFile(api, "src", "folder", "Copy")).rejects.toThrow("POST batchUpdate -> 500");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "POST", "DELETE"]);
    expect(calls[3].url).toBe("https://www.googleapis.com/drive/v3/files/copy1?supportsAllDrives=true");
  });

  it("names the left-behind copy when the cleanup delete fails too", async () => {
    const { api } = fakeCopy(true, undefined, { batch: true, delete: true });
    const err = await copyFile(api, "src", "folder", "Copy").catch((e) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect(err.message).toMatch(/copy1 could not be deleted; delete it by hand/);
    expect(err.errors.map((e: Error) => e.message)).toEqual(["POST batchUpdate -> 500", "delete failed"]);
  });

  it("still refuses a copy response without a usable id, before switching anything on", async () => {
    for (const copyBody of [{}, { id: "" }, { id: "src" }]) {
      const { api, calls } = fakeCopy(true, copyBody);
      await expect(copyFile(api, "src", "folder", "Copy")).rejects.toThrow(/no usable file id/);
      expect(calls.some((c) => c.url.includes(":batchUpdate"))).toBe(false);
    }
  });
});

const tabs = ["Dashboard", "Daily Tracker", "High Day", "Low Day", "Training Plan", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];
const back: Record<string, FakeCell> = { "'Dashboard'!I5": { formula: checkInDay }, "'High Day'!C21": "Rice", "'High Day'!D21": 200, "'High Day'!E21": "g" };
type Over = {
  titles?: string[]; unprotected?: string; warnOnly?: boolean; timeZone?: string; locale?: string; noLocale?: boolean; shown?: unknown[][]; preparedShown?: unknown[][];
  back?: Record<string, FakeCell>; permissions?: unknown[]; rules?: Record<string, unknown>;
};
/**
 * A fake Google holding one client file (and, under "/prep/", the prepared template): `back` is what its cells hold,
 * by key, answered by render option (a formula cell gives its text for FORMULA and a computed stand-in otherwise);
 * `shown`/`preparedShown` are what every whole-tab read shows. Each client tab has the app's protection (see
 * `appProtectionRule`), owned by `OWNER`, unless `unprotected` or `warnOnly` say otherwise.
 */
const fakeFile = (over: Over = {}): GoogleApi => async (_m, url) => {
  if (url.includes("/permissions")) return { permissions: over.permissions ?? [{ type: "user", role: "owner", emailAddress: OWNER }] };
  if (url.includes("fields=owners")) return { owners: [{ emailAddress: OWNER, me: true }] };
  if (!url.includes("values:batchGet")) {
    return {
      properties: { timeZone: over.timeZone ?? "Etc/UTC", ...(over.noLocale ? {} : { locale: over.locale ?? "en_US" }) },
      sheets: (over.titles ?? tabs).map((title, i) => ({
        properties: { sheetId: i, title },
        protectedRanges: title === over.unprotected ? [] : [{ ...(tabs.includes(title) ? appProtectionRule({ sheetId: i, title: title as ClientTab }, OWNER) : { range: { sheetId: i } }), warningOnly: over.warnOnly }],
        ...(url.includes("includeGridData") && title === "High Day" ? over.rules : {}),
      })),
    };
  }
  const query = new URL(url).searchParams;
  const render = query.get("valueRenderOption");
  return {
    valueRanges: query.getAll("ranges").map((r) => {
      if (!r.includes("!")) return { values: (url.includes("/prep/") ? over.preparedShown : over.shown) ?? [] };
      return { values: readGrid(r, (k) => renderCell((over.back ?? back)[k], render)) };
    }),
  };
};
/** Wraps a fake so the values reads it gets are listed as "<render> <range>", and its metadata reads counted. */
function spied(api: GoogleApi) {
  const asked: string[] = [];
  const seen = { metaReads: 0 };
  const spy: GoogleApi = async (m, url, body) => {
    if (url.includes("values:batchGet")) {
      const query = new URL(url).searchParams;
      asked.push(...query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`));
    } else if (!url.includes("/permissions") && !url.includes("fields=owners")) seen.metaReads++;
    return api(m, url, body);
  };
  return { spy, asked, seen };
}

describe("verifyDraft", () => {
  const verify = (over: Over = {}) => verifyDraft(fakeFile(over), "x", writes, "prep", ["bot@example.com"]);

  it("passes when the tabs, protection, time zone, locale, read-back and sharing all match", async () => {
    expect(await verify()).toEqual([]);
  });

  it("reports an extra Food Menu, a Plan tab, a missing client tab, an unprotected tab and a wrong read-back", async () => {
    expect(await verify({ titles: [...tabs.slice(0, 8), PLAN_TAB, FOOD_MENU_TAB], unprotected: "High Day", back: { ...back, "'High Day'!D21": 201 } })).toEqual([
      'missing tab "Food Swaps"',
      'unexpected tab "Plan"',
      `unexpected tab "${FOOD_MENU_TAB}"`,
      'tab "High Day" is not protected',
      "High Day!D21 reads back 201 but 200 was written",
    ]);
  });

  it("reads each tab with value cells back as one range, catches a value that landed in the wrong cell, and reads a tab with only formulas back as typed", async () => {
    const { spy, asked } = spied(fakeFile({ back: { ...back, "'High Day'!D21": undefined, "'High Day'!D22": 200 } }));
    const problems = await verifyDraft(spy, "x", writes, "prep", ["bot@example.com"]);
    expect(problems).toEqual([`High Day!D21 reads back "" but 200 was written`]);
    // High Day was sent no formula, so it is read once, as values; the Dashboard was sent only a formula, so it is read as values and as typed.
    expect(asked.filter((r) => r.includes("!"))).toEqual(["UNFORMATTED_VALUE 'Dashboard'!I5:I5", "UNFORMATTED_VALUE 'High Day'!C21:E21", "FORMULA 'Dashboard'!I5:I5"]);
  });

  it("reports warning-only protection, a wrong time zone and a wrong or missing locale", async () => {
    expect(await verify({ warnOnly: true, timeZone: "America/New_York", locale: "de_DE" })).toEqual([
      "the file time zone is America/New_York, not Etc/UTC",
      "the file locale is de_DE, not en_US",
      ...tabs.map((t) => `tab "${t}" is only warning-protected`),
    ]);
    expect(await verify({ noLocale: true })).toEqual(["the file locale is undefined, not en_US"]);
  });

  it("refuses a Plan tab and reads nothing on it", async () => {
    const { spy, asked } = spied(fakeFile({ titles: [...tabs, PLAN_TAB] }));
    expect(await verifyDraft(spy, "x", writes, "prep", ["bot@example.com"])).toEqual(['unexpected tab "Plan"']);
    expect(asked.filter((r) => r.includes("'Plan'!"))).toEqual([]);
  });

  it("reports a formula that reads back different from the one written, or not at all", async () => {
    expect(await verify({ back: { ...back, "'Dashboard'!I5": { formula: '=IF(("Tuesday")="","",("Tuesday"))' } } })).toEqual([
      `Dashboard!I5 reads back ${JSON.stringify('=IF(("Tuesday")="","",("Tuesday"))')} but the formula ${JSON.stringify(checkInDay)} was written`,
    ]);
    // The formula's result typed in as a value, and an empty cell.
    expect(await verify({ back: { ...back, "'Dashboard'!I5": "Monday" } })).toEqual([`Dashboard!I5 reads back "Monday" but the formula ${JSON.stringify(checkInDay)} was written`]);
    expect(await verify({ back: { ...back, "'Dashboard'!I5": undefined } })).toEqual([`Dashboard!I5 reads back undefined but the formula ${JSON.stringify(checkInDay)} was written`]);
  });

  it("reports validation and conditional formats that read the Food Menu, a missing tab or a lost reference, and leaves good ones", async () => {
    const rule = (value: string) => ({ dataValidation: { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: value }] } } });
    const rules = {
      data: [{ startRow: 20, startColumn: 2, rowData: [{ values: [rule(`=${quoted(FOOD_MENU_TAB)}!$A$6:$A$21`)] }, { values: [rule("=Supplements!A1:A3")] }, { values: [rule("=#REF!")] }, { values: [rule("='Gone'!A1:A3")] }] }],
      conditionalFormats: [{ ranges: [{ sheetId: 2, startRowIndex: 0, endRowIndex: 1 }], booleanRule: { condition: { values: [{ userEnteredValue: '=INDIRECT("Coaching!A1")>0' }] } } }],
    };
    expect(await verify({ rules })).toEqual([
      'data validation that reads a missing tab, the Food Menu or a lost reference on "High Day" (3 cells): C21, C23, C24',
      'conditional format 1 on "High Day" (1:1) reads a missing tab, the Food Menu or a lost reference',
    ]);
  });

  it("ignores error values the prepared template already showed and flags new ones", async () => {
    const known = [["ok", "#N/A"]];
    expect(await verify({ shown: known, preparedShown: known })).toEqual([]);
    const fresh = await verify({ shown: [["ok", "#N/A", "#VALUE!"]], preparedShown: known });
    expect(fresh).toHaveLength(tabs.length);
    expect(fresh[0]).toContain("R1C3=#VALUE!");
  });

  it("flags #REF! even where the prepared template already showed an error in that cell", async () => {
    const problems = await verify({ shown: [["#REF!"]], preparedShown: [["#N/A"]] });
    expect(problems).toHaveLength(tabs.length);
    expect(problems[0]).toContain("R1C1=#REF!");
  });

  it("flags a file shared with anyone but the owner and the allowed accounts", async () => {
    expect(await verify({ permissions: [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "user", role: "writer", emailAddress: "bot@example.com" }] })).toEqual([]);
    expect(await verify({ permissions: [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "anyone", role: "reader" }, { type: "user", role: "writer", emailAddress: "client@example.com" }] })).toEqual([
      "the file is shared with anyone (reader)",
      "the file is shared with client@example.com (writer)",
    ]);
  });
});

describe("checkClientFile", () => {
  const baseline = { errors: new Set<string>(), from: "the sheet before" };
  // A day tab gets formulas and plain values side by side.
  const mixed = { "High Day": { C3: { formula: "=3" }, C21: "Rice", C22: "=1+1", D21: 200 } };
  const held: Record<string, FakeCell> = { "'High Day'!C3": { formula: "=3" }, "'High Day'!C21": "Rice", "'High Day'!C22": "=1+1", "'High Day'!D21": 200 };

  it("reads the metadata once, the values once and, as typed, every written cell of a tab that was sent formulas", async () => {
    const { spy, asked, seen } = spied(fakeFile({ back: held }));
    expect(await checkClientFile(spy, "x", mixed, baseline, { owner: OWNER })).toEqual([]);
    expect(seen.metaReads).toBe(1);
    expect(asked.filter((r) => r.includes("!"))).toEqual(["UNFORMATTED_VALUE 'High Day'!C3:D22", "FORMULA 'High Day'!C3:D22"]);
  });

  it("reports a formula that was stored as text: it reads back as typed like the formula, but its value is its own text", async () => {
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!C3": "=3" } }), "x", mixed, baseline, { owner: OWNER })).toEqual(["High Day!C3 holds the formula as text, not as a formula"]);
  });

  it("reports a plain value that reads back as a formula, even one that shows the value written, but not text that was written starting with =", async () => {
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!C21": { formula: '="Rice"', value: "Rice" } } }), "x", mixed, baseline, { owner: OWNER })).toEqual([
      `High Day!C21 reads back the formula ${JSON.stringify('="Rice"')} but the plain value "Rice" was written`,
    ]);
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!D21": { formula: "=100+100", value: 200 } } }), "x", mixed, baseline, { owner: OWNER })).toEqual([
      'High Day!D21 reads back the formula "=100+100" but the plain value 200 was written',
    ]);
  });

  it("does not ask for a formula cell's computed value to match anything", async () => {
    // D21's formula sits inside the value cells' range (C21:E21): the values read shows its stand-in, which is not compared.
    const writes = { "High Day": { C21: "Rice", D21: { formula: "=2" }, E21: "g" } };
    const cells: Record<string, FakeCell> = { "'High Day'!C21": "Rice", "'High Day'!D21": { formula: "=2" }, "'High Day'!E21": "g" };
    expect(await checkClientFile(fakeFile({ back: cells }), "x", writes, baseline, { owner: OWNER })).toEqual([]);
  });

});

describe("hiddenRowProblems", () => {
  const rows = [{ tab: "Training Plan", first: 78, last: 89 }, { tab: "Logbook", first: 69, last: 80 }];
  const answering = (answer: unknown) => {
    const urls: string[] = [];
    const api: GoogleApi = async (_method, url) => (urls.push(url), answer);
    return { api, urls };
  };

  it("makes no call when there are no rows to check", async () => {
    const { api, urls } = answering({});
    expect(await hiddenRowProblems(api, "file", [])).toEqual([]);
    expect(urls).toEqual([]);
  });

  it("asks once, for column A of each span and row properties only, and passes when every row is shown", async () => {
    const urls: string[] = [];
    const api: GoogleApi = async (_method, url) => (urls.push(url), readRowVisibility(url, () => false));
    expect(await hiddenRowProblems(api, "file", rows)).toEqual([]);
    expect(urls).toHaveLength(1);
    const query = new URL(urls[0]).searchParams;
    expect(query.getAll("ranges")).toEqual(["'Training Plan'!A78:A89", "'Logbook'!A69:A80"]);
    expect(query.get("fields")).toBe("sheets(properties(title),data(startRow,rowMetadata(hiddenByUser)))");
  });

  it("reports a span with one hidden row, and no other", async () => {
    const api: GoogleApi = async (_method, url) => readRowVisibility(url, (tab, row) => tab === "Logbook" && row === 80);
    expect(await hiddenRowProblems(api, "file", rows)).toEqual(["Logbook rows 69-80 are still hidden"]);
  });

  it("does not pass a span the read says nothing or too little about", async () => {
    const short = { sheets: [{ properties: { title: "Training Plan" }, data: [{ startRow: 77, rowMetadata: Array.from({ length: 11 }, () => ({})) }] }] };
    expect(await hiddenRowProblems(answering(short).api, "file", rows)).toEqual([
      "Training Plan rows 78-89: the read did not say whether they are shown",
      "Logbook rows 69-80: the read did not say whether they are shown",
    ]);
    expect(await hiddenRowProblems(answering({}).api, "file", rows)).toHaveLength(2);
  });
});

describe("clientFileMeta", () => {
  it("gives the titles, the sheet ids by title, each tab's protection and conditional formats, and the metadata problems from one read", async () => {
    const { spy, asked, seen } = spied(fakeFile({ titles: [...tabs, COACHING_TAB], unprotected: COACHING_TAB }));
    const meta = await clientFileMeta(spy, "x");
    expect(meta).toEqual({
      titles: [...tabs, COACHING_TAB],
      tabIds: Object.fromEntries([...tabs, COACHING_TAB].map((t, i) => [t, i])),
      protection: [...tabs, COACHING_TAB].map((title, i) => ({ sheetId: i, title, rules: title === COACHING_TAB ? [] : [{ ...appProtectionRule({ sheetId: i, title: title as ClientTab }, OWNER), warningOnly: undefined }] })),
      conditionalFormats: Object.fromEntries([...tabs, COACHING_TAB].map((t) => [t, []])),
      problems: ['unexpected tab "Coaching"'],
    });
    expect(seen.metaReads).toBe(1);
    expect(asked).toEqual([]);
  });

  it("asks for each rule's id, range, warning flag, editors, open ranges and description, and the conditional formats, and refuses nothing for protection", async () => {
    const urls: string[] = [];
    const api: GoogleApi = async (m, url, body) => (urls.push(url), fakeFile({ unprotected: "Logbook", warnOnly: true })(m, url, body));
    expect((await clientFileMeta(api, "x")).problems).toEqual([]);
    expect(new URL(urls[0]).searchParams.get("fields")).toBe("properties(timeZone,locale),sheets(properties(sheetId,title,hidden),protectedRanges(protectedRangeId,range,namedRangeId,warningOnly,editors,unprotectedRanges,description),conditionalFormats)");
  });
});

describe("fileStateProblems", () => {
  const managed = Object.fromEntries(managedFormulaCells());

  it("passes a file with the nine client tabs and a formula in every managed cell, reading each tab that has them as typed, once", async () => {
    const { spy, asked, seen } = spied(fakeFile({ back: managed }));
    expect(await fileStateProblems(spy, "x")).toEqual([]);
    expect(seen.metaReads).toBe(1);
    expect(asked).toEqual(["'Dashboard'!A2:AB53", "'Daily Tracker'!A3:J421", "'High Day'!C1:Z96", "'Low Day'!C1:Z96", "'Refeed Day'!C1:Z96", "'Training Plan'!A1:N92", "'Logbook'!NH1:NH7"].map((r) => `FORMULA ${r}`));
  });

  it("uses metadata the caller has already read", async () => {
    const { spy, seen } = spied(fakeFile({ back: managed }));
    const meta = await clientFileMeta(spy, "x");
    expect(await fileStateProblems(spy, "x", { meta })).toEqual([]);
    expect(seen.metaReads).toBe(1);
  });

  it("reports each managed cell that is empty or holds a plain value, without quoting it", async () => {
    expect(await fileStateProblems(fakeFile({ back: { ...managed, "'Dashboard'!I5": "Monday", "'Daily Tracker'!J13": 0, "'Training Plan'!N7": undefined, "'Logbook'!NH1": "" } }), "x")).toEqual([
      "Dashboard!I5 must hold a formula the app manages but holds a plain value",
      "Daily Tracker!J13 must hold a formula the app manages but holds a plain value",
      "Training Plan!N7 must hold a formula the app manages but is empty",
      "Logbook!NH1 must hold a formula the app manages but is empty",
    ]);
  });

  it("refuses a Plan tab, and skips the managed cells of a tab the file lacks", async () => {
    const { spy, asked } = spied(fakeFile({ titles: [...tabs.filter((t) => t !== "Logbook"), PLAN_TAB], back: managed }));
    expect(await fileStateProblems(spy, "x")).toEqual(['missing tab "Logbook"', 'unexpected tab "Plan"']);
    expect(asked.some((r) => r.includes("'Logbook'") || r.includes("'Plan'"))).toBe(false);
  });

});

describe("errorCells", () => {
  it("keys errors by tab, position and error, and quotes tab names with apostrophes", async () => {
    const asked: string[] = [];
    const a: GoogleApi = async (_m, url) => {
      if (!url.includes("values:batchGet")) return { sheets: [{ properties: { sheetId: 1, title: COACHING_TAB } }, { properties: { sheetId: 2, title: "Coach's Notes" } }] };
      asked.push(...[...url.matchAll(/ranges=([^&]+)/g)].map((m) => decodeURIComponent(m[1])));
      return { valueRanges: [{ values: [["x", "#N/A"]] }, { values: [] }] };
    };
    expect([...(await errorCells(a, "id"))]).toEqual(["Coaching!R1C2=#N/A"]);
    expect(asked).toEqual(["'Coaching'", "'Coach''s Notes'"]);
  });

  it("reads no metadata when the tab titles are passed in", async () => {
    const urls: string[] = [];
    const a: GoogleApi = async (_m, url) => {
      urls.push(url);
      return { valueRanges: [{ values: [["#DIV/0!"]] }, { values: [] }] };
    };
    expect([...(await errorCells(a, "id", ["Dashboard", "Logbook"]))]).toEqual(["Dashboard!R1C1=#DIV/0!"]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("values:batchGet");
  });

  it("counts only a whole-cell error value, not free text that starts like one", async () => {
    const a: GoogleApi = async (_m, url) => {
      if (!url.includes("values:batchGet")) return { sheets: [{ properties: { sheetId: 1, title: PLAN_TAB } }] };
      return { valueRanges: [{ values: [["#N/A this week", "#N/A", "#REF! fixed"]] }] };
    };
    expect([...(await errorCells(a, "id"))]).toEqual(["Plan!R1C2=#N/A"]);
  });
});

describe("lostReferenceFormulas", () => {
  it("names each formula that holds #REF! outside a text literal, by address only, reading each tab whole as typed", async () => {
    const cells: Record<string, FakeCell> = {
      "'Dashboard'!B2": { formula: '=IFERROR(#REF!+1,"")', value: "" },
      "'Dashboard'!B3": { formula: '=IF(A1="","#REF! is fine in text",A1)' },
      "'Dashboard'!B4": "#REF! typed as text",
      "'Low Day'!K30": { formula: "=SUM(#REF!)", value: "#REF!" },
    };
    const asked: string[] = [];
    const api: GoogleApi = async (_m, url) => {
      const query = new URL(url).searchParams;
      asked.push(...query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`));
      return { valueRanges: query.getAll("ranges").map((r) => ({ values: readGrid(`${r}!A1:L40`, (k) => renderCell(cells[k], query.get("valueRenderOption"))) })) };
    };
    expect(await lostReferenceFormulas(api, "x", ["Dashboard", "Low Day"])).toEqual([
      "Dashboard!B2 holds a formula with a lost reference (#REF!)",
      "Low Day!K30 holds a formula with a lost reference (#REF!)",
    ]);
    expect(asked).toEqual(["FORMULA 'Dashboard'", "FORMULA 'Low Day'"]);
  });
});
