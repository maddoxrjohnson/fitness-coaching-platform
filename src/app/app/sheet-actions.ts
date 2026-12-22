"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import { googleFailure, loadGoogleApi, loadGoogleSettings, reservedSheetIds } from "@/lib/sheets/google-api";
import { linkExistingSheet } from "@/lib/sheets/link-sheet";
import { makeDraftForClient } from "@/lib/sheets/make-draft";
import { refreshTracker } from "@/lib/sheets/tracker-read";
import { updateClientSheet } from "@/lib/sheets/update-sheet";
import type { SettingsFormState } from "./form-state";

// A client's sheet: make the draft, update it from the saved plan, read its tracker, or link one already made.
//
// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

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
    return { status: "error", message: googleFailure(e) };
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
    return { status: "error", message: googleFailure(e) };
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
    return { status: "error", message: googleFailure(e) };
  }
  revalidatePath("/app");
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
  return { status: "read" };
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
    return { status: "error", message: googleFailure(e) };
  }
  revalidatePath("/app");
  revalidatePath(`/app/clients/${clientId}/checkins/settings`);
  revalidatePath("/app/clients/[id]/checkins/[checkinId]", "page");
  return { status: "saved", message };
});
