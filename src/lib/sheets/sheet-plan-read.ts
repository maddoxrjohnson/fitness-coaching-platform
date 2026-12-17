import type { SeasoningSet } from "../foodbank/seasoning";
import { type FoodBank, computeRow } from "../nutrition/calc";
import { dayTotals, intraTotals, mealTotals } from "../plan/totals";
import {
  DIETS,
  type DietKey,
  MAX_INTRA_AFTER,
  MAX_MEALS,
  type Plan,
  SLOTS,
  SLOT_LABEL,
  WEEKDAYS,
  emptyPlan,
  targetCalories,
} from "../plan/types";
import { DIET_WORD, INTRA_ROW, NO_TSP_LABEL, ROTATION_COLUMN, TARGET_ROW } from "./coaching-cells";
import { BLOCK_ROWS, DAY_TAB, VEG_PLACEHOLDER, intraRow, mealFirstRow, planToDayTabCells } from "./day-tab-cells";
import { cellIndex, quoted } from "./sheet-write";

/**
 * Reading a plan back out of an existing client sheet (one built by hand from the template, before the app), so the
 * coach can check that the app computes the same numbers before it takes over the file. Pure: the caller does the
 * GETs. Nothing here writes anywhere.
 */

/** Rows as a values read returns them (UNFORMATTED_VALUE): trailing blanks left out. */
export type Grid = readonly (readonly unknown[])[];

/** A cell's value, or "" when the read left it out. */
export function valueAt(grid: Grid, a1: string): unknown {
  const { row, column } = cellIndex(a1);
  return grid[row]?.[column] ?? "";
}

/** Last row the reader needs on a day tab: meal 8's Veg row is 105. */
const DAY_TAB_LAST_ROW = mealFirstRow(MAX_MEALS) + SLOTS.length - 1;

/** The four ranges to read, in this order: the coach tab (Coaching, or Plan once converted), then High, Low, Refeed. */
export const planReadRanges = (planTab: string): string[] => [
  `${quoted(planTab)}!A1:S14`,
  ...DIETS.map((d) => `${quoted(DAY_TAB[d])}!A1:P${DAY_TAB_LAST_ROW}`),
];

/** Text labels of the blank template's coach tab that the reader relies on (checked, never written). */
const PLAN_TAB_LABELS: Record<string, string> = {
  A4: "Day",
  B4: "# Meals",
  C4: "Protein (g)",
  D4: "Carbs (g)",
  E4: "Fiber (g)",
  F4: "Fat (g)",
  G4: "Calories",
  H4: "Sodium (mg)",
  I4: "Potassium (mg)",
  K4: "Intra carbs (g)",
  M4: "MON",
  N4: "TUES",
  O4: "WED",
  P4: "THURS",
  Q4: "FRI",
  R4: "SAT",
  S4: "SUN",
  L5: "Diet",
  L8: "Train",
  A9: "Weekly cardio target (min):",
  A10: "Cardio sessions per week:",
  A11: "Minutes per session:",
  A12: "Step goal (avg per day):",
  A13: "Cardio notes for client:",
  J9: "INTRA-WORKOUT",
  P10: "Intra after meal",
  L14: "Intra added salt (tsp)",
  P14: "Intra NoSalt (tsp)",
};

const MEAL_TOTAL_LABELS = ["CALS", "PRO", "CARB", "FAT", "FIBER", "Na", "K"];

/**
 * The salt boxes' labels: new plan sheets say "(tsp)" next to them; older ones say the same words without " (tsp)",
 * which the reader still takes (`LEGACY_LABELS`).
 */
export const SALT_LABEL = "ADDED SALT (tsp)";
export const NO_SALT_LABEL = "ADDED NO SALT (tsp)";
const LEGACY_LABELS: Readonly<Record<string, string>> = { [SALT_LABEL]: "ADDED SALT", [NO_SALT_LABEL]: "ADDED NO SALT" };

/** Text labels of a blank day tab that the reader relies on. */
export function dayTabLabels(): Record<string, string> {
  const labels: Record<string, string> = { E7: "TOTAL", A20: "MEAL", B20: "SLOT", C20: "FOOD ITEM", D20: "AMOUNT", E20: "UNIT", F20: "CALS", M20: "MEAL TOTALS" };
  for (let n = 1; n <= MAX_MEALS; n++) {
    const first = mealFirstRow(n);
    SLOTS.forEach((s, i) => (labels[`B${first + i}`] = SLOT_LABEL[s]));
    MEAL_TOTAL_LABELS.forEach((t, i) => (labels[`M${first + i}`] = t));
    labels[`O${first + 6}`] = SALT_LABEL;
    labels[`O${first + 7}`] = NO_SALT_LABEL;
  }
  for (let n = 1; n <= MAX_INTRA_AFTER; n++) labels[`B${intraRow(n)}`] = "Intra";
  return labels;
}

export const planTabLabels = (): Record<string, string> => ({ ...PLAN_TAB_LABELS });

const sameText = (v: unknown, want: string) => typeof v === "string" && v.trim().toLowerCase() === want.toLowerCase();
/** `sameText`, also taking a label's older wording. */
const sameLabel = (v: unknown, want: string) => sameText(v, want) || (Object.hasOwn(LEGACY_LABELS, want) && sameText(v, LEGACY_LABELS[want]));

/** Cells whose label differs from the blank template, as "Tab!A1". Empty means the layout is the one the reader knows. */
export function layoutProblems(planTab: string, plan: Grid, days: Record<DietKey, Grid>): string[] {
  const out: string[] = [];
  for (const [a1, want] of Object.entries(PLAN_TAB_LABELS)) if (!sameText(valueAt(plan, a1), want)) out.push(`${planTab}!${a1}`);
  const day = dayTabLabels();
  for (const d of DIETS) for (const [a1, want] of Object.entries(day)) if (!sameLabel(valueAt(days[d], a1), want)) out.push(`${DAY_TAB[d]}!${a1}`);
  return out;
}

export type SheetPlanRead = {
  plan: Plan;
  /** Cells the plan could not take as they are (a word or number it does not understand). The plan holds a default there. */
  problems: string[];
  /** Differences the app would make when it takes the file over (cells it would clear or rewrite), not errors. */
  notes: string[];
};

/**
 * Rebuilds the plan from the sheet's input cells: targets (water included), intra block, rotation and cardio from the coach tab, foods,
 * amounts and salt boxes from the day tabs. `hiddenDays` are day types whose tab is hidden (only Refeed may be). The
 * result still needs `validatePlan` with the food bank and TSP table, as any plan does before it is saved.
 */
export function planFromSheet(planTab: string, plan: Grid, days: Record<DietKey, Grid>, hiddenDays: ReadonlySet<DietKey>): SheetPlanRead {
  const p = emptyPlan();
  const problems: string[] = [];
  const notes: string[] = [];

  /** A number cell; text that is a number counts (sheet arithmetic converts it too), with a note. */
  const numeric = (tab: string, a1: string, v: unknown): number | null => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      notes.push(`${tab}!${a1}: a number stored as text; the app writes it as a number`);
      return Number(v);
    }
    return null;
  };
  const number = (tab: string, grid: Grid, a1: string): number => {
    const v = valueAt(grid, a1);
    if (v === "") return 0;
    const n = numeric(tab, a1, v);
    if (n !== null) return n;
    problems.push(`${tab}!${a1}: not a number`);
    return 0;
  };
  const wholeIn = (tab: string, a1: string, n: number, max: number) => {
    if (!Number.isInteger(n) || n < 1 || n > max) problems.push(`${tab}!${a1}: not a whole number from 1 to ${max}`);
  };
  /** A TSP box: the label as text; the template's "0" means none, as the app writes it. */
  const tsp = (grid: Grid, a1: string): string => {
    const v = valueAt(grid, a1);
    const text = typeof v === "number" || typeof v === "string" ? String(v).trim() : "";
    return text === NO_TSP_LABEL ? "" : text;
  };

  for (const d of DIETS) {
    const r = TARGET_ROW[d];
    const t = p.targets[d];
    t.meals = number(planTab, plan, `B${r}`);
    wholeIn(planTab, `B${r}`, t.meals, MAX_MEALS);
    t.protein = number(planTab, plan, `C${r}`);
    t.carbs = number(planTab, plan, `D${r}`);
    t.fiber = number(planTab, plan, `E${r}`);
    t.fat = number(planTab, plan, `F${r}`);
    t.sodiumMg = number(planTab, plan, `H${r}`);
    t.potassiumMg = number(planTab, plan, `I${r}`);
    t.intraCarbs = number(planTab, plan, `K${r}`);
    // Water is optional: a blank cell is no target, not 0, and text such as "4 L" reads as none without blocking.
    const water = valueAt(plan, `J${r}`);
    if (water !== "") {
      t.water = numeric(planTab, `J${r}`, water);
      if (t.water === null) notes.push(`${planTab}!J${r}: water is not a number; the app reads it as no target`);
    }
    const sw = valueAt(plan, `K${INTRA_ROW[d]}`);
    if (sameText(sw, "On")) t.intraOn = true;
    else if (!sameText(sw, "Off") && sw !== "") problems.push(`${planTab}!K${INTRA_ROW[d]}: not On or Off`);
    // The sheet places no intra amount when the carbs cell is blank, so its salt boxes add nothing; the app writes 0 g and adds them.
    if (t.intraOn && valueAt(plan, `K${r}`) === "") notes.push(`${planTab}!K${r}: intra is On with no carbs; the app writes 0 g, so the intra salt boxes start counting`);

    const calories = valueAt(plan, `G${r}`);
    const sheetCalories = calories === "" ? 0 : calories;
    if (typeof sheetCalories !== "number" || Math.abs(sheetCalories - targetCalories(t)) > 1e-6) notes.push(`${planTab}!G${r}: calories ${String(calories)} in the sheet, the app writes ${targetCalories(t)} (protein x4 + carbs x4 + fat x9)`);
  }
  for (const d of ["high", "low"] as const) if (hiddenDays.has(d)) problems.push(`${DAY_TAB[d]}: hidden, but the first two day types are always on`);
  if (hiddenDays.has("refeed")) p.days.refeed.enabled = false;

  p.intra.afterMeal = number(planTab, plan, "R10");
  wholeIn(planTab, "R10", p.intra.afterMeal, MAX_INTRA_AFTER);
  p.intra.salt = tsp(plan, "O14");
  p.intra.noSalt = tsp(plan, "R14");

  WEEKDAYS.forEach((w, i) => {
    const col = ROTATION_COLUMN[i];
    const word = valueAt(plan, `${col}5`);
    const diet = DIETS.find((d) => sameText(word, DIET_WORD[d]));
    if (diet) p.rotation[w].diet = diet;
    else problems.push(`${planTab}!${col}5: not High, Low or Refeed`);
    const train = valueAt(plan, `${col}8`);
    if (sameText(train, "Train")) p.rotation[w].training = "train";
    else if (!sameText(train, "Rest")) problems.push(`${planTab}!${col}8: not Train or Rest`);
  });

  p.cardio.weeklyMinutes = number(planTab, plan, "B9");
  p.cardio.sessionsPerWeek = number(planTab, plan, "B10");
  const perSession = number(planTab, plan, "B11");
  p.cardio.minutesPerSession = Math.round(perSession);
  if (p.cardio.minutesPerSession !== perSession) notes.push(`${planTab}!B11: minutes per session ${perSession} rounded to ${p.cardio.minutesPerSession}`);
  p.cardio.stepGoal = number(planTab, plan, "B12");
  const cardioNotes = valueAt(plan, "B13");
  p.cardio.notes = typeof cardioNotes === "string" || typeof cardioNotes === "number" ? String(cardioNotes).trim() : "";

  for (const d of DIETS) {
    const tab = DAY_TAB[d];
    const grid = days[d];
    const used = p.targets[d].meals;
    let pastCount = 0;
    let blankVeg = 0;
    for (let n = 1; n <= MAX_MEALS; n++) {
      const meal = p.meals[d][n - 1];
      const first = mealFirstRow(n);
      SLOTS.forEach((slot, i) => {
        const row = first + i;
        const rawFood = valueAt(grid, `C${row}`);
        const rawAmount = valueAt(grid, `D${row}`);
        let food = "";
        if (typeof rawFood === "string") food = rawFood.trim();
        else if (rawFood !== "") problems.push(`${tab}!C${row}: not a food name`);
        // The template shows this in an empty Veg slot, but the bank also has it as a real food: only with no amount is it empty.
        if (food.toLowerCase() === VEG_PLACEHOLDER.toLowerCase() && rawAmount === "") food = "";
        if (food === "") {
          if (rawAmount !== "" && rawAmount !== 0) notes.push(`${tab}!D${row}: an amount with no food; the app drops it`);
          if (slot === "veg" && n <= used && rawFood === "") blankVeg++;
          return;
        }
        if (n > used) pastCount++;
        let amount = 0;
        const asNumber = rawAmount === "" ? null : numeric(tab, `D${row}`, rawAmount);
        if (asNumber !== null) amount = asNumber;
        else if (rawAmount === "") notes.push(`${tab}!D${row}: a food with no amount; the app reads it as 0`);
        else problems.push(`${tab}!D${row}: not a number`);
        meal[slot] = { food, amount };
      });
      meal.salt = tsp(grid, `P${first + 6}`);
      meal.noSalt = tsp(grid, `P${first + 7}`);
    }
    if (blankVeg > 0) notes.push(`${tab}: ${blankVeg} empty Veg row(s) left fully blank; the app shows "${VEG_PLACEHOLDER}" there (unit g, all zeros)`);
    if (pastCount > 0) notes.push(`${tab}: ${pastCount} food(s) in meals past the meal count (${used}); the app keeps them in the plan but clears them from the sheet`);
  }

  return { plan: p, problems, notes };
}

/**
 * What a day tab should show for `plan`, by cell, in the cells the sheet computes: everything `planToDayTabCells`
 * resolves (unit, nutrients, Na/K meal totals, intra rows), plus CALS per row, the other meal totals and the day TOTAL
 * row. Meals past the day's meal count are left out (the sheet still shows their foods; the app would clear them).
 */
export function expectedDayTabValues(plan: Plan, day: DietKey, bank: FoodBank, seasoning: SeasoningSet): Record<string, string | number> {
  const resolved = planToDayTabCells(plan, day, bank, seasoning);
  // A meal count over the maximum is a read problem; capping here keeps the comparison from running off the meals.
  const used = Math.min(plan.targets[day].meals, MAX_MEALS);
  const out: Record<string, string | number> = {};
  const inUseRow = (row: number) => {
    for (let n = 1; n <= used; n++) if (row >= mealFirstRow(n) && row < mealFirstRow(n) + SLOTS.length) return true;
    return false;
  };
  const isIntraRow = (row: number) => Array.from({ length: MAX_INTRA_AFTER }, (_, i) => intraRow(i + 1)).includes(row);
  for (const [a1, v] of Object.entries(resolved)) {
    const col = a1.replace(/\d+$/, "");
    const row = Number(a1.slice(col.length));
    if (col === "C" || col === "D" || col === "P") continue; // inputs
    if (isIntraRow(row) || inUseRow(row)) out[a1] = v;
  }
  for (let n = 1; n <= used; n++) {
    const meal = plan.meals[day][n - 1];
    const first = mealFirstRow(n);
    SLOTS.forEach((slot, i) => {
      const food = meal[slot].food || (slot === "veg" ? VEG_PLACEHOLDER : "");
      out[`F${first + i}`] = computeRow(bank, food, meal[slot].food ? meal[slot].amount : 0).calories;
    });
    const t = mealTotals(meal, bank, seasoning);
    [t.calories, t.protein, t.carbs, t.fat, t.fiber].forEach((v, i) => (out[`N${first + i}`] = v));
  }
  for (let n = 1; n <= MAX_INTRA_AFTER; n++) {
    const m = n === plan.intra.afterMeal ? intraTotals(plan, day, bank, seasoning) : null;
    out[`F${intraRow(n)}`] = m ? m.protein * 4 + m.carbs * 4 + m.fat * 9 : 0;
  }
  const total = dayTotals(plan, day, bank, seasoning);
  (["calories", "protein", "carbs", "fat", "fiber", "sodiumMg", "potassiumMg"] as const).forEach((k, i) => (out[`${"FGHIJKL"[i]}7`] = total[k]));
  return out;
}

export type CellDiff = { tab: string; cell: string; app: string | number; sheet: unknown };

/**
 * Numbers agree to a millionth (relative). A blank sheet cell never matches a number: every compared number cell is a
 * formula in the template that always gives a number, so a blank one means its formula was deleted, and the app relies
 * on those formulas once it takes over.
 */
function same(app: string | number, sheet: unknown): boolean {
  if (typeof app === "number") return typeof sheet === "number" && Math.abs(app - sheet) <= 1e-6 * Math.max(1, Math.abs(app), Math.abs(sheet));
  return (typeof sheet === "string" || typeof sheet === "number" ? String(sheet) : "") === app;
}

/** Every computed day-tab cell where the app's value differs from the sheet's. */
export function compareWithSheet(plan: Plan, bank: FoodBank, seasoning: SeasoningSet, days: Record<DietKey, Grid>): { compared: number; diffs: CellDiff[] } {
  let compared = 0;
  const diffs: CellDiff[] = [];
  for (const d of DIETS) {
    for (const [cell, app] of Object.entries(expectedDayTabValues(plan, d, bank, seasoning))) {
      compared++;
      const sheet = valueAt(days[d], cell);
      if (!same(app, sheet)) diffs.push({ tab: DAY_TAB[d], cell, app, sheet });
    }
  }
  return { compared, diffs };
}

/**
 * A difference the app is expected to make: the unit cell of an in-use Veg row the sheet leaves fully blank, where the
 * app shows the placeholder with unit "g" and zeros. Every other difference stops a save.
 */
export function isBlankVegUnit(plan: Plan, diff: CellDiff): boolean {
  const day = DIETS.find((d) => DAY_TAB[d] === diff.tab);
  const m = /^E(\d+)$/.exec(diff.cell);
  if (!day || !m || diff.sheet !== "") return false;
  const offset = Number(m[1]) - mealFirstRow(1);
  const n = Math.floor(offset / BLOCK_ROWS) + 1;
  return offset >= 0 && offset % BLOCK_ROWS === SLOTS.indexOf("veg") && n <= Math.min(plan.targets[day].meals, MAX_MEALS) && plan.meals[day][n - 1].veg.food === "";
}

/** Why a plan read from a sheet must not be saved as the client's first plan; empty means it may be. */
export function saveRefusals(read: SheetPlanRead, valid: boolean, diffs: readonly CellDiff[], hasPlan: boolean): string[] {
  const unexplained = diffs.filter((d) => !isBlankVegUnit(read.plan, d)).length;
  return [
    read.problems.length ? "cells failed to read" : "",
    valid ? "" : "the plan does not validate",
    unexplained ? `${unexplained} computed cell(s) differ` : "",
    hasPlan ? "the client already has a saved plan" : "",
  ].filter(Boolean);
}
