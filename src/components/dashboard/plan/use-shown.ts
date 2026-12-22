import { useLayoutEffect, useState } from "react";
import { shownDays, thirdDayOn } from "@/lib/plan/form";
import { type DietKey, MAX_MEALS } from "@/lib/plan/types";

/**
 * The day types with a tab. A hidden third day that has one for its error keeps it while it is the day picked: gone the
 * moment the error cleared, the box being typed in would become the first day's.
 */
export function useShownDays(get: (path: string) => string, picked: DietKey, hasError: (day: DietKey) => boolean): DietKey[] {
  const [forFix, setForFix] = useState(false);
  const stays = !thirdDayOn(get) && (hasError("refeed") || (forFix && picked === "refeed"));
  if (stays !== forFix) setForFix(stays);
  return shownDays(get, () => stays);
}

/**
 * The meals of a day to show, by index: those in use, and any other that needs a fix, or the save would be blocked with
 * nothing to fix on screen. Once shown for a fix, a meal stays until the coach changes day, leaves, or brings it into
 * use: gone the moment its error cleared, it would take the box from under the cursor, half typed.
 */
export function useShownMeals(day: DietKey, inUse: number, hasError: (meal: number) => boolean): number[] {
  const [unused, setUnused] = useState<{ day: DietKey; meals: number[] }>({ day, meals: [] });
  const stay = unused.day === day ? unused.meals : [];
  const shown = Array.from({ length: MAX_MEALS }, (_, i) => i).filter((i) => i < inUse || stay.includes(i) || hasError(i));
  const meals = shown.filter((i) => i >= inUse);
  if (unused.day !== day || meals.join() !== unused.meals.join()) setUnused({ day, meals });
  // Next keeps a page it navigates away from; a return is a new visit, as for the plan form's open sections.
  useLayoutEffect(() => () => setUnused((u) => ({ ...u, meals: [] })), []);
  return shown;
}
