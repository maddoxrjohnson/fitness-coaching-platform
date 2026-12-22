import { plural } from "../plural";
import { type Rect, cellIndex, forEachCell, gridRangeRect, inRange, rectA1 } from "./a1";
import { CLIENT_FILE_LOCALE, CLIENT_FILE_TIME_ZONE, CLIENT_TABS, COACHING_TAB, type ClientFileWrites, DAY_TAB_VALIDATION_CLEARS, FOOD_MENU_TAB, checkClientFileWrites, managedFormulasLeftOut, partsHalfWritten } from "./client-file";
import { COACHING_LOG_FIRST_ROW, COACHING_LOG_WEEKS, coachingAssumedFormulas } from "./client-formulas";
import { DAY_TAB } from "./day-tab-cells";
import { dynamicRefs, formulaRefs, indirectNamesDeletedTab, isCoaching, isFoodMenu, maySpill, namesCoachingInText, readsCoaching, refsFoodMenu, sameTab, usesTableRef } from "./formula-refs";
import type { GridRange } from "./protection";
import { templateFormulaMismatches } from "./sheet-write";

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

/** A conditional-format rule: where it applies and the formulas its condition uses. */
type ConditionalFormat = { ranges: Rect[]; formulas: string[] };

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
type DataSource = { kind: "chart" | "pivot table" | "table"; on: string; reads: { tab: string; rect: Rect } };

type ConversionFindings = {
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

const DAY_TABS = new Set<string>(Object.values(DAY_TAB));
/** Whether the conversion removes a cell's data validation (the day tabs' Food Menu dropdowns on food cells and salt boxes). */
export const validationReplaced = (tab: string, cell: string) => DAY_TABS.has(tab) && DAY_TAB_VALIDATION_CLEARS.some((range) => inRange(cell, range));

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
  return [...byTab].map(([tab, cells]) => `${what} on ${label(tab)} (${plural(cells.length, "cell")}): ${listed(cells)}`);
}

const add = (m: Map<string, string[]>, tab: string, cell: string) => m.set(tab, [...(m.get(tab) ?? []), cell]);

/** The old config tab of files made by the superseded Plan-tab pipeline; named in messages, never expected. */
const OLD_PLAN_TAB = "Plan";
const KNOWN_TABS = new Set<string>([...CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB, OLD_PLAN_TAB]);

/** How a finding names a tab. One outside the known set is named by its position, so a tab called after the client never gets printed. */
const tabLabel = (titles: readonly string[]) => (tab: string) => (KNOWN_TABS.has(tab) ? `"${tab}"` : `tab #${titles.indexOf(tab) + 1}`);

/** What converting this file in place would do and what would block it; nothing here talks to Google. */
export function conversionFindings(input: ConversionInput): ConversionFindings {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const titles = input.tabs.map((t) => t.title);
  const label = tabLabel(titles);
  const goes = (tab: string) => isCoaching(tab) || isFoodMenu(tab);

  // Tabs: Coaching and the Food Menu are deleted; what is left must be exactly the client tabs.
  for (const t of [COACHING_TAB, FOOD_MENU_TAB]) if (!titles.includes(t)) blockers.push(`there is no "${t}" tab to delete: the file is not a hand-built client sheet`);
  for (const t of CLIENT_TABS) if (!titles.includes(t)) blockers.push(`missing client tab "${t}"`);
  for (const t of titles) if (!KNOWN_TABS.has(t) || t === OLD_PLAN_TAB) blockers.push(`unexpected ${label(t)}: the converted file may hold only the client tabs`);

  // The app's writes: within the client-file rules, and holding every managed formula.
  blockers.push(...checkClientFileWrites(input.writes));
  const formulasLeftOut = managedFormulasLeftOut(input.writes);
  if (formulasLeftOut.length > 0) blockers.push(`the app's writes leave out ${formulasLeftOut.length} of the formula cells it manages (first: ${formulasLeftOut[0]})`);
  for (const { part, whose, cells } of partsHalfWritten(input.writes)) blockers.push(`the app's writes hold ${part} only in part: ${cells.length} of ${whose} cells are left out (first: ${cells[0]})`);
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
    if (assumed.length > 0) blockers.push(`cells on "${COACHING_TAB}" that the app's formulas stand in for do not hold the template's formula (${plural(assumed.length, "cell")}): ${listed(assumed)}`);
    const weeks = Array.from({ length: COACHING_LOG_WEEKS }, (_, i) => i).filter((i) => input.weekNumbers[i] !== i + 1).map((i) => `A${COACHING_LOG_FIRST_ROW + i}`);
    if (weeks.length > 0) blockers.push(`the week numbers on "${COACHING_TAB}" are not 1 to ${COACHING_LOG_WEEKS}, as the app's formulas write them (${plural(weeks.length, "cell")}): ${listed(weeks)}`);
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

type ConditionValue = { userEnteredValue?: string };
/** The parts of a `spreadsheets.get` response (formulas and rules only) that `conversionInputFrom` reads. */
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
    forEachCell(s.data, (cell, at) => {
      const f = cell.userEnteredValue?.formulaValue;
      if (f !== undefined) formulas[at] = f;
      const rule = ruleFormulas(cell.dataValidation?.condition);
      if (rule.length > 0) validations[at] = rule;
      const pivot = cell.pivotTable?.source;
      if (pivot) input.sources.push({ kind: "pivot table", on: tab, reads: readsOf(pivot) });
    });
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
  const exists = (tab: string) => titles.some((t) => sameTab(t, tab));
  const label = tabLabel(titles);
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
