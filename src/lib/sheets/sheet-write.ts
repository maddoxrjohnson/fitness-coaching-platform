import { emptyPlan } from "../plan/types";
import { type CellWrite, type ClientFileWrites, checkClientFileWrites, managedFormulasLeftOut, mergeClientFileWrites, outsideTextLiterals } from "./client-file";
import { writtenLink } from "./cell-link";
import { DASHBOARD_TAB, EMAIL_CELL, dashboardCellsLeftOut } from "./dashboard-cells";
import { dayNotesCellsLeftOut } from "./day-notes-cells";
import { standardTextsCellsLeftOut } from "./standard-texts-cells";
import { supplementCellsLeftOut } from "./supplement-cells";
import { LOGBOOK_TAB, type RowSpan, TRAINING_TAB, trainingCellsLeftOut } from "./training-cells";
import { type FormulaClient, clientFormulaCells, templateCoachingFormulas } from "./client-formulas";
import { DAY_TAB } from "./day-tab-cells";
import { CLIENT_FILE_LOCALE, CLIENT_FILE_TIME_ZONE, DAY_TAB_VALIDATION_CLEARS } from "./plan-tab-prep";

/** The template's coach panel tab and its food bank tab; neither may stay in a client file. */
export const COACHING_TAB = "Coaching";
export const FOOD_MENU_TAB = "Coach - Food Menu";

/** One request of the Sheets API `spreadsheets.batchUpdate`; only the kinds this module builds. */
export type SheetsRequest = Record<string, unknown>;

/** Zero-based column and row of an A1 cell such as "O14". */
export function cellIndex(cell: string): { column: number; row: number } {
  const m = /^([A-Z]+)([1-9]\d*)$/.exec(cell);
  if (!m) throw new Error(`not an A1 cell: ${cell}`);
  return { column: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, row: Number(m[2]) - 1 };
}

/** An A1 range such as "C21:C108" (or one cell) on a tab, as a Sheets API GridRange (zero-based, end exclusive). */
export function gridRange(sheetId: number, range: string): { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number } {
  const [from, to = from] = range.split(":").map(cellIndex);
  return { sheetId, startRowIndex: from.row, endRowIndex: to.row + 1, startColumnIndex: from.column, endColumnIndex: to.column + 1 };
}

/** A tab name quoted for an A1 range. */
export const quoted = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

/**
 * Refuses (throws) writes that break the client-file rules (a coach-only or unknown tab, a cell the app may not fill,
 * a formula outside the managed formula cells or one that names a coach-only tab, a non-finite value). Touches
 * nothing, so it can run before any Google sign-in.
 */
export function assertClientFileWrites(writes: ClientFileWrites): void {
  const problems = checkClientFileWrites(writes);
  if (problems.length > 0) throw new Error(`cannot build the sheet write: ${problems.join("; ")}`);
}

/** One cell's `userEnteredValue`: a formula as a formula, a number as a number, text as text; undefined for "" (no value). */
function enteredValue(value: CellWrite): Record<string, string | number> | undefined {
  if (typeof value === "object") return { formulaValue: value.formula };
  if (value === "") return undefined;
  return typeof value === "number" ? { numberValue: value } : { stringValue: value };
}

/**
 * The fields every cell write sets: the value, and the link on the cell's own format. The app sets that link when the
 * whole text it writes is one address (see `cellLink`) and otherwise leaves it out of the request, which clears it:
 * Sheets puts a whole-cell link there when an address is typed alone in a cell (or linked with Ctrl+K), and a value
 * write alone keeps it, so other text the app later writes there would open the old address. A plain address written
 * as a value alone is not clickable. The text runs (and their links) go with the value either way.
 * Nothing else in the format is in the mask: bold, colours, underline and wrap are not sent. (Google's reference says
 * setting a link also sets the link colour and underline unless the same request sets them; whether that is stored
 * on the cell, and so outlives a later write of plain text, is not yet checked.) Checked once: no cell the app writes
 * on the prepared template carries a link.
 */
export const CELL_WRITE_FIELDS = "userEnteredValue,userEnteredFormat.textFormat.link";

/**
 * The link a written cell gets, or undefined for none: text only (never a number or formula), linked as `writtenLink`
 * says, as "mailto:" for the Dashboard's email cell.
 */
function cellLink(tab: string, address: string, value: CellWrite): string | undefined {
  if (typeof value !== "string") return undefined;
  return writtenLink(value, { mailto: tab === DASHBOARD_TAB && address === EMAIL_CELL });
}

/**
 * The cell writes for one file as `spreadsheets.batchUpdate` requests, with no check of the client-file rules (see
 * `buildCellWrites`, which checks first): every cell as its own `updateCells`, formulas as formulas, numbers as numbers
 * and text as text (so a string never becomes a formula, a date or a number), and an empty string as a cell with no
 * value, which clears it rather than storing an empty text value that ISBLANK and COUNTA would see. Text that is one
 * address gets its link on the cell's format (`cellLink`); every other cell's link is cleared. The mask is
 * `CELL_WRITE_FIELDS`, so the rest of the formatting stays. `tabIds` maps the file's tab titles to sheet ids. Throws if
 * a written tab has no id.
 */
function cellWriteRequests(tabIds: Record<string, number>, writes: ClientFileWrites): SheetsRequest[] {
  return Object.entries(writes).flatMap(([tab, cells]) => {
    const sheetId = tabIds[tab];
    if (sheetId === undefined) throw new Error(`the file has no "${tab}" tab`);
    return Object.entries(cells).map(([address, value]): SheetsRequest => {
      const userEnteredValue = enteredValue(value);
      const uri = cellLink(tab, address, value);
      const cell = { ...(userEnteredValue === undefined ? {} : { userEnteredValue }), ...(uri === undefined ? {} : { userEnteredFormat: { textFormat: { link: { uri } } } }) };
      return { updateCells: { range: gridRange(sheetId, address), rows: [{ values: [cell] }], fields: CELL_WRITE_FIELDS } };
    });
  });
}

/** The tabs whose rows the app may show: the template hides the weekend blocks on both. */
const SHOWN_ROW_TABS: readonly string[] = [TRAINING_TAB, LOGBOOK_TAB];

/**
 * One `updateDimensionProperties` per span that shows its rows (`hiddenByUser` false and nothing else, so heights
 * stay). The app never hides a row. Throws for a tab other than the Training Plan and the Logbook, a span that is
 * not whole rows in order, or a tab with no id.
 */
function showRowsRequests(tabIds: Record<string, number>, rows: readonly RowSpan[]): SheetsRequest[] {
  return rows.map(({ tab, first, last }): SheetsRequest => {
    if (!SHOWN_ROW_TABS.includes(tab) || !Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) throw new Error(`cannot build the sheet write: ${tab} rows ${first}-${last} are not rows the app may show`);
    const sheetId = tabIds[tab];
    if (sheetId === undefined) throw new Error(`the file has no "${tab}" tab`);
    return { updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: first - 1, endIndex: last }, properties: { hiddenByUser: false }, fields: "hiddenByUser" } };
  });
}

/**
 * Builds the cell writes for one client file (see `cellWriteRequests` for their shape), followed by the requests
 * that show `shownRows` (see `trainingRowsToShow`), so both land in the same all-or-nothing batch. Refuses (throws,
 * nothing built) as `assertClientFileWrites` does, or if a written or shown tab has no id.
 */
export function buildCellWrites(tabIds: Record<string, number>, writes: ClientFileWrites, shownRows: readonly RowSpan[] = []): SheetsRequest[] {
  assertClientFileWrites(writes);
  return [...cellWriteRequests(tabIds, writes), ...showRowsRequests(tabIds, shownRows)];
}

/** How many of the left-out cells a refusal names; the rest are counted. */
const LEFT_OUT_SHOWN = 5;

/**
 * Refuses (throws) writes that do not hold a formula for every cell the app manages (see `managedFormulasLeftOut`),
 * naming how many are left out and the first few, and writes that hold the Training Plan programme only in part
 * (see `trainingCellsLeftOut`), the supplement list only in part (see `supplementCellsLeftOut`) or the day tabs'
 * notes and water only in part (see `dayNotesCellsLeftOut`), the Dashboard details only in part (see
 * `dashboardCellsLeftOut`) or the standard texts only in part (see `standardTextsCellsLeftOut`). For callers that write a whole client file; it touches nothing, so it can run before any Google sign-in. Kept apart from `assertClientFileWrites`, which also checks partial writes.
 */
export function assertManagedFormulasComplete(writes: ClientFileWrites): void {
  const programme = trainingCellsLeftOut(writes);
  if (programme.length > 0) {
    throw new Error(`cannot build the sheet write: the training programme is written only in part; ${programme.length} of its cells are left out (first: ${programme[0]})`);
  }
  const supplements = supplementCellsLeftOut(writes);
  if (supplements.length > 0) {
    throw new Error(`cannot build the sheet write: the supplement list is written only in part; ${supplements.length} of its cells are left out (first: ${supplements[0]})`);
  }
  const dayNotes = dayNotesCellsLeftOut(writes);
  if (dayNotes.length > 0) {
    throw new Error(`cannot build the sheet write: the day-tab notes and water are written only in part; ${dayNotes.length} of their cells are left out (first: ${dayNotes[0]})`);
  }
  const dashboard = dashboardCellsLeftOut(writes);
  if (dashboard.length > 0) {
    throw new Error(`cannot build the sheet write: the Dashboard details are written only in part; ${dashboard.length} of their cells are left out (first: ${dashboard[0]})`);
  }
  const standardTexts = standardTextsCellsLeftOut(writes);
  if (standardTexts.length > 0) {
    throw new Error(`cannot build the sheet write: the standard texts are written only in part; ${standardTexts.length} of their cells are left out (first: ${standardTexts[0]})`);
  }
  const missing = managedFormulasLeftOut(writes);
  if (missing.length === 0) return;
  const more = missing.length - LEFT_OUT_SHOWN;
  const named = `${missing.slice(0, LEFT_OUT_SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  throw new Error(`cannot build the sheet write: ${missing.length} managed formula cell${missing.length === 1 ? " is" : "s are"} not written as a formula: ${named}`);
}

/** What the cells of a file's tabs hold as typed (a values read with the FORMULA render option): by tab name, then by A1 address. An empty cell is left out, or reads "". */
export type TypedCells = Record<string, Record<string, unknown>>;

/**
 * Whether a formula names the Coaching tab outside a text literal. The name is matched as a bare run of letters and
 * without regard to case: Sheets stores `Coaching!` as it was typed in the master but resolves tab names whatever
 * their case, so `coaching!$B$9` and `'COACHING'!B9` read the tab too. That errs towards refusing (a name that merely
 * holds the word counts as well), which is the safe side before the tab is deleted.
 */
const readsCoaching = (formula: string) => outsideTextLiterals(formula).toLowerCase().includes(COACHING_TAB.toLowerCase());

/**
 * Whether a formula names a Coaching cell inside a text literal, as `INDIRECT("Coaching!B9")` does. Such a formula
 * reads the tab without a reference, and wrapped in IFERROR it would show a blank, not `#REF!`, once the tab is gone,
 * so no later check would see it. A literal that only holds the word ("Coaching call") does not count.
 */
const namesCoachingCellInText = (formula: string) => (formula.match(/"(?:[^"]|"")*"/g) ?? []).some((text) => /(^|[^A-Za-z0-9_.'])coaching!|'coaching'!/i.test(text));

/**
 * `=x` for a formula Sheets wrapped as `=ARRAY_CONSTRAIN(ARRAYFORMULA(x), 1, 1)` (seen on a converted Excel file's day
 * tabs), which shows the same one value as `=x`, so it is accepted as equal; anything else unchanged.
 * Only an exact match with a table formula counts, so a wrapper around anything else still differs.
 * Same value only while no table formula puts a range where one value is expected (none does today: their ranges
 * are MATCH and INDEX lookup ranges); a table formula added later that does so must not be accepted wrapped.
 */
export function withoutOneCellArrayWrapper(content: unknown): unknown {
  if (typeof content !== "string") return content;
  const m = /^=ARRAY_CONSTRAIN\(ARRAYFORMULA\(([\s\S]*)\)\s*,\s*1\s*,\s*1\s*\)$/.exec(content);
  return m ? `=${m[1]}` : content;
}

/** One way a file's client tabs differ from the app's table of the template's Coaching-reading formulas (see `templateFormulaMismatches`). */
export type TemplateFormulaMismatch = { tab: string; address: string; kind: "unknown" | "different" | "missing"; held: unknown; table: string | undefined };

/**
 * Compares what a file's client tabs hold, as typed, with the app's table of the template's Coaching-reading
 * formulas (`templateCoachingFormulas()`), and returns what does not match (empty means the table accounts for every
 * such formula). Deleting the Coaching tab is only safe when it does: the app replaces exactly the table's cells, so
 * a reader the table does not know would be left holding `#REF!`, and a table cell with other text would be
 * overwritten with a formula built from the wrong original. Returned, unknown cells first:
 * - unknown: a formula that names Coaching outside a text literal (see `readsCoaching` for the case rule), or names
 *   a Coaching cell inside one (an INDIRECT target, see `namesCoachingCellInText`), in a cell the table does not have;
 * - different: a table cell whose content is not exactly the table's text. This comparison is exact, case included,
 *   so `coaching!` where the table has `Coaching!` is different. The one exception is the table formula wrapped as
 *   `=ARRAY_CONSTRAIN(ARRAYFORMULA(x), 1, 1)` (`withoutOneCellArrayWrapper`), which matches;
 * - missing: a table cell that is empty. All of the table's cells are checked, the day tabs' intra K and L cells
 *   that also read the Food Menu among them.
 * Touches nothing.
 */
export function templateFormulaMismatches(typed: TypedCells): TemplateFormulaMismatch[] {
  const table = templateCoachingFormulas();
  const found: TemplateFormulaMismatch[] = [];
  for (const [tab, cells] of Object.entries(typed)) {
    for (const [address, content] of Object.entries(cells)) {
      if (typeof content !== "string" || !content.startsWith("=") || !(readsCoaching(content) || namesCoachingCellInText(content)) || table[tab]?.[address] !== undefined) continue;
      found.push({ tab, address, kind: "unknown", held: content, table: undefined });
    }
  }
  for (const [tab, cells] of Object.entries(table)) {
    for (const [address, formula] of Object.entries(cells)) {
      const content = typed[tab]?.[address];
      if (content === formula || withoutOneCellArrayWrapper(content) === formula) continue;
      found.push({ tab, address, kind: content === undefined || content === null || content === "" ? "missing" : "different", held: content, table: formula });
    }
  }
  return found;
}

/**
 * `templateFormulaMismatches` as messages for the master template, whose formulas hold no client data, so the
 * messages quote them. Never use these for a client's file: say only the addresses there.
 */
export function templateFormulaProblems(typed: TypedCells): string[] {
  return templateFormulaMismatches(typed).map(({ tab, address, kind, held, table }) => {
    if (kind === "unknown") return `${tab}!${address} is unknown: the template holds ${JSON.stringify(held)}, which reads Coaching, but the app's formula table has no such cell`;
    if (kind === "missing") return `${tab}!${address} is missing: the template holds nothing where the app's formula table has a formula`;
    return `${tab}!${address} is different: the template holds ${JSON.stringify(held)} but the app's formula table has ${JSON.stringify(table)}`;
  });
}

/** The client a prepared template is written for: no check-in schedule, start date, show date or contact details, in the file's own time zone, so "today" has no shift. */
const NO_CLIENT: FormulaClient = { timezone: CLIENT_FILE_TIME_ZONE, rules: [], startDate: null, showDate: null, contact: { name: "", email: null, phone: null } };

/**
 * What the prepared template holds in the formula cells the app manages: the formulas for an empty plan and no
 * client, so every cell shows the template's own blank, "not set" or "TBD" until a draft writes the client's. `now`
 * is the instant they are worked out for, as in `planToClientFile` (with no schedule and no shift it changes nothing).
 */
export function preparedTemplateWrites(now: Date): ClientFileWrites {
  return mergeClientFileWrites({}, clientFormulaCells(emptyPlan(), NO_CLIENT, now));
}

/**
 * Builds the one `spreadsheets.batchUpdate` that turns a file with the template's eleven tabs (a copy of the master,
 * or a hand-built client sheet) into a file shaped like a client file, without touching Google. Google applies a
 * batch all or not at all. In order:
 * 1. set the file's time zone and locale to the client file's (the formulas below are written for them);
 * 2. remove the day tabs' Food Menu dropdowns (a `setDataValidation` with no rule clears its range);
 * 3. write `writes`, each cell as its own typed `updateCells`, and show `shownRows` (see `buildCellWrites`); the
 *    writes must hold every managed formula, so no client tab names Coaching any more;
 * 4. delete the Coaching tab, then the Food Menu tab.
 * There is no rename, no range clear and no dropdown on the coach tabs: they go with the tabs. `tabIds` maps the
 * file's tab titles to sheet ids. Refuses (throws) if a tab it needs has no id, or if the writes break the
 * client-file rules or leave a managed formula out.
 */
export function buildClientShapeRequests(tabIds: Record<string, number>, writes: ClientFileWrites, shownRows: readonly RowSpan[] = []): SheetsRequest[] {
  const idOf = (title: string) => {
    const id = tabIds[title];
    if (id === undefined) throw new Error(`the file has no "${title}" tab`);
    return id;
  };
  assertManagedFormulasComplete(writes);
  return [
    { updateSpreadsheetProperties: { properties: { timeZone: CLIENT_FILE_TIME_ZONE, locale: CLIENT_FILE_LOCALE }, fields: "timeZone,locale" } },
    ...Object.values(DAY_TAB).flatMap((tab) => DAY_TAB_VALIDATION_CLEARS.map((range): SheetsRequest => ({ setDataValidation: { range: gridRange(idOf(tab), range) } }))),
    ...buildCellWrites(tabIds, writes, shownRows),
    { deleteSheet: { sheetId: idOf(COACHING_TAB) } },
    { deleteSheet: { sheetId: idOf(FOOD_MENU_TAB) } },
  ];
}

/**
 * Builds the one `spreadsheets.batchUpdate` that turns a copy of the master template into the prepared template
 * (see `buildClientShapeRequests`), writing `preparedTemplateWrites(now)` over the template's Coaching-reading
 * formulas. The day tabs' Food Menu lookups (and the intra K and L cells) are left to show `#REF!`; a draft writes
 * values over them. Run `templateFormulaProblems` on the copy first.
 */
export function buildTemplatePrep(tabIds: Record<string, number>, now: Date): SheetsRequest[] {
  return buildClientShapeRequests(tabIds, preparedTemplateWrites(now));
}
