import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sessionCookieBase } from "../auth/access";

/**
 * The short-lived "Connect Google" state: a random `state` and PKCE `verifier`, kept in an HMAC-signed cookie (signed
 * with AUTH_SECRET under its own label, so a session token can never pass for one) between the button and Google's
 * callback. SameSite=Lax, unlike the session cookie, because the callback is a top-level navigation from Google.
 */

export const GOOGLE_SCOPES = {
  drive: "https://www.googleapis.com/auth/drive",
  spreadsheets: "https://www.googleapis.com/auth/spreadsheets",
  gmail_send: "https://www.googleapis.com/auth/gmail.send",
} as const;

export type ScopeName = keyof typeof GOOGLE_SCOPES;
export const SCOPE_NAMES = Object.keys(GOOGLE_SCOPES) as ScopeName[];

export const STATE_TTL_SECONDS = 600;

/** `__Host-` in production builds (Secure, Path=/, no Domain), as the session cookie; plain under `next dev`. */
export const oauthCookieName = (secure: boolean) => (secure ? "__Host-coach_google_oauth" : "coach_google_oauth");

export const OAUTH_COOKIE = oauthCookieName(sessionCookieBase().secure);

/** The attributes a set and a delete must share: the session cookie's, but SameSite=Lax. */
export const oauthCookieBase = () => ({ ...sessionCookieBase(), sameSite: "lax" as const });

/**
 * `ep` is the session epoch the connect was started under (auth/session-epoch.ts), so "Sign out everywhere" also ends
 * a connect in progress; a state made before epochs has none and counts as 0.
 */
export type OAuthState = { state: string; verifier: string; exp: number; ep: number };

const LABEL = "coach-platform google-oauth-state v1\n";
const mac = (body: string, secret: string) => createHmac("sha256", secret).update(LABEL + body).digest();

const random = () => randomBytes(32).toString("base64url");

export function newOAuthState(now = Date.now(), epoch = 0): OAuthState {
  return { state: random(), verifier: random(), exp: Math.floor(now / 1000) + STATE_TTL_SECONDS, ep: epoch };
}

export function signOAuthState(s: OAuthState, secret: string): string {
  const body = Buffer.from(JSON.stringify(s)).toString("base64url");
  return `${body}.${mac(body, secret).toString("base64url")}`;
}

/** The payload when the signature is right and it has not expired, otherwise null. */
export function verifyOAuthState(value: string | undefined, secret: string, now = Date.now()): OAuthState | null {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = mac(parts[0], secret);
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let p: Partial<OAuthState> | null;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!p || typeof p.state !== "string" || typeof p.verifier !== "string" || typeof p.exp !== "number") return null;
  if (p.exp <= Math.floor(now / 1000)) return null;
  const ep = p.ep === undefined ? 0 : p.ep;
  if (!Number.isSafeInteger(ep) || ep < 0) return null;
  return { state: p.state, verifier: p.verifier, exp: p.exp, ep };
}

/** Compares the returned `state` with the cookie's in constant time. */
export function sameState(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const codeChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** Google's consent page for the three scopes, asking for a refresh token every time (prompt=consent). */
export function googleAuthUrl(o: { clientId: string; redirectUri: string; state: OAuthState; loginHint?: string | null }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: SCOPE_NAMES.map((n) => GOOGLE_SCOPES[n]).join(" "),
    access_type: "offline",
    prompt: "consent",
    state: o.state.state,
    code_challenge: codeChallenge(o.state.verifier),
    code_challenge_method: "S256",
  });
  if (o.loginHint) q.set("login_hint", o.loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
