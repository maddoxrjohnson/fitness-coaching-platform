"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { fmtDate } from "@/lib/billing/format";
import { saveStartDate } from "@/lib/billing/start-date";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import type { SettingsFormState } from "./form-state";

// A server action is a public endpoint: it re-checks access and re-validates its own input. It is wrapped
// (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's parameters.

/** Saves the start date the coach typed in the Billing panel. Nothing is sent to the client. */
export const saveStartDateAction = safeAction("saveStartDateAction", async (_prev: SettingsFormState, formData: FormData): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Start dates cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const result = await saveStartDate(await getDb(), clientId, formData.get("startsOn"), getNow());
  if (!result.ok) return result.errors ? { status: "error", message: "Fix the highlighted fields.", errors: result.errors } : { status: "error", message: result.message };
  revalidatePath("/app");
  // The Pipeline shows each client's start date.
  revalidatePath("/app/pipeline");
  if (!result.changed) return { status: "saved", message: "No changes to save." };
  const { paidThrough, missed } = result;
  const saved = `Start date saved. Paid through ${fmtDate(paidThrough)}.`;
  if (!missed) return { status: "saved", message: saved };
  // Stripe may act on its old date before the overnight job: nothing is lost, but the coach should know what he may see.
  const then = missed.cancelling ? "it ends this plan. The plan then shows as ended, but they are still paid through the date above." : "it takes the next payment, which still counts from this start date.";
  return { status: "saved", message: `${saved} The change is made overnight. If Stripe reaches its old date, ${fmtDate(missed.on)}, before that, ${then}` };
});
