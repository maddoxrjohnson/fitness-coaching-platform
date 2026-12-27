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

/** The longest name, email and time zone name the public forms and the coach's contact details take. */
export const LIMITS = { name: 80, email: 254, timezone: 64 };

// Deliberately loose: one "@", no spaces, a dot in the domain. The coach replies by hand, so a typo just bounces.
export const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
export const PHONE = /^[+()\-.\s\d]{7,30}$/;

/**
 * A phone number as typed, without what a copy from a contact card or a web page brings along unseen: marks for the
 * direction of the text go, and every kind of dash becomes "-".
 */
export const plainPhone = (raw: string): string => raw.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").replace(/[\u2010-\u2015\u2212]/g, "-").trim();

/** Zones where a number typed without a country code is read as a US or Canada one. */
const DIALS_AS_US = /^(America\/|Pacific\/(Honolulu|Guam|Saipan|Pago_Pago)$|Atlantic\/Bermuda$|UTC$)/;

/**
 * What is wrong with a payer's phone number, or null. The coach reaches them on WhatsApp, which needs the whole number: a
 * US or Canada one (10 digits, with or without the 1), or any other with + and its country code. In a time zone
 * elsewhere the + is always asked for, as a local number there can look like a US one. An empty `timezone` skips that.
 */
export function phoneError(phone: string, timezone: string): string | null {
  if (!phone) return "Enter your phone number.";
  const digits = phone.replace(/\D/g, "");
  const plus = /^\(?\+/.test(phone);
  const whole = plus ? /^(1[2-9]\d{9}|[2-9]\d{6,14})$/ : /^1?[2-9]\d{9}$/;
  if (!PHONE.test(phone) || !whole.test(digits)) return "Enter your full number with the area code. Outside the US and Canada, start with + and your country code.";
  if (!plus && timezone && !DIALS_AS_US.test(timezone)) return "Start with + and your country code, such as +44. For a US or Canada number that is +1.";
  return null;
}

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

/** Control characters other than newline and tab (NUL among them, which Postgres refuses): nothing typed needs them. */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

/** A form field as text, line breaks as \n, without control characters or outer spaces; anything else is empty. */
export const fieldText = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim() : "");
