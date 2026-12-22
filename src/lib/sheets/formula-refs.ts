import { COACHING_TAB, FOOD_MENU_TAB, outsideTextLiterals } from "./client-file";

/**
 * What a formula's text says it reads: its A1 references, the deleted tabs (Coaching and the Food Menu) it names by
 * reference or in text, and the signs of references or results nothing can check from the text alone.
 */

export const sameTab = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const isCoaching = (tab: string) => sameTab(tab, COACHING_TAB);
export const isFoodMenu = (tab: string) => sameTab(tab, FOOD_MENU_TAB);

/**
 * One cell or range reference in a formula; `sheet` is null when the formula names none (its own tab), `range` is as
 * written ("A1:B2", "D:D", "A2:A"; a reversed "B2:A1" stays so), without the $ signs or a sheet repeated on its end.
 */
type FormulaRef = { sheet: string | null; range: string };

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
const REPEATED_SHEET = new RegExp(`:(?:${SHEET})!`);

/** The A1 references a formula makes. Named ranges and references built by INDIRECT are not seen (see `dynamicRefs`). */
export function formulaRefs(formula: string): FormulaRef[] {
  return [...outsideTextLiterals(formula).matchAll(REF)].map(([, sheet, range]) => ({
    sheet: sheet === undefined ? null : sheet.startsWith("'") ? sheet.slice(1, -1).replace(/''/g, "'") : sheet,
    range: range.replace(REPEATED_SHEET, ":").replaceAll("$", "").toUpperCase(),
  }));
}

/** Whether a formula references the Food Menu, anywhere in its text (quoted sheet names inside INDIRECT strings count). */
export const refsFoodMenu = (formula: string) => formula.toLowerCase().includes(`'${FOOD_MENU_TAB.toLowerCase()}'!`) || formulaRefs(formula).some((r) => r.sheet !== null && isFoodMenu(r.sheet));

/**
 * Whether a formula names a Coaching cell inside a text literal, as `INDIRECT("Coaching!B9")` does. Such a formula
 * reads the tab without a reference, and wrapped in IFERROR it would show a blank, not `#REF!`, once the tab is gone,
 * so no later check would see it. A literal that only holds the word ("Coaching call") does not count.
 */
export const namesCoachingInText = (formula: string) => stringsOf(formula).some((t) => /(^|[^A-Za-z0-9_.'])coaching!|'coaching'!/i.test(t));

/** Whether a formula on a tab that stays reads the Coaching tab: by a reference, or by naming it in text (INDIRECT). */
export const readsCoaching = (formula: string) => formulaRefs(formula).some((r) => r.sheet !== null && isCoaching(r.sheet)) || namesCoachingInText(formula);

/**
 * Whether a formula uses INDIRECT and holds a text literal that names a deleted tab, in any case and with or without
 * the "!": `INDIRECT("Coaching"&"!B9")` or `INDIRECT(ADDRESS(9,2,1,TRUE,"Coaching"))` reads the tab with no reference
 * for Sheets to rewrite, so once the tab is gone its text never gains `#REF!`, and inside IFERROR it shows a blank:
 * no read-back would see it. A literal that merely holds the word counts too, which errs towards refusing.
 */
export const indirectNamesDeletedTab = (formula: string) =>
  /(?<![A-Za-z0-9_.])INDIRECT\s*\(/i.test(outsideTextLiterals(formula)) && stringsOf(formula).some((t) => /coaching|coach - food menu/i.test(t));

/** Whether a formula's references cannot be checked statically: any INDIRECT, or OFFSET next to a Food Menu reference. */
export function dynamicRefs(formula: string): boolean {
  const text = outsideTextLiterals(formula);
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
  const text = outsideTextLiterals(formula);
  return SPILL_CALL.test(text) || text.includes("{");
};

/** Whether a formula uses a structured table reference such as Table1[Amount]. */
export const usesTableRef = (formula: string) => /[A-Za-z_][A-Za-z0-9_.]*\[/.test(outsideTextLiterals(formula));
