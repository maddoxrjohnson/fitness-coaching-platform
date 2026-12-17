import { type ScheduleRule, mainWeekdayOn } from "./schedule";

/**
 * Whether saving `next` changes the main weekly day the client sheet shows. The sheet shows the main day in force on
 * the day it is written, so: "now" when today's main day changes, `{ from }` when it changes only on the new rule's
 * (future) start date, and null otherwise. `next` replaces a rule that starts the same day, as the save does.
 */
export function sheetMainDayChange(
  before: readonly ScheduleRule[],
  next: ScheduleRule,
  today: string,
): "now" | { from: string } | null {
  const after = [...before.filter((r) => r.effectiveFrom !== next.effectiveFrom), next].sort((a, b) =>
    a.effectiveFrom.localeCompare(b.effectiveFrom),
  );
  const main = (rules: readonly ScheduleRule[], date: string) => mainWeekdayOn({ timezone: "UTC", rules }, date);
  if (main(before, today) !== main(after, today)) return "now";
  if (next.effectiveFrom > today && main(before, next.effectiveFrom) !== main(after, next.effectiveFrom)) {
    return { from: next.effectiveFrom };
  }
  return null;
}
