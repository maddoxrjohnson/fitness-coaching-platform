import { DIETS, MAX_INTRA_AFTER, type Plan } from "../plan/types";
import { utcOffsetMinutes } from "../checkins/schedule";
import type { ClientContact } from "./dashboard-cells";
import { clientSetupCells, dateSerial, type ClientSetup } from "./setup-cells";
import { INTRA_ROW, planToCoachingCells, ROTATION_COLUMN, TARGET_ROW } from "./coaching-cells";
import { DAY_TAB, intraRow } from "./day-tab-cells";

export type FormulaCells = Record<string, Record<string, string>>;
/** The client record's values a write needs: its setup, show date and contact details (the Dashboard's name, email and phone). */
export type FormulaClient = ClientSetup & { showDate: string | null; contact: ClientContact };

const ref = (col: string, row: number) => `Coaching!$${col}$${row}`;
const ifSet = (source: string) => `=IF(${source}="","",${source})`;
const TARGET_COLUMNS = ["G", "C", "D", "F", "E", "H", "I", "J"];
/** Coaching target columns where 0 means no target: protein C, carbs D, fiber E, fat F, calories G, sodium H, potassium I. */
const TARGET_ZERO_IS_BLANK = ["C", "D", "E", "F", "G", "H", "I"];
const DAY_WORDS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];

/** Original master formulas, including nutrient cells that the resolved-value writer replaces.
 * Keep these separate from formula writes: conversion must recognize BOTH kinds of replacement.
 * The independent fixture is extracted from the blank master, never imported by production code.
 */
export function templateCoachingFormulas(): FormulaCells {
  const dashboard: Record<string, string> = {
    I5: ifSet(ref("O", 10)),
    B15: `=IF('Daily Tracker'!$B$6="","","Week "&MIN(52,MAX(1,INT((${ref("S", 10)}-'Daily Tracker'!$B$6)/7)+1)))`,
    B18: `=IF(${ref("R", 11)}="","TBD",${ref("R", 11)})`,
    A28: ifSet(ref("B", 12)),
    B28: `=IF(OR(${ref("B", 10)}="",${ref("B", 11)}=""),"",${ref("B", 10)}&" x "&${ref("B", 11)})`,
    D28: ifSet(ref("B", 9)),
    A29: ifSet(ref("B", 13)),
  };
  const tracker: Record<string, string> = {
    C3: ifSet(ref("O", 11)), I3: ifSet(ref("S", 10)),
    A4: `=IF($B$6="","","THIS WEEK:  Week "&MIN(52,MAX(1,INT((${ref("S", 10)}-$B$6)/7)+1))&"  (from "&TEXT($B$6+7*(MIN(52,MAX(1,INT((${ref("S", 10)}-$B$6)/7)+1))-1),"ddd m/d")&")")`,
    D4: `=IF(OR(${ref("B", 10)}="",${ref("B", 11)}=""),"CARDIO: not set","CARDIO:  "&${ref("B", 10)}&" x "&${ref("B", 11)}&" min  ("&${ref("B", 9)}&" min / week)")`,
    H4: `=IF(${ref("B", 12)}="","STEPS: not set","STEPS:  "&TEXT(${ref("B", 12)},"#,##0")&" avg / day")`,
  };
  for (let week = 0; week < 52; week++) {
    dashboard[`AA${week + 2}`] = `=${ref("A", week + 18)}`;
    dashboard[`AB${week + 2}`] = `=IF(OR(${ref("F", week + 18)}="",$B$10=""),NA(),${ref("F", week + 18)}-$B$10)`;
    const row = week * 8 + 13;
    tracker[`J${row}`] = `=IF(AND(ISNUMBER(I${row}),ISNUMBER(${ref("B", 9)})),I${row}-${ref("B", 9)},"")`;
  }

  const cells: FormulaCells = { Dashboard: dashboard, "Daily Tracker": tracker };
  DIETS.forEach((diet, i) => {
    const targetRow = TARGET_ROW[diet];
    const on = ref("K", INTRA_ROW[diet]);
    const day: Record<string, string> = { Z1: `=${on}`, Z2: `=${ref("R", 10)}`, C3: `=${ref("B", targetRow)}` };
    TARGET_COLUMNS.forEach((col, j) => {
      day[`${String.fromCharCode(70 + j)}6`] = ifSet(ref(col, targetRow));
      dashboard[`${String.fromCharCode(66 + j)}${22 + i}`] = ifSet(ref(col, targetRow));
    });
    ROTATION_COLUMN.forEach((col, j) => { day[`F${11 + j}`] = ifSet(ref(col, 5)); });
    for (let meal = 1; meal <= 7; meal++) {
      const row = 19 + meal * 11;
      const carbs = ref("K", targetRow);
      day[`D${row}`] = `=IF(AND(${on}="On",${ref("R", 10)}=${meal},$C$3>=${meal}),IF(${carbs}="","",${carbs}),"")`;
      // These originals are for recognizing source formulas only. Do NOT write them:
      // K/L are supplied by planToDayTabCells, which resolves the Food Menu lookups.
      day[`K${row}`] = intraNutrientFormula(row, "I", "O", "B93");
      day[`L${row}`] = intraNutrientFormula(row, "J", "R", "C94");
      day[`O${row}`] = `=IF(D${row}="","","+ Salt "&${ref("O", 14)}&" tsp  ·  NoSalt "&${ref("R", 14)}&" tsp.   Begin sipping on the way to the gym; finish by halfway through the lift.")`;
    }
    cells[DAY_TAB[diet]] = day;
  });

  const training: Record<string, string> = {};
  const logbook: Record<string, string> = {};
  ROTATION_COLUMN.forEach((col, i) => {
    const trainRest = ref(col, 8);
    training[`N${i + 1}`] = `=${trainRest}`;
    training[`A${13 + i * 13}`] = `="DAY ${i + 1}  —  ${DAY_WORDS[i]}  —  "&IF(${trainRest}="Rest","REST DAY","TRAINING DAY")`;
    training[`B${14 + i * 13}`] = `=IF(${trainRest}="Rest","${DAY_WORDS[i]}  —  REST DAY","${DAY_WORDS[i]}")`;
    logbook[`NH${i + 1}`] = `=${trainRest}`;
  });
  cells["Training Plan"] = training;
  cells.Logbook = logbook;
  return cells;
}

function intraNutrientFormula(row: number, nutrient: string, salt: string, seasoning: string): string {
  const food = "'Coach - Food Menu'!";
  const match = `MATCH(C${row},${food}$A:$A,0)`;
  const factor = `INDEX(${food}$G:$G,${match})`;
  const seasoningRef = seasoning.replace(/([A-Z]+)(\d+)/, "$$$1$$$2");
  return `=IFERROR(IF(N(${factor})>0,D${row}*${factor},D${row})/100*INDEX(${food}$${nutrient}:$${nutrient},${match}),0)+IF(D${row}="",0,IFERROR(INDEX(${food}$B$98:$B$105,MATCH(${ref(salt, 14)}&"",${food}$A$98:$A$105,0)),0)/0.25*${food}${seasoningRef})`;
}

/** A Sheets literal, never USER_ENTERED input. Quotes double inside string literals. */
function literal(value: string | number | null, cell: string): string {
  if (value === null) return '""';
  if (typeof value === "string") return `"${value.replaceAll('"', '""')}"`;
  if (!Number.isFinite(value)) throw new Error(`Sheet formula numbers must be finite (Coaching ${cell}).`);
  return String(sheetNumber(value));
}

/** Cuts float noise (1900.6999999999998) to 15 significant digits before it reaches formula text.
 * Assumption, not yet confirmed against a real sheet: Sheets stores
 * 15 significant digits, so longer number text would come back different from what was written. */
export const sheetNumber = (value: number) => Number(value.toPrecision(15));

/** Expression bodies without '=', keyed by the original Coaching address.
 * Dates are sheet serials. Today still needs a fresh write after a DST change.
 */
export function coachingExpressions(plan: Plan, client: FormulaClient, at: Date): Record<string, string> {
  const expressions = Object.fromEntries(Object.entries(planToCoachingCells(plan)).map(([cell, value]) => [cell, literal(value, cell)]));
  const setup = clientSetupCells(client, at);
  expressions.O10 = literal(setup.O10 ?? "", "O10");
  expressions.O11 = literal(setup.O11 ?? "", "O11");
  expressions.R11 = literal(client.showDate ? dateSerial(client.showDate) : null, "R11");
  // The old S12 dropdown allowed only whole hours. A formula can represent fractional offsets directly.
  expressions.S10 = `INT(NOW()+(${sheetNumber(utcOffsetMinutes(at, client.timezone) / 60)})/24)`;
  // A goal of 0 means no goal, so the sheet's own "not set" text shows (the app reads 0 the same way).
  for (const cell of ["B9", "B10", "B12"]) if (expressions[cell] === "0") expressions[cell] = '""';
  // The same for each day's targets (protein to potassium, calories included): a 0 leaves the target and its DIFF blank
  // (the day tabs and Dashboard show them through IF(x="","",x)). Never the meal count B (the day tab's $C$3 is used as
  // a number) or intra carbs K.
  for (const diet of DIETS) for (const col of TARGET_ZERO_IS_BLANK) {
    const cell = `${col}${TARGET_ROW[diet]}`;
    if (expressions[cell] === "0") expressions[cell] = '""';
  }
  // Minutes per session stay computed from the weekly total (not the editor's typed number), to one decimal.
  const { weeklyMinutes, sessionsPerWeek } = plan.cardio;
  expressions.B11 = literal(weeklyMinutes > 0 && sessionsPerWeek > 0 ? Math.round((weeklyMinutes / sessionsPerWeek) * 10) / 10 : null, "B11");
  DIETS.forEach((diet) => { expressions[`J${TARGET_ROW[diet]}`] = literal(plan.targets[diet].water, `J${TARGET_ROW[diet]}`); });
  for (let week = 0; week < 52; week++) {
    expressions[`A${18 + week}`] = String(week + 1);
    expressions[`F${18 + week}`] = `'Daily Tracker'!$E$${13 + week * 8}`;
  }
  return expressions;
}

/** The day-tab intra nutrient cells (K and L on the intra row after meals 1 to 7) that the value writer owns.
 * Their template formulas read the Food Menu as well as Coaching, so they are never written as formulas.
 */
const VALUE_OWNED_DAY_CELLS: ReadonlySet<string> = new Set(Array.from({ length: MAX_INTRA_AFTER }, (_, i) => intraRow(i + 1)).flatMap((row) => [`K${row}`, `L${row}`]));
const DAY_TAB_NAMES: ReadonlySet<string> = new Set(Object.values(DAY_TAB));
const isManaged = (tab: string, cell: string) => !(DAY_TAB_NAMES.has(tab) && VALUE_OWNED_DAY_CELLS.has(cell));

/** The addresses of the formula cells the app manages, by tab: every cell `clientFormulaCells` writes, whatever the plan or client. */
export const MANAGED_FORMULA_ADDRESSES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(templateCoachingFormulas()).map(([tab, cells]) => [tab, new Set(Object.keys(cells).filter((cell) => isManaged(tab, cell)))]),
);

/** Formula writes only. The intra nutrient cells that also read the Food Menu stay owned by the value writer. */
export function clientFormulaCells(plan: Plan, client: FormulaClient, at: Date): FormulaCells {
  const expressions = coachingExpressions(plan, client, at);
  return Object.fromEntries(Object.entries(templateCoachingFormulas()).map(([tab, cells]) => [tab,
    Object.fromEntries(Object.entries(cells)
      .filter(([cell]) => isManaged(tab, cell))
      .map(([cell, formula]) => [cell, formula.replace(/Coaching!\$([A-Z]+)\$(\d+)/g, (_match, col: string, row: string) => {
        const expression = expressions[`${col}${row}`];
        if (expression === undefined) throw new Error(`Unmapped Coaching cell ${col}${row}.`);
        // Parentheses preserve precedence for negative values and compound expressions.
        return `(${expression})`;
      })])),
  ]));
}

/** The first row of the Coaching tab's 52-week log, and how many weeks it holds. */
export const COACHING_LOG_FIRST_ROW = 18;
export const COACHING_LOG_WEEKS = 52;

/**
 * What the template's Coaching tab holds in the cells `coachingExpressions` stands in for with an expression of its
 * own rather than the coach's typed value: minutes per session (B11), today (S10) and each week's average weight
 * (F18:F69), by Coaching address. The week numbers (A18:A69) are typed numbers 1 to 52, not formulas. Before the tab
 * is deleted from a hand-built file, the conversion checks its cells still hold these: a file whose Coaching tab
 * computes them differently would show its client other numbers afterwards. Copied from the blank master's formula
 * text; Google's read of a real file is the authority, and the conversion's dry run compares with it.
 */
export function coachingAssumedFormulas(): Record<string, string> {
  const cells: Record<string, string> = {
    B11: '=IF(AND(ISNUMBER(B9),ISNUMBER(B10),B10>0),B9/B10,"")',
    S10: "=INT(NOW()+S12/24)",
  };
  for (let week = 0; week < COACHING_LOG_WEEKS; week++) {
    const average = `'Daily Tracker'!$E$${13 + week * 8}`;
    cells[`F${COACHING_LOG_FIRST_ROW + week}`] = `=IF(${average}="","",${average})`;
  }
  return cells;
}
