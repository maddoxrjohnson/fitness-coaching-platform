"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { authSecret } from "@/lib/auth/access";
import { getSessionEpoch } from "@/lib/auth/session-epoch";
import { getNow, isDemo } from "@/lib/demo";
import { disconnectGoogle } from "@/lib/google/connect";
import { googleRedirectUri, googleStore, oauthClient } from "@/lib/google/env";
import { OAUTH_COOKIE, STATE_TTL_SECONDS, googleAuthUrl, newOAuthState, oauthCookieBase, signOAuthState } from "@/lib/google/oauth-state";
import { getGoogleConnection } from "@/lib/google/store";
import { tokenKey } from "@/lib/google/token-crypto";
import { safeAction } from "@/lib/log/safe-action";
import type { SettingsFormState } from "./checkin-actions";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.

/** Why "Connect Google" cannot run on this copy, or null when it can. Messages name a setting, never its value. */
function connectRefusal(): string | null {
  if (isDemo()) return "The demo has no Google account to connect.";
  try {
    if (googleStore() !== "db") return "This copy uses the Google sign-in saved on this computer.";
    oauthClient();
    tokenKey();
    googleRedirectUri();
  } catch (e) {
    return e instanceof Error ? e.message : "Google is not set up on this server.";
  }
  if (!authSecret()) return "AUTH_SECRET is not set; Google cannot be connected until it is.";
  return null;
}

/** "Connect Google" (and Reconnect): a signed state cookie, then Google's consent page. */
export const startGoogleConnectAction = safeAction("startGoogleConnectAction", async (): Promise<SettingsFormState> => {
  await requireCoach();
  const refused = connectRefusal();
  if (refused) return { status: "error", message: refused };
  const secret = authSecret()!;
  // A reconnect suggests the account already connected; Google still lets the coach pick another (refused on return).
  const db = await getDb();
  const current = await getGoogleConnection(db).catch(() => null);
  // requireCoach has just matched the session's epoch with this one; the callback checks it again.
  const state = newOAuthState(Date.now(), await getSessionEpoch(db));
  (await cookies()).set(OAUTH_COOKIE, signOAuthState(state, secret), { ...oauthCookieBase(), maxAge: STATE_TTL_SECONDS });
  redirect(googleAuthUrl({ clientId: oauthClient().clientId, redirectUri: googleRedirectUri(), state, loginHint: current && current !== "malformed" ? current.email : null }));
});

/** "Disconnect Google": drops the grant at Google (best effort) and forgets the stored connection. */
export const disconnectGoogleAction = safeAction("disconnectGoogleAction", async (): Promise<SettingsFormState> => {
  await requireCoach();
  if (isDemo()) return { status: "error", message: "The demo has no Google account to disconnect." };
  let mode: "db" | "disk";
  try {
    mode = googleStore();
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : "Google is not set up on this server." };
  }
  if (mode !== "db") return { status: "error", message: "This copy uses the Google sign-in saved on this computer." };
  const outcome = await disconnectGoogle(await getDb(), { now: getNow() });
  revalidatePath("/app/settings");
  if (outcome === "disconnected") return { status: "saved", message: "Google is disconnected." };
  if (outcome === "changed") return { status: "error", message: "Google was reconnected while this ran, so nothing was removed. Reload Settings and try again." };
  return { status: "error", message: "Google was not connected." };
});
