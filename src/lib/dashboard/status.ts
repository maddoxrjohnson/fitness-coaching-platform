import { type ClientSchedule, type DayState, type ScheduleException, addDays, cycleStatus, localDate } from "../checkins/schedule";

/**
 * What the dashboard shows, most urgent first. "waiting" means waiting for an export that covers the due day;
 * "no_schedule" is a client with no check-in schedule set.
 */
export type DisplayStatus =
  | "missed"
  | "overdue"
  | "incomplete"
  | "to_review"
  | "waiting"
  | "off_schedule"
  | "no_schedule"
  | "due"
  | "done";

export type CheckinStamp = { receivedAt: Date; reviewedAt: Date | null };

/** The due day a status is about. */
export type StatusDay = { date: string; deadline: Date; count: number; expected: number };

export type ClientStatus = {
  display: DisplayStatus;
  /** The most recent due date and its deadline. */
  dueDate: string | null;
  deadline: Date | null;
  /** Check-ins received on the most recent due date, and how many the schedule expects there. */
  count: number;
  expected: number;
  /** Set when an earlier, unsettled due day in the last week is worse than the most recent one, and it is that day. */
  earlierDay: StatusDay | null;
  /** When the display is missed or incomplete: how many due days in the last week are; 0 for any other display. */
  sameDays: number;
  /** The check-in the coach should look at first, if any are unreviewed. */
  needsAttention: boolean;
  /**
   * Every due day in the last week (the most recent one included) that is missed, overdue or incomplete, oldest first,
   * whatever `display` shows: the coach alerts name each one (src/lib/alerts/collect.ts).
   */
  openDays: { date: string; state: "missed" | "overdue" | "incomplete" }[];
};

const fromDay: Partial<Record<DayState, DisplayStatus>> = {
  missed: "missed",
  overdue: "overdue",
  incomplete: "incomplete",
  waiting_for_export: "waiting",
};

/**
 * Turns the schedule engine's cycle state plus review flags into what the dashboard shows: the worse of the most
 * recent due day and any unsettled earlier due day from the last week.
 */
export function clientStatus(
  client: ClientSchedule,
  now: Date,
  checkins: readonly CheckinStamp[],
  exceptions: readonly ScheduleException[] = [],
  coveredUntil: Date | null = null,
): ClientStatus {
  const cycle = cycleStatus(
    client,
    now,
    checkins.map((c) => c.receivedAt),
    exceptions,
    coveredUntil,
  );
  const today = localDate(now, client.timezone);
  // Unreviewed check-ins count from the earlier of the previous due day and a week back, so on a daily
  // schedule one sent yesterday (whose day may still be waiting for an export) is not hidden.
  const prev = cycle.previousDueDate ?? "";
  const weekBack = addDays(today, -7);
  const since = prev < weekBack ? prev : weekBack;
  const unreviewed = checkins.some((c) => {
    const d = localDate(c.receivedAt, client.timezone);
    return d > since && d <= today && c.reviewedAt === null;
  });

  let display: DisplayStatus;
  switch (cycle.state) {
    case "missed":
    case "overdue":
    case "incomplete":
      display = cycle.state;
      break;
    case "due":
      display = unreviewed ? "to_review" : "due";
      break;
    case "waiting_for_export":
      display = unreviewed ? "to_review" : "waiting";
      break;
    case "off_schedule_only":
      display = unreviewed ? "off_schedule" : "done";
      break;
    case "done":
    case "done_late":
      display = unreviewed ? "to_review" : "done";
      break;
    default:
      display = client.rules.length === 0 ? "no_schedule" : "done";
  }

  let earlierDay: StatusDay | null = null;
  for (const e of cycle.earlier) {
    const d = fromDay[e.state];
    if (d && rank[d] < rank[display]) {
      display = d;
      earlierDay = { date: e.date, deadline: e.deadline, count: e.count, expected: e.expected };
    }
  }
  let sameDays = 0;
  if (display === "missed" || display === "incomplete") {
    sameDays = cycle.earlier.filter((e) => fromDay[e.state] === display).length + (cycle.state === display ? 1 : 0);
  }

  const isOpen = (s: string): s is "missed" | "overdue" | "incomplete" => s === "missed" || s === "overdue" || s === "incomplete";
  const openDays: ClientStatus["openDays"] = cycle.earlier.flatMap((e) => (isOpen(e.state) ? [{ date: e.date, state: e.state }] : []));
  if (cycle.dueDate && isOpen(cycle.state)) openDays.push({ date: cycle.dueDate, state: cycle.state });

  return {
    display,
    dueDate: cycle.dueDate,
    deadline: cycle.deadline,
    count: cycle.count,
    expected: cycle.expected,
    earlierDay,
    sameDays,
    needsAttention: ATTENTION.has(display),
    openDays,
  };
}

const ATTENTION: ReadonlySet<DisplayStatus> = new Set(["missed", "overdue", "incomplete", "to_review"]);

const rank: Record<DisplayStatus, number> = {
  missed: 0,
  overdue: 1,
  incomplete: 2,
  to_review: 3,
  waiting: 4,
  off_schedule: 5,
  no_schedule: 6,
  due: 7,
  done: 8,
};
export const statusRank = (s: DisplayStatus) => rank[s];

const fmtTime = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
const fmtWeekday = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(d);

/** "noon" for a 12:00 deadline, otherwise the local time, e.g. "6:00 PM". */
const fmtDeadline = (d: Date, tz: string) => {
  const t = fmtTime(d, tz);
  return t === "12:00 PM" ? "noon" : t;
};

function span(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** One short line under the client's name; empty when the status badge says it all. */
export function describeStatus(
  status: ClientStatus,
  client: ClientSchedule,
  now: Date,
  latest: CheckinStamp | null,
): string {
  const tz = client.timezone;
  // The day the status is about: an earlier unsettled day when that is what shows, else the most recent due day.
  const deadline = status.earlierDay?.deadline ?? status.deadline;
  const day = deadline ? fmtWeekday(deadline, tz) : null;
  const count = status.earlierDay?.count ?? status.count;
  const expected = status.earlierDay?.expected ?? status.expected;
  switch (status.display) {
    case "missed":
      if (status.sameDays > 1) return `${status.sameDays} missed this week`;
      return day ? `Missed ${day}'s check-in` : "Missed";
    case "overdue":
      return deadline ? `Due at ${fmtDeadline(deadline, tz)}, ${span(now.getTime() - deadline.getTime())} ago` : "Overdue";
    case "incomplete":
      if (status.sameDays > 1) return `${status.sameDays} incomplete this week`;
      return day ? `${count} of ${expected} check-ins on ${day}` : "Incomplete";
    case "no_schedule":
      return ""; // the "No schedule" badge says it, so the row has no second line
    case "waiting":
      return day ? `Waiting for an export covering ${day}` : "Waiting for an export";
    case "to_review":
      return latest ? `Sent ${fmtTime(latest.receivedAt, tz)}` : "Ready to review";
    case "off_schedule":
      return latest
        ? `Sent ${fmtWeekday(latest.receivedAt, tz)}, due ${status.deadline ? fmtWeekday(status.deadline, tz) : "this week"}`
        : "Off schedule";
    case "due":
      return status.deadline
        ? `Due ${day} ${fmtDeadline(status.deadline, tz)}, in ${span(status.deadline.getTime() - now.getTime())}`
        : "Due";
    default:
      return latest?.reviewedAt ? "Reviewed" : "Up to date";
  }
}
