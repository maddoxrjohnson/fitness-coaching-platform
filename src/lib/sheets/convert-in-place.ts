import { CLIENT_TABS, type ClientFileWrites, checkClientFileWrites, managedFormulasLeftOut } from "./client-file";
import { dashboardCellsLeftOut } from "./dashboard-cells";
import { dayNotesCellsLeftOut } from "./day-notes-cells";
import { standardTextsCellsLeftOut } from "./standard-texts-cells";
import { supplementCellsLeftOut } from "./supplement-cells";
import { trainingCellsLeftOut } from "./training-cells";
import { COACHING_LOG_FIRST_ROW, COACHING_LOG_WEEKS, coachingAssumedFormulas } from "./client-formulas";
import { DAY_TAB } from "./day-tab-cells";
import { CLIENT_FILE_LOCALE, CLIENT_FILE_TIME_ZONE, DAY_TAB_VALIDATION_CLEARS, inRange } from "./plan-tab-prep";
import { COACHING_TAB, FOOD_MENU_TAB, cellIndex, templateFormulaMismatches } from "./sheet-write";

/**
 * Read-only check of what converting a hand-built client sheet in place would do, before any write exists. The
 * conversion (`convert-apply.ts`) is one `spreadsheets.batchUpdate` (`buildClientShapeRequests`): file time zone
 * Etc/UTC and locale en_US, the day tabs' Food Menu dropdowns removed (`DAY_TAB_VALIDATION_CLEARS`), the app's values
 * written over the day-tab Food Menu lookups and the app's formulas written over every formula that reads Coaching
 * (the plan and the client's setup are written out inside them), and the Coaching and Food Menu tabs deleted. The
 * file is then an app-made client file: the nine client tabs and nothing else, which `fileStateProblems` must pass or
 * Update sheet refuses it. Everything here is pure: the caller reads the file (formulas and rules, and the week
 * numbers in Coaching A18:A69, never any other cell value) and passes it in.
 */

/** A block of cells, 1-based and inclusive; an open end (whole column or row) is Infinity. */
export type Rect = { c1: number; r1: number; c2: number; r2: number };

/** A conditional-format rule: where it applies and the formulas its condition uses. */
export type ConditionalFormat = { ranges: Rect[]; formulas: string[] };

export type ConversionInput = {
  tabs: { title: string; sheetId: number; hidden: boolean; protectedRanges: { warningOnly: boolean }[] }[];
  timeZone: string | null;
  /** Where each named range points (names are left out: only their targets matter). */
  namedRanges: { tab: string; rect: Rect }[];
  /** Formulas by tab title, then A1 address. */
  formulas: Record<string, Record<string, string>>;
  /** Data-validation rules that use a formula or range (ONE_OF_RANGE, custom), by tab, then A1: the rule's formulas. */
  validations: Record<string, Record<string, string[]>>;
  conditionalFormats: Record<string, ConditionalFormat[]>;
  /** Ranges that charts, pivot tables and tables read: the tab the object sits on and the range it reads. */
  sources: DataSource[];
  /** The spreadsheet locale (the app's formula text is written for en_US). */
  locale: string | null;
  /** What the app would write, as `planToClientFile` gives it: day-tab values, the managed formulas, and the training programme, supplement list, day-tab notes and water, Dashboard details and standard texts when the app manages them. */
  writes: ClientFileWrites;
  /** The values of Coaching A18:A69, top to bottom (the week numbers, which the app's formulas write out as 1 to 52); a missing entry is an empty cell. */
  weekNumbers: unknown[];
};

/** A chart, pivot table or table and the range it reads (a table reads its own range). */
export type DataSource = { kind: "chart" | "pivot table" | "table"; on: string; reads: { tab: string; rect: Rect } };

export type ConversionFindings = {
  blockers: string[];
  warnings: string[];
  summary: {
    tabs: number;
    /** Formulas on the tabs that remain (all but Coaching and the Food Menu). */
    formulas: number;
    /** Of those, formulas that reference the Food Menu, and how many the conversion writes over. */
    foodMenuFormulas: number;
    foodMenuFormulasReplaced: number;
    /** Of those, formulas that read Coaching, and how many the conversion writes over. */
    coachingReaders: number;
    coachingReadersReplaced: number;
    writtenCells: number;
    /** Written cells that hold a formula now (Food Menu lookups replaced by values, Coaching readers by the app's formulas). */
    formulasOverwritten: number;
    /** Only whether the file is on UTC and en_US already: the zone and locale themselves hint at where the client lives. */
    timeZoneIsUtc: boolean;
    localeIsEnUs: boolean;
  };
};

/** Addresses listed per tab in a finding; the rest are counted. */
const LIST_CAP = 10;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isCoaching = (tab: string) => same(tab, COACHING_TAB);
const isFoodMenu = (tab: string) => same(tab, FOOD_MENU_TAB);

const colNumber = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
function colLetters(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** The A1 name of a zero-based column and row, e.g. (14, 13) is "O14". */
export const a1 = (column: number, row: number) => `${colLetters(column + 1)}${row + 1}`;

/** A block as A1 text ("A1", "B2:C9", "D:D", "3:3", "A2:A"). */
export function rectA1({ c1, r1, c2, r2 }: Rect): string {
  const col = (c: number) => (Number.isFinite(c) ? colLetters(c) : "");
  const row = (r: number) => (Number.isFinite(r) ? String(r) : "");
  if (c1 === 1 && r1 === 1 && !Number.isFinite(c2) && !Number.isFinite(r2)) return "the whole tab";
  if (c1 === 1 && !Number.isFinite(c2)) return `${r1}:${row(r2)}`;
  if (r1 === 1 && !Number.isFinite(r2)) return `${col(c1)}:${col(c2)}`;
  if (c1 === c2 && r1 === r2) return `${col(c1)}${r1}`;
  return `${col(c1)}${r1}:${col(c2)}${row(r2)}`;
}

/** A Sheets API GridRange (zero-based, end exclusive, missing bounds open) as a Rect. */
export function gridRangeRect(g: { startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number }): Rect {
  return { r1: (g.startRowIndex ?? 0) + 1, r2: g.endRowIndex ?? Infinity, c1: (g.startColumnIndex ?? 0) + 1, c2: g.endColumnIndex ?? Infinity };
}

const DAY_TABS = new Set<string>(Object.values(DAY_TAB));
/** Whether the conversion removes a cell's data validation (the day tabs' Food Menu dropdowns on food cells and salt boxes). */
export const validationReplaced = (tab: string, cell: string) => DAY_TABS.has(tab) && DAY_TAB_VALIDATION_CLEARS.some((range) => inRange(cell, range));

/** One end of a reference: column and row (null when open, as in "D:D" or "5:5"), and whether each is $-anchored. */
type RefEnd = { col: number | null; row: number | null; colAbs: boolean; rowAbs: boolean };

/** One cell or range reference in a formula; `sheet` is null when the formula names none (its own tab). `rect` is where it points from the formula's own cell. */
export type FormulaRef = { sheet: string | null; rect: Rect; ends: [RefEnd, RefEnd] };

/** String literals blanked (same length), so text such as "A1" or "'Coach - Food Menu'!" inside quotes is not read as a reference. */
const withoutStrings = (formula: string) => formula.replace(/"(?:[^"]|"")*"/g, (s) => `"${" ".repeat(s.length - 2)}"`);
/** The string literals of a formula, unescaped. */
const stringsOf = (formula: string) => [...formula.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));

// A reference: an optional sheet ('quoted' or bare) then a cell, cell range (end row optional: "A2:A"), whole
// columns or whole rows; the end of a range may repeat the sheet ("Coaching!A17:Coaching!E70"). It may not touch a
// name character on either side, and may not be followed by "(" (so LOG10 or ATAN2 are function names, not cells).
const SHEET = String.raw`'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*`;
const END_SHEET = `(?:(?:${SHEET})!)?`;
const REF = new RegExp(
  String.raw`(?<![A-Za-z0-9_.$'!])(?:(${SHEET})!)?(\$?[A-Za-z]{1,3}\$?\d+(?::${END_SHEET}\$?[A-Za-z]{1,3}(?:\$?\d+)?)?|\$?[A-Za-z]{1,3}:${END_SHEET}\$?[A-Za-z]{1,3}|\$?\d+:${END_SHEET}\$?\d+)(?![A-Za-z0-9_.(!$])`,
  "g",
);
const END_SHEET_PREFIX = new RegExp(`^(?:${SHEET})!`);

/** The start of a span whose ends may be open ("A2:A" starts at row 2; "A:B" at row 1). */
const low = (x: number | null, y: number | null) => (x === null ? (y ?? 1) : y === null ? x : Math.min(x, y));

function refEnd(text: string): RefEnd {
  const p = /^(\$?)([A-Za-z]*)(\$?)(\d*)$/.exec(text);
  if (!p) return { col: null, row: null, colAbs: false, rowAbs: false };
  const col = p[2] ? colNumber(p[2]) : null;
  // In "$5" the only "$" anchors the row.
  return { col, row: p[4] ? Number(p[4]) : null, colAbs: col !== null && p[1] === "$", rowAbs: col === null ? p[1] === "$" || p[3] === "$" : p[3] === "$" };
}

/** Where a reference points when its formula is copied `dc` columns and `dr` rows on: relative parts move, $-anchored ones stay. */
function shiftedRect([a, b]: [RefEnd, RefEnd], dc: number, dr: number): Rect {
  const col = (e: RefEnd) => (e.col === null ? null : e.colAbs ? e.col : Math.max(1, e.col + dc));
  const row = (e: RefEnd) => (e.row === null ? null : e.rowAbs ? e.row : Math.max(1, e.row + dr));
  const [ac, bc, ar, br] = [col(a), col(b), row(a), row(b)];
  return {
    c1: low(ac, bc),
    c2: ac === null || bc === null ? Infinity : Math.max(ac, bc),
    r1: low(ar, br),
    r2: ar === null || br === null ? Infinity : Math.max(ar, br),
  };
}

/** The A1 references a formula makes. Named ranges and references built by INDIRECT are not seen (see `dynamicRefs`). */
export function formulaRefs(formula: string): FormulaRef[] {
  const refs: FormulaRef[] = [];
  for (const m of withoutStrings(formula).matchAll(REF)) {
    const sheet = m[1] === undefined ? null : m[1].startsWith("'") ? m[1].slice(1, -1).replace(/''/g, "'") : m[1];
    const colon = m[2].indexOf(":");
    const left = refEnd(colon < 0 ? m[2] : m[2].slice(0, colon));
    const ends: [RefEnd, RefEnd] = [left, colon < 0 ? left : refEnd(m[2].slice(colon + 1).replace(END_SHEET_PREFIX, ""))];
    refs.push({ sheet, ends, rect: shiftedRect(ends, 0, 0) });
  }
  return refs;
}

/** Whether a formula references the Food Menu, anywhere in its text (quoted sheet names inside INDIRECT strings count). */
export const refsFoodMenu = (formula: string) => formula.toLowerCase().includes(`'${FOOD_MENU_TAB.toLowerCase()}'!`) || formulaRefs(formula).some((r) => r.sheet !== null && isFoodMenu(r.sheet));

/** Whether a formula names Coaching inside a string (an INDIRECT target), which reads the tab without a reference. */
export const namesCoachingInText = (formula: string) => stringsOf(formula).some((t) => /(^|[^A-Za-z0-9_.'])coaching!|'coaching'!/i.test(t));

/** Whether a formula on a tab that stays reads the Coaching tab: by a reference, or by naming it in text (INDIRECT). */
const readsCoaching = (formula: string) => formulaRefs(formula).some((r) => r.sheet !== null && isCoaching(r.sheet)) || namesCoachingInText(formula);

/**
 * Whether a formula uses INDIRECT and holds a text literal that names a deleted tab, in any case and with or without
 * the "!": `INDIRECT("Coaching"&"!B9")` or `INDIRECT(ADDRESS(9,2,1,TRUE,"Coaching"))` reads the tab with no reference
 * for Sheets to rewrite, so once the tab is gone its text never gains `#REF!`, and inside IFERROR it shows a blank:
 * no read-back would see it. A literal that merely holds the word counts too, which errs towards refusing.
 */
const indirectNamesDeletedTab = (formula: string) =>
  /(?<![A-Za-z0-9_.])INDIRECT\s*\(/i.test(withoutStrings(formula)) && stringsOf(formula).some((t) => /coaching|coach - food menu/i.test(t));

/** Whether a formula's references cannot be checked statically: any INDIRECT, or OFFSET next to a Food Menu reference. */
function dynamicRefs(formula: string): boolean {
  const text = withoutStrings(formula);
  if (/(?<![A-Za-z0-9_.])INDIRECT\s*\(/i.test(text)) return true;
  return /(?<![A-Za-z0-9_.])OFFSET\s*\(/i.test(text) && refsFoodMenu(formula);
}

/** Functions that return an array, which spills from the formula's cell over the cells beside or below it. */
const SPILLING = ["ARRAYFORMULA", "FILTER", "QUERY", "SORT", "SORTN", "UNIQUE", "SEQUENCE", "MAP", "BYROW", "BYCOL", "MAKEARRAY", "SCAN", "REDUCE", "SPLIT", "TRANSPOSE", "FLATTEN", "IMPORTRANGE",
  "VSTACK", "HSTACK", "CHOOSECOLS", "CHOOSEROWS", "TOCOL", "TOROW", "WRAPROWS", "WRAPCOLS", "ARRAY_CONSTRAIN", "XLOOKUP", "MMULT", "IMPORTXML",
  "IMPORTHTML", "IMPORTDATA", "IMPORTFEED", "REGEXEXTRACT", "LAMBDA", "FREQUENCY", "LINEST", "LOGEST", "GROWTH", "TREND", "MINVERSE"];
const SPILL_CALL = new RegExp(`(?<![A-Za-z0-9_.])(?:${SPILLING.join("|")})\\s*\\(`, "i");
/** Whether a formula can spill: an array-returning function or an {...} array literal. Only its own cell holds the formula. */
export const maySpill = (formula: string) => {
  const text = withoutStrings(formula);
  return SPILL_CALL.test(text) || text.includes("{");
};

/** Whether a formula uses a structured table reference such as Table1[Amount]. */
const usesTableRef = (formula: string) => /[A-Za-z_][A-Za-z0-9_.]*\[/.test(withoutStrings(formula));

/** Addresses in row-then-column order, capped, as "A1, B2 and 3 more". */
function listed(cells: string[]): string {
  const sorted = [...cells].sort((x, y) => {
    const a = cellIndex(x);
    const b = cellIndex(y);
    return a.row - b.row || a.column - b.column;
  });
  const shown = sorted.slice(0, LIST_CAP).join(", ");
  return sorted.length > LIST_CAP ? `${shown} and ${sorted.length - LIST_CAP} more` : shown;
}

/** Findings grouped by tab: "<what> on <tab> (N cells): A1, B2, ...". */
function grouped(what: string, byTab: Map<string, string[]>, label: (tab: string) => string): string[] {
  return [...byTab].map(([tab, cells]) => `${what} on ${label(tab)} (${cells.length} cell${cells.length === 1 ? "" : "s"}): ${listed(cells)}`);
}

const add = (m: Map<string, string[]>, tab: string, cell: string) => m.set(tab, [...(m.get(tab) ?? []), cell]);

/** The old config tab of files made by the superseded Plan-tab pipeline; named in messages, never expected. */
const OLD_PLAN_TAB = "Plan";
const KNOWN_TABS = new Set<string>([...CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB, OLD_PLAN_TAB]);

/** What converting this file in place would do and what would block it; nothing here talks to Google. */
export function conversionFindings(input: ConversionInput): ConversionFindings {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const titles = input.tabs.map((t) => t.title);
  // Tab titles outside the known set are named by position, so a tab called after the client never gets printed.
  const label = (tab: string) => (KNOWN_TABS.has(tab) ? `"${tab}"` : `tab #${titles.indexOf(tab) + 1}`);
  const goes = (tab: string) => isCoaching(tab) || isFoodMenu(tab);

  // Tabs: Coaching and the Food Menu are deleted; what is left must be exactly the client tabs.
  for (const t of [COACHING_TAB, FOOD_MENU_TAB]) if (!titles.includes(t)) blockers.push(`there is no "${t}" tab to delete: the file is not a hand-built client sheet`);
  for (const t of CLIENT_TABS) if (!titles.includes(t)) blockers.push(`missing client tab "${t}"`);
  for (const t of titles) if (!KNOWN_TABS.has(t) || t === OLD_PLAN_TAB) blockers.push(`unexpected ${label(t)}: the converted file may hold only the client tabs`);

  // The app's writes: within the client-file rules, and holding every managed formula.
  blockers.push(...checkClientFileWrites(input.writes));
  const leftOut = managedFormulasLeftOut(input.writes);
  if (leftOut.length > 0) blockers.push(`the app's writes leave out ${leftOut.length} of the formula cells it manages (first: ${leftOut[0]})`);
  const programmeLeftOut = trainingCellsLeftOut(input.writes);
  if (programmeLeftOut.length > 0) blockers.push(`the app's writes hold the training programme only in part: ${programmeLeftOut.length} of its cells are left out (first: ${programmeLeftOut[0]})`);
  const supplementsLeftOut = supplementCellsLeftOut(input.writes);
  if (supplementsLeftOut.length > 0) blockers.push(`the app's writes hold the supplement list only in part: ${supplementsLeftOut.length} of its cells are left out (first: ${supplementsLeftOut[0]})`);
  const dayNotesLeftOut = dayNotesCellsLeftOut(input.writes);
  if (dayNotesLeftOut.length > 0) blockers.push(`the app's writes hold the day-tab notes and water only in part: ${dayNotesLeftOut.length} of their cells are left out (first: ${dayNotesLeftOut[0]})`);
  const dashboardLeftOut = dashboardCellsLeftOut(input.writes);
  if (dashboardLeftOut.length > 0) blockers.push(`the app's writes hold the Dashboard details only in part: ${dashboardLeftOut.length} of their cells are left out (first: ${dashboardLeftOut[0]})`);
  const standardTextsLeftOut = standardTextsCellsLeftOut(input.writes);
  if (standardTextsLeftOut.length > 0) blockers.push(`the app's writes hold the standard texts only in part: ${standardTextsLeftOut.length} of their cells are left out (first: ${standardTextsLeftOut[0]})`);
  const writes = new Map<string, Set<string>>(Object.entries(input.writes).map(([tab, cells]) => [tab, new Set(Object.keys(cells))]));
  const written = (tab: string, cell: string) => writes.get(tab)?.has(cell) === true;

  // Formulas on every tab that stays.
  const foodMenuLeft = new Map<string, string[]>();
  const tableRefs = new Map<string, string[]>();
  const spillBlocked = new Map<string, string[]>();
  const spillWarned = new Map<string, string[]>();
  const dynamic = new Map<string, string[]>();
  const indirect = new Map<string, string[]>();
  let formulas = 0;
  let foodMenuFormulas = 0;
  let foodMenuReplaced = 0;
  let coachingReaders = 0;
  let coachingReadersReplaced = 0;
  const staying: Record<string, Record<string, string>> = {};
  for (const [tab, cells] of Object.entries(input.formulas)) {
    if (goes(tab)) continue;
    staying[tab] = cells;
    for (const [cell, formula] of Object.entries(cells)) {
      formulas++;
      if (readsCoaching(formula)) {
        coachingReaders++;
        if (written(tab, cell)) coachingReadersReplaced++;
      }
      if (refsFoodMenu(formula)) {
        foodMenuFormulas++;
        if (written(tab, cell)) foodMenuReplaced++;
        else add(foodMenuLeft, tab, cell);
      }
      // A written cell's formula is gone after the conversion, so nothing else about it matters.
      if (written(tab, cell)) continue;
      // A reader already counted as one of Coaching or the Food Menu is reported there.
      if (indirectNamesDeletedTab(formula) && !readsCoaching(formula) && !refsFoodMenu(formula)) add(indirect, tab, cell);
      else if (dynamicRefs(formula)) add(dynamic, tab, cell);
      if (usesTableRef(formula)) add(tableRefs, tab, cell);
      // A spill on a tab the app writes can meet a written cell (and turns into #REF!), so it blocks; elsewhere it only warns.
      if (maySpill(formula)) add(writes.has(tab) ? spillBlocked : spillWarned, tab, cell);
    }
  }
  blockers.push(...grouped("formulas that read the Food Menu (deleted) and are not written over", foodMenuLeft, label));

  // Formulas that read Coaching must be exactly the template's, cell for cell: the app replaces those and no others.
  // Only addresses are said: a client's formula may hold typed text.
  const unknown = new Map<string, string[]>();
  const different = new Map<string, string[]>();
  const missing = new Map<string, string[]>();
  for (const m of templateFormulaMismatches(staying)) add(m.kind === "unknown" ? unknown : m.kind === "different" ? different : missing, m.tab, m.address);
  blockers.push(...grouped(`formulas that read "${COACHING_TAB}" (deleted) in cells the app's formula table does not have`, unknown, label));
  blockers.push(...grouped("formulas the app would replace that differ from the template's, so the app's formula would be built from the wrong original", different, label));
  blockers.push(...grouped(`cells with no formula where the template has one that reads "${COACHING_TAB}", which the app would write a formula over`, missing, label));
  blockers.push(...grouped(`formulas that use INDIRECT with text naming "${COACHING_TAB}" or the Food Menu (both deleted)`, indirect, label));
  blockers.push(...grouped("formulas with a structured table reference, which cannot be checked", tableRefs, label));
  blockers.push(...grouped("array formulas that may spill into a cell the app writes", spillBlocked, label));
  warnings.push(...grouped("array formulas that may spill (only their first cell is seen)", spillWarned, label));
  warnings.push(...grouped("formulas whose references cannot be checked (INDIRECT, or OFFSET on the Food Menu)", dynamic, label));

  // Overwrite safety: a value may replace a Food Menu lookup, and a formula may replace the template's formula in
  // the same cell (checked above); nothing else that holds a formula may be written over.
  const overwritten = new Map<string, string[]>();
  let formulasOverwritten = 0;
  let writtenCells = 0;
  for (const [tab, cells] of Object.entries(input.writes)) {
    for (const [cell, value] of Object.entries(cells)) {
      writtenCells++;
      const formula = input.formulas[tab]?.[cell];
      if (formula === undefined) continue;
      formulasOverwritten++;
      if (typeof value !== "object" && !refsFoodMenu(formula)) add(overwritten, tab, cell);
    }
  }
  blockers.push(...grouped("the app would write a value over formulas that are not Food Menu lookups", overwritten, label));

  // The Coaching cells the app's formulas stand in for with an expression of their own must compute what the
  // template's do, or the client would see other numbers once the tab is gone.
  if (titles.includes(COACHING_TAB)) {
    const held = input.formulas[COACHING_TAB] ?? {};
    const assumed = Object.entries(coachingAssumedFormulas()).filter(([cell, formula]) => held[cell] !== formula).map(([cell]) => cell);
    if (assumed.length > 0) blockers.push(`cells on "${COACHING_TAB}" that the app's formulas stand in for do not hold the template's formula (${assumed.length} cell${assumed.length === 1 ? "" : "s"}): ${listed(assumed)}`);
    const weeks = Array.from({ length: COACHING_LOG_WEEKS }, (_, i) => i).filter((i) => input.weekNumbers[i] !== i + 1).map((i) => `A${COACHING_LOG_FIRST_ROW + i}`);
    if (weeks.length > 0) blockers.push(`the week numbers on "${COACHING_TAB}" are not 1 to ${COACHING_LOG_WEEKS}, as the app's formulas write them (${weeks.length} cell${weeks.length === 1 ? "" : "s"}): ${listed(weeks)}`);
  }

  // Rules on the tabs that stay that would point at a deleted tab. A conditional format can read another tab only
  // through INDIRECT, so text naming Coaching counts as well.
  const ruleBroken = (formula: string) => refsFoodMenu(formula) || readsCoaching(formula) || indirectNamesDeletedTab(formula);
  const badRules = new Map<string, string[]>();
  const dynamicRules = new Map<string, string[]>();
  for (const [tab, cells] of Object.entries(input.validations)) {
    if (goes(tab)) continue;
    for (const [cell, rule] of Object.entries(cells)) {
      if (validationReplaced(tab, cell)) continue;
      if (rule.some(ruleBroken)) add(badRules, tab, cell);
      else if (rule.some(dynamicRefs)) add(dynamicRules, tab, cell);
    }
  }
  blockers.push(...grouped(`data validation that reads the Food Menu or "${COACHING_TAB}" (both deleted)`, badRules, label));
  warnings.push(...grouped("data validation whose references cannot be checked (INDIRECT or OFFSET)", dynamicRules, label));

  for (const [tab, rules] of Object.entries(input.conditionalFormats)) {
    if (goes(tab)) continue;
    rules.forEach((rule, i) => {
      const where = `conditional format ${i + 1} on ${label(tab)} (${rule.ranges.map(rectA1).join(", ")})`;
      if (rule.formulas.some(ruleBroken)) blockers.push(`${where} reads the Food Menu or "${COACHING_TAB}" (both deleted)`);
      else if (rule.formulas.some(dynamicRefs)) warnings.push(`${where} has references that cannot be checked (INDIRECT or OFFSET)`);
    });
  }

  for (const n of input.namedRanges) if (goes(n.tab)) blockers.push(`a named range points at ${rectA1(n.rect)} on ${label(n.tab)}, which is deleted`);

  for (const src of input.sources) {
    if (goes(src.on)) continue; // deleted with its tab
    const where = `a ${src.kind} on ${label(src.on)} reads ${rectA1(src.reads.rect)} on ${label(src.reads.tab)}`;
    // A pivot table fills cells from its anchor like a spill, over written cells.
    if (src.kind === "pivot table" && writes.has(src.on)) blockers.push(`${where} and fills cells from its anchor, which may land in a cell the app writes`);
    if (goes(src.reads.tab)) blockers.push(`${where}, which is deleted`);
  }

  // Protection, as the conversion's read-back checks it (`checkClientFile` with "loose"). The conversion leaves the
  // locks as they are, so this only reports; the next Update sheet replaces them with the app's.
  for (const t of input.tabs) {
    if (goes(t.title)) continue;
    if (t.protectedRanges.length === 0) blockers.push(`tab ${label(t.title)} has no real protection yet; protect it, then convert (Update sheet then sets the app's)`);
    else if (t.protectedRanges.every((r) => r.warningOnly)) blockers.push(`tab ${label(t.title)} is only warning-protected; protect it, then convert (Update sheet then sets the app's)`);
  }

  const timeZoneIsUtc = input.timeZone === CLIENT_FILE_TIME_ZONE;
  const localeIsEnUs = input.locale === CLIENT_FILE_LOCALE;
  if (!timeZoneIsUtc) warnings.push(`the file time zone is not ${CLIENT_FILE_TIME_ZONE} and will be set to it; "today" in the app's formulas carries the client's own offset`);
  if (!localeIsEnUs) warnings.push(`the file locale is not ${CLIENT_FILE_LOCALE} and will be set to it, so dates, numbers and currency without a format of their own may show differently`);

  return {
    blockers,
    warnings,
    summary: { tabs: input.tabs.length, formulas, foodMenuFormulas, foodMenuFormulasReplaced: foodMenuReplaced, coachingReaders, coachingReadersReplaced, writtenCells, formulasOverwritten, timeZoneIsUtc, localeIsEnUs },
  };
}

/** The parts of a `spreadsheets.get` response (formulas and rules only) that `conversionInputFrom` reads. */
type ConditionValue = { userEnteredValue?: string };
type GridRange = { sheetId?: number; startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number };
export type SheetFormulasMeta = {
  properties?: { timeZone?: string; locale?: string };
  namedRanges?: { range?: GridRange }[];
  sheets?: {
    properties?: { sheetId?: number; title?: string; hidden?: boolean };
    protectedRanges?: { warningOnly?: boolean }[];
    charts?: { spec?: unknown }[];
    tables?: { range?: GridRange }[];
    conditionalFormats?: {
      ranges?: GridRange[];
      booleanRule?: { condition?: { values?: ConditionValue[] } };
      gradientRule?: Record<string, { value?: string } | undefined>;
    }[];
    data?: {
      startRow?: number;
      startColumn?: number;
      rowData?: {
        values?: { userEnteredValue?: { formulaValue?: string }; dataValidation?: { condition?: { type?: string; values?: ConditionValue[] } }; pivotTable?: { source?: GridRange } }[];
      }[];
    }[];
  }[];
};

/** A validation rule's formulas: a ONE_OF_RANGE value is always a range (an "=" is added if Sheets left it off); other values only when they start with "=". */
function ruleFormulas(condition: { type?: string; values?: ConditionValue[] } | undefined): string[] {
  const values = (condition?.values ?? []).map((v) => v.userEnteredValue ?? "");
  if (condition?.type === "ONE_OF_RANGE") return values.filter(Boolean).map((v) => (v.startsWith("=") ? v : `=${v}`));
  return values.filter((v) => v.startsWith("="));
}

/** Every GridRange a chart spec reads: each ChartSourceRange (`sourceRange.sources`), wherever it sits in the spec's chart type. */
function chartSources(spec: unknown): GridRange[] {
  if (Array.isArray(spec)) return spec.flatMap(chartSources);
  if (spec === null || typeof spec !== "object") return [];
  return Object.entries(spec).flatMap(([key, v]) => (key === "sources" && Array.isArray(v) ? (v as GridRange[]) : chartSources(v)));
}

/** Builds the dry run's input from a formulas-only `spreadsheets.get` response, the app's writes and the values of Coaching A18:A69. */
export function conversionInputFrom(meta: SheetFormulasMeta, writes: ClientFileWrites, weekNumbers: unknown[]): ConversionInput {
  const sheets = meta.sheets ?? [];
  const titleOf = new Map(sheets.map((s) => [s.properties?.sheetId ?? 0, s.properties?.title ?? ""]));
  // A GridRange with no sheetId is on the first sheet (id 0).
  const readsOf = (g: GridRange) => ({ tab: titleOf.get(g.sheetId ?? 0) ?? "", rect: gridRangeRect(g) });
  const input: ConversionInput = {
    tabs: sheets.map((s) => ({
      title: s.properties?.title ?? "",
      sheetId: s.properties?.sheetId ?? 0,
      hidden: s.properties?.hidden === true,
      protectedRanges: (s.protectedRanges ?? []).map((p) => ({ warningOnly: p.warningOnly === true })),
    })),
    timeZone: meta.properties?.timeZone ?? null,
    locale: meta.properties?.locale ?? null,
    namedRanges: (meta.namedRanges ?? []).map((n) => readsOf(n.range ?? {})),
    formulas: {},
    validations: {},
    conditionalFormats: {},
    sources: [],
    writes,
    weekNumbers,
  };
  for (const s of sheets) {
    const tab = s.properties?.title ?? "";
    const formulas: Record<string, string> = {};
    const validations: Record<string, string[]> = {};
    for (const block of s.data ?? []) {
      (block.rowData ?? []).forEach((row, r) => (row.values ?? []).forEach((cell, c) => {
        const at = a1((block.startColumn ?? 0) + c, (block.startRow ?? 0) + r);
        const f = cell.userEnteredValue?.formulaValue;
        if (f !== undefined) formulas[at] = f;
        const rule = ruleFormulas(cell.dataValidation?.condition);
        if (rule.length > 0) validations[at] = rule;
        const pivot = cell.pivotTable?.source;
        if (pivot) input.sources.push({ kind: "pivot table", on: tab, reads: readsOf(pivot) });
      }));
    }
    for (const chart of s.charts ?? []) for (const g of chartSources(chart.spec)) input.sources.push({ kind: "chart", on: tab, reads: readsOf(g) });
    for (const table of s.tables ?? []) if (table.range) input.sources.push({ kind: "table", on: tab, reads: readsOf(table.range) });
    input.formulas[tab] = formulas;
    input.validations[tab] = validations;
    input.conditionalFormats[tab] = (s.conditionalFormats ?? []).map((cf) => ({
      ranges: (cf.ranges ?? []).map(gridRangeRect),
      formulas: [
        ...(cf.booleanRule?.condition?.values ?? []).map((v) => v.userEnteredValue ?? ""),
        ...Object.values(cf.gradientRule ?? {}).map((p) => p?.value ?? ""),
      ].filter((v) => v.startsWith("=")),
    }));
  }
  return input;
}

/**
 * Data validation, conditional formats and named ranges that point at a tab the file no longer has, at the Food Menu,
 * or at a lost reference (`#REF!`), read from a `spreadsheets.get` with `REFERENCE_CHECK_FIELDS` (no cell values).
 * Text naming Coaching (an INDIRECT target) counts once the file has no Coaching tab. Run after a write: a Food Menu
 * dropdown left on a client file lists nothing once the Food Menu is gone.
 */
export function referenceProblems(meta: SheetFormulasMeta): string[] {
  const input = conversionInputFrom(meta, {}, []);
  const titles = input.tabs.map((t) => t.title);
  const exists = (tab: string) => titles.some((t) => same(t, tab));
  const label = (tab: string) => (KNOWN_TABS.has(tab) ? `"${tab}"` : `tab #${titles.indexOf(tab) + 1}`);
  const broken = (formula: string) =>
    /#REF!/i.test(formula) ||
    refsFoodMenu(formula) ||
    (!exists(COACHING_TAB) && namesCoachingInText(formula)) ||
    formulaRefs(formula).some((r) => r.sheet !== null && !exists(r.sheet));

  const problems: string[] = [];
  const badRules = new Map<string, string[]>();
  for (const [tab, cells] of Object.entries(input.validations)) for (const [cell, rule] of Object.entries(cells)) if (rule.some(broken)) add(badRules, tab, cell);
  problems.push(...grouped("data validation that reads a missing tab, the Food Menu or a lost reference", badRules, label));
  for (const [tab, rules] of Object.entries(input.conditionalFormats)) {
    rules.forEach((rule, i) => {
      if (rule.formulas.some(broken)) problems.push(`conditional format ${i + 1} on ${label(tab)} (${rule.ranges.map(rectA1).join(", ")}) reads a missing tab, the Food Menu or a lost reference`);
    });
  }
  for (const n of input.namedRanges) {
    if (!exists(n.tab)) problems.push(`a named range points at ${rectA1(n.rect)} on a tab the file does not have`);
    else if (isFoodMenu(n.tab)) problems.push(`a named range points at the Food Menu (${rectA1(n.rect)})`);
  }
  return problems;
}

/** The field mask for `referenceProblems`: tab names, conditional formats, named ranges and each cell's validation, no values. */
export const REFERENCE_CHECK_FIELDS = "namedRanges,sheets(properties(sheetId,title),conditionalFormats,data(startRow,startColumn,rowData.values.dataValidation))";
