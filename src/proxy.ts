import { type NextRequest, NextResponse } from "next/server";
import { accessFor, SESSION_COOKIE } from "@/lib/auth/access";
import { isCoachOnly, isSiteOnly } from "@/lib/demo";
import { GOOGLE_CALLBACK_PATH } from "@/lib/google/env";

// The hosted copies close each other's routes here, pages and the server actions posted to them alike, with a plain
// 404 so nothing renders: the public-only copy closes the coach app, sign-in and the coach cron; the coach-only copy
// lets through only those three (an allow-list, so a public route added later is closed there too) and sends `/` to
// the app. Both flags at once is a setup mistake, so everything is a 404. Otherwise this is an optimistic check only:
// it sends visitors without a valid session to sign-in before /app renders; the /app layout and every server action
// still enforce access themselves. Other outcomes (a disabled demo, sign-in not configured) pass through so the layout
// can answer. Before all that, a Production request to a public `*.vercel.app` alias is sent to the copy's custom
// domain.
//
// The matcher covers every path but Next's own files, the brand images and the metadata files, so on Vercel the proxy
// runs before the CDN cache on every public request (some latency and an invocation each), and this module must never
// throw. For a public page that is two env checks, a path test and a NextResponse.next(), which adds no headers and
// leaves the body (the Stripe webhook's signature) untouched.

const notFound = () => new NextResponse("Not found", { status: 404 });

/**
 * The page a path belongs to. Next strips `.rsc` and the `_rsc` query before the proxy sees a client navigation, but
 * the matcher also accepts the transport forms (`/app.segments/...` for a segment prefetch, `/index` for `/`), so each
 * is taken back to its page before the allow-list is checked. A trailing slash is dropped too.
 */
export function routePath(pathname: string): string {
  const page = pathname
    .replace(/\.segments\/.*$/, "")
    .replace(/\.rsc$/, "")
    .replace(/(.)\/$/, "$1");
  return page === "/index" ? "/" : page;
}

/** The coach project's 15-minute check-in pass (vercel.ts); its route checks the cron's Bearer secret itself. */
const COACH_CRON_PATH = "/api/cron/coach";

/** The public project's Stripe endpoint; the route checks Stripe's signature itself. */
const STRIPE_WEBHOOK_PATH = "/api/stripe/webhook";

const isCoachRoute = (path: string) => path === "/app" || path.startsWith("/app/") || path === "/sign-in" || path === COACH_CRON_PATH;

/** The path with its percent escapes decoded, or null when they do not decode. */
function decoded(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/**
 * The https origin of `raw` (COACH_URL or SITE_URL), or null when it is missing, does not parse, is not https, or is
 * itself a vercel.app host (which would redirect to itself).
 */
function customOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.hostname.endsWith(".vercel.app") ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * A Production request to one of the project's public `*.vercel.app` aliases (not the deployment's own URL), sent with a 308 to the copy's custom
 * domain, path and query kept; null otherwise. Not the crons (the platform may call a vercel.app host; the routes check
 * their Bearer secret) or the exact Stripe webhook path (Stripe does not follow a redirect, so an endpoint still
 * pointed at an alias keeps working). Without a valid target, or with neither or both flags, nothing is redirected.
 */
function aliasRedirect(request: NextRequest, siteOnly: boolean, coachOnly: boolean): NextResponse | null {
  if (process.env.VERCEL_ENV !== "production" || siteOnly === coachOnly) return null;
  // A trailing dot is the same host. The deployment's own URL (VERCEL_URL) stays, behind Standard Protection, so an
  // older or rolled-back deployment can still be opened there.
  const host = request.nextUrl.hostname.replace(/\.$/, "");
  if (!host.endsWith(".vercel.app") || host === process.env.VERCEL_URL?.toLowerCase()) return null;
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith("/api/cron/") || pathname === STRIPE_WEBHOOK_PATH) return null;
  const origin = customOrigin(coachOnly ? process.env.COACH_URL : process.env.SITE_URL);
  if (!origin) return null;
  // Set on the parsed origin, not resolved against it: a path such as `//evil.example` stays a path.
  const target = new URL(origin);
  target.pathname = pathname;
  target.search = search;
  return NextResponse.redirect(target, 308);
}

export function proxy(request: NextRequest) {
  const siteOnly = isSiteOnly();
  const coachOnly = isCoachOnly();
  // First, so an alias answers exactly as its custom domain would: the custom domain then applies the allow-list.
  const alias = aliasRedirect(request, siteOnly, coachOnly);
  if (alias) return alias;
  const path = routePath(request.nextUrl.pathname);
  // Next routes on the decoded path (`/%61pp` serves /app), so where the coach routes are closed (the public copy) or
  // behind sign-in (a copy with neither flag), an escaped spelling of one counts as one. The coach copy's allow-list
  // takes the raw path only, so an escaped spelling there is a 404 (fail closed).
  const plain = decoded(request.nextUrl.pathname);
  const coachRoute = isCoachRoute(path) || (!coachOnly && plain !== null && isCoachRoute(routePath(plain)));
  if (siteOnly) return coachOnly || coachRoute ? notFound() : NextResponse.next();
  if (!coachRoute) {
    if (!coachOnly) return NextResponse.next();
    // Only a page load or navigation is sent on; a POST to `/` (a server action) has nothing to do there.
    if (path === "/" && (request.method === "GET" || request.method === "HEAD")) return NextResponse.redirect(new URL("/app", request.url));
    return notFound();
  }
  if (path === "/sign-in") return NextResponse.next();
  // Google's return from "Connect Google" arrives without the SameSite=Strict session cookie; the route checks its own
  // signed state cookie instead. Only this exact raw path (no transport form, escape or trailing slash).
  if (request.nextUrl.pathname === GOOGLE_CALLBACK_PATH) return NextResponse.next();
  // The platform's cron sends no session cookie; the route answers only to the CRON_SECRET Bearer header. The same
  // exact raw path only.
  if (request.nextUrl.pathname === COACH_CRON_PATH) return NextResponse.next();
  if (accessFor(request.cookies.get(SESSION_COOKIE)?.value) === "needs-sign-in") {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    // Not Next's build files and image optimizer, the public brand images the pages show, or the metadata files in
    // src/app (served with a cache-busting query, which the matcher does not see).
    "/((?!_next/|brand/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|opengraph-image\\.png$|opengraph-image\\.alt\\.txt$).*)",
  ],
};
