"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import type { Db } from "@/db/types";
import { requireCoach } from "@/lib/auth";
import { SAME_NEW_DAY, listExceptions, removeException, setException, validateException } from "@/lib/checkins/exceptions";
import { dayLabel } from "@/lib/checkins/schedule-labels";
import { placeMovedDay } from "@/lib/checkins/tray";
import { errorFields } from "@/lib/log/error-fields";
import { saveClientWeek } from "@/lib/clients/client-weeks";
import { getClientDetail, markReviewed } from "@/lib/dashboard/queries";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction, safeVoidAction } from "@/lib/log/safe-action";
import { plural } from "@/lib/plural";
import { hasStandardTextsShape, setStandardTextDefaults } from "@/lib/plan/standard-texts-defaults";
import { validatePricing } from "@/lib/site/pricing";
import { getPricing, savePricing } from "@/lib/site/pricing-store";
import { validateMaxClients } from "@/lib/site/capacity";
import { saveMaxClients } from "@/lib/site/capacity-store";
import type { SettingsFormState } from "./form-state";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

export const markReviewedAction = safeVoidAction("markReviewedAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  // The demo is shared, and its frozen clock keeps every client in a known check-in state for the next visitor.
  if (isDemo()) return;
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  if (!(await getClientDetail(db, clientId))) return;
  await markReviewed(db, clientId, getNow());
  revalidatePath("/app");
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
});

export type ExceptionFormState = { status: "idle" | "saved" | "error"; message?: string; errors?: Record<string, string> };

export const moveCheckinAction = safeAction("moveCheckinAction", async (_prev: ExceptionFormState, formData: FormData): Promise<ExceptionFormState> => {
  await requireCoach();
  // The demo is shared, and moved days would change which check-in state the next visitor sees.
  if (isDemo()) return { status: "error", message: "Check-in days cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  const detail = await getClientDetail(db, clientId, getNow());
  if (!detail) return { status: "error", message: "That client no longer exists." };
  const checked = validateException(
    { originalDate: formData.get("originalDate"), newDate: formData.get("newDate"), deadlineHour: formData.get("deadlineHour") },
    detail.schedule,
    // Every move, not only recent ones, so a new move cannot land where an older one already does.
    await listExceptions(db, clientId, "0001-01-01"),
  );
  if (!checked.ok) return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };
  if (!(await setException(db, clientId, checked.value))) {
    return { status: "error", message: "Fix the highlighted fields.", errors: { newDate: SAME_NEW_DAY } };
  }
  revalidatePath("/app");
  return { status: "saved", message: `Check-in day moved.${await placedNote(db, clientId, checked.value)}` };
});

/** Places the holding tray's items from the new day (placeMovedDay) and says what happened; the move itself is saved. */
async function placedNote(db: Db, clientId: string, move: { originalDate: string; newDate: string }): Promise<string> {
  const day = dayLabel(move.newDate);
  try {
    const r = await placeMovedDay(db, clientId, move);
    revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
    if (r.placed > 0) return ` ${plural(r.placed, "held item")} from ${day} went into a new check-in, week ${r.week}.`;
    if (r.left > 0) return ` ${plural(r.left, "held item")} from ${day} ${r.left === 1 ? "stays" : "stay"} in the holding tray: attach ${r.left === 1 ? "it" : "them"} there.`;
    return "";
  } catch (e) {
    console.error("placeMovedDay failed", errorFields(e));
    return ` The holding tray's items from ${day} could not be placed; attach them from the tray.`;
  }
}

export const removeExceptionAction = safeVoidAction("removeExceptionAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // Same reason as moveCheckinAction; this form has no message to show.
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  if (await removeException(db, clientId, String(formData.get("exceptionId") ?? ""))) revalidatePath("/app");
});

export type PricingFormState = { status: "idle" | "saved" | "error"; message?: string; errors?: Record<string, string> };

export const savePricingAction = safeAction("savePricingAction", async (_prev: PricingFormState, formData: FormData): Promise<PricingFormState> => {
  await requireCoach();
  // The demo is shared and its public page reads the same database, so visitors must not change what it shows.
  if (isDemo()) return { status: "error", message: "Prices cannot be changed in the shared demo." };
  const db = await getDb();
  const checked = validatePricing(
    { 1: formData.get("perMonth1"), 3: formData.get("perMonth3"), 6: formData.get("perMonth6") },
    (await getPricing(db)).currency,
  );
  if (!checked.ok) return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };
  const changed = await savePricing(db, checked.value);
  revalidatePath("/");
  revalidatePath("/app/pricing");
  return { status: "saved", message: changed ? "Saved. Checkout uses the new prices now; the website can take up to an hour to show them." : "No changes to save." };
});

export type MaxClientsFormState = { status: "idle" | "saved" | "error"; message?: string; error?: string };

/** The max clients (a whole number, or empty for no limit), on its own form under the prices. */
export const saveMaxClientsAction = safeAction("saveMaxClientsAction", async (_prev: MaxClientsFormState, formData: FormData): Promise<MaxClientsFormState> => {
  await requireCoach();
  // The demo is shared and its public page reads the same database, as for the prices.
  if (isDemo()) return { status: "error", message: "Max clients cannot be changed in the shared demo." };
  const checked = validateMaxClients(formData.get("maxClients"));
  if (!checked.ok) return { status: "error", message: "Fix the highlighted field.", error: checked.error };
  const changed = await saveMaxClients(await getDb(), checked.value);
  revalidatePath("/");
  revalidatePath("/app/pricing");
  revalidatePath("/app/questions");
  if (!changed) return { status: "saved", message: "No changes to save." };
  return { status: "saved", message: checked.value === null ? "Saved. There is no limit now, so the website never shows full." : `Saved. The max is ${checked.value} ${checked.value === 1 ? "client" : "clients"}.` };
});

export const saveStandardTextDefaultsAction = safeAction("saveStandardTextDefaultsAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the texts the next one's new plans start from.
  if (isDemo()) return { status: "error", message: "Standard texts cannot be changed in the shared demo." };
  // The form posts its React state as JSON, every box included. Anything less is refused rather than read as blank
  // boxes, which would validate and clear every default it leaves out.
  let texts: unknown = null;
  try {
    texts = JSON.parse(String(formData.get("texts") ?? ""));
  } catch {}
  if (!hasStandardTextsShape(texts)) return { status: "error", message: "The form could not be read. Reload the page and try again." };
  const result = await setStandardTextDefaults(await getDb(), texts, getNow());
  if (!result.ok) return { status: "error", message: result.message ?? "Fix the highlighted fields.", errors: result.errors };
  revalidatePath("/app/settings");
  return { status: "saved", message: result.changed ? "Saved. New plans start from these texts." : "No changes to save." };
});

export type WeekNotesFormState = { status: "idle" | "saved" | "error"; message?: string; errors?: Record<string, string> };

export const saveWeekNotesAction = safeAction("saveWeekNotesAction", async (_prev: WeekNotesFormState, formData: FormData): Promise<WeekNotesFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the notes the next one reads.
  if (isDemo()) return { status: "error", message: "Week notes cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await saveClientWeek(await getDb(), clientId, {
    week: formData.get("week"),
    phase: formData.get("phase"),
    notes: formData.get("notes"),
  });
  if (!result.ok) return { status: "error", message: result.message ?? "Fix the highlighted fields.", errors: result.errors };
  revalidatePath("/app");
  return { status: "saved", message: result.changed ? "Saved." : "No changes to save." };
});
