import type { ClientWeekNote } from "../clients/client-weeks";
import { type PlanInForce, type PlanSources, planInForce } from "../plan/in-force";
import type { WeekSummary } from "../sheets/tracker";

export type WeeklyHistoryRow = {
  week: number;
  /** The week's first date by the tracker's weeks; null for a week known only from its notes. */
  firstDate: string | null;
  avgWeight: number | null;
  change: number | null;
  plan: PlanInForce | null;
  /** Null too while the week is still running (it ends today or later), since a goal can still be met. */
  stepsMet: boolean | null;
  cardioMet: boolean | null;
  phase: string | null;
  notes: string | null;
};

/**
 * One row per week that has started by `today` (client-local), from the tracker's weeks, plus any week the coach has
 * notes for that the tracker does not reach. Newest first.
 */
export function weeklyHistory(weeks: readonly WeekSummary[], notes: readonly ClientWeekNote[], sources: PlanSources, today: string): WeeklyHistoryRow[] {
  const noteOf = new Map(notes.map((n) => [n.week, n]));
  const started = weeks.filter((w) => w.firstDate <= today);
  const shown = new Set(started.map((w) => w.week));
  const rows: WeeklyHistoryRow[] = started.map((w) => {
    const finished = w.lastDate < today;
    return {
      week: w.week,
      firstDate: w.firstDate,
      avgWeight: w.avgWeight,
      change: w.change,
      plan: planInForce(w.week, sources),
      stepsMet: finished ? w.stepsMet : null,
      cardioMet: finished ? w.cardioMet : null,
      phase: noteOf.get(w.week)?.phase ?? null,
      notes: noteOf.get(w.week)?.notes ?? null,
    };
  });
  for (const n of notes) {
    if (shown.has(n.week)) continue;
    rows.push({ week: n.week, firstDate: null, avgWeight: null, change: null, plan: planInForce(n.week, sources), stepsMet: null, cardioMet: null, phase: n.phase, notes: n.notes });
  }
  return rows.sort((a, b) => b.week - a.week);
}
