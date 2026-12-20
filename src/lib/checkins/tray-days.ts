import type { TrayItem } from "./tray";
import { localDate } from "./schedule";

const WHY: readonly (readonly [string | null, string])[] = [
  ["off_day", "Sent on a day that is not a check-in day"],
  ["now_due", "Sent before this day became a check-in day"],
  ["questionnaire_without_photos", "Questionnaire with no photos that day"],
  [null, "Sent back from a check-in"],
];

/** "Or" because a day can hold items with different reasons, and the line must be true of each. */
const whyOf = (items: readonly TrayItem[]) =>
  WHY.filter(([reason]) => items.some((m) => m.reason === reason))
    .map(([, text], i) => (i === 0 ? text : text.toLowerCase()))
    .join(" or ");

/** Held messages by the day they were sent, in the client's zone. */
export function trayDays<S>(items: readonly TrayItem[], tz: string, show: (m: TrayItem) => S) {
  const days = new Map<string, TrayItem[]>();
  for (const m of items) {
    const date = localDate(m.sentAt, tz);
    days.set(date, [...(days.get(date) ?? []), m]);
  }
  return [...days].map(([date, held]) => ({
    date,
    label: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${date}T00:00:00Z`)),
    why: whyOf(held),
    items: held.map(show),
  }));
}
