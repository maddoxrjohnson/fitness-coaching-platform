import { io } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import { getDb } from "../db/client";
import { type Access, accessFor, authSecret, SESSION_COOKIE, sessionCookieBase, sessionCookieOptions } from "./auth/access";
import { createSessionToken, type SessionPayload, verifyPassword, verifySessionToken, verifyTotp } from "./auth/crypto";
import { createSignInQueue } from "./auth/queue";
import { clientKey, createRateLimiter } from "./auth/rate-limit";
import { getSessionEpoch, recordSignIn } from "./auth/session-epoch";
import { claimTotpStep, lastTotpStep } from "./auth/totp-replay";
import { forgetWrongCodeBelowAlert, recordWrongCode } from "./auth/wrong-code";
import { errorFields } from "./log/error-fields";

/**
 * Single-coach sign-in: a password plus a TOTP code, then a signed session cookie. The rules for who may
 * use the app live in `auth/access.ts`; these helpers apply them to the current request. Server
 * components must call them inside a <Suspense> boundary, since they read cookies.
 *
 * A signed token is also checked against the stored session epoch (auth/session-epoch.ts), so "Sign out
 * everywhere" ends it. Every server-side check goes through `coachAccess` (pages, `requireCoach` in server actions,
 * the photo route). The proxy checks the signature and expiry only, without the database: it is an early redirect,
 * and a revoked token it lets through is refused here before anything is shown or changed.
 */

export { authConfigured, authRequired } from "./auth/access";

/**
 * The stored epoch, read once per render (a page's layout and its parts all ask). A failed read counts as no session
 * (fail closed), so a database outage sends the coach to sign-in, which then says sign-in is unavailable.
 */
const storedEpoch = cache(async (): Promise<number | null> => {
  try {
    return await getSessionEpoch(await getDb());
  } catch (err) {
    console.error("session epoch read failed", errorFields(err));
    return null;
  }
});

/** The token's payload when it is validly signed, unexpired and made under the stored epoch; otherwise null. */
async function currentSession(token: string | undefined): Promise<SessionPayload | null> {
  const secret = authSecret();
  const payload = token && secret ? verifySessionToken(token, secret) : null;
  if (!payload) return null;
  return payload.ep === (await storedEpoch()) ? payload : null;
}

/** Access for the current request. */
export async function coachAccess(): Promise<Access> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  await io(); // checking expiry reads the clock, which must stay out of any prerender
  const access = accessFor(token);
  if (access !== "signed-in") return access;
  return (await currentSession(token)) ? "signed-in" : "needs-sign-in";
}

export async function getCoachSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  await io();
  return currentSession(token);
}

/**
 * For server actions and pages: returns when the request may use the coach app, redirects to sign-in when
 * a session is needed, and throws otherwise. Server actions are public endpoints, so each one calls this.
 */
export async function requireCoach(): Promise<void> {
  const access = await coachAccess();
  if (access === "open" || access === "signed-in") return;
  if (access === "needs-sign-in") redirect("/sign-in");
  throw new Error("The coach app is not available");
}

/** "busy": the sign-in queue was full, so nothing was checked (and the attempt was not held against this address). */
export type SignInResult = "ok" | "invalid" | "locked" | "busy";

/**
 * Checks both factors (always both, so the result never says which failed) and starts a session. Failed attempts
 * and the last accepted TOTP step live in the database, so every server instance shares them. An attempt with the
 * right password and a wrong (or spent) code is counted for the coach alerts after the response has gone, so its
 * timing matches any other failure.
 */
export async function signIn(password: string, code: string): Promise<SignInResult> {
  // Without a session secret no sign-in can succeed (the throttle's keys need it too), so nothing is counted.
  const secret = authSecret();
  if (!secret) return "invalid";
  const key = clientKey(await headers());
  const db = await getDb();
  const limiter = createRateLimiter(db, { secret });
  // Count the attempt before the slow check so concurrent requests cannot slip past the lock; a success
  // releases it. Heavy guessing from many addresses puts every attempt in one queue, checked about once a second
  // across all instances, rather than locking the coach out; a full queue refuses at once and checks nothing. Such a
  // refusal is taken back from the address a limited number of times per window (see `refund`), then it counts.
  const attempt = await limiter.attempt(key);
  if (attempt === "locked") return "locked";
  if (attempt === "pressure") {
    const wait = await createSignInQueue(db).claim();
    if (wait === null) {
      await limiter.refund(key);
      return "busy";
    }
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const passwordOk = await verifyPassword(password, process.env.COACH_PASSWORD_HASH ?? "");
  const step = verifyTotp(process.env.COACH_TOTP_SECRET ?? "", code, { lastStep: await lastTotpStep(db) });
  // Another instance may have taken this step (or a later one) since the read above; then the code is spent.
  if (passwordOk && step !== null && (await claimTotpStep(db, step))) {
    await limiter.reset(key);
    const now = new Date();
    // The audit row comes before the cookie: if it cannot be written, no session starts (the code is spent, and the
    // caller says sign-in is unavailable). Forgetting the coach's own mistyped codes is not worth failing a sign-in for.
    const epoch = await recordSignIn(db, now);
    after(() => forgetWrongCodeBelowAlert(db).catch((err) => console.error("wrong-code clear failed", errorFields(err))));
    (await cookies()).set(SESSION_COOKIE, createSessionToken(secret, now.getTime(), epoch), sessionCookieOptions());
    return "ok";
  }
  if (passwordOk) {
    const at = new Date();
    after(() => recordWrongCode(db, at).catch((err) => console.error("wrong-code record failed", errorFields(err))));
  }
  return "invalid";
}

/**
 * Signing out deletes this browser's cookie. To end every session (a lost device, a token that may have been
 * copied), "Sign out everywhere" on Settings moves the session epoch on. Never reuse an AUTH_SECRET between the
 * public demo and a real deployment, or a demo session would be accepted by the real one.
 */
export async function signOut(): Promise<void> {
  (await cookies()).delete({ name: SESSION_COOKIE, ...sessionCookieBase() });
}
