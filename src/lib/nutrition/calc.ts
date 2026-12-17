/**
 * Nutrition engine. Mirrors the meal-row formulas of the coaching workbook day tabs
 * (E:L columns) exactly, so app-computed values match what the template would show.
 *
 * Template semantics replicated here:
 *  - Food lookup is Excel MATCH(...,0): exact and case-insensitive, first match wins.
 *  - grams = amount * gramsPerUnit when gramsPerUnit > 0, otherwise the amount itself (grams).
 *  - each nutrient = grams / 100 * per-100g value; an empty bank cell counts as 0.
 *  - any failure (unknown food, non-numeric amount) yields 0 for every nutrient (IFERROR(...,0)).
 *  - calories = protein*4 + carbs*4 + fat*9, taken from the unrounded computed values.
 *  - unit label: the bank's unit name when gramsPerUnit > 0, otherwise "g"; blank when no food.
 */

export type Food = {
  name: string;
  proteinPer100: number | null;
  carbsPer100: number | null;
  fiberPer100: number | null;
  fatPer100: number | null;
  sodiumMgPer100: number | null;
  potassiumMgPer100: number | null;
  gramsPerUnit: number | null;
  unitName: string | null;
};

export type Macros = {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sodiumMg: number;
  potassiumMg: number;
};

export type RowResult = Macros & { unit: string };

export const ZERO_MACROS: Macros = {
  calories: 0,
  protein: 0,
  carbs: 0,
  fat: 0,
  fiber: 0,
  sodiumMg: 0,
  potassiumMg: 0,
};

export type FoodBank = ReadonlyMap<string, Food>;

const key = (name: string) => name.toLowerCase();

/** Builds a bank keyed like Excel MATCH: case-insensitive, first occurrence wins. */
export function buildFoodBank(foods: readonly Food[]): FoodBank {
  const bank = new Map<string, Food>();
  for (const f of foods) {
    const k = key(f.name);
    if (!bank.has(k)) bank.set(k, f);
  }
  return bank;
}

/** Excel-style numeric coercion for the AMOUNT cell: blank is 0, numeric text coerces, other text fails. */
function coerceAmount(raw: number | string | null | undefined): number | null {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const t = raw.trim();
  if (t === "") return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const n0 = (v: number | null) => v ?? 0;

export function computeRow(
  bank: FoodBank,
  foodName: string | null | undefined,
  amount: number | string | null | undefined,
): RowResult {
  if (foodName === null || foodName === undefined || foodName === "") {
    return { ...ZERO_MACROS, unit: "" };
  }
  const food = bank.get(key(foodName));
  if (!food) return { ...ZERO_MACROS, unit: "g" };

  const hasUnit = n0(food.gramsPerUnit) > 0;
  const unit = hasUnit ? (food.unitName && food.unitName !== "" ? food.unitName : "0") : "g";

  const amt = coerceAmount(amount);
  if (amt === null) return { ...ZERO_MACROS, unit };

  const grams = hasUnit ? amt * n0(food.gramsPerUnit) : amt;
  const per = (p100: number | null) => (grams / 100) * n0(p100);
  const protein = per(food.proteinPer100);
  const carbs = per(food.carbsPer100);
  const fat = per(food.fatPer100);
  return {
    calories: protein * 4 + carbs * 4 + fat * 9,
    protein,
    carbs,
    fat,
    fiber: per(food.fiberPer100),
    sodiumMg: per(food.sodiumMgPer100),
    potassiumMg: per(food.potassiumMgPer100),
    unit,
  };
}

export function sumMacros(rows: readonly Macros[]): Macros {
  return rows.reduce<Macros>(
    (a, r) => ({
      calories: a.calories + r.calories,
      protein: a.protein + r.protein,
      carbs: a.carbs + r.carbs,
      fat: a.fat + r.fat,
      fiber: a.fiber + r.fiber,
      sodiumMg: a.sodiumMg + r.sodiumMg,
      potassiumMg: a.potassiumMg + r.potassiumMg,
    }),
    { ...ZERO_MACROS },
  );
}
