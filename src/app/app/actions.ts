"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import type { Db } from "@/db/types";
import { convertApplication, linkApplication } from "@/lib/applications/convert";
import { saveApplicationNote, setApplicationStatus } from "@/lib/applications/store";
import { planSaveBlocked } from "@/lib/bring-in/state";
import { requireCoach } from "@/lib/auth";
import { siteOrigin } from "@/lib/billing/checkout";
import { offerSpot } from "@/lib/billing/offer";
import { markPipelineSeen } from "@/lib/billing/payment-notice";
import { localDate } from "@/lib/checkins/schedule";
import { SAME_NEW_DAY, listExceptions, removeException, setException, validateException } from "@/lib/checkins/exceptions";
import { placeMovedDay } from "@/lib/checkins/tray";
import { errorFields } from "@/lib/log/error-fields";
import { saveClientWeek } from "@/lib/clients/client-weeks";
import { reopenStage } from "@/lib/clients/reopen";
import { setClientStage } from "@/lib/clients/stage";
import { getClientDetail, getSeasoningBlocks, listFoods, markReviewed } from "@/lib/dashboard/queries";
import { getNow, isDemo } from "@/lib/demo";
import { markIntakesSeen, newIntakeLink } from "@/lib/intake/panel";
import { safeAction, safeVoidAction } from "@/lib/log/safe-action";
import { appBackupDir, deleteApplication, deleteClient } from "@/lib/people/delete";
import { sweepOrphanFiles } from "@/lib/people/sweep";
import { openPhotoStore } from "@/lib/photos/open-store";
import { formToObject } from "@/lib/plan/form";
import type { PlanFormState } from "@/lib/plan/form-state";
import { savePlan } from "@/lib/plan/save";
import { hasStandardTextsShape, setStandardTextDefaults } from "@/lib/plan/standard-texts-defaults";
import { GoogleTokenExpired, loadGoogleApi, loadGoogleSettings, redact } from "@/lib/sheets/google-api";
import { makeDraftForClient } from "@/lib/sheets/make-draft";
import { planStartWeek } from "@/lib/sheets/tracker";
import { refreshTracker } from "@/lib/sheets/tracker-read";
import { updateClientSheet } from "@/lib/sheets/update-sheet";
import { validatePlan } from "@/lib/plan/validate";
import { validatePricing } from "@/lib/site/pricing";
import { getPricing, savePricing } from "@/lib/site/pricing-store";
import { validateMaxClients } from "@/lib/site/capacity";
import { saveMaxClients } from "@/lib/site/capacity-store";
import type { SettingsFormState } from "./checkin-actions";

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

export const savePlanAction = safeAction("savePlanAction", async (_prev: PlanFormState, formData: FormData): Promise<PlanFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the plans the next one reads.
  if (isDemo()) return { status: "error", message: "Plans cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  const knownFoods = new Set((await listFoods(db)).map((f) => f.name.toLowerCase()));
  const knownTsp = new Map((await getSeasoningBlocks(db)).tspOptions.map((o) => [o.label.toLowerCase(), o.label]));
  const detail = await getClientDetail(db, clientId);
  if (!detail) return { status: "error", message: "That client no longer exists." };
  // A client mid-way through Bring in sheet keeps plan v1 alone until the coaching history is imported.
  const blocked = await planSaveBlocked(db, clientId);
  if (blocked) return { status: "error", message: blocked };
  // Today in the client's time zone, as the check-in schedule counts days, so a date of birth after it is refused.
  const checked = validatePlan(formToObject(formData.entries()), { knownFoods, knownTsp, today: localDate(getNow(), detail.timezone) });
  if (!checked.ok) return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };

  const result = await savePlan(db, {
    clientId,
    plan: checked.plan,
    reason: String(formData.get("reason") ?? ""),
    // On the app's week scale: the week after the one the latest check-in reviews, whatever day this is saved.
    effectiveFromWeek: planStartWeek(detail.tracker.weeks, detail.latest, detail.schedule),
  });
  revalidatePath("/app");
  revalidatePath(`/app/clients/${clientId}/plan`);
  return {
    status: "saved",
    message:
      result.changed === 0
        ? "No changes to save."
        : `Saved as version ${result.version}. ${result.changed} change${result.changed === 1 ? "" : "s"} recorded.`,
  };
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
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${move.newDate}T00:00:00Z`));
  try {
    const r = await placeMovedDay(db, clientId, move);
    revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
    const items = (n: number) => (n === 1 ? "1 held item" : `${n} held items`);
    if (r.placed > 0) return ` ${items(r.placed)} from ${day} went into a new check-in, week ${r.week}.`;
    if (r.left > 0) return ` ${items(r.left)} from ${day} ${r.left === 1 ? "stays" : "stay"} in the holding tray: attach ${r.left === 1 ? "it" : "them"} there.`;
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

const ID = /^[0-9a-f-]{36}$/i;

// The Pipeline page and the nav's new-applications count.
function revalidatePipeline() {
  revalidatePath("/app/pipeline");
  revalidatePath("/app", "layout");
}

/** Mark reviewed, Decline, Archive, and Reopen (back to reviewed). Nothing is ever sent to the applicant. */
export const setApplicationStatusAction = safeVoidAction("setApplicationStatusAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared; this form has no message to show.
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "");
  if (status !== "reviewed" && status !== "declined" && status !== "archived") return;
  if (!ID.test(id)) return;
  if (await setApplicationStatus(await getDb(), id, status)) revalidatePipeline();
});

export type ConvertFormState = { status: "idle" | "error" | "duplicate"; message?: string; clientId?: string };

export const convertApplicationAction = safeAction("convertApplicationAction", async (_prev: ConvertFormState, formData: FormData): Promise<ConvertFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the pipeline the next one sees.
  if (isDemo()) return { status: "error", message: "Applications cannot be converted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!ID.test(id)) return { status: "error", message: "That application no longer exists." };
  // A failure comes back as a message: a thrown action swaps the card for the error page.
  const result = await convertApplication(await getDb(), id).catch(() => null);
  if (!result) return { status: "error", message: "The client could not be made. Try again." };
  if (!result.ok) {
    if (result.reason === "duplicate") return { status: "duplicate", message: "A client with this email already exists.", clientId: result.clientId };
    revalidatePipeline();
    return { status: "error", message: result.reason === "closed" ? "This application is closed. Reopen it first." : "That application no longer exists." };
  }
  revalidatePipeline();
  redirect(`/app/clients/${result.clientId}/checkins/settings`);
});

export const linkApplicationAction = safeAction("linkApplicationAction", async (_prev: ConvertFormState, formData: FormData): Promise<ConvertFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Applications cannot be linked in the shared demo." };
  const id = String(formData.get("id") ?? "");
  const clientId = String(formData.get("clientId") ?? "");
  if (!ID.test(id) || !ID.test(clientId)) return { status: "error", message: "That application or client no longer exists." };
  const result = await linkApplication(await getDb(), id, clientId).catch(() => null);
  if (!result) return { status: "error", message: "The application could not be linked. Try again." };
  revalidatePipeline();
  if (!result.ok) {
    return { status: "error", message: result.reason === "closed" ? "This application is closed. Reopen it first." : "That application or client no longer exists." };
  }
  redirect(`/app?client=${result.clientId}`);
});

export const saveApplicationNoteAction = safeAction("saveApplicationNoteAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Notes cannot be changed in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!ID.test(id)) return { status: "error", message: "That application no longer exists." };
  const result = await saveApplicationNote(await getDb(), id, formData.get("note"));
  if (!result.ok) return { status: "error", message: result.message };
  if (result.changed) {
    revalidatePath("/app/pipeline");
    revalidatePath("/app/clients/[id]/checkins/settings", "page");
  }
  return { status: "saved", message: result.changed ? "Note saved." : "No changes to save." };
});

export const setClientStageAction = safeAction("setClientStageAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Stages cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await setClientStage(await getDb(), clientId, formData.get("stage"));
  if (!result.ok) return { status: "error", message: result.message };
  if (result.changed) {
    revalidatePipeline();
    revalidatePath(`/app/clients/${clientId}/checkins/settings`);
  }
  return { status: "saved", message: result.changed ? "Stage saved." : "No changes to save." };
});

/** Reopens an archived client, at "paid" while their plan still runs, else at "approved" (see reopenStage). */
export const reopenClientAction = safeVoidAction("reopenClientAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared; this form has no message to show.
  const clientId = String(formData.get("clientId") ?? "");
  if (!ID.test(clientId)) return;
  const db = await getDb();
  const result = await setClientStage(db, clientId, await reopenStage(db, clientId, getNow()), "archived");
  if (result.ok && result.changed) revalidatePipeline();
});

/**
 * Called by the Pipeline page once it is on screen, with the latest recorded-at among the payments it showed. Clears
 * the "new payments" notice up to that payment only, so one recorded while the page loaded still shows.
 */
export const markPaymentsSeenAction = safeVoidAction("markPaymentsSeenAction", async (recordedUpTo: string): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared.
  if (await markPipelineSeen(await getDb(), recordedUpTo)) revalidatePath("/app", "layout");
});

export type IntakeReadState = { status: "idle" | "saved" | "error"; message?: string };

/**
 * "Mark read" on a client's Intake panel, with the sent time (ISO) of the intake it showed: clears their intakes up to
 * that one from the "New intake" banner, so one sent while the page was open stays new.
 */
export const markIntakeReadAction = safeAction("markIntakeReadAction", async (clientId: string, upTo: string): Promise<IntakeReadState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Intakes cannot be marked read in the shared demo." };
  if (typeof clientId !== "string" || !ID.test(clientId)) return { status: "error", message: "That client no longer exists." };
  const marked = await markIntakesSeen(await getDb(), clientId, upTo, getNow());
  if (!marked) return { status: "saved", message: "Nothing new to mark read." };
  revalidatePath("/app", "layout");
  return { status: "saved", message: "Marked read." };
});

export type IntakeLinkState = { status: "idle" | "made" | "error"; message?: string; url?: string };

/** SITE_URL's origin when it is an https address, else null: the link goes to a client, so never plain http. */
function publicOrigin(): string | null {
  const origin = process.env.SITE_URL ? siteOrigin(process.env.SITE_URL, new Headers()) : null;
  return origin?.startsWith("https://") ? origin : null;
}

/**
 * "New intake link" on a client's Intake panel, for a payer who closed the tab before the form: makes a fresh link for
 * the checkout that still needs an intake (found here, not taken from the browser), which stops any older link working,
 * and returns it once for the coach to copy. Nothing is sent to the client. The link is on the public site (SITE_URL),
 * never this app's own address.
 */
export const newIntakeLinkAction = safeAction("newIntakeLinkAction", async (clientId: string): Promise<IntakeLinkState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Intake links cannot be made in the shared demo." };
  if (typeof clientId !== "string" || !ID.test(clientId)) return { status: "error", message: "That client no longer exists." };
  const origin = publicOrigin();
  if (!origin) return { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
  const token = await newIntakeLink(await getDb(), clientId, getNow());
  if (!token) return { status: "error", message: "No paid checkout of this client is waiting for an intake." };
  return { status: "made", url: `${origin}/intake?t=${token}` };
});

export type OfferSpotState = { status: "idle" | "made" | "error"; message?: string; url?: string };

/**
 * "Offer a spot" on a waitlist entry (the Questions page): makes a pay link for that entry (offerSpot, found by its id,
 * which is checked here), which stops any older one working, and returns it once for the coach to copy. The link works
 * for 14 days. Nothing is sent to the waitlister. The link is on the public site (SITE_URL), never this app's address.
 */
export const offerSpotAction = safeAction("offerSpotAction", async (checkoutId: string): Promise<OfferSpotState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Spots cannot be offered in the shared demo." };
  if (typeof checkoutId !== "string" || !ID.test(checkoutId)) return { status: "error", message: "That waitlist entry no longer exists." };
  const origin = publicOrigin();
  if (!origin) return { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
  const result = await offerSpot(await getDb(), checkoutId);
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePath("/app/questions");
  return { status: "made", url: `${origin}/checkout/offer?t=${result.token}` };
});

export type PricingFormState = { status: "idle" | "saved" | "error"; message?: string; errors?: Record<string, string> };

export const savePricingAction = safeAction("savePricingAction", async (_prev: PricingFormState, formData: FormData): Promise<PricingFormState> => {
  await requireCoach();
  // The demo is shared and its public page reads the same database, so visitors must not change what it shows.
  if (isDemo()) return { status: "error", message: "Prices cannot be changed in the shared demo." };
  const db = await getDb();
  const checked = validatePricing(
    { monthly: formData.get("monthly"), upfront: formData.get("upfront"), minMonths: formData.get("minMonths") },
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

export type DraftFormState = { status: "idle" | "made" | "error"; message?: string };

export const makeDraftAction = safeAction("makeDraftAction", async (_prev: DraftFormState, formData: FormData): Promise<DraftFormState> => {
  await requireCoach();
  // The demo has no Google account behind it.
  if (isDemo()) return { status: "error", message: "Draft sheets cannot be made in the demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  try {
    const google = await loadGoogleSettings({ db });
    const result = await makeDraftForClient(db, google.api, google, clientId, getNow());
    if (!result.ok) return { status: "error", message: result.message };
  } catch (e) {
    return { status: "error", message: e instanceof GoogleTokenExpired ? e.message : redact(e instanceof Error ? e.message : "Could not make the draft.") };
  }
  revalidatePath("/app");
  return { status: "made", message: "Draft made. It is private; share it yourself when the plan is ready." };
});

export type UpdateSheetFormState = { status: "idle" | "updated" | "error"; message?: string };

export const updateSheetAction = safeAction("updateSheetAction", async (_prev: UpdateSheetFormState, formData: FormData): Promise<UpdateSheetFormState> => {
  await requireCoach();
  // The demo has no Google account behind it.
  if (isDemo()) return { status: "error", message: "Sheets cannot be updated in the demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  let message: string;
  try {
    // Signs in only once the database says there is something to write; no prepared template is needed.
    const result = await updateClientSheet(db, () => loadGoogleApi({ db }), clientId, getNow());
    if (!result.ok) return { status: "error", message: result.message };
    message = result.message;
  } catch (e) {
    return { status: "error", message: e instanceof GoogleTokenExpired ? e.message : redact(e instanceof Error ? e.message : "Could not update the sheet.") };
  }
  revalidatePath("/app");
  return { status: "updated", message };
});

export type RefreshTrackerFormState = { status: "idle" | "read" | "error"; message?: string };

export const refreshTrackerAction = safeAction("refreshTrackerAction", async (_prev: RefreshTrackerFormState, formData: FormData): Promise<RefreshTrackerFormState> => {
  await requireCoach();
  // The demo has no Google account behind it.
  if (isDemo()) return { status: "error", message: "The tracker cannot be read in the demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const db = await getDb();
  try {
    const result = await refreshTracker(db, () => loadGoogleApi({ db }), clientId, getNow());
    if (!result.ok) return { status: "error", message: result.message };
  } catch (e) {
    return { status: "error", message: e instanceof GoogleTokenExpired ? e.message : redact(e instanceof Error ? e.message : "Could not read the tracker.") };
  }
  revalidatePath("/app");
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
  return { status: "read" };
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

/**
 * Deletes a client and everything about them ("Delete this person"), then goes to the client list with a notice of
 * what is left to do by hand. The notice's link carries only the sheet's file id and a count, never the person's name.
 */
export const deleteClientAction = safeAction("deleteClientAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not delete the people the next one sees.
  if (isDemo()) return { status: "error", message: "Nobody can be deleted in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  if (!ID.test(clientId)) return { status: "error", message: "That client no longer exists." };
  const result = await deleteClient(await getDb(), clientId, String(formData.get("confirmName") ?? ""), { photoStore: () => openPhotoStore(), backupDir: appBackupDir() }).catch(
    () => null,
  );
  if (!result) return { status: "error", message: "The person could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePipeline();
  const query = new URLSearchParams({ notice: "person-deleted" });
  if (result.sheetFileId) query.set("sheet", result.sheetFileId);
  if (result.leftovers.notRemoved > 0) query.set("left", String(result.leftovers.notRemoved));
  redirect(`/app?${query}`);
});

/** Deletes an applicant who never became a client, with the other applications and unpaid checkouts under their email. */
export const deleteApplicationAction = safeAction("deleteApplicationAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Nobody can be deleted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!ID.test(id)) return { status: "error", message: "That application no longer exists." };
  const result = await deleteApplication(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(() => null);
  if (!result) return { status: "error", message: "The application could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePipeline();
  return { status: "saved", message: "Deleted." };
});

/**
 * "Remove leftover files" on the notice after a delete: removes photo files with no photo row and conversion backups
 * of deleted clients, leaving any file changed in the last hour (scripts/sweep-orphan-files.ts does the same).
 */
export const sweepLeftoversAction = safeAction("sweepLeftoversAction", async (): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Files cannot be removed in the shared demo." };
  const result = await (async () => sweepOrphanFiles(await getDb(), { photoStore: await openPhotoStore(), backupDir: appBackupDir(), apply: true }))().catch(
    () => null,
  );
  if (!result) return { status: "error", message: "The files could not be checked. Try again." };
  if (result.refused) return { status: "error", message: result.refused };
  if (result.notRemoved > 0) return { status: "error", message: `${result.removed} removed, but ${result.notRemoved} could not be removed.` };
  const recent = result.skippedRecent > 0 ? " Files changed in the last hour were left; try again later." : "";
  return { status: "saved", message: `${result.removed === 1 ? "1 file" : `${result.removed} files`} removed.${recent}` };
});
