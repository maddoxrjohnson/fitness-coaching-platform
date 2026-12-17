import { type DietKey, DIETS, MAX_MEALS, SLOTS, type Slot } from "./types";

/** The plan editor's working copy: the same shape as a Plan, with every leaf held as a string. */
type Values = Record<string, unknown>;

const obj = (v: unknown): Values => (v !== null && typeof v === "object" ? (v as Values) : {});
/** The editor stringifies arrays into index-keyed objects, so accept either shape. */
const list = (v: unknown): unknown[] => (v !== null && typeof v === "object" ? Object.values(v) : []);

export type SwapResult = { values: Values; swapped: number; skipped: number };

/**
 * Replaces one food with another in every meal slot that uses it, keeping each amount.
 * `scope` limits it to one day type. A slot is skipped (and counted) when `allowed` says the new food
 * does not belong in that slot's category.
 */
export function swapFood(
  values: Values,
  from: string,
  to: string,
  scope: DietKey | "all" = "all",
  allowed: (slot: Slot, food: string) => boolean = () => true,
): SwapResult {
  const next = structuredClone(values);
  const key = from.trim().toLowerCase();
  let swapped = 0;
  let skipped = 0;
  if (key === "" || to === "" || key === to.trim().toLowerCase()) return { values: next, swapped, skipped };
  for (const d of scope === "all" ? DIETS : [scope]) {
    for (const meal of list(obj(next.meals)[d])) {
      for (const slot of SLOTS) {
        const item = obj(obj(meal)[slot]);
        if (typeof item.food !== "string" || item.food.trim().toLowerCase() !== key) continue;
        if (!allowed(slot, to)) {
          skipped++;
          continue;
        }
        item.food = to;
        swapped++;
      }
    }
  }
  return { values: next, swapped, skipped };
}

/** How many slots currently use a food, for the swap preview. */
export function countFood(values: Values, food: string, scope: DietKey | "all" = "all"): number {
  const key = food.trim().toLowerCase();
  if (key === "") return 0;
  let n = 0;
  for (const d of scope === "all" ? DIETS : [scope]) {
    for (const meal of list(obj(values.meals)[d]))
      for (const slot of SLOTS) {
        const f = obj(obj(meal)[slot]).food;
        if (typeof f === "string" && f.trim().toLowerCase() === key) n++;
      }
  }
  return n;
}

/**
 * Copies one day type's meals (and its meal count) onto another. Macro targets, names and the
 * rotation are left alone: the meals change, the goals do not.
 */
export function copyDay(values: Values, from: DietKey, to: DietKey): Values {
  const next = structuredClone(values);
  if (from === to) return next;
  const meals = obj(next.meals);
  const source = meals[from];
  if (source !== null && typeof source === "object") {
    meals[to] = Array.isArray(source) ? structuredClone(source).slice(0, MAX_MEALS) : structuredClone(source);
  }
  const sourceCount = obj(obj(next.targets)[from]).meals;
  const target = obj(obj(next.targets)[to]);
  if (typeof sourceCount === "string") target.meals = sourceCount;
  return next;
}
