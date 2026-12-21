import { CONTROL, LIMITS } from "../applications/validate";
import { daysInMonth, isoDate, latestDate, MONTHS } from "./dates";
import { CHECKIN_DAY, DATE_PARTS, type DatePart, datePartNames, LONG_MAX, MAX_AGE_YEARS, type Question, QUESTIONS, SHORT_MAX } from "./questions";

export type IntakeAnswers = Record<string, string | string[]>;

export type IntakeInput = {
  /** By question id; unanswered optional questions are left out. */
  answers: IntakeAnswers;
  /** 0 = Sunday ... 6 = Saturday. */
  checkinWeekday: number;
  /** The full name typed to sign the waiver. */
  signedName: string;
};

/**
 * By question id, plus `agree` and `signedName` for the waiver. A date question's error is also under the field name of
 * each menu at fault (datePartNames), so the form marks exactly those.
 */
export type IntakeErrors = Record<string, string>;

export type IntakeResult = { ok: true; value: IntakeInput } | { ok: false; errors: IntakeErrors };

const text = (raw: unknown) => (typeof raw === "string" ? raw.replace(/\r\n/g, "\n").replace(CONTROL, "").trim() : "");

/** The raw values as a list: a form sends one string, or several for checkboxes. */
const list = (raw: unknown): string[] => (Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === "" ? [] : [raw]).map(text);

/** A menu's whole number, or null for anything else (empty, a decimal, words). */
const whole = (v: string) => (/^\d{1,4}$/.test(v) ? Number(v) : null);

/**
 * A date question's three menus, by their field names, as an ISO date; `today` is the latest date anywhere now. An error
 * names the menus at fault (`parts`).
 */
function checkDate(q: Question, raw: Record<string, unknown>, today: string): { value?: string; error?: string; parts?: DatePart[] } {
  const names = datePartNames(q.id);
  const parts = DATE_PARTS.map((p) => (Array.isArray(raw[names[p]]) ? "" : text(raw[names[p]])));
  const missing = DATE_PARTS.filter((_, i) => !parts[i]);
  if (missing.length === DATE_PARTS.length && !q.required) return {};
  if (missing.length) return { error: "Pick the month, day and year.", parts: missing };
  const [month, day, year] = parts.map(whole);
  const thisYear = Number(today.slice(0, 4));
  const offMenu = DATE_PARTS.filter((p) => (p === "month" ? month === null || month < 1 || month > 12 : p === "day" ? day === null || day < 1 || day > 31 : year === null));
  if (offMenu.length || month === null || day === null || year === null) return { error: "Pick from the menus.", parts: offMenu };
  if (year > thisYear || year < thisYear - MAX_AGE_YEARS) return { error: `Pick a year from ${thisYear - MAX_AGE_YEARS} to ${thisYear}.`, parts: ["year"] };
  const iso = isoDate(year, month, day);
  if (!iso) return { error: `${MONTHS[month - 1]} ${year} has ${daysInMonth(year, month)} days. Check the day.`, parts: ["day"] };
  if (iso > today) return { error: "That date is in the future. Check the year.", parts: ["year"] };
  return { value: iso };
}

function checkOne(q: Question, raw: unknown): { value?: string | string[]; error?: string } {
  if (q.kind === "multi") {
    const picked = list(raw);
    const allowed = new Set(q.options.map((o) => o.value));
    if (picked.some((v) => !allowed.has(v))) return { error: "Pick from the days listed." };
    // Kept in the form's order, each once.
    const value = q.options.map((o) => o.value).filter((v) => picked.includes(v));
    if (q.required && value.length === 0) return { error: "Pick at least one." };
    return value.length ? { value } : {};
  }
  const v = Array.isArray(raw) ? "" : text(raw);
  if (!v) return q.required ? { error: q.kind === "choice" ? "Pick one." : "Answer this question." } : {};
  if (q.kind === "choice") return q.options.some((o) => o.value === v) ? { value: v } : { error: "Pick one of the options." };
  const max = q.kind === "long" ? LONG_MAX : SHORT_MAX;
  if (v.length > max) return { error: `Keep this under ${max} characters.` };
  return { value: v };
}

/**
 * Checks a submitted intake form (the current version, QUESTIONS) and its waiver signature. A date question is read
 * from its three menus' fields (datePartNames). Pure: no database, and the clock is `now`, which only bounds a date.
 */
export function validateIntake(raw: Record<string, unknown>, now: Date): IntakeResult {
  const errors: IntakeErrors = {};
  const answers: IntakeAnswers = {};
  const today = latestDate(now);
  for (const q of QUESTIONS) {
    if (q.kind === "date") {
      const r = checkDate(q, raw, today);
      if (r.error) {
        errors[q.id] = r.error;
        for (const p of r.parts ?? []) errors[datePartNames(q.id)[p]] = r.error;
      } else if (r.value !== undefined) answers[q.id] = r.value;
      continue;
    }
    const r = checkOne(q, raw[q.id]);
    if (r.error) errors[q.id] = r.error;
    else if (r.value !== undefined) answers[q.id] = r.value;
  }

  if (raw.agree !== "on") errors.agree = "Tick the box to agree to the waiver.";
  const signedName = text(raw.signedName).replace(/\s+/g, " ");
  if (!signedName) errors.signedName = "Type your full name to sign.";
  else if (signedName.length > LIMITS.name) errors.signedName = `Keep your name under ${LIMITS.name} characters.`;

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { answers, checkinWeekday: Number(answers[CHECKIN_DAY]), signedName } };
}
