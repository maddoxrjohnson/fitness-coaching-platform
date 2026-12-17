import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, checkinSchedules, clients } from "../../db/schema";
import { isRealDate } from "./exceptions";
import type { ScheduleRule, WeekBoundary } from "./schedule";

export { mainWeekdayOn } from "./schedule";

type RuleRow = typeof checkinSchedules.$inferSelect;

const toRule = (r: RuleRow): ScheduleRule => ({
  effectiveFrom: r.effectiveFrom,
  days: [...r.days].sort((a, b) => a - b),
  mainWeekday: r.mainWeekday,
  perDay: r.perDay,
  photoGapMinutes: r.photoGapMinutes,
  deadlineHour: r.deadlineHour,
  weekBoundary: r.weekBoundary,
});

/** Groups schedule rows by client, each client's rules sorted by effective date. */
export function rulesByClient(rows: readonly RuleRow[]): Map<string, ScheduleRule[]> {
  const out = new Map<string, ScheduleRule[]>();
  for (const r of [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))) {
    const list = out.get(r.clientId) ?? [];
    list.push(toRule(r));
    out.set(r.clientId, list);
  }
  return out;
}

/** The client's schedule rules, oldest first. */
export async function getSchedule(db: Db, clientId: string): Promise<ScheduleRule[]> {
  const rows = await db
    .select()
    .from(checkinSchedules)
    .where(eq(checkinSchedules.clientId, clientId))
    .orderBy(asc(checkinSchedules.effectiveFrom));
  return rows.map(toRule);
}

const MAX_PER_DAY = 6;
const MIN_GAP = 15;
const MAX_GAP = 720;

function wholeNumber(v: unknown): number | null {
  const t = typeof v === "string" ? v.trim() : v;
  if (t === "" || t === null || t === undefined) return null;
  const n = Number(t);
  return Number.isInteger(n) ? n : null;
}

/** Checks one schedule rule from a form or JSON: real start date, weekdays 0-6 including the main day, sane numbers. */
export function validateScheduleRule(raw: {
  effectiveFrom: unknown;
  days: unknown;
  mainWeekday: unknown;
  perDay: unknown;
  photoGapMinutes: unknown;
  deadlineHour: unknown;
  /** Left out or empty means the default, "starts". */
  weekBoundary?: unknown;
}): { ok: true; value: ScheduleRule } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const effectiveFrom = typeof raw.effectiveFrom === "string" ? raw.effectiveFrom.trim() : "";
  if (!isRealDate(effectiveFrom)) errors.effectiveFrom = "Pick the day the schedule starts";

  const list = Array.isArray(raw.days) ? raw.days.map(wholeNumber) : [];
  const days = list.filter((d): d is number => d !== null && d >= 0 && d <= 6);
  if (list.length === 0) errors.days = "Pick at least one check-in day";
  else if (days.length !== list.length) errors.days = "Use weekdays from 0 (Sunday) to 6 (Saturday)";
  else if (new Set(days).size !== days.length) errors.days = "Each day can be picked once";

  const mainWeekday = wholeNumber(raw.mainWeekday);
  if (mainWeekday === null || mainWeekday < 0 || mainWeekday > 6) errors.mainWeekday = "Pick the main weekly day";
  else if (!errors.days && !days.includes(mainWeekday)) errors.mainWeekday = "The main day must be one of the check-in days";

  const perDay = wholeNumber(raw.perDay);
  if (perDay === null || perDay < 1 || perDay > MAX_PER_DAY) errors.perDay = `Use a whole number from 1 to ${MAX_PER_DAY}`;
  const photoGapMinutes = wholeNumber(raw.photoGapMinutes);
  if (photoGapMinutes === null || photoGapMinutes < MIN_GAP || photoGapMinutes > MAX_GAP)
    errors.photoGapMinutes = `Use whole minutes from ${MIN_GAP} to ${MAX_GAP}`;
  const deadlineHour = wholeNumber(raw.deadlineHour);
  if (deadlineHour === null || deadlineHour < 0 || deadlineHour > 23) errors.deadlineHour = "Use an hour from 0 to 23";

  const weekBoundary = raw.weekBoundary === undefined || raw.weekBoundary === "" ? "starts" : raw.weekBoundary;
  if (weekBoundary !== "starts" && weekBoundary !== "ends") errors.weekBoundary = "Pick whether check-in day starts or ends the week";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      effectiveFrom,
      days: [...days].sort((a, b) => a - b),
      mainWeekday: mainWeekday as number,
      perDay: perDay as number,
      photoGapMinutes: photoGapMinutes as number,
      deadlineHour: deadlineHour as number,
      weekBoundary: weekBoundary as WeekBoundary,
    },
  };
}

/**
 * Saves the rule that starts on `input.effectiveFrom`, replacing a rule that starts the same day, and records the
 * old and new values. It applies until the next rule's date: a later rule still overrides it from that date on.
 * The client row is locked first, so two saves for one client run one after the other.
 */
export async function setScheduleRule(
  db: Db,
  clientId: string,
  input: ScheduleRule,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return { ok: false, message: "That client no longer exists." };
  const values = {
    days: [...input.days],
    mainWeekday: input.mainWeekday,
    perDay: input.perDay,
    photoGapMinutes: input.photoGapMinutes,
    deadlineHour: input.deadlineHour,
    weekBoundary: input.weekBoundary ?? ("starts" as const),
  };
  return db.transaction(async (tx) => {
    const [client] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).for("update");
    if (!client) return { ok: false, message: "That client no longer exists." } as const;
    const [old] = await tx
      .select()
      .from(checkinSchedules)
      .where(and(eq(checkinSchedules.clientId, clientId), eq(checkinSchedules.effectiveFrom, input.effectiveFrom)));
    await tx
      .insert(checkinSchedules)
      .values({ clientId, effectiveFrom: input.effectiveFrom, ...values })
      .onConflictDoUpdate({ target: [checkinSchedules.clientId, checkinSchedules.effectiveFrom], set: values });
    await tx.insert(auditLog).values({
      action: "schedule.set",
      entity: "client",
      entityId: clientId,
      meta: { effectiveFrom: input.effectiveFrom, before: old ? toRule(old) : null, after: { effectiveFrom: input.effectiveFrom, ...values } },
    });
    return { ok: true } as const;
  });
}
