import { DIETS, type DietKey, WEEKDAYS, targetCalories, withDefaults } from "./types";

/** A saved plan version as stored: its snapshot and the week it applies from (null counts as week 1). */
export type PlanVersionSource = { version: number; data: unknown; effectiveFromWeek: number | null };

/** One row of an old sheet's change log, as imported into `imported_plan_log`. */
export type ImportedLogSource = {
  fromWeek: number;
  highCals: number | null;
  highDays: number | null;
  lowCals: number | null;
  lowDays: number | null;
  refeedCals: number | null;
  refeedDays: number | null;
  steps: number | null;
  cardioSessions: number | null;
  minPerSession: number | null;
};

export type PlanSources = { versions: readonly PlanVersionSource[]; imported: readonly ImportedLogSource[] };

/** The targets in force for a week, in a shape a plan version and an imported log row can both fill. Null is not set. */
export type PlanInForce = {
  source: { kind: "version"; version: number } | { kind: "imported" };
  /** The week this source applies from. */
  fromWeek: number;
  /** Calories and days per week for each day type. */
  days: Record<DietKey, { cals: number | null; days: number | null }>;
  /** The week's average daily calories over the days counted. */
  avgCals: number | null;
  stepGoal: number | null;
  cardioSessions: number | null;
  minPerSession: number | null;
  weeklyCardioMin: number | null;
};

/** A target of 0 (what an empty plan holds) is not set. */
const set = (n: number | null) => (n === null || n === 0 ? null : n);

function averageCals(days: PlanInForce["days"]): number | null {
  let cals = 0;
  let count = 0;
  for (const d of DIETS) {
    const { cals: c, days: n } = days[d];
    if (c === null || n === null || n <= 0) continue;
    cals += c * n;
    count += n;
  }
  return count > 0 ? cals / count : null;
}

function fromVersion(v: PlanVersionSource): PlanInForce {
  const plan = withDefaults(v.data);
  const days = Object.fromEntries(
    DIETS.map((d) => [d, { cals: targetCalories(plan.targets[d]), days: WEEKDAYS.filter((w) => plan.rotation[w].diet === d).length }]),
  ) as PlanInForce["days"];
  return {
    source: { kind: "version", version: v.version },
    fromWeek: v.effectiveFromWeek ?? 1,
    days,
    avgCals: averageCals(days),
    stepGoal: set(plan.cardio.stepGoal),
    cardioSessions: set(plan.cardio.sessionsPerWeek),
    minPerSession: set(plan.cardio.minutesPerSession),
    weeklyCardioMin: set(plan.cardio.weeklyMinutes),
  };
}

function fromImported(r: ImportedLogSource): PlanInForce {
  const days: PlanInForce["days"] = {
    high: { cals: r.highCals, days: r.highDays },
    low: { cals: r.lowCals, days: r.lowDays },
    refeed: { cals: r.refeedCals, days: r.refeedDays },
  };
  const sessions = set(r.cardioSessions);
  const perSession = set(r.minPerSession);
  return {
    source: { kind: "imported" },
    fromWeek: r.fromWeek,
    days,
    avgCals: averageCals(days),
    stepGoal: set(r.steps),
    cardioSessions: sessions,
    minPerSession: perSession,
    weeklyCardioMin: sessions !== null && perSession !== null ? sessions * perSession : null,
  };
}

/**
 * The plan in force for week `week`: the newest source starting on or before it. A plan version with no start week
 * counts from week 1. When a version and an imported row start the same week, the version wins; among versions, the
 * higher number; among imported rows, the later one given. A week before every source gets the earliest source; null
 * only when there are no sources.
 */
export function planInForce(week: number, sources: PlanSources): PlanInForce | null {
  type Pick = { start: number; rank: number; make: () => PlanInForce };
  let best: Pick | null = null;
  const consider = (p: Pick) => {
    if (p.start > week) return;
    if (!best || p.start > best.start || (p.start === best.start && p.rank >= best.rank)) best = p;
  };
  // Imported rows rank below every version (rank by position, all negative); versions rank by number.
  sources.imported.forEach((r, i) => consider({ start: r.fromWeek, rank: i - sources.imported.length, make: () => fromImported(r) }));
  for (const v of sources.versions) consider({ start: v.effectiveFromWeek ?? 1, rank: v.version, make: () => fromVersion(v) });
  if (best) return (best as Pick).make();
  // Weeks before the first source (a first plan saved partway in) are judged against that first source.
  const firsts = [
    ...sources.imported.map((r, i) => ({ start: r.fromWeek, rank: i - sources.imported.length, make: () => fromImported(r) })),
    ...sources.versions.map((v) => ({ start: v.effectiveFromWeek ?? 1, rank: v.version, make: () => fromVersion(v) })),
  ].sort((a, b) => a.start - b.start || b.rank - a.rank);
  return firsts[0]?.make() ?? null;
}
