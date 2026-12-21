// The calendar arithmetic of the intake's date question (the date of birth). Pure: the clock is always passed in.

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const pad = (n: number) => String(n).padStart(2, "0");

/** Days in a month (1 = January) of a year, leap years counted. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The ISO date (YYYY-MM-DD) of a year, month (1-12) and day, or null when that day does not exist. */
export function isoDate(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger) || year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return null;
  return day > daysInMonth(year, month) ? null : `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The year, month and day of an ISO date, or null when it is not one (or not a real day). */
export function dateParts(iso: unknown): { year: number; month: number; day: number } | null {
  const m = typeof iso === "string" ? ISO_DATE.exec(iso) : null;
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isoDate(year, month, day) === iso ? { year, month, day } : null;
}

/**
 * The latest date anywhere on Earth at `now` (UTC+14), as ISO: a date of birth after it is in the future wherever the
 * visitor is, and its year is the newest the year menu offers.
 */
export function latestDate(now: Date): string {
  return new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
}

/** Whole years from an ISO date of birth to the ISO date `today`; someone born on 29 February ages on 1 March. */
export function ageOn(birth: string, today: string): number {
  const b = dateParts(birth);
  const t = dateParts(today);
  if (!b || !t) return NaN;
  const hadBirthday = t.month > b.month || (t.month === b.month && t.day >= b.day);
  return t.year - b.year - (hadBirthday ? 0 : 1);
}

/** An ISO date the way the dashboard writes a birthday: "14 March 2001". */
export function longDate(iso: string): string {
  const p = dateParts(iso);
  return p ? `${p.day} ${MONTHS[p.month - 1]} ${p.year}` : iso;
}
