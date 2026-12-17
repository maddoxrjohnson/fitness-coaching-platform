import { isCoachOnly, isDemo, isSiteOnly } from "../demo";
import { base32Decode, MIN_SECRET_LENGTH, parsePasswordHash, SESSION_TTL_SECONDS, verifySessionToken } from "./crypto";

// Who may use the coach app. Pure apart from reading the environment, so the proxy can use it too.

export type Access = "open" | "signed-in" | "needs-sign-in" | "not-configured" | "not-found";

export type AccessInputs = {
  /** The public-only copy: the coach app does not exist there, whatever else is set. */
  siteOnly: boolean;
  /** The coach-only copy: real data on the open internet, so sign-in is always required. */
  coachOnly: boolean;
  isDemo: boolean;
  nodeEnv: string | undefined;
  allowDemoInProd: boolean;
  authConfigured: boolean;
  hasValidSession: boolean;
};

/**
 * Real data always requires sign-in, and a real deployment without sign-in configured fails closed.
 * Only fake demo data may be open: always in development, and in production only when opted in. The public-only
 * copy is always a 404, and the coach-only copy is never open, whatever the demo flags say.
 */
export function decideAccess(i: AccessInputs): Access {
  if (i.siteOnly) return "not-found";
  const authRequired = i.coachOnly || i.authConfigured || !i.isDemo;
  if (authRequired) {
    if (!i.authConfigured) return "not-configured";
    return i.hasValidSession ? "signed-in" : "needs-sign-in";
  }
  return i.nodeEnv !== "production" || i.allowDemoInProd ? "open" : "not-found";
}

/**
 * A production build is served over HTTPS (and on localhost, which browsers treat as secure), so its cookie is
 * Secure and takes the `__Host-` prefix: Secure, Path=/ and no Domain, so no subdomain can set or shadow it.
 * `next dev` runs on plain http://localhost and keeps the plain name. The proxy, pages and actions all read this.
 */
export const sessionCookieName = (secure: boolean) => (secure ? "__Host-coach_session" : "coach_session");

const SECURE_COOKIE = process.env.NODE_ENV === "production";

export const SESSION_COOKIE = sessionCookieName(SECURE_COOKIE);

/** The attributes a set and a delete must share; a `__Host-` cookie is only replaced by one with the same. */
export const sessionCookieBase = () => ({
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/",
  secure: SECURE_COOKIE,
});

export const sessionCookieOptions = () => ({ ...sessionCookieBase(), maxAge: SESSION_TTL_SECONDS });

/** AUTH_SECRET when it is long enough to sign sessions, otherwise null. */
export function authSecret(): string | null {
  const secret = process.env.AUTH_SECRET ?? "";
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** The password hash, TOTP secret and session secret are all present and well formed. Never on the public-only copy. */
export function authConfigured(): boolean {
  if (isSiteOnly()) return false;
  const totp = base32Decode(process.env.COACH_TOTP_SECRET ?? "");
  return (
    parsePasswordHash(process.env.COACH_PASSWORD_HASH ?? "") !== null &&
    totp !== null &&
    totp.length >= 10 &&
    authSecret() !== null
  );
}

export const authRequired = (): boolean => authConfigured() || !isDemo();

export function isValidSession(token: string | undefined): boolean {
  // Read the clock only when there is a token, so the env-only check in the /app layout stays prerenderable.
  if (!token) return false;
  const secret = authSecret();
  return !!secret && verifySessionToken(token, secret, Date.now()) !== null;
}

/** Access for a request carrying the given session cookie value. */
export function accessFor(token: string | undefined): Access {
  return decideAccess({
    siteOnly: isSiteOnly(),
    coachOnly: isCoachOnly(),
    isDemo: isDemo(),
    nodeEnv: process.env.NODE_ENV,
    allowDemoInProd: process.env.ALLOW_DEMO_IN_PRODUCTION === "1",
    authConfigured: authConfigured(),
    hasValidSession: isValidSession(token),
  });
}
