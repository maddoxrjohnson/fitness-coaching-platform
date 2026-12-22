/**
 * Check-in schedule engine. A client checks in on the days of their schedule (one or more weekdays, possibly
 * several times a day), the first check-in before the deadline hour in their own time zone. The schedule can
 * change from a date on, and each day is judged by the rule in force on it. A day only counts as missed once
 * an imported chat export covers the whole of it. Display and flagging only: nothing here contacts a client.
 */

/** Whether the main check-in day starts the new week, or ends the week so the next day opens a new week. */
export type WeekBoundary = "starts" | "ends";

/** A schedule from `effectiveFrom` (client-local YYYY-MM-DD) until the next rule. */
export type ScheduleRule = {
  effectiveFrom: string;
  /** Check-in weekdays, 0 = Sunday ... 6 = Saturday; all seven for every day. */
  days: readonly number[];
  /** One of `days`: the weekly day the client sheet shows. */
  mainWeekday: number;
  /** Check-ins expected on each check-in day. */
  perDay: number;
  /** Photos further apart than this start a new check-in (used by the importer, not here). */
  photoGapMinutes: number;
  /** Client-local hour the first check-in of the day is due by. */
  deadlineHour: number;
  /** "starts" when left out. */
  weekBoundary?: WeekBoundary;
};

export type ClientSchedule = {
  /** IANA zone, e.g. America/New_York. */
  timezone: string;
  /** Sorted by effectiveFrom; may be empty for a client with no schedule yet. */
  rules: readonly ScheduleRule[];
};

/** The coach moved one due date (YYYY-MM-DD, client-local), optionally with a different deadline hour. */
export type ScheduleException = {
  originalDate: string;
  newDate: string;
  /** Left out or null (as stored) keeps the hour of the schedule. */
  deadlineHour?: number | null;
};

/**
 * Where one check-in day stands.
 * - done: the expected number arrived, the first by the deadline
 * - done_late: the expected number arrived, the first after the deadline
 * - missed: an export covers the whole day and nothing arrived
 * - incomplete: an export covers the whole day and fewer than expected arrived
 * - due: the deadline has not passed and fewer than expected arrived so far
 * - overdue: an export covers the deadline (not the whole day) and nothing arrived by then
 * - waiting_for_export: past the deadline, but no export covers enough of the day to say more
 *   (also a partial count that is not covered yet)
 */
export type DayState = "done" | "done_late" | "missed" | "incomplete" | "due" | "overdue" | "waiting_for_export";

/** A cycle is the stretch from the day after the previous due date to today. */
type CycleState =
  | DayState
  | "off_schedule_only" // nothing on the due date, but check-ins on non-due days in this cycle
  | "none"; // no due date in the last 14 days

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function wallClock(instant: Date, timeZone: string) {
  const p: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(instant)) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Whether the runtime knows `zone` as a time zone name. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The client-local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(instant: Date, timeZone: string): string {
  const w = wallClock(instant, timeZone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** What the wall clock in `timeZone` reads at `instant`, to the second, as if that reading were UTC. */
function wallMs(instant: number, timeZone: string): number {
  const w = wallClock(new Date(instant), timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
}

/** Minutes the wall clock in `timeZone` is ahead of UTC at `instant` (negative west of Greenwich). DST-correct. */
export function utcOffsetMinutes(instant: Date, timeZone: string): number {
  return Math.round((wallMs(instant.getTime(), timeZone) - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `s` is a calendar date as YYYY-MM-DD: no 2026-02-31, and no 0026-10-26, what a date box sends for a year typed as 26. */
export const isRealDate = (s: string) => DATE.test(s) && addDays(s, 0) === s;

/** A calendar date plus whole months; a day the month lacks becomes its last day (31 Jan + 1 month = 28 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

/** Whole days from one calendar date to another, negative when `to` is the earlier. */
export const daysBetween = (from: string, to: string): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

/**
 * The day a client's week 1 began: their start date, else the earliest of `newDates` (check-ins being added) and of the
 * day week 1 began by each stored check-in's own week, since the check-in that was week 1 may have been removed.
 */
export const weekOneStart = (startDate: string | null, stored: readonly { date: string; week: number }[], newDates: readonly string[]): string =>
  startDate ?? [...stored.map((c) => addDays(c.date, -7 * (c.week - 1))), ...newDates].sort()[0];

/** The number of the week `date` falls in, in sevens from the day week 1 began; 1 for an earlier date. */
export const weekNumber = (weekOne: string, date: string): number => Math.max(1, Math.floor(daysBetween(weekOne, date) / 7) + 1);

/**
 * The instant at which the wall clock in `timeZone` reads `date` at `hour`:00. DST-correct. Where the clocks jump
 * forward over that hour, it is the jump itself.
 */
export function zonedInstant(date: string, hour: number, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const wanted = Date.UTC(y, m - 1, d, hour);
  // The zone offset at the target moment; two passes settle across a DST boundary.
  let guess = wanted;
  for (let i = 0; i < 2; i++) guess += wanted - wallMs(guess, timeZone);
  if (wallMs(guess, timeZone) === wanted) return new Date(guess);
  // The clock never reads that hour: find the first instant it reads a later one (jumps are under 3 hours).
  let lo = guess - 3 * 3_600_000;
  let hi = guess + 3 * 3_600_000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (wallMs(mid, timeZone) >= wanted) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

/** The rule in force on `date`: the latest one starting on or before it, or the first rule for earlier dates. */
export function ruleOn(schedule: ClientSchedule, date: string): ScheduleRule | null {
  let found: ScheduleRule | null = schedule.rules[0] ?? null;
  for (const r of schedule.rules) if (r.effectiveFrom <= date) found = r;
  return found;
}

/** The weekly day the client sheet should show on `date`, or null with no schedule. */
export function mainWeekdayOn(schedule: ClientSchedule, date: string): number | null {
  return ruleOn(schedule, date)?.mainWeekday ?? null;
}

/** The weekday the rule's weeks open on: the main day, or the day after it when the main day ends the week. */
export const weekStartWeekday = (rule: ScheduleRule): number => (rule.weekBoundary === "ends" ? (rule.mainWeekday + 1) % 7 : rule.mainWeekday);

/**
 * Whether the sheet's weekly blocks, which run from the client's start date, fall on different days from the rule's
 * weeks. False without a start date or a rule.
 */
export const sheetWeeksDiffer = (startDate: string | null, rule: ScheduleRule | null): boolean =>
  startDate !== null && rule !== null && weekdayOf(startDate) !== weekStartWeekday(rule);

/** Whether `date` is a check-in day by the rule alone, ignoring exceptions. */
export function isScheduledDay(schedule: ClientSchedule, date: string): boolean {
  return ruleOn(schedule, date)?.days.includes(weekdayOf(date)) ?? false;
}

export function isDueDate(
  schedule: ClientSchedule,
  date: string,
  exceptions: readonly Pick<ScheduleException, "originalDate" | "newDate">[],
): boolean {
  if (exceptions.some((e) => e.newDate === date)) return true;
  if (!isScheduledDay(schedule, date)) return false;
  return !exceptions.some((e) => e.originalDate === date);
}

const DEFAULT_DEADLINE_HOUR = 12;

export function deadlineFor(
  schedule: ClientSchedule,
  date: string,
  exceptions: readonly ScheduleException[],
): Date {
  const ex = exceptions.find((e) => e.newDate === date);
  const hour = ex?.deadlineHour ?? ruleOn(schedule, date)?.deadlineHour ?? DEFAULT_DEADLINE_HOUR;
  return zonedInstant(date, hour, schedule.timezone);
}

/**
 * The first instant of `date` in `timeZone`. Usually local midnight; where clocks jump forward at midnight (e.g.
 * America/Santiago in September) midnight does not exist, and the day starts at the jump instead.
 */
export const startOfDay = (date: string, timeZone: string): Date => zonedInstant(date, 0, timeZone);

/**
 * Where one check-in day stands at `now`, given the check-ins received on it and how far the newest imported
 * export reaches (`coveredUntil`, null before any import). See `DayState`.
 */
export function dayStatus(
  schedule: ClientSchedule,
  date: string,
  now: Date,
  checkinsThatDay: readonly Date[],
  coveredUntil: Date | null,
  exceptions: readonly ScheduleException[] = [],
): { state: DayState; count: number; expected: number; firstAt: Date | null; late: boolean } {
  const deadline = deadlineFor(schedule, date, exceptions).getTime();
  const endOfDay = startOfDay(addDays(date, 1), schedule.timezone).getTime();
  const expected = ruleOn(schedule, date)?.perDay ?? 1;
  const count = checkinsThatDay.length;
  const firstAt = count > 0 ? new Date(Math.min(...checkinsThatDay.map((c) => c.getTime()))) : null;
  const late = firstAt !== null && firstAt.getTime() > deadline;
  const covered = coveredUntil?.getTime() ?? -Infinity;

  let state: DayState;
  if (count >= expected) state = late ? "done_late" : "done";
  else if (covered >= endOfDay) state = count === 0 ? "missed" : "incomplete";
  else if (now.getTime() <= deadline) state = "due";
  else if (count === 0 && covered >= deadline) state = "overdue";
  else state = "waiting_for_export";
  return { state, count, expected, firstAt, late };
}

/** The latest due date on or before `from`, looking back 14 days. */
function lastDueDate(schedule: ClientSchedule, from: string, exceptions: readonly ScheduleException[]): string | null {
  for (let i = 0; i <= 14; i++) {
    const d = addDays(from, -i);
    if (isDueDate(schedule, d, exceptions)) return d;
  }
  return null;
}

/** States of an earlier due day that still matter after a later due day has come. */
const STILL_OPEN: ReadonlySet<DayState> = new Set(["missed", "incomplete", "overdue", "waiting_for_export"]);

/** An earlier due day in the last week that is not settled. */
type OpenDay = { date: string; state: DayState; count: number; expected: number; deadline: Date };

/**
 * Where the client stands for the most recent due date, given every check-in received so far. `earlier` lists the
 * due days before it whose date is within the last 7 days (today minus 7 is outside) and that are missed,
 * incomplete, overdue or waiting for an export, so a day does not drop out of sight on a multi-day schedule just
 * because the next one came. A weekly client's previous day is exactly 7 days back, so it never appears.
 */
export function cycleStatus(
  schedule: ClientSchedule,
  now: Date,
  checkins: readonly Date[],
  exceptions: readonly ScheduleException[] = [],
  coveredUntil: Date | null = null,
): {
  state: CycleState;
  dueDate: string | null;
  previousDueDate: string | null;
  deadline: Date | null;
  count: number;
  expected: number;
  earlier: OpenDay[];
} {
  const tz = schedule.timezone;
  const today = localDate(now, tz);
  const dueDate = lastDueDate(schedule, today, exceptions);
  if (!dueDate) return { state: "none", dueDate: null, previousDueDate: null, deadline: null, count: 0, expected: 0, earlier: [] };

  const previous = lastDueDate(schedule, addDays(dueDate, -1), exceptions) ?? addDays(dueDate, -7);
  const deadline = deadlineFor(schedule, dueDate, exceptions);

  const inCycle = checkins.filter((c) => {
    const d = localDate(c, tz);
    return d > previous && d <= today;
  });
  const onDueDate = inCycle.filter((c) => localDate(c, tz) === dueDate);
  const day = dayStatus(schedule, dueDate, now, onDueDate, coveredUntil, exceptions);

  const earlier: OpenDay[] = [];
  // Days before the client's first schedule were never check-in days, so they cannot be open (a new client
  // on a daily schedule must not start with "6 missed this week").
  const weekAgo = addDays(today, -6);
  const firstRule = schedule.rules[0]?.effectiveFrom ?? weekAgo;
  const loopFrom = firstRule > weekAgo ? firstRule : weekAgo;
  for (let d = loopFrom; d < dueDate; d = addDays(d, 1)) {
    if (!isDueDate(schedule, d, exceptions)) continue;
    const that = checkins.filter((c) => localDate(c, tz) === d);
    const r = dayStatus(schedule, d, now, that, coveredUntil, exceptions);
    if (STILL_OPEN.has(r.state)) {
      earlier.push({ date: d, state: r.state, count: r.count, expected: r.expected, deadline: deadlineFor(schedule, d, exceptions) });
    }
  }
  const base = { dueDate, previousDueDate: previous, deadline, count: day.count, expected: day.expected, earlier };

  if (onDueDate.length === 0 && inCycle.length > 0) return { state: "off_schedule_only", ...base };
  return { state: day.state, ...base };
}
