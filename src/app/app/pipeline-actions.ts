"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { isUuid } from "@/db/uuid";
import { convertApplication, linkApplication } from "@/lib/applications/convert";
import { saveApplicationNote, setApplicationStatus } from "@/lib/applications/store";
import { requireCoach } from "@/lib/auth";
import { markPipelineSeen } from "@/lib/billing/payment-notice";
import { renewingPlans } from "@/lib/billing/renewing";
import { reopenStage } from "@/lib/clients/reopen";
import { setClientStage } from "@/lib/clients/stage";
import { hasEnded } from "@/lib/clients/stage-labels";
import { getNow, isDemo } from "@/lib/demo";
import { loggedNull, safeAction, safeVoidAction } from "@/lib/log/safe-action";
import { deleteApplication, deleteClient } from "@/lib/people/delete";
import { sweepOrphanFiles } from "@/lib/people/sweep";
import { openPhotoStore } from "@/lib/photos/open-store";
import { plural } from "@/lib/plural";
import type { SettingsFormState } from "./form-state";

// The Pipeline: applications, a client's stage, the new payments notice, and deleting a person.
//
// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

const STILL_RENEWS = "Stripe still renews their plan and will charge them again: cancel it in Stripe. Billing on their page has the link.";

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
  if (!isUuid(id)) return;
  if (await setApplicationStatus(await getDb(), id, status)) revalidatePipeline();
});

export type ConvertFormState = { status: "idle" | "error" | "duplicate"; message?: string; clientId?: string };

export const convertApplicationAction = safeAction("convertApplicationAction", async (_prev: ConvertFormState, formData: FormData): Promise<ConvertFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the pipeline the next one sees.
  if (isDemo()) return { status: "error", message: "Applications cannot be converted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return { status: "error", message: "That application no longer exists." };
  // A failure comes back as a message: a thrown action swaps the card for the error page.
  const result = await convertApplication(await getDb(), id).catch(loggedNull("convertApplicationAction"));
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
  if (!isUuid(id) || !isUuid(clientId)) return { status: "error", message: "That application or client no longer exists." };
  const result = await linkApplication(await getDb(), id, clientId).catch(loggedNull("linkApplicationAction"));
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
  if (!isUuid(id)) return { status: "error", message: "That application no longer exists." };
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
  const db = await getDb();
  const stage = String(formData.get("stage") ?? "");
  const result = await setClientStage(db, clientId, stage);
  if (!result.ok) return { status: "error", message: result.message };
  if (result.changed) {
    revalidatePipeline();
    revalidatePath(`/app/clients/${clientId}/checkins/settings`);
  }
  const saved = result.changed ? "Stage saved." : "No changes to save.";
  // Said even when nothing changed, so saving again is a way to check. The app's Stripe key can only read, so he cancels it there.
  const renews = hasEnded(stage) && (await renewingPlans(db, clientId)).length > 0;
  return { status: "saved", message: renews ? `${saved} ${STILL_RENEWS}` : saved };
});

/** Reopens an archived client, at "paid" while their plan still runs, else at "approved" (see reopenStage). */
export const reopenClientAction = safeVoidAction("reopenClientAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared; this form has no message to show.
  const clientId = String(formData.get("clientId") ?? "");
  if (!isUuid(clientId)) return;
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

/**
 * Deletes a client and everything about them ("Delete this person"), then goes to the client list with a notice of
 * what is left to do by hand. The notice's link carries only the sheet's file id and a count, never the person's name.
 */
export const deleteClientAction = safeAction("deleteClientAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not delete the people the next one sees.
  if (isDemo()) return { status: "error", message: "Nobody can be deleted in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  if (!isUuid(clientId)) return { status: "error", message: "That client no longer exists." };
  const result = await deleteClient(await getDb(), clientId, String(formData.get("confirmName") ?? ""), { photoStore: () => openPhotoStore() }).catch(loggedNull("deleteClientAction"));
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
  if (!isUuid(id)) return { status: "error", message: "That application no longer exists." };
  const result = await deleteApplication(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(loggedNull("deleteApplicationAction"));
  if (!result) return { status: "error", message: "The application could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePipeline();
  return { status: "saved", message: "Deleted." };
});

/**
 * "Remove leftover files" on the notice after a delete: removes photo files with no photo row, leaving any changed in
 * the last hour (scripts/sweep-orphan-files.ts does the same).
 */
export const sweepLeftoversAction = safeAction("sweepLeftoversAction", async (): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Files cannot be removed in the shared demo." };
  const result = await (async () => sweepOrphanFiles(await getDb(), { photoStore: await openPhotoStore(), apply: true }))().catch(loggedNull("sweepLeftoversAction"));
  if (!result) return { status: "error", message: "The files could not be checked. Try again." };
  if (result.refused) return { status: "error", message: result.refused };
  if (result.notRemoved > 0) return { status: "error", message: `${result.removed} removed, but ${result.notRemoved} could not be removed.` };
  const recent = result.skippedRecent > 0 ? " Files changed in the last hour were left; try again later." : "";
  return { status: "saved", message: `${plural(result.removed, "file")} removed.${recent}` };
});
