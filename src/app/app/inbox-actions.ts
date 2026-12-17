"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { checkNowText, inboxEnabled, runCoachPass, serverPassDeps } from "@/lib/checkins/coach-pass";
import { isDemo } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";
import { errorFields } from "@/lib/log/error-fields";
import type { SettingsFormState } from "./checkin-actions";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.

/**
 * Well under the default 300 s function limit (Fluid compute): no zip or client starts after 240 s, a zip starts only
 * if its size fits the time left, and no Google call runs past 285 s.
 */
const CHECK_NOW_MS = 240_000;
const CALLS_END_MS = 285_000;

/** "Check inbox now": the server's pass (inbox, then trackers) at once, retrying waiting exports; refused while one runs. */
export async function checkInboxNowAction(): Promise<SettingsFormState> {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "The demo has no check-in inbox to check." };
  try {
    if (googleStore() !== "db") return { status: "error", message: "This copy checks the inbox with the importer on this computer." };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : "Google is not set up on this server." };
  }
  if (!inboxEnabled()) return { status: "error", message: "The inbox is off on this copy." };
  let text: { ok: boolean; text: string };
  try {
    const db = await getDb();
    const start = Date.now();
    const deps = await serverPassDeps(db, { deadline: new Date(start + CHECK_NOW_MS), until: new Date(start + CALLS_END_MS), retryNow: true });
    text = checkNowText(await runCoachPass(deps));
  } catch (err) {
    console.error("check inbox now failed", errorFields(err));
    return { status: "error", message: "The inbox could not be checked. Try again in a few minutes." };
  }
  // The inbox notice sits in the /app layout, so every page under it.
  revalidatePath("/app", "layout");
  return { status: text.ok ? "saved" : "error", message: text.text };
}
