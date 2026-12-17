import { asc, eq } from "drizzle-orm";
import { clients, importedPlanLog, planVersions, trackerDays } from "../../db/schema";
import type { Db } from "../../db/types";
import { type ClientSchedule, localDate } from "../checkins/schedule";
import { type PlanSources, planInForce } from "../plan/in-force";
import { type TrackerDay, type WeekSummary, weeklySummaries } from "./tracker";

export type ClientTracker = {
  days: TrackerDay[];
  weeks: WeekSummary[];
  /** When the rows were read from the sheet; null before the first read. */
  readAt: Date | null;
  ignored: number;
  /** The plan versions and imported change-log rows the weeks were judged against. */
  sources: PlanSources;
};

/**
 * Every saved plan version and imported change-log row for the client, oldest first; imported rows by start week, then
 * sheet row, so a later row given wins a tie. Versions apply from their stored app week (null counts as week 1).
 */
export async function loadPlanSources(db: Db, clientId: string): Promise<PlanSources> {
  const versions = await db
    .select({ version: planVersions.version, data: planVersions.data, effectiveFromWeek: planVersions.effectiveFromWeek })
    .from(planVersions)
    .where(eq(planVersions.clientId, clientId))
    .orderBy(asc(planVersions.version));
  const imported = await db
    .select({
      fromWeek: importedPlanLog.fromWeek,
      highCals: importedPlanLog.highCals,
      highDays: importedPlanLog.highDays,
      lowCals: importedPlanLog.lowCals,
      lowDays: importedPlanLog.lowDays,
      refeedCals: importedPlanLog.refeedCals,
      refeedDays: importedPlanLog.refeedDays,
      steps: importedPlanLog.steps,
      cardioSessions: importedPlanLog.cardioSessions,
      minPerSession: importedPlanLog.minPerSession,
    })
    .from(importedPlanLog)
    .where(eq(importedPlanLog.clientId, clientId))
    .orderBy(asc(importedPlanLog.fromWeek), asc(importedPlanLog.position));
  return { versions, imported };
}

/**
 * The client's stored tracker with the app's weeks, each judged against the plan in force that week (see
 * `planInForce`). No plan that week, or a target of 0 (what an empty plan holds), means the target is not set, so the
 * week shows no goal and no Met word.
 */
export async function loadTracker(db: Db, clientId: string, schedule: ClientSchedule): Promise<ClientTracker> {
  const [c] = await db.select({ readAt: clients.trackerReadAt, ignored: clients.trackerIgnoredCells }).from(clients).where(eq(clients.id, clientId));
  const days = await db
    .select({ date: trackerDays.date, week: trackerDays.week, weightLb: trackerDays.weightLb, steps: trackerDays.steps, cardioMin: trackerDays.cardioMin })
    .from(trackerDays)
    .where(eq(trackerDays.clientId, clientId))
    .orderBy(asc(trackerDays.date));
  const sources = await loadPlanSources(db, clientId);
  const targets = (week: number) => {
    const plan = planInForce(week, sources);
    return { cardioMinutes: plan?.weeklyCardioMin ?? null, stepGoal: plan?.stepGoal ?? null };
  };
  const weeks = weeklySummaries(days, targets, schedule);
  return { days, weeks, readAt: c?.readAt ?? null, ignored: c?.ignored ?? 0, sources };
}

/** The client-local date a check-in belongs to: the imported due date, else the day it arrived in the client's zone. */
export const checkinLocalDate = (checkin: { dueDate: string | null; receivedAt: Date }, timezone: string): string =>
  checkin.dueDate ?? localDate(checkin.receivedAt, timezone);
