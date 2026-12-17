import { createHash } from "node:crypto";

/**
 * The health waiver signed on /intake, version 1. Never change
 * this text in place: a changed waiver becomes WAIVER_V2, and each signature keeps the version and the hash of the
 * exact text it signed.
 */
export const WAIVER_V1 =
  "Health and assumption of risk. I understand that training, cardio and dietary changes carry risk of injury, illness and, rarely, death. Maddox Johnson (777 Training and Nutrition) is not a medical doctor or registered dietitian, and the coaching is not medical advice. I will check with a doctor before starting, and again if my health changes, I become pregnant, start medication or am injured. I confirm I am 18 or over, that what I told you on this form is true and complete, and that I will tell you when it changes. I take part voluntarily, I may stop or change any exercise or food that does not feel right, and I accept the risks of doing so. To the extent Virginia law allows, I release Maddox Johnson from claims arising from my participation, except for gross negligence or wilful misconduct. This waiver works alongside the Terms.";

/** SHA-256 (hex) of a waiver's exact text. */
export const waiverSha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The waiver shown and signed now. */
export const WAIVER = { version: 1, text: WAIVER_V1, sha256: waiverSha256(WAIVER_V1) } as const;

/** Every waiver version ever shown, so the coach can read the exact text a signature signed. Add, never change. */
const WAIVERS: Readonly<Record<number, string>> = { 1: WAIVER_V1 };

/** The text of a waiver version, or null for a version this code does not know. */
export const waiverTextFor = (version: number): string | null => WAIVERS[version] ?? null;
