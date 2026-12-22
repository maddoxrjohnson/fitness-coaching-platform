import { COACH_TIMEZONE } from "@/lib/demo";

const time = new Intl.DateTimeFormat("en-US", { timeZone: COACH_TIMEZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-US", { timeZone: COACH_TIMEZONE, month: "short", day: "numeric", year: "numeric" });

/** When something happened, on the coach's clock: "Mon, Oct 26, 2:10 PM". */
export const coachTime = (at: Date): string => time.format(at);

/** The day something happened, on the coach's clock: "Oct 26, 2026". */
export const coachDate = (at: Date): string => date.format(at);
