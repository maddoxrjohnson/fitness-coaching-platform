import { OUTCOMES, type OutcomeCode } from "./connect";
import { SCOPE_NAMES, type ScopeName } from "./oauth-state";

const TEXT: Record<OutcomeCode, string> = {
  connected: "Google is connected.",
  denied: "Google was not connected: access was not allowed.",
  expired_state: "The connect request expired or was started in another browser. Press Connect Google again.",
  missing_scope: "Google was not connected: every box on Google's page must be ticked.",
  wrong_account: "That is not the Google account already connected. Choose that account, or disconnect it first.",
  no_refresh_token: "Google did not give a lasting sign-in. Press Connect Google again.",
  failed: "Connecting Google failed. Try again in a minute.",
};

const SCOPE_LABEL: Record<ScopeName, string> = { drive: "Drive", spreadsheets: "Sheets", gmail_send: "sending email" };

/**
 * The fixed sentence for the callback's `?google=` (and `missing=`) on Settings, or null for no or an unknown code.
 * Only known codes map to text, so nothing from the address is ever echoed.
 */
export function connectResultText(google: unknown, missing: unknown): { text: string; error: boolean } | null {
  const code = OUTCOMES.find((c) => c === google);
  if (!code) return null;
  let text = TEXT[code];
  if (code === "missing_scope" && typeof missing === "string") {
    const names = SCOPE_NAMES.filter((n) => missing.split(".").includes(n));
    if (names.length > 0) text += ` Not allowed: ${names.map((n) => SCOPE_LABEL[n]).join(", ")}.`;
  }
  return { text, error: code !== "connected" };
}
