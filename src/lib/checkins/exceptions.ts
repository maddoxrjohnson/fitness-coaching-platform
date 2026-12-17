import { and, asc, eq, gte, or } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, scheduleExceptions } from "../../db/schema";
import { type ClientSchedule, addDays, isScheduledDay } from "./schedule";

export type ExceptionInput = { originalDate: string; newDate: string; deadlineHour: number | null };
export type ExceptionRow = { id: string; originalDate: string; newDate: string; deadlineHour: number | null };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SHIFT_DAYS = 14;
export const SAME_NEW_DAY = "Another moved check-in already lands on that day";

export const isRealDate = (s: string) => DATE.test(s) && addDays(s, 0) === s;

/**
 * Checks a moved check-in: the original must be a check-in day by the client's schedule, the new date a different
 * nearby day that is not already a check-in day and not where another move already lands. `existing` is the
 * client's moves; one with the same original day is the move being replaced, so it is ignored.
 */
export function validateException(
  raw: { originalDate: unknown; newDate: unknown; deadlineHour: unknown },
  schedule: ClientSchedule,
  existing: readonly { originalDate: string; newDate: string }[],
): { ok: true; value: ExceptionInput } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const originalDate = typeof raw.originalDate === "string" ? raw.originalDate.trim() : "";
  const newDate = typeof raw.newDate === "string" ? raw.newDate.trim() : "";
  if (!isRealDate(originalDate)) errors.originalDate = "Pick the check-in day you are moving";
  else if (!isScheduledDay(schedule, originalDate)) errors.originalDate = "That is not one of this client's check-in days";
  if (!isRealDate(newDate)) errors.newDate = "Pick the new day";
  else if (isRealDate(originalDate)) {
    if (newDate === originalDate) errors.newDate = "The new day must differ from the original";
    else if (Math.abs((Date.parse(newDate) - Date.parse(originalDate)) / 86_400_000) > MAX_SHIFT_DAYS)
      errors.newDate = `Move it by at most ${MAX_SHIFT_DAYS} days`;
    else if (isScheduledDay(schedule, newDate)) errors.newDate = "That day is already a check-in day";
    else if (existing.some((e) => e.newDate === newDate && e.originalDate !== originalDate))
      errors.newDate = SAME_NEW_DAY;
  }
  let deadlineHour: number | null = null;
  const h = typeof raw.deadlineHour === "string" ? raw.deadlineHour.trim() : raw.deadlineHour;
  if (h !== "" && h !== null && h !== undefined) {
    const n = Number(h);
    if (!Number.isInteger(n) || n < 0 || n > 23) errors.deadlineHour = "Use an hour from 0 to 23";
    else deadlineHour = n;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value: { originalDate, newDate, deadlineHour } };
}

/** True for a unique violation of the "one move per new day" index (drizzle may wrap the driver error). */
function isSameNewDayConflict(e: unknown): boolean {
  for (let err = e as { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown } | undefined, i = 0; err && i < 3; err = err.cause as typeof err, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("schedule_exceptions_client_new_uq")) return true;
  }
  return false;
}

/**
 * Moves (or re-moves) one check-in. A second move of the same original day replaces the first. Returns false
 * (and writes nothing) if another move already lands on the new day: `validateException` checks this too, and
 * the unique index catches two saves at the same moment.
 */
export async function setException(db: Db, clientId: string, input: ExceptionInput): Promise<boolean> {
  try {
    await db
      .insert(scheduleExceptions)
      .values({ clientId, ...input })
      .onConflictDoUpdate({
        target: [scheduleExceptions.clientId, scheduleExceptions.originalDate],
        set: { newDate: input.newDate, deadlineHour: input.deadlineHour },
      });
  } catch (e) {
    if (isSameNewDayConflict(e)) return false;
    throw e;
  }
  await db.insert(auditLog).values({ action: "schedule.exception.set", entity: "client", entityId: clientId, meta: { originalDate: input.originalDate, newDate: input.newDate } });
  return true;
}

export async function removeException(db: Db, clientId: string, exceptionId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(exceptionId)) return false;
  const gone = await db
    .delete(scheduleExceptions)
    .where(and(eq(scheduleExceptions.id, exceptionId), eq(scheduleExceptions.clientId, clientId)))
    .returning({ id: scheduleExceptions.id });
  if (gone.length > 0) await db.insert(auditLog).values({ action: "schedule.exception.remove", entity: "client", entityId: clientId });
  return gone.length > 0;
}

/** Exceptions that still matter: those whose original or new day is on or after `sinceDate`. */
export async function listExceptions(db: Db, clientId: string, sinceDate: string): Promise<ExceptionRow[]> {
  const rows = await db
    .select()
    .from(scheduleExceptions)
    .where(
      and(
        eq(scheduleExceptions.clientId, clientId),
        or(gte(scheduleExceptions.originalDate, sinceDate), gte(scheduleExceptions.newDate, sinceDate)),
      ),
    )
    .orderBy(asc(scheduleExceptions.originalDate));
  return rows.map((r) => ({ id: r.id, originalDate: r.originalDate, newDate: r.newDate, deadlineHour: r.deadlineHour }));
}
