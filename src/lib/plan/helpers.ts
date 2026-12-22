import type { Values } from "./form";
import { type DietKey, DIETS, MAX_MEALS, SLOTS, type Slot } from "./types";

const obj = (v: unknown): Values => (v !== null && typeof v === "object" ? (v as Values) : {});
/** The editor stringifies arrays into index-keyed objects, so accept either shape. */
const list = (v: unknown): unknown[] => (v !== null && typeof v === "object" ? Object.values(v) : []);

/** The meal slots in `scope` that hold a food, ignoring case and surrounding spaces. */
function slotsWith(values: Values, food: string, scope: DietKey | "all"): { slot: Slot; item: Values }[] {
  const key = food.trim().toLowerCase();
  if (key === "") return [];
  return (scope === "all" ? DIETS : [scope])
    .flatMap((d) => list(obj(values.meals)[d]))
    .flatMap((meal) => SLOTS.map((slot) => ({ slot, item: obj(obj(meal)[slot]) })))
    .filter(({ item }) => typeof item.food === "string" && item.food.trim().toLowerCase() === key);
}

type SwapResult = { values: Values; swapped: number; skipped: number };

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
  if (to === "" || from.trim().toLowerCase() === to.trim().toLowerCase()) return { values: next, swapped: 0, skipped: 0 };
  const using = slotsWith(next, from, scope);
  const fitting = using.filter(({ slot }) => allowed(slot, to));
  for (const { item } of fitting) item.food = to;
  return { values: next, swapped: fitting.length, skipped: using.length - fitting.length };
}

/** How many slots currently use a food, for the swap preview. */
export function countFood(values: Values, food: string, scope: DietKey | "all" = "all"): number {
  return slotsWith(values, food, scope).length;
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
