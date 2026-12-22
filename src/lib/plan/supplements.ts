import type { Plan } from "./types";

/**
 * What the change list cannot say by itself about the supplement list: when the app starts writing it, the list typed
 * on the sheet's Supplements tab is replaced, empty rows included. One line then, nothing otherwise.
 */
export function supplementsWarnings(before: Plan, after: Plan): string[] {
  return after.supplements.managed && !before.supplements.managed
    ? ["The list on the sheet's Supplements tab is replaced by this one at the next Update sheet, empty rows included."]
    : [];
}
