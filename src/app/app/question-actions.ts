"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { deleteWaitlistEntries, deleteWaitlistEntry, markWaitlistSeen } from "@/lib/billing/waitlist";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction, safeVoidAction } from "@/lib/log/safe-action";
import { deleteQuestion, deleteQuestions, setQuestionAnswered } from "@/lib/questions/store";
import type { SettingsFormState } from "./checkin-actions";

// Server actions are public endpoints: each one re-checks access and re-validates its own input. Nothing here is ever
// sent to the asker; the coach replies by email himself.

const ID = /^[0-9a-f-]{36}$/i;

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
  if (!ID.test(id)) return;
  if (await setQuestionAnswered(await getDb(), id, answered === "1", getNow())) revalidateQuestions();
});

/** Deletes one question, behind a type-the-name (or "delete") confirm. */
export const deleteQuestionAction = safeAction("deleteQuestionAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Questions cannot be deleted in the shared demo." };
  const id = String(formData.get("id") ?? "");
  if (!ID.test(id)) return { status: "error", message: "That question no longer exists." };
  const result = await deleteQuestion(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(() => null);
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
  if (!ids.every((id) => ID.test(id))) return { status: "error", message: "Those questions no longer exist." };
  const result = await deleteQuestions(await getDb(), ids, String(formData.get("confirm") ?? "")).catch(() => null);
  if (!result) return { status: "error", message: "The questions could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidateQuestions();
  return { status: "saved", message: result.deleted === 1 ? "Deleted 1 question." : `Deleted ${result.deleted} questions.` };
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
  if (!ID.test(id)) return { status: "error", message: "That waitlist entry no longer exists." };
  const result = await deleteWaitlistEntry(await getDb(), id, String(formData.get("confirmName") ?? "")).catch(() => null);
  if (!result) return { status: "error", message: "The waitlist entry could not be deleted. Try again." };
  if (!result.ok) return { status: "error", message: result.message };
  revalidateQuestions();
  revalidatePath("/");
  return { status: "saved", message: "Deleted." };
});

const entries = (n: number) => (n === 1 ? "1 waitlist entry" : `${n} waitlist entries`);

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
  if (!ids.every((id) => ID.test(id))) return named({ status: "error", message: "Those waitlist entries no longer exist." });
  const result = await deleteWaitlistEntries(await getDb(), ids, String(formData.get("confirm") ?? "")).catch(() => null);
  if (!result) return named({ status: "error", message: "The waitlist entries could not be deleted. Try again." });
  if (!result.ok) return named({ status: "error", message: result.message });
  revalidateQuestions();
  revalidatePath("/");
  const skipped = result.paying === 0 ? "" : ` Skipped ${result.paying} paying right now.`;
  return named({ status: "saved", message: `Deleted ${entries(result.deleted)}.${skipped}` });
});
