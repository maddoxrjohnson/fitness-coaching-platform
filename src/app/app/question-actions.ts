"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { isUuid } from "@/db/uuid";
import { requireCoach } from "@/lib/auth";
import { publicOrigin } from "@/lib/billing/checkout";
import { offerSpot } from "@/lib/billing/offer";
import { deleteWaitlistEntries, deleteWaitlistEntry, markWaitlistSeen } from "@/lib/billing/waitlist";
import { getNow, isDemo } from "@/lib/demo";
import { loggedNull, safeAction, safeVoidAction } from "@/lib/log/safe-action";
import { plural } from "@/lib/plural";
import { deleteQuestion, deleteQuestions, setQuestionAnswered } from "@/lib/questions/store";
import type { SettingsFormState } from "./form-state";

// Server actions are public endpoints: each one re-checks access and re-validates its own input. Nothing here is ever
// sent to the asker; the coach replies by email himself.

// The Questions page and the nav's count of new questions and waitlist entries.
function revalidateQuestions() {
  revalidatePath("/app/questions");
  revalidatePath("/app", "layout");
}

/** Mark answered (`answered` "1") and its undo (`answered` "0"). */
export const setQuestionAnsweredAction = safeVoidAction("setQuestionAnsweredAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared; this form has no message to show.
  const id = String(formData.get("id") ?? "");
  const answered = String(formData.get("answered") ?? "");
  if (answered !== "1" && answered !== "0") return;
  if (!isUuid(id)) return;
  if (await setQuestionAnswered(await getDb(), id, answered === "1", getNow())) revalidateQuestions();
});

/** Deletes one question, behind a type-the-name (or "delete") confirm. */
export const deleteQuestionAction = safeAction("deleteQuestionAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Questions cannot be deleted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return { status: "error", message: "That question no longer exists." };
  const result = await deleteQuestion(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(loggedNull("deleteQuestionAction"));
  if (!result) return { status: "error", message: "The question could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidateQuestions();
  return { status: "saved", message: "Deleted." };
});

/** Deletes the questions ticked in "Delete several" (each an `id` field), once the word "delete" is typed (`confirm`). */
export const deleteQuestionsAction = safeAction("deleteQuestionsAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Questions cannot be deleted in the shared demo." };
  const ids = formData.getAll("id").map(String);
  if (!ids.every(isUuid)) return { status: "error", message: "Those questions no longer exist." };
  const result = await deleteQuestions(await getDb(), ids, String(formData.get("confirm") ?? "")).catch(loggedNull("deleteQuestionsAction"));
  if (!result) return { status: "error", message: "The questions could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidateQuestions();
  return { status: "saved", message: `Deleted ${plural(result.deleted, "question")}.` };
});

/** Marks the new waitlist entries the page showed seen, up to the newest one's sent time (`upTo`, ISO). */
export const markWaitlistSeenAction = safeVoidAction("markWaitlistSeenAction", async (formData: FormData): Promise<void> => {
  await requireCoach();
  if (isDemo()) return; // The demo is shared; this form has no message to show.
  if ((await markWaitlistSeen(await getDb(), formData.get("upTo"), getNow())) > 0) revalidateQuestions();
});

/** Deletes one waitlist entry, with its intake, behind a type-the-name (or "delete") confirm. */
export const deleteWaitlistAction = safeAction("deleteWaitlistAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Waitlist entries cannot be deleted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return { status: "error", message: "That waitlist entry no longer exists." };
  const result = await deleteWaitlistEntry(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(loggedNull("deleteWaitlistAction"));
  if (!result) return { status: "error", message: "The waitlist entry could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidateQuestions();
  revalidatePath("/");
  return { status: "saved", message: "Deleted." };
});

/**
 * Deletes the waitlist entries ticked in "Delete several" (each an `id` field), with their intakes, once the word
 * "delete" is typed (`confirm`). One paying through an offer is skipped, and the message says how many were. The
 * "Not finished" list's form sends `list=unfinished`, which only changes the wording of its messages.
 */
export const deleteWaitlistEntriesAction = safeAction("deleteWaitlistEntriesAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  const unfinished = formData.get("list") === "unfinished";
  const named = (state: SettingsFormState): SettingsFormState =>
    unfinished && state.message ? { ...state, message: state.message.replace(/waitlist entr/g, "unfinished entr").replace(/Waitlist entr/g, "Unfinished entr") } : state;
  await requireCoach();
  if (isDemo()) return named({ status: "error", message: "Waitlist entries cannot be deleted in the shared demo." });
  const ids = formData.getAll("id").map(String);
  if (!ids.every(isUuid)) return named({ status: "error", message: "Those waitlist entries no longer exist." });
  const result = await deleteWaitlistEntries(await getDb(), ids, String(formData.get("confirm") ?? "")).catch(loggedNull("deleteWaitlistEntriesAction"));
  if (!result) return named({ status: "error", message: "The waitlist entries could not be deleted. Try again." });
  if (!result.ok) return named({ status: "error", message: result.message });
  revalidateQuestions();
  revalidatePath("/");
  const skipped = result.paying === 0 ? "" : ` Skipped ${result.paying} paying right now.`;
  return named({ status: "saved", message: `Deleted ${plural(result.deleted, "waitlist entry", "waitlist entries")}.${skipped}` });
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
  if (typeof checkoutId !== "string" || !isUuid(checkoutId)) return { status: "error", message: "That waitlist entry no longer exists." };
  const origin = publicOrigin();
  if (!origin) return { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
  const result = await offerSpot(await getDb(), checkoutId);
  if (!result.ok) return { status: "error", message: result.message };
  revalidatePath("/app/questions");
  return { status: "made", url: `${origin}/checkout/offer?t=${result.token}` };
});
