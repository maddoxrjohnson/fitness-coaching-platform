"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { alertErrorText, googleAlertSender, testAlertEmail } from "@/lib/alerts/send";
import { patchAlertsState, setAlertsEnabled } from "@/lib/alerts/state";
import { isDemo } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";
import { errorFields } from "@/lib/log/error-fields";
import type { SettingsFormState } from "./checkin-actions";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.

/** No Google call in a test send runs past this. */
const TEST_SEND_MS = 60_000;

/**
 * The demo and a copy that keeps Google on disk have no alerts; null when this copy sends them (Google kept in the
 * database).
 */
function refused(demoMessage: string): SettingsFormState | null {
  if (isDemo()) return { status: "error", message: demoMessage };
  try {
    if (googleStore() !== "db") return { status: "error", message: "Alerts are sent only by the server's copy." };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : "Google is not set up on this server." };
  }
  return null;
}

/** Alerts on or off (the checkbox `enabled`, "on" when ticked). */
export async function saveAlertsAction(_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> {
  await requireCoach();
  const refusal = refused("Alerts cannot be changed in the shared demo.");
  if (refusal) return refusal;
  const raw = formData.get("enabled");
  if (raw !== null && raw !== "on") return { status: "error", message: "Tick or untick Email me alerts, then save." };
  const enabled = raw === "on";
  try {
    await setAlertsEnabled(await getDb(), enabled, new Date());
  } catch (err) {
    console.error("save alerts failed", errorFields(err));
    return { status: "error", message: "The alert setting could not be saved. Try again." };
  }
  revalidatePath("/app", "layout");
  return { status: "saved", message: enabled ? "Alerts are on." : "Alerts are off. New items are recorded but not sent." };
}

/** "Send a test alert": a fixed email from the connected account to itself, by the same path as the alerts. */
export async function sendTestAlertAction(): Promise<SettingsFormState> {
  await requireCoach();
  const refusal = refused("The demo has no Google account to send alerts from.");
  if (refusal) return refusal;
  try {
    const db = await getDb();
    try {
      await googleAlertSender(db, { until: new Date(Date.now() + TEST_SEND_MS) })(testAlertEmail());
    } catch (e) {
      return { status: "error", message: `The test alert could not be sent (${alertErrorText(e)}).` };
    }
    // Sending works again, so an earlier failure's notice goes.
    await patchAlertsState(db, { lastError: null }, new Date());
  } catch (err) {
    console.error("test alert failed", errorFields(err));
    return { status: "error", message: "The test alert could not be sent. Try again in a few minutes." };
  }
  revalidatePath("/app", "layout");
  return { status: "saved", message: "Test alert sent. Look for it in the coaching Gmail's inbox." };
}
