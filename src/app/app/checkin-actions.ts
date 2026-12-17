"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { correctField, relabelPose } from "@/lib/checkins/checkin-edits";
import { setImportSettings } from "@/lib/checkins/import-settings";
import { INBOX_RETRY_NOW_COMMAND } from "@/lib/checkins/inbox-notice";
import { dismissReviewItem } from "@/lib/checkins/needs-review";
import { validateTemplate } from "@/lib/checkins/questionnaire";
import { assignTemplate, saveTemplate } from "@/lib/checkins/questionnaire-store";
import { localDate } from "@/lib/checkins/schedule";
import { sheetMainDayChange } from "@/lib/checkins/schedule-change";
import { setScheduleRule, validateScheduleRule } from "@/lib/checkins/schedule-store";
import { parseImportSettingsForm, parseScheduleForm, parseTemplateForm } from "@/lib/checkins/settings-forms";
import { attachHeld, dismissHeld, returnToTray } from "@/lib/checkins/tray";
import { setWhatsappName } from "@/lib/checkins/whatsapp-name";
import { addClient, validateNewClient } from "@/lib/clients/add-client";
import { setContact } from "@/lib/clients/contact";
import { setShowDate } from "@/lib/clients/show-date";
import { getClientDetail } from "@/lib/dashboard/queries";
import { getNow, isCoachOnly, isDemo } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";
import { safeAction } from "@/lib/log/safe-action";
import { GoogleTokenExpired, loadGoogleApi, redact, reservedSheetIds } from "@/lib/sheets/google-api";
import { linkExistingSheet } from "@/lib/sheets/link-sheet";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

export type SettingsFormState = {
  status: "idle" | "saved" | "error";
  message?: string;
  errors?: Record<string, string>;
  /** A terminal command to show under the message. */
  command?: string;
};

const FIX = "Fix the highlighted fields.";
const GONE: SettingsFormState = { status: "error", message: "That client no longer exists." };
// Waiting exports back off from 15 minutes, doubling up to 6 hours (drive-inbox.ts).
const RETRIED = "Exports that did not import are tried again automatically within a few hours; to try now, run:";

/** The retry line after a save: the local one-pass command, or on the server (db mode) the Check inbox now button. */
function retried(saved: string): SettingsFormState {
  let store: "disk" | "db";
  try {
    store = googleStore();
  } catch {
    store = isCoachOnly() ? "db" : "disk";
  }
  if (store === "db") {
    return { status: "saved", message: `${saved} Exports that did not import are tried again automatically within a few hours; to try now, use Check inbox now on Settings.` };
  }
  return { status: "saved", message: `${saved} ${RETRIED}`, command: INBOX_RETRY_NOW_COMMAND };
}

const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

function revalidateClient(clientId: string) {
  revalidatePath("/app");
  revalidatePath(`/app/clients/${clientId}/checkins/settings`);
}

export const addClientAction = safeAction("addClientAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Clients cannot be added in the shared demo." };
  const checked = validateNewClient({
    displayName: formData.get("displayName"),
    timezone: formData.get("timezone"),
    startDate: formData.get("startDate"),
  });
  if (!checked.ok) return { status: "error", message: FIX, errors: checked.errors };
  // A failure comes back as a message: a thrown action swaps the form for the error page and loses what was typed.
  const id = await addClient(await getDb(), checked.value).catch(() => null);
  if (!id) return { status: "error", message: "The client could not be added. Try again." };
  revalidatePath("/app");
  redirect(`/app/clients/${id}/checkins/settings`);
});

export const saveWhatsappNameAction = safeAction("saveWhatsappNameAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "WhatsApp names cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await setWhatsappName(await getDb(), clientId, formData.get("whatsappName"));
  if (!result.ok) return result.errors ? { status: "error", message: FIX, errors: result.errors } : { status: "error", message: result.message };
  revalidateClient(clientId);
  if (!result.changed) return { status: "saved", message: "No changes to save." };
  if (!result.named) return { status: "saved", message: "WhatsApp name cleared." };
  return retried("WhatsApp name saved.");
});

export const saveShowDateAction = safeAction("saveShowDateAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Show dates cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await setShowDate(await getDb(), clientId, formData.get("showDate"));
  if (!result.ok) return result.errors ? { status: "error", message: FIX, errors: result.errors } : { status: "error", message: result.message };
  revalidateClient(clientId);
  if (!result.changed) return { status: "saved", message: "No changes to save." };
  return { status: "saved", message: result.set ? "Show date saved." : "Show date cleared." };
});

export const saveContactAction = safeAction("saveContactAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Contact details cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await setContact(await getDb(), clientId, {
    displayName: formData.get("displayName"),
    email: formData.get("email"),
    phone: formData.get("phone"),
  });
  if (!result.ok) return result.errors ? { status: "error", message: FIX, errors: result.errors } : { status: "error", message: result.message };
  revalidateClient(clientId);
  // The name also heads the plan and check-in pages.
  revalidatePath(`/app/clients/${clientId}/plan`);
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
  if (!result.changed) return { status: "saved", message: "No changes to save." };
  // A record change does not mark the sheet out of date, as with the show date.
  return { status: "saved", message: "Contact details saved. Press Update sheet to show this on the sheet." };
});

export const saveScheduleAction = safeAction("saveScheduleAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, and a new schedule would change which check-in state the next visitor sees.
  if (isDemo()) return { status: "error", message: "Schedules cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  const now = getNow();
  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return GONE;
  const checked = validateScheduleRule(parseScheduleForm(formData));
  if (!checked.ok) return { status: "error", message: FIX, errors: checked.errors };
  const rule = checked.value;
  const saved = await setScheduleRule(db, clientId, rule);
  if (!saved.ok) return { status: "error", message: saved.message };
  revalidateClient(clientId);

  let message = `Schedule saved, in force from ${fmtDate(rule.effectiveFrom)}.`;
  const change = detail.sheetFileId ? sheetMainDayChange(detail.schedule.rules, rule, localDate(now, detail.timezone)) : null;
  if (change === "now") {
    message += ' The main weekly day changed: press "Update sheet from saved plan" on the client page so the sheet shows it.';
  } else if (change) {
    message += ` The main weekly day changes on ${fmtDate(change.from)}: from that day on, press "Update sheet from saved plan" on the client page so the sheet shows it.`;
  }
  return { status: "saved", message };
});

export const saveTemplateChoiceAction = safeAction("saveTemplateChoiceAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Templates cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const picked = String(formData.get("templateId") ?? "");
  const result = await assignTemplate(await getDb(), clientId, picked === "" ? null : picked);
  if (!result.ok) return { status: "error", message: result.message };
  revalidateClient(clientId);
  return {
    status: "saved",
    message: picked === "" ? "Saved. New check-ins are not matched to a template." : "Saved. New check-ins are filled with this template; past ones keep theirs.",
  };
});

export const saveTemplateAction = safeAction("saveTemplateAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Templates cannot be changed in the shared demo." };
  const raw = parseTemplateForm(formData);
  const checked = validateTemplate(raw);
  if (!checked.ok) return { status: "error", message: FIX, errors: checked.errors };
  // A failure here must come back as a message: a thrown action swaps the form for the error page and loses the typed questions.
  const saved = await saveTemplate(await getDb(), raw.templateId, checked.value, raw.baseVersion).catch(() => null);
  if (!saved) return { status: "error", message: "The template could not be saved. Your questions are still here; try again." };
  if (!saved.ok) return { status: "error", message: saved.message };
  revalidatePath("/app/templates");
  revalidatePath(`/app/templates/${saved.templateId}`);
  revalidatePath("/app/clients/[id]/checkins/settings", "page");
  // A new version may hold new keys, so the form reloads from what was saved; a repeat save must not make fresh ones.
  if (saved.newVersion) redirect(`/app/templates/${saved.templateId}?saved=${saved.version}`);
  return { status: "saved", message: `Saved. The questions did not change, so this stays version ${saved.version}.` };
});

export const saveImportSettingsAction = safeAction("saveImportSettingsAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, and these settings hold the coach's own WhatsApp names.
  if (isDemo()) return { status: "error", message: "Import settings cannot be changed in the shared demo." };
  const result = await setImportSettings(await getDb(), parseImportSettingsForm(formData));
  if (!result.ok) return { status: "error", message: FIX, errors: result.errors };
  revalidatePath("/app/settings");
  return retried("Saved.");
});

function revalidateCheckin() {
  revalidatePath("/app");
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
}

export const saveCorrectionAction = safeAction("saveCorrectionAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change what the next one reads.
  if (isDemo()) return { status: "error", message: "Answers cannot be changed in the shared demo." };
  const result = await correctField(await getDb(), {
    clientId: String(formData.get("clientId") ?? ""),
    messageId: String(formData.get("messageId") ?? ""),
    key: String(formData.get("key") ?? ""),
    value: String(formData.get("value") ?? ""),
  });
  if (!result.ok) return "fieldError" in result ? { status: "error", errors: { value: result.fieldError } } : { status: "error", message: result.message };
  revalidateCheckin();
  if (!result.changed) return { status: "saved", message: "No changes to save." };
  return { status: "saved", message: result.cleared ? "Your answer was removed." : "Saved as your answer." };
});

export const relabelPoseAction = safeAction("relabelPoseAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Poses cannot be changed in the shared demo." };
  const result = await relabelPose(await getDb(), {
    clientId: String(formData.get("clientId") ?? ""),
    checkinId: String(formData.get("checkinId") ?? ""),
    messageId: String(formData.get("messageId") ?? ""),
    pose: Number(formData.get("pose")),
  });
  if (!result.ok) return { status: "error", message: result.message };
  revalidateCheckin();
  return { status: "saved" };
});

const DEMO_TRAY = "The holding tray cannot be changed in the shared demo.";

/** Attaches the ticked held messages, or dismisses them, by which button was pressed. */
export const trayAction = safeAction("trayAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: DEMO_TRAY };
  const clientId = String(formData.get("clientId") ?? "");
  const messageIds = formData.getAll("messageId").map(String);
  const db = await getDb();
  const result =
    formData.get("intent") === "dismiss"
      ? await dismissHeld(db, { clientId, messageIds })
      : await attachHeld(db, { clientId, messageIds, target: String(formData.get("target") ?? "") });
  if (!result.ok) return { status: "error", message: result.message };
  revalidateCheckin();
  return { status: "saved" };
});

/** Takes a message out of its check-in, or undoes a dismiss. When that empties an imported check-in, its page is gone, so go to the client. */
export const returnToTrayAction = safeAction("returnToTrayAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: DEMO_TRAY };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await returnToTray(await getDb(), { clientId, messageId: String(formData.get("messageId") ?? "") });
  if (!result.ok) return { status: "error", message: result.message };
  revalidateCheckin();
  if ("deletedCheckin" in result && result.deletedCheckin) redirect(`/app?client=${clientId}&notice=checkin-removed`);
  return { status: "saved" };
});

export const dismissReviewItemAction = safeAction("dismissReviewItemAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Review items cannot be changed in the shared demo." };
  const result = await dismissReviewItem(await getDb(), String(formData.get("clientId") ?? ""), String(formData.get("key") ?? ""));
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePath("/app");
  return { status: "saved" };
});

export const linkSheetAction = safeAction("linkSheetAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Sheets cannot be linked in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  let message: string;
  try {
    // Signs in only once the database says the link could go ahead; Google is only read.
    const result = await linkExistingSheet(db, () => loadGoogleApi({ db }), clientId, formData.get("sheetLink"), getNow(), await reservedSheetIds({ db }));
    if (!result.ok) return { status: "error", message: result.message };
    message = result.message;
  } catch (e) {
    return { status: "error", message: e instanceof GoogleTokenExpired ? e.message : redact(e instanceof Error ? e.message : "Could not link the sheet.") };
  }
  revalidateClient(clientId);
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
  return { status: "saved", message };
});
