import type { typedSoFar } from "@/components/form/keep-typed";
import { datePartNames, isAsked, type Question, QUESTIONS, STEPS, stepOfField } from "@/lib/intake/questions";
import { type IntakeErrors, stepErrors } from "@/lib/intake/validate";
import type { Values } from "./draft";

/** Answers as the form keeps them, from what was already in the page's fields. */
export function answersFrom({ text, ticked }: ReturnType<typeof typedSoFar>): Values {
  const out: Values = {};
  for (const q of QUESTIONS) {
    if (q.kind === "date") {
      for (const name of Object.values(datePartNames(q.id))) if (text[name]) out[name] = text[name];
    } else if (q.kind === "long" || q.kind === "short") {
      if (text[q.id]) out[q.id] = text[q.id];
    } else if (ticked[q.id]) {
      out[q.id] = q.kind === "multi" ? ticked[q.id] : ticked[q.id][0];
    }
  }
  return out;
}

/** The fields as validateIntake reads them: the answers, and the waiver's tick and signature as a form sends them. */
export const rawOf = (values: Values, agree: boolean, signedName: string): Record<string, unknown> => ({ ...values, agree: agree ? "on" : "", signedName });

/** Whether a required answer is filled in (not yet whether it is valid): text typed, a choice or day picked, all three date menus. */
function filled(q: Question, values: Values): boolean {
  if (q.kind === "date") return Object.values(datePartNames(q.id)).every((name) => typeof values[name] === "string" && values[name] !== "");
  const v = values[q.id];
  return Array.isArray(v) ? v.length > 0 : typeof v === "string" && v.trim() !== "";
}

/**
 * The share of the required answers filled in, across the whole form, as a whole percent: each required question asked
 * (a showIf one only once shown), the waiver's tick and the signature. Rounded down, so it says 100 only when all are in.
 */
export function progress(values: Values, agree: boolean, signedName: string): number {
  const asked = QUESTIONS.filter((q) => q.required && isAsked(q, values));
  const done = asked.filter((q) => filled(q, values)).length + (agree ? 1 : 0) + (signedName.trim() ? 1 : 0);
  return Math.floor((done * 100) / (asked.length + 2));
}

/** The questions page `step` shows, in order: a showIf one (the call's times) only while the answer it hangs on is given. */
export const questionsOn = (step: number, values: Values): Question[] =>
  STEPS[step].ids.map((id) => QUESTIONS.find((q) => q.id === id)!).filter((q) => isAsked(q, values));

/** The earliest page (STEPS) with a field at fault, or -1 when none of the errors names a field. */
export function firstStepWithError(errors: IntakeErrors): number {
  const steps = Object.keys(errors).map(stepOfField).filter((i) => i >= 0);
  return steps.length ? Math.min(...steps) : -1;
}

/**
 * Next, on page `step`: that page checked as the server would check it (stepErrors). With errors it stays, showing them
 * (any marks left on other pages by an earlier send stay too); without, it moves on, its own marks cleared.
 */
export function nextStep(step: number, raw: Record<string, unknown>, now: Date, errors: IntakeErrors): { step: number; errors: IntakeErrors } {
  const found = stepErrors(raw, now, step);
  const others = Object.fromEntries(Object.entries(errors).filter(([name]) => stepOfField(name) !== step));
  return { step: Object.keys(found).length ? step : Math.min(step + 1, STEPS.length - 1), errors: { ...others, ...found } };
}
