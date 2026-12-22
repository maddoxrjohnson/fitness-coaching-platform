import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { auditLog, checkinSchedules, checkins, clients, planChanges, planVersions, scheduleExceptions } from "../../db/schema";
import { loadPhotoSlots, type PhotoSlot } from "../checkins/checkin-view";
import { type ExceptionRow, listExceptions } from "../checkins/exceptions";
import { type ClientReview, clientReviews, NO_REVIEW } from "../checkins/needs-review";
import { addDays, type ClientSchedule, localDate } from "../checkins/schedule";
import { getSchedule, rulesByClient } from "../checkins/schedule-store";
import { listTray, lockClient, type Tray } from "../checkins/tray";
import { type ImportedLogRow, listClientWeeks, listImportedLog } from "../clients/client-weeks";
import { ONBOARDING } from "../clients/stage-labels";
import { planStamp } from "../plan/save";
import { type Plan, WEEKDAYS, withDefaults } from "../plan/types";
import { reviewedWeek, type WeekSummary } from "../sheets/tracker";
import { type ClientTracker, checkinLocalDate, loadTracker } from "../sheets/tracker-store";
import { type WeeklyHistoryRow, weeklyHistory } from "./weekly-history";
import { type CheckinStamp, type ClientStatus, type DisplayStatus, clientStatus, describeStatus, statusRank } from "./status";

/** States where the current due day is still to come in. */
const AWAITING: ReadonlySet<DisplayStatus> = new Set(["missed", "overdue", "waiting", "due"]);

export type ClientListItem = {
  id: string;
  name: string;
  initials: string;
  timezone: string;
  week: number;
  status: ClientStatus;
  line: string;
  /** How many things need a look: see needs-review.ts. */
  reviewCount: number;
};

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");

/** Clients with check-in tracking: active and lapsed. Onboarding stages and archived clients are on the Pipeline page. */
export async function listClients(db: Db, now: Date): Promise<ClientListItem[]> {
  const rows = await db.select().from(clients).where(inArray(clients.status, ["active", "lapsed"]));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const cks = await db
    .select({ clientId: checkins.clientId, receivedAt: checkins.receivedAt, reviewedAt: checkins.reviewedAt, week: checkins.week })
    .from(checkins)
    .where(inArray(checkins.clientId, ids))
    .orderBy(desc(checkins.receivedAt));
  const exs = await db.select().from(scheduleExceptions).where(inArray(scheduleExceptions.clientId, ids));
  const rules = rulesByClient(await db.select().from(checkinSchedules).where(inArray(checkinSchedules.clientId, ids)));
  const reviews = await clientReviews(db, ids);

  const items = rows.map((c): ClientListItem => {
    const mine: (CheckinStamp & { week: number })[] = cks.filter((k) => k.clientId === c.id);
    const exceptions = exs.filter((e) => e.clientId === c.id);
    const sched: ClientSchedule = { timezone: c.timezone, rules: rules.get(c.id) ?? [] };
    const status = clientStatus(sched, now, mine, exceptions, c.exportCoveredUntil);
    const latest = mine[0] ?? null;
    return {
      id: c.id,
      name: c.displayName,
      initials: initialsOf(c.displayName),
      timezone: c.timezone,
      // Still waiting on the current due date (nothing arrived anywhere this cycle), so the client is on the
      // week after their last check-in. Off-schedule, no-schedule and reviewed states keep the last week.
      week: Math.max(latest?.week ?? 0, 0) + (status.count === 0 && AWAITING.has(status.display) ? 1 : 0),
      status,
      line: describeStatus(status, sched, now, latest),
      reviewCount: reviews.get(c.id)?.total ?? 0,
    };
  });
  return items.sort((a, b) => statusRank(a.status.display) - statusRank(b.status.display) || a.name.localeCompare(b.name));
}

/** How many clients are approved, paid or having their plan made: on the Pipeline, not yet on the client list. */
export async function countOnboarding(db: Db): Promise<number> {
  const [row] = await db.select({ n: count() }).from(clients).where(inArray(clients.status, [...ONBOARDING]));
  return row?.n ?? 0;
}

export type PlanChangeRow = {
  version: number;
  week: number | null;
  fieldPath: string;
  oldValue: string | number | boolean | null;
  newValue: string | number | boolean | null;
  reason: string | null;
};

export type PoseOnePair = {
  /** Null when the latest check-in has no stored pose 1. */
  latest: PhotoSlot | null;
  /** The latest check-in holds at least one stored photo. */
  latestHasPhotos: boolean;
  /** The check-in before the latest, if any, with its pose 1 when stored. */
  previous: { week: number; photo: PhotoSlot | null } | null;
};

export type ClientDetail = {
  id: string;
  name: string;
  /** The client record's contact details, written to the sheet's Dashboard when the app manages it; null when not set. */
  email: string | null;
  phone: string | null;
  timezone: string;
  schedule: ClientSchedule;
  /** The last message time of the newest imported chat export; null before any import. */
  exportCoveredUntil: Date | null;
  /** `date` is the client-local date the check-in belongs to (see `checkinLocalDate`). */
  latest: { id: string; week: number; date: string; receivedAt: Date; body: string; reviewed: boolean } | null;
  /** Pose 1 of the latest check-in and of the one before it. Null when there is no latest check-in. */
  poseOne: PoseOnePair | null;
  /** The client's start date; the sheet's weekly blocks run from it. */
  startDate: string | null;
  /** The competition or show date; null for none. */
  showDate: string | null;
  /** Started weeks, newest first: tracker numbers, the plan in force, adherence, and the coach's phase and notes. */
  weeklyHistory: WeeklyHistoryRow[];
  /** Change-log rows imported from an old sheet, newest first. */
  importedLog: ImportedLogRow[];
  /** The client sheet's Daily Tracker as last read, in the app's weeks, and the week the latest check-in reviews. */
  tracker: ClientTracker & { reviewed: WeekSummary | null };
  plan: Plan | null;
  planVersion: number | null;
  /** Names the plan as saved, for a save that must not go over another one (`planStamp`). */
  planStamp: string;
  history: PlanChangeRow[];
  /** Moved check-in days from the last week onward. */
  exceptions: ExceptionRow[];
  review: ClientReview;
  tray: Tray;
  /** Every check-in, newest first, for choosing where a held message goes. */
  checkinChoices: { id: string; week: number; receivedAt: Date; reviewed: boolean }[];
  /** Drive id of the client's private draft sheet, once made. */
  sheetFileId: string | null;
  /** The plan version last written to the sheet; null if none was, or the draft predates recording it. */
  sheetPlanVersion: number | null;
  /** When the app last wrote the plan to the sheet. */
  sheetWrittenAt: Date | null;
};

export async function getClientDetail(db: Db, id: string, now: Date = new Date()): Promise<ClientDetail | null> {
  if (!isUuid(id)) return null;
  const [c] = await db.select().from(clients).where(eq(clients.id, id)).limit(1);
  if (!c) return null;

  const cks = await db.select().from(checkins).where(eq(checkins.clientId, id)).orderBy(asc(checkins.week), asc(checkins.receivedAt), asc(checkins.id));
  const last = cks[cks.length - 1];
  const before = cks[cks.length - 2];
  const slots = await loadPhotoSlots(db, [last, before].flatMap((k) => (k ? [k.id] : [])));
  const storedPoseOne = (checkinId: string) => slots.get(checkinId)?.find((p) => p.pose === 1 && p.sha256 !== null) ?? null;
  const [pv] = await db.select().from(planVersions).where(eq(planVersions.clientId, id)).orderBy(desc(planVersions.version)).limit(1);
  const history = await db
    .select({
      version: planVersions.version,
      week: planVersions.effectiveFromWeek,
      fieldPath: planChanges.fieldPath,
      oldValue: planChanges.oldValue,
      newValue: planChanges.newValue,
      reason: planChanges.reason,
    })
    .from(planChanges)
    .innerJoin(planVersions, eq(planChanges.planVersionId, planVersions.id))
    .where(eq(planChanges.clientId, id))
    .orderBy(desc(planVersions.version), asc(planChanges.fieldPath))
    .limit(60);

  const schedule = { timezone: c.timezone, rules: await getSchedule(db, id) };
  const tracker = await loadTracker(db, id, schedule);
  const weekNotes = await listClientWeeks(db, id);

  return {
    id: c.id,
    name: c.displayName,
    email: c.email,
    phone: c.phone,
    timezone: c.timezone,
    schedule,
    startDate: c.startDate,
    showDate: c.showDate,
    weeklyHistory: weeklyHistory(tracker.weeks, weekNotes, tracker.sources, localDate(now, c.timezone)),
    importedLog: await listImportedLog(db, id),
    exportCoveredUntil: c.exportCoveredUntil,
    latest: last ? { id: last.id, week: last.week, date: checkinLocalDate(last, c.timezone), receivedAt: last.receivedAt, body: last.body, reviewed: last.reviewedAt !== null } : null,
    poseOne: last
      ? {
          latest: storedPoseOne(last.id),
          latestHasPhotos: (slots.get(last.id) ?? []).length > 0,
          previous: before ? { week: before.week, photo: storedPoseOne(before.id) } : null,
        }
      : null,
    tracker: { ...tracker, reviewed: last ? reviewedWeek(tracker.weeks, checkinLocalDate(last, c.timezone), schedule) : null },
    plan: pv ? withDefaults(pv.data) : null,
    planVersion: pv?.version ?? null,
    planStamp: planStamp(pv),
    history: history as PlanChangeRow[],
    exceptions: await listExceptions(db, id, addDays(localDate(now, c.timezone), -7)),
    review: (await clientReviews(db, [id])).get(id) ?? NO_REVIEW,
    tray: await listTray(db, id),
    checkinChoices: cks.map((k) => ({ id: k.id, week: k.week, receivedAt: k.receivedAt, reviewed: k.reviewedAt !== null })).reverse(),
    sheetFileId: c.sheetFileId,
    sheetPlanVersion: c.sheetPlanVersion,
    sheetWrittenAt: c.sheetWrittenAt,
  };
}

/**
 * Marks the client's unreviewed check-ins as reviewed, with one audit row. Returns how many were updated. The client is
 * locked first, as in `../checkins/tray.ts`: an import running at the same moment also writes several of the client's
 * check-ins, and the two could each hold one the other waits for. Which ones to mark is read before that lock, so a
 * check-in the import adds or reopens during the wait, which the coach has not seen, still needs a review.
 */
export async function markReviewed(db: Db, clientId: string, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const unreviewed = and(eq(checkins.clientId, clientId), isNull(checkins.reviewedAt));
    const seen = await tx.select({ id: checkins.id }).from(checkins).where(unreviewed);
    if (seen.length === 0 || !(await lockClient(tx, clientId))) return 0;
    const updated = await tx
      .update(checkins)
      .set({ reviewedAt: now })
      .where(and(unreviewed, inArray(checkins.id, seen.map((c) => c.id))))
      .returning({ id: checkins.id });
    if (updated.length > 0) await tx.insert(auditLog).values({ action: "checkin.review", entity: "client", entityId: clientId, meta: { count: updated.length } });
    return updated.length;
  });
}

/**
 * The names `namesOf` finds in every client's latest plan, for the plan editor's suggestions: one spelling per name
 * whatever its capitals, sorted.
 */
async function latestPlanNames(db: Db, namesOf: (plan: Plan) => { name: string }[]): Promise<string[]> {
  const latest = await db.selectDistinctOn([planVersions.clientId], { data: planVersions.data }).from(planVersions).orderBy(planVersions.clientId, desc(planVersions.version));
  const names = new Map<string, string>();
  for (const { data } of latest) {
    for (const { name } of namesOf(withDefaults(data))) if (name !== "" && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

export const listExerciseNames = (db: Db) => latestPlanNames(db, (plan) => WEEKDAYS.flatMap((day) => plan.training.days[day].exercises));

export const listSupplementNames = (db: Db) => latestPlanNames(db, (plan) => plan.supplements.rows);
