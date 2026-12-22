"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { isUuid } from "@/db/uuid";
import { requireCoach } from "@/lib/auth";
import { publicOrigin } from "@/lib/billing/checkout";
import { getNow, isDemo } from "@/lib/demo";
import { markIntakesSeen, newIntakeLink } from "@/lib/intake/panel";
import { safeAction } from "@/lib/log/safe-action";

// The Intake panel's two buttons.
//
// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

export type IntakeReadState = { status: "idle" | "saved" | "error"; message?: string };

/**
 * "Mark read" on a client's Intake panel, with the sent time (ISO) of the intake it showed: clears their intakes up to
 * that one from the "New intake" banner, so one sent while the page was open stays new.
 */
export const markIntakeReadAction = safeAction("markIntakeReadAction", async (clientId: string, upTo: string): Promise<IntakeReadState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Intakes cannot be marked read in the shared demo." };
  if (typeof clientId !== "string" || !isUuid(clientId)) return { status: "error", message: "That client no longer exists." };
  const marked = await markIntakesSeen(await getDb(), clientId, upTo, getNow());
  if (!marked) return { status: "saved", message: "Nothing new to mark read." };
  revalidatePath("/app", "layout");
  return { status: "saved", message: "Marked read." };
});

export type IntakeLinkState = { status: "idle" | "made" | "error"; message?: string; url?: string };

/**
 * "New intake link" on a client's Intake panel, for a payer who closed the tab before the form: makes a fresh link for
 * the checkout that still needs an intake (found here, not taken from the browser), which stops any older link working,
 * and returns it once for the coach to copy. Nothing is sent to the client. The link is on the public site (SITE_URL),
 * never this app's own address.
 */
export const newIntakeLinkAction = safeAction("newIntakeLinkAction", async (clientId: string): Promise<IntakeLinkState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "Intake links cannot be made in the shared demo." };
  if (typeof clientId !== "string" || !isUuid(clientId)) return { status: "error", message: "That client no longer exists." };
  const origin = publicOrigin();
  if (!origin) return { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
  const token = await newIntakeLink(await getDb(), clientId, getNow());
  if (!token) return { status: "error", message: "No paid checkout of this client is waiting for an intake." };
  return { status: "made", url: `${origin}/intake?t=${token}` };
});
