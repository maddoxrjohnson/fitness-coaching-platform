import { MAX_EXERCISES, WEEKDAYS, type Plan } from "./types";
import { fieldLabel } from "./labels";

/**
 * Warnings for a programme change that takes an exercise out of its row: the name in a row changes to another name
 * or to nothing (a change of capitals alone does not count). The client's Logbook shows one exercise list for all 52 weeks and keeps logged sets by row, so
 * what was logged for the old exercise stays in that row, under the new name or beside an empty one. Naming a row
 * that was empty moves nothing and gives no warning. One line per row, in sheet order.
 */
export function loggedRowWarnings(before: Plan, after: Plan): string[] {
  const warnings: string[] = [];
  for (const day of WEEKDAYS) {
    for (let i = 0; i < MAX_EXERCISES; i++) {
      const was = before.training.days[day].exercises[i].name;
      const now = after.training.days[day].exercises[i].name;
      // A change of capitals only is a spelling fix, not another exercise.
      if (was === "" || was.toLowerCase() === now.toLowerCase()) continue;
      const row = fieldLabel(`training.days.${day}.exercises.${i}.name`);
      warnings.push(
        now === ""
          ? `${row}: ${was} is removed. Sets the client logged for it stay in that Logbook row.`
          : `${row}: ${was} becomes ${now}. Sets the client logged for ${was} stay in that Logbook row, under the new name.`,
      );
    }
  }
  return warnings;
}

/**
 * What the change list cannot say by itself about the training programme: when the app starts writing it, the one on the
 * sheet is replaced; after that, a row whose exercise changes. Nothing while the app does not write it.
 */
export function trainingWarnings(before: Plan, after: Plan): string[] {
  if (!after.training.managed) return [];
  return before.training.managed
    ? loggedRowWarnings(before, after)
    : ["The programme on the sheet's Training Plan tab is replaced by this one at the next Update sheet. Sets the client already logged stay in their Logbook rows."];
}
