import { INTAKE_FORM_VERSION, isAsked, QUESTIONS } from "./questions";

/**
 * A page from before the questions changed (or one that sends no version, from before the version was sent): its
 * answers would be checked against questions it never showed. Its draft survives the reload.
 */
export const FORM_CHANGED = "The questions changed since this page opened, so your answers were not sent. Reload this page: your answers should still be here. Then answer any new question, sign the waiver and press Submit.";

/** The summary by the button when answers need fixing, from the server's check or the page's own. */
export const FIX_ANSWERS = "Fix the highlighted answers.";

/** What the intake form holds when it is sent. */
type IntakeFormInput = {
  token: string;
  values: Record<string, string | string[]>;
  agree: boolean;
  signedName: string;
  /** The version and SHA-256 of the waiver text the page showed; the server refuses a send that lacks or differs from them. */
  waiverVersion: string;
  waiverSha256: string;
};

/**
 * The form data IntakeForm sends to submitIntakeAction, built from its state (React resets form fields after an action,
 * so the form is never read from the DOM). Kept out of the component so a test can send exactly what a browser sends.
 */
export function intakeFormData(input: IntakeFormInput): FormData {
  const data = new FormData();
  data.set("t", input.token);
  for (const [k, v] of Object.entries(input.values)) {
    // A question not asked (the call's times after a no) is not sent; the tab's draft keeps it in case of a yes.
    const q = QUESTIONS.find((x) => x.id === k);
    if (q && !isAsked(q, input.values)) continue;
    if (Array.isArray(v)) for (const one of v) data.append(k, one);
    else data.set(k, v);
  }
  if (input.agree) data.set("agree", "on");
  data.set("signedName", input.signedName);
  data.set("waiverVersion", input.waiverVersion);
  data.set("waiverSha256", input.waiverSha256);
  // The questions this page asked; the server refuses another version's answers (submitIntakeAction).
  data.set("formVersion", String(INTAKE_FORM_VERSION));
  return data;
}
