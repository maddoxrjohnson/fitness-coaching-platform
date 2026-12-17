import { type NextRequest, NextResponse } from "next/server";
import { connection } from "next/server";
import { getDb } from "@/db/client";
import { authSecret } from "@/lib/auth/access";
import { isDemo, isSiteOnly } from "@/lib/demo";
import { callbackPage, completeGoogleConnect } from "@/lib/google/connect";
import { googleStore } from "@/lib/google/env";
import { OAUTH_COOKIE, oauthCookieBase } from "@/lib/google/oauth-state";

/**
 * Google's return from "Connect Google". The session cookie is SameSite=Strict, so it is not sent on this cross-site
 * navigation and the proxy lets this one path through without it; the signed, short-lived state cookie (set by
 * startGoogleConnectAction for the signed-in coach) is what lets the request in. The rules live in
 * `completeGoogleConnect`; the answer is a page that moves on to Settings (see `callbackPage`).
 */
export async function GET(request: NextRequest): Promise<Response> {
  await connection(); // never prerendered: the answer depends on the request
  let dbMode = false;
  try {
    dbMode = googleStore() === "db";
  } catch {
    // a bad GOOGLE_STORE: no Google here
  }
  if (isDemo() || isSiteOnly() || !dbMode) return new NextResponse("Not found", { status: 404 });
  const outcome = await completeGoogleConnect(
    { db: getDb, secret: authSecret() },
    { params: request.nextUrl.searchParams, cookie: request.cookies.get(OAUTH_COOKIE)?.value },
  );
  const res = callbackPage(outcome);
  // One use only: deleted (with the attributes it was set with) once matched, or when it is missing, expired or forged.
  // A valid one this request did not match stays, so a stray link cannot cancel a connect in progress.
  const page = new NextResponse(res.body, res);
  if (!outcome.keepCookie) page.cookies.delete({ name: OAUTH_COOKIE, ...oauthCookieBase() });
  return page;
}
