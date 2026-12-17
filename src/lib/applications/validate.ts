/** An application as the earlier apply form stored it; old rows stay for the Pipeline, Convert and the purge. */
export type ApplicationInput = {
  name: string;
  email: string;
  phone: string | null;
  timezone: string;
  goal: string;
  experience: string;
  trainingDays: number;
  notes: string | null;
};

/** The coach's private note on an application. */
export const MAX_COACH_NOTE = 2000;

export const LIMITS = { name: 80, email: 254, phone: 30, timezone: 64, goal: 1500, experience: 1500, notes: 1500 };

// Deliberately loose: one "@", no spaces, a dot in the domain. The coach replies by hand, so a typo just bounces.
export const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
export const PHONE = /^[+()\-.\s\d]{7,30}$/;

/** The canonical zone name (Intl accepts any letter case), or null when it is not an IANA zone. */
export function canonicalZone(zone: string): string | null {
  try {
    // Intl also resolves legacy abbreviations such as "EST"; only accept names written as Area/City, or UTC.
    if (!zone.includes("/") && zone.toUpperCase() !== "UTC") return null;
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
