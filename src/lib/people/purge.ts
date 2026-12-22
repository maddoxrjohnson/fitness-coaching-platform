import { and, asc, count, eq, inArray, isNull, lt, max, ne, notExists, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { applications, auditLog, checkins, clients, payments } from "../../db/schema";
import type { Db } from "../../db/types";
import { addMonths, localDate } from "../checkins/schedule";
import { ENDED } from "../clients/stage-labels";
import { isDemo } from "../demo";

/** The privacy policy's promise: deleted 12 months after coaching ends, or after an application that led nowhere. */
export const RETENTION_MONTHS = 12;

/**
 * The same instant `months` calendar months earlier, by the UTC calendar. A day the earlier month lacks becomes its
 * last day (29 Feb 2028 less 12 months is 28 Feb 2027), as `addMonths` does for paid-through dates.
 */
export function monthsBefore(now: Date, months: number): Date {
  const iso = now.toISOString();
  return new Date(`${addMonths(iso.slice(0, 10), -months)}${iso.slice(10)}`);
}

/**
 * Applications that never became a client and were made more than 12 calendar months before `now`. One whose email
 * belongs to a client (any stage) is kept: the client may have been made another way (added by hand, by a payment, or
 * the coach declined a duplicate), and "Delete this person" removes it with the client.
 */
const oldApplications = (now: Date) =>
  and(
    isNull(applications.clientId),
    lt(applications.createdAt, monthsBefore(now, RETENTION_MONTHS)),
    sql`not exists (select 1 from ${clients} where lower(${clients.email}) = lower(${applications.email}))`,
  );

/** How many applications `purgeOldApplications` would delete now (for a dry run). */
export async function countOldApplications(db: Db, now: Date): Promise<number> {
  const [r] = await db.select({ n: count() }).from(applications).where(oldApplications(now));
  return r.n;
}

/**
 * Deletes applications that never became a client (client_id null) made more than 12 calendar months before `now`,
 * with one `application.purge` audit row holding the count only (none when nothing was deleted). Returns the count.
 *
 * It locks application rows only, the same rows convert and "Delete this person" lock after any checkout rows, so it
 * waits on nothing they hold. SKIP LOCKED leaves a row another transaction holds this moment (one being converted
 * keeps its data; one being deleted goes anyway) for the next run. Checkouts are not touched: an application row is
 * referenced by nothing, and unpaid checkouts get their own purge.
 *
 * Runs when the Pipeline page loads (`purgeOnPipelineLoad`), from the daily cron (`/api/cron/purge`) and from
 * `scripts/purge.ts`, the last two along with the unpaid-checkout purge.
 */
export async function purgeOldApplications(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const old = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(oldApplications(now))
      .orderBy(asc(applications.id))
      .for("update", { skipLocked: true });
    if (old.length === 0) return 0;
    const ids = old.map((a) => a.id);
    for (let i = 0; i < ids.length; i += 500) await tx.delete(applications).where(inArray(applications.id, ids.slice(i, i + 500)));
    await tx.insert(auditLog).values({ action: "application.purge", entity: "application", entityId: null, meta: { count: ids.length } });
    return ids.length;
  });
}

/**
 * A purge a coach page runs as it loads. Never in the demo (its data is generated and its clock frozen). A failure is
 * logged, by `what` it purges and the error's name only, and the page goes on. Returns the count, or null when it did not
 * run or failed.
 */
export async function purgeOnLoad(what: string, purge: (db: Db, now: Date) => Promise<number>, db: Db, now: Date): Promise<number | null> {
  if (isDemo()) return null;
  try {
    return await purge(db, now);
  } catch (err) {
    console.error(`${what} purge failed`, { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

/** The purge the Pipeline page runs as it loads. */
export const purgeOnPipelineLoad = (db: Db, now: Date) => purgeOnLoad("application", purgeOldApplications, db, now);

export type DueForDeletion = {
  id: string;
  name: string;
  /**
   * "ended": coaching ended on `date`. "never_started": added on `date`, never paid or checked in. "inactive": not at
   * lapsed or archived, with no activity since `date`; a prompt to check coaching has ended, not a verdict.
   */
  kind: "ended" | "never_started" | "inactive";
  date: string;
};

/** Stages where coaching is going, or about to start. */
const COACHING = ["paid", "plan_in_progress", "active"] as const;

/**
 * Clients due for deletion under the privacy policy, oldest first. Dates and "today" are in the client's own zone, and
 * exactly 12 calendar months is not yet due (ended 15 Nov 2025, due from 16 Nov 2026).
 *
 * Ended: clients at lapsed or archived whose end is more than 12 months ago. The end is the latest of
 * coaching_ended_on, paid_through and the local date of their last check-in, so a client who paid or checked in again
 * is never listed early. A row is skipped while another client with the same email (any case) is at a stage other than
 * lapsed or archived: convert and the webhook skip archived rows, so a returning client gets a new row.
 *
 * Migration 0021 backfilled coaching_ended_on from updated_at and setClientStage sets it on every move, so a row with
 * none of the three dates was written straight at lapsed or archived (by hand or a seed). It falls back to the local
 * date of updated_at, which can list a client late but never before that row last changed.
 *
 * Never started: clients at applied or approved (an application converted, then nothing) with no payment, no
 * paid_through and no check-in, added (or last moved between stages) more than 12 months ago. Without this they would
 * be kept forever: their application is linked, so the application purge skips it.
 *
 * Inactive: clients at any stage but lapsed or archived (and not never-started) whose latest activity is more than 12
 * months ago, so someone who simply stopped, or an approved client who checked in once, is not kept forever. The latest
 * activity is the latest of paid_through and the local dates of their last check-in, their last payment, their last
 * stage move (a `client.stage` audit row, so a client just taken back is not listed) and created_at. A row is skipped
 * while another row with the same email, not at lapsed or archived, has had activity in the last 12 months, since that
 * person may be coaching or applying again on the other row.
 */
export async function clientsDueForDeletion(db: Db, now: Date): Promise<DueForDeletion[]> {
  const other = alias(clients, "other");
  const coachingAgain = db
    .select({ id: other.id })
    .from(other)
    .where(and(sql`lower(${other.email}) = lower(${clients.email})`, ne(other.id, clients.id), notInArray(other.status, [...ENDED])));
  const ended = await db
    .select({
      id: clients.id,
      name: clients.displayName,
      timezone: clients.timezone,
      coachingEndedOn: clients.coachingEndedOn,
      paidThrough: clients.paidThrough,
      updatedAt: clients.updatedAt,
      lastCheckin: max(checkins.receivedAt),
    })
    .from(clients)
    .leftJoin(checkins, eq(checkins.clientId, clients.id))
    .where(and(inArray(clients.status, [...ENDED]), notExists(coachingAgain)))
    .groupBy(clients.id);
  // One row per client: the check-in, payment and stage-move maxima are grouped first, so joining them does not
  // multiply rows.
  const lastCheckin = db.select({ clientId: checkins.clientId, at: max(checkins.receivedAt).as("last_checkin") }).from(checkins).groupBy(checkins.clientId).as("lc");
  const lastPayment = db.select({ clientId: payments.clientId, at: max(payments.paidAt).as("last_payment") }).from(payments).groupBy(payments.clientId).as("lp");
  const lastStage = db
    .select({ clientId: auditLog.entityId, at: max(auditLog.at).as("last_stage") })
    .from(auditLog)
    .where(and(eq(auditLog.entity, "client"), eq(auditLog.action, "client.stage")))
    .groupBy(auditLog.entityId)
    .as("ls");
  const notEnded = await db
    .select({
      id: clients.id,
      name: clients.displayName,
      email: clients.email,
      status: clients.status,
      timezone: clients.timezone,
      paidThrough: clients.paidThrough,
      createdAt: clients.createdAt,
      lastCheckin: lastCheckin.at,
      lastPayment: lastPayment.at,
      lastStage: lastStage.at,
    })
    .from(clients)
    .leftJoin(lastCheckin, eq(lastCheckin.clientId, clients.id))
    .leftJoin(lastPayment, eq(lastPayment.clientId, clients.id))
    .leftJoin(lastStage, eq(lastStage.clientId, clients.id))
    .where(notInArray(clients.status, [...ENDED]));
  const isDue = (date: string, timeZone: string) => addMonths(date, RETENTION_MONTHS) < localDate(now, timeZone);
  const due: DueForDeletion[] = [];
  for (const c of ended) {
    const dates = [c.coachingEndedOn, c.paidThrough, c.lastCheckin ? localDate(c.lastCheckin, c.timezone) : null].filter((d): d is string => d !== null);
    const date = dates.length > 0 ? dates.reduce((a, b) => (a > b ? a : b)) : localDate(c.updatedAt, c.timezone);
    if (isDue(date, c.timezone)) due.push({ id: c.id, name: c.name, kind: "ended", date });
  }
  const inactive = notEnded.map((c) => {
    const local = (at: Date | null) => (at ? localDate(at, c.timezone) : null);
    const dates = [c.paidThrough, local(c.lastCheckin), local(c.lastPayment), local(c.lastStage)];
    const date = dates.filter((d): d is string => d !== null).reduce((a, b) => (a > b ? a : b), localDate(c.createdAt, c.timezone));
    // Applied or approved with nothing paid or checked in is the never-started kind above, not this one.
    const stub = (c.status === "applied" || c.status === "approved") && c.paidThrough === null && c.lastPayment === null && c.lastCheckin === null;
    return { ...c, date, stub, due: isDue(date, c.timezone) };
  });
  const emailKey = (email: string | null) => (email === null ? null : email.toLowerCase());
  for (const c of inactive) {
    if (!c.due) continue;
    // A stub's date is the later of when it was added and its last stage move, so a stub just re-opened by hand waits.
    // It is hidden while the same person (same email) is paying or coaching on another row, so deleting the stub cannot
    // take that person's unlinked applications and checkouts with it.
    if (c.stub) {
      const coachingElsewhere = inactive.some((o) => o.id !== c.id && COACHING.includes(o.status as (typeof COACHING)[number]) && emailKey(o.email) !== null && emailKey(o.email) === emailKey(c.email));
      if (!coachingElsewhere) due.push({ id: c.id, name: c.name, kind: "never_started", date: c.date });
      continue;
    }
    // Any other row of the same person with recent activity (a newer application or stage move counts) may be where
    // they are coaching now.
    const key = emailKey(c.email);
    if (key !== null && inactive.some((o) => o.id !== c.id && !o.due && emailKey(o.email) === key)) continue;
    due.push({ id: c.id, name: c.name, kind: "inactive", date: c.date });
  }
  return due.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name.localeCompare(b.name)));
}
