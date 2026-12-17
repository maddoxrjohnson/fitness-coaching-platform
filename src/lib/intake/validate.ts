import { LIMITS } from "../applications/validate";
import { CHECKIN_DAY, LONG_MAX, type Question, QUESTIONS_V1, SHORT_MAX } from "./questions";

export type IntakeAnswers = Record<string, string | string[]>;

export type IntakeInput = {
  /** By question id; unanswered optional questions are left out. */
  answers: IntakeAnswers;
  /** 0 = Sunday ... 6 = Saturday. */
  checkinWeekday: number;
  /** The full name typed to sign the waiver. */
  signedName: string;
};

/** By question id, plus `agree` and `signedName` for the waiver. */
export type IntakeErrors = Record<string, string>;

export type IntakeResult = { ok: true; value: IntakeInput } | { ok: false; errors: IntakeErrors };

// Control characters other than newline and tab (NUL among them) are dropped: nothing typed needs them.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

const text = (raw: unknown) => (typeof raw === "string" ? raw.replace(/\r\n/g, "\n").replace(CONTROL, "").trim() : "");

/** The raw values as a list: a form sends one string, or several for checkboxes. */
const list = (raw: unknown): string[] => (Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === "" ? [] : [raw]).map(text);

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

/** Checks a submitted intake form (version 1) and its waiver signature. Pure: no database, no clock. */
export function validateIntake(raw: Record<string, unknown>): IntakeResult {
  const errors: IntakeErrors = {};
  const answers: IntakeAnswers = {};
  for (const q of QUESTIONS_V1) {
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
