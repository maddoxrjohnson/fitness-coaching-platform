"use server";

import { getDb } from "@/db/client";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { FORM_CHANGED } from "@/lib/intake/form-data";
import { fieldNames, INTAKE_FORM_VERSION, QUESTIONS } from "@/lib/intake/questions";
import { type IntakeLinkState, submitIntake } from "@/lib/intake/submit";
import type { IntakeErrors } from "@/lib/intake/validate";
import { errorFields } from "@/lib/log/error-fields";
import { reportSiteFailure } from "@/lib/log/site-failure";

export type IntakeState =
  | { status: "idle" }
  | { status: "error"; message: string; errors: IntakeErrors }
  /** The link no longer takes a form (already sent, a returning client, gone); the page shows why. */
  | { status: "closed"; state: Exclude<IntakeLinkState, "form"> }
  /** `waitlisted`: it joined a waitlist entry, so the form says so instead of "Received". */
  | { status: "sent"; waitlisted?: boolean };

const WAIVER_CHANGED = "The waiver changed, please read it again: reload this page to see the new text, then sign it. Your answers were not sent, but they should still be here after the reload.";
const UNAVAILABLE = "Your answers could not be saved right now. Try again in a minute; nothing you typed is lost.";

// A public endpoint, open only to the holder of a payer's one-time link: every check is made again in submitIntake.
export async function submitIntakeAction(_prev: IntakeState, formData: FormData): Promise<IntakeState> {
  // The coach-only copy takes no intakes; its proxy closes the page (and Next forwards an action to its own page, which the proxy closes too); this guard stays in case either changes.
  if (isCoachOnly()) return { status: "error", message: "This form is not available here.", errors: {} };
  // The demo is shared by every visitor and its links are fictional, so it never looks up a token or keeps answers.
  if (isDemo()) return { status: "error", message: "Demo only: your answers were not kept.", errors: {} };
  const str = (name: string) => (typeof formData.get(name) === "string" ? String(formData.get(name)) : "");
  if (str("formVersion") !== String(INTAKE_FORM_VERSION)) return { status: "error", message: FORM_CHANGED, errors: {} };
  const raw: Record<string, unknown> = { agree: str("agree"), signedName: str("signedName"), waiverVersion: str("waiverVersion"), waiverSha256: str("waiverSha256") };
  for (const q of QUESTIONS) {
    if (q.kind === "multi") raw[q.id] = formData.getAll(q.id).filter((v) => typeof v === "string");
    else for (const name of fieldNames(q)) raw[name] = str(name);
  }
  try {
    const result = await submitIntake(await getDb(), str("t"), raw);
    // The form shows "Received" in place of itself; a reload finds the intake and shows the page's own "Received".
    if (result.ok) return result.waitlisted ? { status: "sent", waitlisted: true } : { status: "sent" };
    if ("waiverChanged" in result) return { status: "error", message: WAIVER_CHANGED, errors: {} };
    if ("errors" in result) return { status: "error", message: "Fix the highlighted answers.", errors: result.errors };
    return { status: "closed", state: result.state };
  } catch (err) {
    // The error name and code only: messages can repeat what was typed.
    console.error("intake failed", errorFields(err));
    reportSiteFailure("intake", err);
    return { status: "error", message: UNAVAILABLE, errors: {} };
  }
}
