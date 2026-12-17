/**
 * The client sheet's Daily Tracker tab, as pure functions: reading its cells, building the app's weeks from the
 * check-in schedule, and the sheet's weekly maths over those weeks. Header row 5; 52 blocks of 8 rows, week n starting
 * at row 6 + 8(n - 1) with seven day rows and a "Weekly Average" row. The app stores and shows these numbers only.
 */
import { addDays, type ClientSchedule, ruleOn, weekdayOf, weekStartWeekday } from "../checkins/schedule";

/** The batch read's range; `parseTrackerRows` takes its rows, so row 5 of the sheet is `values[0]`. */
export const TRACKER_RANGE = "'Daily Tracker'!A5:J421";

const WEEKS = 52;
const DAYS_PER_WEEK = 7;
const ROWS_PER_WEEK = 8;
const COL = { week: 0, date: 1, weight: 2, steps: 3, cardio: 7 };
const HEADERS: [number, string][] = [[COL.weight, "Bodyweight"], [COL.steps, "Steps"], [COL.cardio, "Cardio (min)"]];
const DAY_MS = 86_400_000;
/** Google's day 0 for date serials. */
const SERIAL_EPOCH = Date.UTC(1899, 11, 30);
/** 9999-12-31, the last date a sheet can show. */
const LAST_SERIAL = 2_958_465;

/** One dated day of the tracker; `week` is the sheet's block. */
export type TrackerDay = { date: string; week: number; weightLb: number | null; steps: number | null; cardioMin: number | null };

export type WeekSummary = {
  /** The app's week number, counted from the first dated week; the sheet's block with no schedule. */
  week: number;
  /** The week's calendar dates (see `buildWeeks`), so a week may end after the last stored row. */
  firstDate: string;
  lastDate: string;
  /** The midpoint of the week's date range, rounded down: where the chart places the week's average. */
  midDate: string;
  weighIns: number;
  avgWeight: number | null;
  /** This average minus the previous week's, when both exist. */
  change: number | null;
  /** `change` as a share of the previous week's average (0.01 is 1%). */
  changeShare: number | null;
  avgSteps: number | null;
  stepGoal: number | null;
  /** Null when no steps were entered or there is no goal. */
  stepsMet: boolean | null;
  cardioMin: number | null;
  cardioTarget: number | null;
  /** Weekly cardio minus the target. */
  cardioVsTarget: number | null;
  /** Null when no cardio was entered or there is no target. */
  cardioMet: boolean | null;
};

/** Null means not set: no goal, and so no comparison or Met word. */
export type TrackerTargets = { cardioMinutes: number | null; stepGoal: number | null };

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

const label = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The tab's shape is checked before any number is taken, so a sheet laid out differently is refused, not misread. */
function layoutProblem(values: unknown[][]): string | null {
  const header = values[0] ?? [];
  const wrong = HEADERS.filter(([col, text]) => label(header[col]) !== text).map(([, text]) => `"${text}"`);
  if (wrong.length > 0) return `its header row 5 does not have ${wrong.join(", ")}`;
  if (label(values[1]?.[COL.week]) !== "Week 1") return `cell A6 is not "Week 1"`;
  return null;
}

/** The ISO date of a sheet date serial; null unless it is a whole number a sheet could show. */
function serialDate(v: unknown): string | null {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > LAST_SERIAL) return null;
  return new Date(SERIAL_EPOCH + v * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Takes the day rows of the tab's rows. `ignored` counts entered cells that could not be used: text, a number out of
 * range (weight must be above 0; steps and cardio may be 0, a real entry), or anything on a row with no usable date.
 * Throws when the tab does not have the expected layout; the message names only labels, never a client's entry.
 */
export function parseTrackerRows(values: unknown[][]): { days: TrackerDay[]; ignored: number } {
  const problem = layoutProblem(values);
  if (problem) throw new Error(`The Daily Tracker tab is not laid out as the app expects: ${problem}.`);

  const days: TrackerDay[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  const entry = (v: unknown, min: number, exclusive: boolean): number | null => {
    if (isBlank(v)) return null;
    if (typeof v === "number" && Number.isFinite(v) && (exclusive ? v > min : v >= min)) return v;
    ignored++;
    return null;
  };
  for (let week = 1; week <= WEEKS; week++) {
    for (let offset = 0; offset < DAYS_PER_WEEK; offset++) {
      const row = values[1 + ROWS_PER_WEEK * (week - 1) + offset] ?? [];
      const date = serialDate(row[COL.date]);
      if (date === null || seen.has(date)) {
        ignored += [COL.weight, COL.steps, COL.cardio].filter((col) => !isBlank(row[col])).length;
        continue;
      }
      seen.add(date);
      days.push({ date, week, weightLb: entry(row[COL.weight], 0, true), steps: entry(row[COL.steps], 0, false), cardioMin: entry(row[COL.cardio], 0, false) });
    }
  }
  return { days, ignored };
}

/** "Oct 19", from an ISO date. */
export const shortDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${date}T00:00:00Z`));

const entered = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const average = (xs: number[]) => (xs.length > 0 ? sum(xs) / xs.length : null);

export type TrackerWeek = { week: number; firstDate: string; lastDate: string; days: TrackerDay[] };

/**
 * The stored days as the app's weeks, with their dates from the calendar. Walking the dates in order, a date opens a
 * week when a week-start day (by the rule in force on that day) falls after the previous stored date and up to this
 * one, so a missing row cannot merge two weeks. So a change of main day or boundary makes one short or long week and
 * the weeks before it stay as they were. A week ends the day before the next one opens; the last one, the day before
 * the next week-start day, so a tracker cut short does not end its week early. Numbered from the first dated week,
 * empty weeks counted, so a back-filled entry never renumbers anything and a sheet aligned with the schedule shows
 * the same numbers. With no schedule rule at all there is no check-in day to build from, so this falls back to the
 * sheet's blocks, their numbers and seven days from each block's first date.
 */
export function buildWeeks(days: readonly TrackerDay[], schedule: ClientSchedule): TrackerWeek[] {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];
  if (schedule.rules.length === 0) {
    const blocks = new Map<number, TrackerDay[]>();
    for (const d of sorted) blocks.set(d.week, [...(blocks.get(d.week) ?? []), d]);
    return [...blocks].sort(([a], [b]) => a - b).map(([week, rows]) => ({ week, firstDate: rows[0].date, lastDate: addDays(rows[0].date, DAYS_PER_WEEK - 1), days: rows }));
  }
  const startsWeek = (date: string) => {
    const rule = ruleOn(schedule, date);
    return rule !== null && weekdayOf(date) === weekStartWeekday(rule);
  };
  /** The latest week-start day after `after`, up to `to`. */
  const openingIn = (after: string, to: string) => {
    for (let c = to; c > after; c = addDays(c, -1)) if (startsWeek(c)) return c;
    return null;
  };
  const weeks: { firstDate: string; days: TrackerDay[] }[] = [{ firstDate: sorted[0].date, days: [] }];
  let previous = sorted[0].date;
  for (const d of sorted) {
    const firstDate = openingIn(previous, d.date);
    if (firstDate) weeks.push({ firstDate, days: [] });
    weeks[weeks.length - 1].days.push(d);
    previous = d.date;
  }
  let next = addDays(previous, 1);
  while (!startsWeek(next)) next = addDays(next, 1);
  return weeks.map((w, i) => ({ week: i + 1, ...w, lastDate: addDays(weeks[i + 1]?.firstDate ?? next, -1) }));
}

const dayCount = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

/**
 * Each app week's numbers, by the sheet's own maths. A partly logged week still gets its averages. `targets` is either
 * one set for every week, or the targets in force for each app week (the plan that week, not the latest one).
 */
export function weeklySummaries(
  days: readonly TrackerDay[],
  targets: TrackerTargets | ((week: number) => TrackerTargets),
  schedule: ClientSchedule,
): WeekSummary[] {
  const weeks = buildWeeks(days, schedule);
  const averages = new Map(weeks.map((w) => [w.week, average(entered(w.days.map((d) => d.weightLb)))]));

  return weeks.map(({ week, firstDate, lastDate, days: rows }) => {
    const avgWeight = averages.get(week) ?? null;
    const previous = averages.get(week - 1) ?? null;
    const change = avgWeight !== null && previous !== null ? avgWeight - previous : null;
    const avgSteps = average(entered(rows.map((d) => d.steps)));
    const cardio = entered(rows.map((d) => d.cardioMin));
    const cardioMin = cardio.length > 0 ? sum(cardio) : null;
    const { stepGoal, cardioMinutes: cardioTarget } = typeof targets === "function" ? targets(week) : targets;
    return {
      week,
      firstDate,
      lastDate,
      midDate: addDays(firstDate, Math.floor(dayCount(firstDate, lastDate) / 2)),
      weighIns: entered(rows.map((d) => d.weightLb)).length,
      avgWeight,
      change,
      changeShare: change !== null && previous !== null ? change / previous : null,
      avgSteps,
      stepGoal,
      stepsMet: avgSteps !== null && stepGoal !== null ? avgSteps >= stepGoal : null,
      cardioMin,
      cardioTarget,
      cardioVsTarget: cardioMin !== null && cardioTarget !== null ? cardioMin - cardioTarget : null,
      cardioMet: cardioMin !== null && cardioTarget !== null ? cardioMin >= cardioTarget : null,
    };
  });
}

/** The last date a week may end on to be reviewed by a check-in on `date`: that date under "ends", else the day before. */
const lastReviewableDate = (date: string, schedule: ClientSchedule) => (ruleOn(schedule, date)?.weekBoundary === "ends" ? date : addDays(date, -1));

/** A moved check-in can be up to 14 days from its usual day. */
const REVIEW_REACH_DAYS = 14;

/**
 * The week a check-in on the client-local date `date` reviews. Weeks stay anchored to the main day, also for moved and
 * extra check-ins. Under the rule in force on `date`, a week the check-in day "ends" may end on that date; otherwise it
 * must have ended before it. Null when there is no such week, when the latest one has no entries, or when it ended
 * more than `REVIEW_REACH_DAYS` before the date, so a check-in past the tracker's end does not keep showing an old week.
 */
export function reviewedWeek(summaries: readonly WeekSummary[], date: string, schedule: ClientSchedule): WeekSummary | null {
  const week = summaries.filter((s) => s.lastDate <= lastReviewableDate(date, schedule)).at(-1);
  if (!week || dayCount(week.lastDate, date) > REVIEW_REACH_DAYS) return null;
  return week.weighIns > 0 || week.avgSteps !== null || week.cardioMin !== null ? week : null;
}

/**
 * The app week a plan saved in answer to the latest check-in applies from: the week after the one that check-in
 * reviews (as `reviewedWeek` picks it, empty or not), whatever day the plan is saved. `checkin.date` is client-local.
 * Past the last tracker week, weeks are counted on in sevens, so a tracker not read lately still gives the right week;
 * week 1 when no week has ended by then. Null (week 1) with no check-in yet.
 */
export function planStartWeek(
  weeks: readonly Pick<TrackerWeek, "week" | "lastDate">[],
  checkin: { date: string; week: number } | null,
  schedule: ClientSchedule,
): number | null {
  if (!checkin) return null;
  // No tracker weeks to place it in: the check-in's own week number (the importer's scale) stands in.
  const last = weeks.at(-1);
  if (!last) return checkin.week + 1;
  const cutoff = lastReviewableDate(checkin.date, schedule);
  if (cutoff > last.lastDate) return last.week + Math.floor(dayCount(last.lastDate, cutoff) / DAYS_PER_WEEK) + 1;
  const reviewed = weeks.filter((w) => w.lastDate <= cutoff).at(-1);
  return reviewed ? reviewed.week + 1 : 1;
}
