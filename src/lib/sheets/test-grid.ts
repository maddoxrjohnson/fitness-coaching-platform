import { CLIENT_TABS, type ClientFileWrites } from "./client-file";
import { COACHING_LOG_FIRST_ROW, COACHING_LOG_WEEKS, MANAGED_FORMULA_ADDRESSES, coachingAssumedFormulas, templateCoachingFormulas } from "./client-formulas";
import { DAY_TAB, intraRow } from "./day-tab-cells";
import { CLIENT_PROTECTION, CLIENT_PROTECTION_DESCRIPTION, type ClientTab, type GridRange, type ProtectedRange } from "./protection";
import { CELL_WRITE_FIELDS, COACHING_TAB, FOOD_MENU_TAB, cellIndex, gridRange, preparedTemplateWrites, quoted } from "./sheet-write";

/** Test helper: what a fake Google holds in one cell: a number or text, or a formula with (optionally) the value it computes to. */
export type FakeCell = string | number | { formula: string; value?: unknown } | undefined;

/** Test helper: what a fake Google shows as a formula cell's computed value when the test gave none. */
export const COMPUTED = "(computed)";

/**
 * Test helper for fake Googles: what a values read returns for a stored cell under a `valueRenderOption`. With
 * FORMULA a formula cell gives its formula text; with any other option it gives its computed value (`COMPUTED` if
 * none was set), never the `{ formula }` object. A plain value reads the same under every option.
 */
export function renderCell(stored: unknown, render: string | null): unknown {
  if (typeof stored !== "object" || stored === null || !("formula" in stored)) return stored;
  if (render === "FORMULA") return stored.formula;
  return "value" in stored ? stored.value : COMPUTED;
}

/** Test helper: a placeholder formula in every cell the app manages (`MANAGED_FORMULA_ADDRESSES`), by key ("'Tab'!B5"), as a client file holds before an update. */
export function managedFormulaCells(): Map<string, FakeCell> {
  return new Map([...MANAGED_FORMULA_ADDRESSES].flatMap(([tab, cells]) => [...cells].map((address): [string, FakeCell] => [`${quoted(tab)}!${address}`, { formula: '=""' }])));
}

/** Test helper: the A1 name of a zero-based column and row. */
function a1(column: number, row: number): string {
  let name = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return `${name}${row + 1}`;
}

/**
 * Test helper for fake Googles: answers a values read of `range` ("'Tab'!A1" or "'Tab'!A1:C9") from `cell`, which
 * gives a value by single-cell key ("'Tab'!B5") or undefined. Trailing empty rows and cells are left out, as Sheets does.
 */
export function readGrid(range: string, cell: (key: string) => unknown): unknown[][] {
  const m = /^(.*)!([A-Z]+\d+)(?::([A-Z]+\d+))?$/.exec(range);
  if (!m) return [];
  const from = cellIndex(m[2]);
  const to = cellIndex(m[3] ?? m[2]);
  const rows: unknown[][] = [];
  for (let r = from.row; r <= to.row; r++) {
    const row: unknown[] = [];
    for (let c = from.column; c <= to.column; c++) row.push(cell(`${m[1]}!${a1(c, r)}`) ?? "");
    while (row.length > 0 && row[row.length - 1] === "") row.pop();
    rows.push(row);
  }
  while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop();
  return rows;
}

/** Test helper: the key of one row of a tab in a fake's set of hidden rows, e.g. "'Logbook'!70". */
export const rowKey = (tab: string, row: number) => `${quoted(tab)}!${row}`;

/**
 * Test helper for fake Googles: the rows (1-based) a request shows, when it is an `updateDimensionProperties` as
 * `buildCellWrites` builds it (whole rows, `hiddenByUser` false and nothing else); undefined for any other kind of
 * request. Throws on an `updateDimensionProperties` of another shape, since the app must never hide or resize a row.
 */
export function shownRowsOf(request: Record<string, unknown>, titleOf: (sheetId: number) => string | undefined): { tab: string; rows: number[] } | undefined {
  const u = request.updateDimensionProperties as { range?: { sheetId: number; dimension?: string; startIndex: number; endIndex: number }; properties?: Record<string, unknown>; fields?: string } | undefined;
  if (!u) return undefined;
  const tab = u.range ? titleOf(u.range.sheetId) : undefined;
  if (Object.keys(request).length !== 1 || !u.range || u.range.dimension !== "ROWS" || u.fields !== "hiddenByUser" || JSON.stringify(u.properties) !== '{"hiddenByUser":false}' || tab === undefined) throw new Error("fake: expected updateDimensionProperties only to show whole rows of a known tab");
  return { tab, rows: Array.from({ length: u.range.endIndex - u.range.startIndex }, (_, i) => u.range!.startIndex + i + 1) };
}

/**
 * Test helper for fake Googles: answers the row-visibility read of `hiddenRowProblems` (a `spreadsheets.get` whose
 * `ranges` are column A of some rows and whose field mask asks for `rowMetadata`): one sheet per range, with a
 * `hiddenByUser` flag for each row `hidden` says is hidden.
 */
export function readRowVisibility(url: string, hidden: (tab: string, row: number) => boolean): unknown {
  return {
    sheets: new URL(url).searchParams.getAll("ranges").map((range) => {
      const m = /^'(.*)'!A(\d+):A(\d+)$/.exec(range);
      if (!m) throw new Error(`fake: not a row-visibility range: ${range}`);
      const [title, first, last] = [m[1].replace(/''/g, "'"), Number(m[2]), Number(m[3])];
      return { properties: { title }, data: [{ startRow: first - 1, rowMetadata: Array.from({ length: last - first + 1 }, (_, i) => (hidden(title, first + i) ? { hiddenByUser: true } : {})) }] };
    }),
  };
}

/**
 * Test helper for fake Googles: applies a `spreadsheets.batchUpdate` made of single-cell `updateCells` requests and
 * requests that show rows (as `buildCellWrites` builds them). `titleOf` names the tab with a sheet id; `set` gets
 * each cell by key ("'Tab'!B5") with its number or text, `{ formula }` for a cell sent as a formula, or undefined for
 * a cell sent with no value (a clear); `show` gets each row a request shows (see `shownRowsOf`). A link on a text
 * cell's format is checked for shape only and not passed on, so a flow test through this fake never sees links (see
 * `buildCellWrites`' own tests). Throws on anything else.
 */
export function applyCellWrites(
  requests: unknown,
  titleOf: (sheetId: number) => string | undefined,
  set: (key: string, value: string | number | { formula: string } | undefined) => void,
  show: (tab: string, row: number) => void = () => {},
): void {
  type Entered = { numberValue?: number; stringValue?: string; formulaValue?: string };
  type UpdateCells = { range: { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number }; rows?: { values: { userEnteredValue?: Entered; userEnteredFormat?: { textFormat?: { link?: { uri?: unknown } } } }[] }[]; fields?: string };
  for (const request of requests as { updateCells?: UpdateCells }[]) {
    const shown = shownRowsOf(request, titleOf);
    if (shown) {
      for (const row of shown.rows) show(shown.tab, row);
      continue;
    }
    const u = request.updateCells;
    if (!u || Object.keys(request).length !== 1) throw new Error(`fake: not an updateCells request: ${Object.keys(request).join(", ")}`);
    const { range, rows } = u;
    const title = titleOf(range.sheetId);
    if (title === undefined) throw new Error(`fake: no tab with sheet id ${range.sheetId}`);
    if (u.fields !== CELL_WRITE_FIELDS || range.endRowIndex !== range.startRowIndex + 1 || range.endColumnIndex !== range.startColumnIndex + 1 || rows?.length !== 1 || rows[0].values.length !== 1) throw new Error("fake: expected one cell per updateCells, with the app's cell write mask");
    const { userEnteredValue: v, userEnteredFormat: format, ...rest } = rows[0].values[0];
    if (v && Object.keys(v).length !== 1) throw new Error("fake: expected one kind of value in userEnteredValue");
    // The only format a cell write may carry: a link on text the app writes (see `writtenLink`).
    if (Object.keys(rest).length > 0 || (format !== undefined && (v?.stringValue === undefined || JSON.stringify(Object.keys(format)) !== '["textFormat"]' || JSON.stringify(Object.keys(format.textFormat ?? {})) !== '["link"]' || typeof format.textFormat?.link?.uri !== "string" || Object.keys(format.textFormat.link).length !== 1))) throw new Error("fake: expected a cell write to carry a value and at most a link on its text");
    set(`${quoted(title)}!${a1(range.startColumnIndex, range.startRowIndex)}`, v?.formulaValue !== undefined ? { formula: v.formulaValue } : (v?.numberValue ?? v?.stringValue));
  }
}

/**
 * Test helper: one tab of a fake spreadsheet file. `rules` are its protection rules as the metadata read returns them;
 * without `rules`, `protection` says what one rule it has (a real one on the whole tab, editable by nobody listed,
 * unless given), as a hand-made file might.
 */
export type FakeTab = { sheetId: number; title: string; protection?: "real" | "warning" | "none"; rules?: ProtectedRange[] };

/** Test helper: the protection rules of a fake tab, made from `protection` when it has no `rules`. Rule ids are the sheet id times 10 plus one. */
export function fakeTabRules(tab: FakeTab): ProtectedRange[] {
  if (tab.rules) return tab.rules;
  if (tab.protection === "none") return [];
  return [{ protectedRangeId: tab.sheetId * 10 + 1, range: { sheetId: tab.sheetId }, warningOnly: tab.protection === "warning" }];
}

/** Test helper: the one rule the app sets on a client tab, as `protectionRequests` builds it for `owner`, with the id `id`. */
export function appProtectionRule(tab: { sheetId: number; title: ClientTab }, owner: string, id = tab.sheetId * 10 + 2): ProtectedRange {
  return {
    protectedRangeId: id,
    range: { sheetId: tab.sheetId },
    description: CLIENT_PROTECTION_DESCRIPTION,
    warningOnly: false,
    editors: { users: [owner], domainUsersCanEdit: false },
    unprotectedRanges: CLIENT_PROTECTION[tab.title].map((a1) => gridRange(tab.sheetId, a1)),
  };
}

/** Test helper: a GridRange as Google returns it, with every 0 (sheet id or index) left out. */
const asGoogleReturns = (r: GridRange): GridRange => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== 0)) as GridRange;

/** Test helper: a protection rule as the metadata read returns it (see `asGoogleReturns`). */
export function asReadBack(rule: ProtectedRange): ProtectedRange {
  return { ...rule, ...(rule.range ? { range: asGoogleReturns(rule.range) } : {}), ...(rule.unprotectedRanges ? { unprotectedRanges: rule.unprotectedRanges.map(asGoogleReturns) } : {}) };
}

/**
 * Test helper for fake Googles: applies one `deleteProtectedRange` or `addProtectedRange` request to `tabs`, giving
 * each fake tab its own `rules` (see `fakeTabRules`) first. An added rule gets the next free id and is stored as sent,
 * so a read-back sees exactly what was written. Returns false for any other kind of request, and throws on a delete
 * of a rule no tab has or an add to a tab the file lacks, as Google refuses those.
 */
export function applyProtectionRequest(tabs: FakeTab[], request: Record<string, unknown>): boolean {
  if ("deleteProtectedRange" in request) {
    const { protectedRangeId } = request.deleteProtectedRange as { protectedRangeId: number };
    const tab = tabs.find((t) => fakeTabRules(t).some((r) => r.protectedRangeId === protectedRangeId));
    if (!tab) throw new Error(`fake: no protected range ${protectedRangeId} to delete`);
    tab.rules = fakeTabRules(tab).filter((r) => r.protectedRangeId !== protectedRangeId);
    return true;
  }
  if ("addProtectedRange" in request) {
    const { protectedRange } = request.addProtectedRange as { protectedRange: ProtectedRange };
    const tab = tabs.find((t) => t.sheetId === (protectedRange.range?.sheetId ?? 0));
    if (!tab) throw new Error(`fake: no tab with sheet id ${protectedRange.range?.sheetId} to protect`);
    const id = Math.max(0, ...tabs.flatMap((t) => fakeTabRules(t).map((r) => r.protectedRangeId ?? 0))) + 1;
    tab.rules = [...fakeTabRules(tab), { ...structuredClone(protectedRange), protectedRangeId: id }];
    return true;
  }
  return false;
}

/**
 * Test helper: a whole fake spreadsheet file, for fake Googles that hold more than one (a template and its copies):
 * its properties, its tabs, its cells by key ("'Tab'!B5") and its data validation by key (each rule as the range
 * formula a dropdown lists from), and the rows it hides by `rowKey` (none unless given).
 */
export type FakeSheetFile = { timeZone: string; locale?: string; tabs: FakeTab[]; cells: Map<string, FakeCell>; validation: Map<string, string>; hiddenRows?: Set<string> };

/** Test helper: a copy of a fake file that shares nothing with it, as a Drive copy is its own file. */
export function copyFakeFile(file: FakeSheetFile): FakeSheetFile {
  return { ...file, tabs: file.tabs.map((t) => ({ ...t, ...(t.rules ? { rules: structuredClone(t.rules) } : {}) })), cells: new Map(file.cells), validation: new Map(file.validation), ...(file.hiddenRows ? { hiddenRows: new Set(file.hiddenRows) } : {}) };
}

/**
 * Test helper: what a metadata read of a fake file returns; with `rules`, each tab's data validation as grid data too
 * (what `referenceCheck` reads); with `formulas` as well, each formula cell's text beside it (what the conversion's
 * dry run reads), never a plain value.
 */
export function fakeFileMeta(file: FakeSheetFile, rules = false, formulas = false): unknown {
  return {
    properties: { timeZone: file.timeZone, ...(file.locale === undefined ? {} : { locale: file.locale }) },
    sheets: file.tabs.map((tab) => {
      const prefix = `${quoted(tab.title)}!`;
      const held = new Map<string, { userEnteredValue?: { formulaValue: string }; dataValidation?: unknown }>();
      const at = (key: string) => held.get(key) ?? held.set(key, {}).get(key)!;
      for (const [key, rule] of file.validation) if (key.startsWith(prefix)) at(key).dataValidation = { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: rule }] } };
      if (formulas) for (const [key, cell] of file.cells) if (key.startsWith(prefix) && typeof cell === "object") at(key).userEnteredValue = { formulaValue: cell.formula };
      const data = [...held].map(([key, values]) => {
        const { row, column } = cellIndex(key.slice(prefix.length));
        return { startRow: row, startColumn: column, rowData: [{ values: [values] }] };
      });
      return {
        properties: { sheetId: tab.sheetId, title: tab.title },
        protectedRanges: fakeTabRules(tab).map(asReadBack),
        ...(rules ? { data } : {}),
      };
    }),
  };
}

/** Test helper: a Food Menu lookup as the template's day tabs hold it beside a food cell. */
export const FAKE_FOOD_LOOKUP = `=IFERROR(INDEX(${quoted(FOOD_MENU_TAB)}!$C:$C,MATCH(C21,${quoted(FOOD_MENU_TAB)}!$A:$A,0)),"")`;

/**
 * Test helper: a fake of a hand-built client sheet (the master template's shape, as a client's file): the nine client
 * tabs then the two coach tabs, every cell of `templateCoachingFormulas()` holding the table's formula, the Coaching
 * cells the app's formulas stand in for (`coachingAssumedFormulas()`, week numbers 1 to 52 in A18:A69), a Food Menu
 * lookup and Food Menu dropdowns on the day tabs, some coach-only content, and a time zone and locale that are not
 * the client file's. Only the Food Menu tab has no protection. Sheet ids start at 100, in tab order.
 */
export function fakeHandBuiltFile(): FakeSheetFile {
  const cells = new Map<string, FakeCell>();
  for (const [tab, formulas] of Object.entries(templateCoachingFormulas())) for (const [address, formula] of Object.entries(formulas)) cells.set(`${quoted(tab)}!${address}`, { formula });
  for (const [address, formula] of Object.entries(coachingAssumedFormulas())) cells.set(`'Coaching'!${address}`, { formula, value: "" });
  for (let week = 0; week < COACHING_LOG_WEEKS; week++) cells.set(`'Coaching'!A${COACHING_LOG_FIRST_ROW + week}`, week + 1);
  cells.set("'Coaching'!O10", "Monday");
  cells.set("'Coaching'!D18", "Cut");
  cells.set("'Coaching'!T18", "coach note");
  cells.set("'Coaching'!L12", 120);
  cells.set("'Coach - Food Menu'!A6", "Rice");
  cells.set("'High Day'!C21", "Rice");
  cells.set("'High Day'!E21", { formula: FAKE_FOOD_LOOKUP, value: "g" });
  cells.set("'Supplements'!A1", "SUPPLEMENTS");
  const validation = new Map([
    ["'High Day'!C21", `=${quoted(FOOD_MENU_TAB)}!$A$6:$A$21`],
    ["'Low Day'!P27", `=${quoted(FOOD_MENU_TAB)}!$A$98:$A$105`],
    ["'Supplements'!B2", "='Food Swaps'!$A$1:$A$9"],
  ]);
  const tabs = [...CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB].map((title, i): FakeTab => ({ sheetId: 100 + i, title, protection: title === FOOD_MENU_TAB ? "none" : "real" }));
  return { timeZone: "Europe/London", locale: "en_GB", tabs, cells, validation };
}

/**
 * Test helper: answers a values read of a fake file under a `valueRenderOption`, for a whole tab ("'Tab'") or a range
 * on one ("'Tab'!A1:C9"). Throws for a tab the file does not have, as Google refuses such a read.
 */
export function readFakeFile(file: FakeSheetFile, range: string, render: string | null): unknown[][] {
  const tab = range.split("!")[0];
  if (!file.tabs.some((t) => quoted(t.title) === tab)) throw new Error(`fake: no tab ${tab} to read`);
  const cell = (key: string) => renderCell(file.cells.get(key), render);
  if (range.includes("!")) return readGrid(range, cell);
  const held = [...file.cells.keys()].filter((key) => key.startsWith(`${tab}!`)).map((key) => cellIndex(key.slice(tab.length + 1)));
  if (held.length === 0) return [];
  return readGrid(`${tab}!A1:${a1(Math.max(...held.map((c) => c.column)), Math.max(...held.map((c) => c.row)))}`, cell);
}

/** Test helper: a formula with every reference to the tab `title` outside a text literal turned into `#REF!`, as Sheets rewrites it when the tab is deleted. */
function withoutTab(formula: string, title: string): string {
  const names = [quoted(title), ...(/^[A-Za-z0-9_]+$/.test(title) ? [title] : [])].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const reference = new RegExp(`"(?:[^"]|"")*"|(?:${names.join("|")})!\\$?[A-Z]+(?:\\$?\\d+)?(?::\\$?[A-Z]+(?:\\$?\\d+)?)?`, "g");
  return formula.replace(reference, (hit) => (hit.startsWith('"') ? hit : "#REF!"));
}

/**
 * Test helper for fake Googles: applies a `spreadsheets.batchUpdate` to a fake file, all or nothing as Google does
 * (a request it does not model throws and leaves the file as it was). It models what the app sends: a spreadsheet
 * properties update of the time zone and locale, a `setDataValidation` with no rule (clears the range's validation),
 * single-cell `updateCells` and requests that show rows (see `applyCellWrites`), `deleteProtectedRange` and
 * `addProtectedRange` (see `applyProtectionRequest`), and `deleteSheet`, which takes the tab's cells with it and leaves
 * every formula and validation rule that read the tab holding `#REF!` (a formula then shows `#REF!` as its value).
 */
export function applyBatchUpdate(file: FakeSheetFile, requests: unknown): void {
  const next = copyFakeFile(file);
  const titleOf = (sheetId: number) => next.tabs.find((t) => t.sheetId === sheetId)?.title;
  for (const request of requests as Record<string, unknown>[]) {
    const kinds = Object.keys(request);
    if (kinds.length !== 1) throw new Error(`fake: expected one kind per request, got ${kinds.join(", ")}`);
    if (applyProtectionRequest(next.tabs, request)) continue;
    if (kinds[0] === "updateSpreadsheetProperties") {
      const { properties, fields } = request.updateSpreadsheetProperties as { properties: Record<string, unknown>; fields: string };
      for (const field of fields.split(",")) {
        const value = properties[field];
        if ((field !== "timeZone" && field !== "locale") || typeof value !== "string") throw new Error(`fake: cannot set the spreadsheet property ${field}`);
        next[field] = value;
      }
      if (Object.keys(properties).some((p) => !fields.split(",").includes(p))) throw new Error("fake: a spreadsheet property outside the field mask");
    } else if (kinds[0] === "setDataValidation") {
      const { range, rule } = request.setDataValidation as { range: { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number }; rule?: unknown };
      const title = titleOf(range.sheetId);
      if (title === undefined) throw new Error(`fake: no tab with sheet id ${range.sheetId}`);
      if (rule !== undefined) throw new Error("fake: setting a validation rule is not modelled");
      for (const key of [...next.validation.keys()].filter((k) => k.startsWith(`${quoted(title)}!`))) {
        const { row, column } = cellIndex(key.slice(quoted(title).length + 1));
        if (row >= range.startRowIndex && row < range.endRowIndex && column >= range.startColumnIndex && column < range.endColumnIndex) next.validation.delete(key);
      }
    } else if (kinds[0] === "updateCells" || kinds[0] === "updateDimensionProperties") {
      applyCellWrites([request], titleOf, (key, value) => (value === undefined ? next.cells.delete(key) : next.cells.set(key, value)), (tab, row) => next.hiddenRows?.delete(rowKey(tab, row)));
    } else if (kinds[0] === "deleteSheet") {
      const { sheetId } = request.deleteSheet as { sheetId: number };
      const title = titleOf(sheetId);
      if (title === undefined) throw new Error(`fake: no tab with sheet id ${sheetId} to delete`);
      next.tabs = next.tabs.filter((t) => t.sheetId !== sheetId);
      for (const held of [next.cells, next.validation]) for (const key of [...held.keys()]) if (key.startsWith(`${quoted(title)}!`)) held.delete(key);
      for (const [key, cell] of next.cells) {
        if (typeof cell !== "object") continue;
        const formula = withoutTab(cell.formula, title);
        if (formula !== cell.formula) next.cells.set(key, { formula, value: "#REF!" });
      }
      for (const [key, rule] of next.validation) next.validation.set(key, withoutTab(rule, title));
    } else {
      throw new Error(`fake: a ${kinds[0]} request is not modelled`);
    }
  }
  Object.assign(file, next);
}

/**
 * Test helper: writes that convert `fakeHandBuiltFile()`: every managed formula (for an empty plan and no client),
 * a food, its unit and its amount on High Day, and a value in each day tab's intra K and L cells, whose template
 * formulas read the Food Menu.
 */
export function fakeConversionWrites(now: Date): ClientFileWrites {
  const writes = preparedTemplateWrites(now);
  for (const tab of Object.values(DAY_TAB)) for (let meal = 1; meal <= 7; meal++) Object.assign(writes[tab], { [`K${intraRow(meal)}`]: 0, [`L${intraRow(meal)}`]: 0 });
  Object.assign(writes["High Day"], { C21: "Oats", D21: 80, E21: "g" });
  return writes;
}
