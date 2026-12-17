"use server";

import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { requireCoach, signOut } from "@/lib/auth";
import { bumpSessionEpoch } from "@/lib/auth/session-epoch";
import { isDemo } from "@/lib/demo";
import { errorFields } from "@/lib/log/error-fields";
import type { SettingsFormState } from "./checkin-actions";

// Server actions are public endpoints: each one re-checks access.

/** "Sign out everywhere": ends every session, on every device, this browser's too, with an audit row. */
export async function signOutEverywhereAction(): Promise<SettingsFormState> {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "The shared demo has no sessions to end." };
  try {
    await bumpSessionEpoch(await getDb(), new Date());
  } catch (err) {
    console.error("sign out everywhere failed", errorFields(err));
    return { status: "error", message: "Sessions could not be ended. Try again." };
  }
  await signOut();
  redirect("/sign-in");
}
