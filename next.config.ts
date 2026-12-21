import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// No nonce: Next only adds one to dynamically rendered pages, and the prerendered shells (cacheComponents) would lose
// their inline scripts. So inline scripts are allowed (Next's bootstrap, the dashboard's ThemeScript); everything else
// is same-origin only. React needs eval in development only. "Connect Google" on Settings is a form that can be sent
// before hydration, and its action answers with a redirect to Google's consent page, so form-action lists Google. The
// checkout form never submits natively (its button waits for hydration, because the action checks the BotID headers
// only the hydrated page adds), and Next follows its redirect to Stripe Checkout with a plain navigation, which
// form-action does not govern, so Stripe is not listed. BotID's challenge script is a same-origin path Vercel serves
// itself (no withBotId wrapper needed; see src/instrumentation-client.ts), so script-src 'self' covers it.
// Vercel Previews (dev.777training.com) inject the Vercel Toolbar; these are the origins Vercel's docs list for it
// (vercel.com/docs/vercel-toolbar/managing-toolbar, "Using a Content Security Policy"). Production and local get none.
const toolbar = process.env.VERCEL_ENV === "preview";
// isHostedDemo() in src/lib/demo.ts, written out (the config loads as CommonJS): a production build on demo data.
const hostedDemo = isProd && !process.env.DATABASE_URL && process.env.SITE_ONLY !== "1" && process.env.COACH_ONLY !== "1";
const extra = (origins: string) => (toolbar ? ` ${origins}` : "");

// Settings a demo deployment must never have: a real database, a hosted copy's role, sign-in, cron or inbox secrets,
// and any Stripe, Google, Blob or photo store credentials. The demo serves fictional data to anyone, so one of these
// set by mistake could expose or act on real data; the build stops instead. Inlined, as hostedDemo is: Next compiles
// this file on its own (SWC to CommonJS, or Node's type stripping under --experimental-next-config-strip-types, which
// cannot resolve an extensionless import), so it stays self-contained under either. Tested in src/next-config.test.ts.
export const DEMO_FORBIDDEN = ["DATABASE_URL", "SITE_ONLY", "COACH_ONLY", "PGLITE_DIR", "CRON_SECRET", "AUTH_SECRET", "COACH_PASSWORD_HASH", "COACH_TOTP_SECRET", "INBOX_ENABLED"];
export const DEMO_FORBIDDEN_PREFIXES = ["STRIPE_", "GOOGLE_", "BLOB_", "PHOTO_"];

/**
 * Throws, naming the variables but never their values, when a demo deployment's build has any forbidden setting. A
 * demo deployment carries the demo flag, or is a hosted demo built on Vercel; a local, CI or showcase-export build
 * with no database is a demo too, but is never deployed, so it is left alone. `vercel env pull` writes VERCEL=1 with
 * VERCEL_ENV=development into .env.local, which Next loads before this file, so a development VERCEL_ENV is local.
 */
export function assertDemoBuildEnv(env: Record<string, string | undefined>): void {
  const demoData = env.NODE_ENV === "production" && !env.DATABASE_URL && env.SITE_ONLY !== "1" && env.COACH_ONLY !== "1";
  if (env.ALLOW_DEMO_IN_PRODUCTION !== "1" && !(demoData && env.VERCEL === "1" && env.VERCEL_ENV !== "development")) return;
  const found = Object.keys(env)
    .filter((name) => env[name] && (DEMO_FORBIDDEN.includes(name) || DEMO_FORBIDDEN_PREFIXES.some((p) => name.startsWith(p))))
    .sort();
  if (found.length) throw new Error(`A demo deployment must not set: ${found.join(", ")}. Remove them or deploy without the demo.`);
}

assertDemoBuildEnv(process.env);

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}${extra("https://vercel.live")}`,
  `style-src 'self' 'unsafe-inline'${extra("https://vercel.live")}`,
  `img-src 'self' blob: data:${extra("https://vercel.live https://vercel.com")}`,
  `font-src 'self'${extra("https://vercel.live https://assets.vercel.com")}`,
  ...(toolbar ? ["connect-src 'self' https://vercel.live wss://ws-us3.pusher.com", "frame-src 'self' https://vercel.live"] : []),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()",
  },
  { key: "X-Frame-Options", value: "DENY" },
  // Browsers ignore it over plain http, so only production sends it. includeSubDomains: every 777training.com host
  // (apex, www, dev, coach, coach-dev) is on Vercel and HTTPS-only, and there is no wildcard record. Not preloaded.
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
  // Kept out of search results: the coach dashboard (both its domains), every Preview (dev.777training.com) and the
  // hosted demo, a copy of the public site with fictional data (the demo flag alone is enough too). The public site's
  // Production stays indexable.
  ...(process.env.COACH_ONLY === "1" || process.env.VERCEL_ENV === "preview" || process.env.ALLOW_DEMO_IN_PRODUCTION === "1" || hostedDemo
    ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]
    : []),
];

const nextConfig: NextConfig = {
  // No "X-Powered-By: Next.js" on responses.
  poweredByHeader: false,
  // The in-memory demo database is a WASM module; keep it out of the server bundle.
  serverExternalPackages: ["@electric-sql/pglite"],
  // The demo database applies drizzle/*.sql when it starts (src/db/migrate-sql.ts), read from disk at run time, so
  // the trace can't see them: without this, a hosted demo's functions have no drizzle/ folder and every page that
  // reads the database fails. Locally `next start` reads the repo, so only a deploy shows it.
  outputFileTracingIncludes: { "/**": ["./drizzle/*.sql"] },
  cacheComponents: true,
  experimental: {
    // Off: on Vercel a build restored the previous deploy's Turbopack cache and shipped a stylesheet without the CSS
    // the new commit added (the HTML was new, globals.css's new rules were missing). Builds are slower
    // but always fresh; scripts/check-site.sh checks the live stylesheet.
    turbopackFileSystemCacheForBuild: false,
    // Off: "next dev" would write upgrade reminders into the repo's agent instructions for every coding agent to follow.
    // Dependabot's alerts cover security releases, and the private notes alone say what to do next.
    agentUpgrade: false,
  },
  // Dev request logs print the full URL: a photo's URL holds its hash, and an intake link or an offer's pay link its
  // one-time token.
  logging: { incomingRequests: { ignore: [/\/app\/photos\//, /\/intake/, /\/checkout\/offer/] } },
  partialPrefetching: true,
  // The proxy closes public/'s files on the coach copy, but the image optimizer reads them from disk without it, so
  // there it optimizes only the brand images (the public site's photos in public/about: the file path is the proxy's 404,
  // the optimizer answers 400).
  images: {
    // 75 is Next's default; 90 only for the hero training photo, which is already a compressed screenshot and
    // smudges at 75.
    qualities: [75, 90],
    ...(process.env.COACH_ONLY === "1" ? { localPatterns: [{ pathname: "/brand/**", search: "" }] } : {}),
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The intake link and an offer's pay link carry a one-time token in the query, so these pages send no Referer at
      // all (their metadata says so too; the header covers the response before any HTML). A later rule wins for the
      // same key, so this replaces the default above on these two paths only.
      { source: "/(intake|checkout/offer)", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
  // Applications are the first stage of the Pipeline page now.
  async redirects() {
    return [{ source: "/app/applications", destination: "/app/pipeline", permanent: true }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
