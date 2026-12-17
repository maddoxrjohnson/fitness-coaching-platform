import type { Db } from "../../db/types";
import { getSessionEpoch } from "../auth/session-epoch";
import { errorFields } from "../log/error-fields";
import { type Env, googleRedirectUri, oauthClient } from "./env";
import { GOOGLE_SCOPES, SCOPE_NAMES, type ScopeName, sameState, verifyOAuthState } from "./oauth-state";
import { deleteGoogleConnection, saveGoogleConnection } from "./store";
import { openToken, sealToken, tokenKey } from "./token-crypto";

/**
 * The server side of "Connect Google": Google's callback (`completeGoogleConnect`) and "Disconnect Google". Every
 * outcome is a fixed code; nothing from Google (a response body, an authorization code, a token) is logged or shown.
 */

export const OUTCOMES = ["connected", "denied", "expired_state", "missing_scope", "wrong_account", "no_refresh_token", "failed"] as const;
export type OutcomeCode = (typeof OUTCOMES)[number];
/** `keepCookie`: a valid state cookie that this request did not match, left for the real callback (see the route). */
export type ConnectOutcome = { code: OutcomeCode; missing?: ScopeName[]; keepCookie?: true };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const ABOUT_URL = "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)";
const TIMEOUT_MS = 15_000;

export type ConnectDeps = {
  db: () => Promise<Db>;
  /** AUTH_SECRET (the state cookie's signing key), or null when it is not usable. */
  secret: string | null;
  fetch?: typeof fetch;
  env?: Env;
  now?: () => Date;
  /** Failure logs: a fixed step name and an error's class or code, never its text. */
  log?: (step: string, fields: Record<string, unknown>) => void;
};

const defaultLog = (step: string, fields: Record<string, unknown>) => console.error("google connect failed", { step, ...fields });

class StepFailed extends Error {
  constructor(
    readonly step: string,
    readonly status?: number,
  ) {
    super(step);
  }
}

/** Best effort: tells Google to drop a grant. Never throws. */
export async function revokeToken(token: string, f: typeof fetch = fetch): Promise<void> {
  try {
    await f(REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // The grant can still be removed by hand at myaccount.google.com/permissions.
  }
}

/**
 * Google's callback: checks the signed state cookie and `state`, that the connect was started under the current
 * session epoch (a "Sign out everywhere" since then ends it), exchanges the code (PKCE), checks every scope was
 * granted and that the account is the one already connected (or the first), and stores the sealed refresh token.
 */
export async function completeGoogleConnect(deps: ConnectDeps, input: { params: URLSearchParams; cookie: string | undefined }): Promise<ConnectOutcome> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? defaultLog;

  const saved = deps.secret ? verifyOAuthState(input.cookie, deps.secret, now.getTime()) : null;
  if (!saved) return { code: "expired_state" };
  // A link to the callback without the right state (say, from another site) must not cancel a connect in progress.
  if (!sameState(input.params.get("state"), saved.state)) return { code: "expired_state", keepCookie: true };
  if (input.params.get("error") !== null) return { code: "denied" };
  const code = input.params.get("code");
  if (!code) return { code: "failed" };

  try {
    if (saved.ep !== (await getSessionEpoch(await deps.db()))) return { code: "expired_state" };
    const { clientId, clientSecret } = oauthClient(env);
    const key = tokenKey(env);
    const res = await f(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        code_verifier: saved.verifier,
        redirect_uri: googleRedirectUri(env),
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new StepFailed("token", res.status);
    const body = (await res.json().catch(() => ({}))) as { access_token?: unknown; refresh_token?: unknown; scope?: unknown };
    if (typeof body.refresh_token !== "string" || !body.refresh_token) return { code: "no_refresh_token" };
    const refreshToken = body.refresh_token;
    const granted = new Set(typeof body.scope === "string" ? body.scope.split(/\s+/) : []);
    const missing = SCOPE_NAMES.filter((n) => !granted.has(GOOGLE_SCOPES[n]));
    // No revoke here: for the account already connected, that would end the stored grant too.
    if (missing.length > 0) return { code: "missing_scope", missing };
    if (typeof body.access_token !== "string") throw new StepFailed("token");

    const about = await f(ABOUT_URL, { headers: { authorization: `Bearer ${body.access_token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!about.ok) throw new StepFailed("account", about.status);
    const user = ((await about.json().catch(() => ({}))) as { user?: { emailAddress?: unknown; permissionId?: unknown } }).user;
    const email = user?.emailAddress;
    const permissionId = user?.permissionId;
    if (typeof email !== "string" || !email.includes("@") || typeof permissionId !== "string" || !permissionId) throw new StepFailed("account");

    const db = await deps.db();
    const outcome = await saveGoogleConnection(
      db,
      {
        v: 1,
        email: email.toLowerCase(),
        permissionId,
        scopes: SCOPE_NAMES.map((n) => GOOGLE_SCOPES[n]),
        connectedAt: now.toISOString(),
        token: sealToken(refreshToken, key),
      },
      now,
    );
    // No revoke for another account either: that ends its whole grant for this client, which another copy sharing the
    // client may rely on. Nothing of it is kept here; the coach can remove it at myaccount.google.com/permissions.
    return { code: outcome === "wrong_account" ? "wrong_account" : "connected" };
  } catch (e) {
    if (e instanceof StepFailed) log(e.step, e.status === undefined ? {} : { status: e.status });
    else log("connect", errorFields(e));
    return { code: "failed" };
  }
}

/** Where the callback sends the coach: Settings' Google panel, with the outcome as fixed codes only. */
export function resultPath(o: ConnectOutcome): string {
  const q = new URLSearchParams({ google: o.code });
  if (o.missing?.length) q.set("missing", o.missing.join("."));
  return `/app/settings?${q}#google`;
}

/**
 * The callback's page: a 200 that moves on at once, not a 30x, since a redirect chain that began on Google's site would
 * still leave out the SameSite=Strict session cookie and send the coach to sign-in. No referrer, so the callback's
 * query (the authorization code) is not passed on.
 */
export function callbackPage(o: ConnectOutcome): Response {
  const target = resultPath(o).replace(/&/g, "&amp;");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${target}"><title>Google</title></head><body><p><a href="${target}">Back to Settings</a></p></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/**
 * "Disconnect Google": deletes the stored connection and drops its grant at Google (best effort). "changed" when a
 * connect replaced the row while this ran; it is kept. Known window: a same-account reconnect saved between the delete
 * and the revoke loses its grant too (the revoke ends the account's whole grant for this client); Reconnect fixes it.
 */
export async function disconnectGoogle(db: Db, o: { fetch?: typeof fetch; env?: Env; now: Date }): Promise<"disconnected" | "not_connected" | "changed"> {
  const gone = await deleteGoogleConnection(db, o.now);
  if (gone === "none") return "not_connected";
  if (gone === "changed") return "changed";
  try {
    await revokeToken(openToken(gone.token, tokenKey(o.env ?? process.env)), o.fetch ?? fetch);
  } catch {
    // A token that cannot be opened cannot be revoked here; the row is gone either way.
  }
  return "disconnected";
}
