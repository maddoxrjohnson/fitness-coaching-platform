import { plural } from "../plural";
import type { ScheduleRule } from "./schedule";

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Weekdays in the order the forms list them, Monday first. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const onDate = (date: string, year?: "numeric") =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year }).format(new Date(`${date}T00:00:00Z`));

/** A calendar date as "Mon, Oct 26"; no time zone moves it. */
export const dayLabel = (date: string): string => onDate(date);
/** A calendar date as "Mon, Oct 26, 2026". */
export const dayYearLabel = (date: string): string => onDate(date, "numeric");

/** An hour of the day as a clock time: 0 -> "12 AM (start of the day)", 12 -> "12 PM (noon)", 17 -> "5 PM". */
export function hourLabel(h: number): string {
  // A deadline of hour 0 is 00:00 at the start of the check-in day, not the midnight that ends it.
  if (h === 0) return "12 AM (start of the day)";
  if (h === 12) return "12 PM (noon)";
  return `${h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** Words in a sentence: "a", "a and b", "a, b and c". */
export const listed = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

const gap = (m: number) => {
  const h = Math.floor(m / 60);
  return [h > 0 && plural(h, "hour"), m % 60 > 0 && plural(m % 60, "minute")].filter(Boolean).join(" ");
};

/** One schedule rule in a sentence, e.g. "Mondays and Fridays (main day Monday), once a day, due by 12 PM (noon); photos 3 hours apart start a new check-in." */
export function describeRule(rule: ScheduleRule): string {
  const ordered = WEEK_ORDER.filter((d) => rule.days.includes(d));
  const days = ordered.length === 7 ? "Every day" : listed(ordered.map((d) => `${WEEKDAY_NAMES[d]}s`));
  const times = rule.perDay === 1 ? "once a day" : `${rule.perDay} times a day`;
  return `${days} (main day ${WEEKDAY_NAMES[rule.mainWeekday]}), ${times}, due by ${hourLabel(rule.deadlineHour)}; photos ${gap(rule.photoGapMinutes)} apart start a new check-in.${rule.weekBoundary === "ends" ? " Check-in day ends the week." : ""}`;
}

/** A whole-minute gap as the form shows it, e.g. 180 -> "3h", 150 -> "2h 30m", 45 -> "45m". */
export function formatPhotoGap(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
