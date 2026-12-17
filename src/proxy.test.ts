import { NextRequest } from "next/server";
// The docs call it unstable_doesProxyMatch; this Next still exports the middleware name.
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "./lib/auth/access";
import { base32Encode, createSessionToken, hashPassword } from "./lib/auth/crypto";
import { config, proxy, routePath } from "./proxy";

let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword("correct horse battery");
});

beforeEach(() => {
  // Real data with sign-in set up, and no session cookie on the requests below.
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("COACH_PASSWORD_HASH", passwordHash);
  vi.stubEnv("COACH_TOTP_SECRET", base32Encode(Buffer.from("12345678901234567890")));
  vi.stubEnv("AUTH_SECRET", "x".repeat(40));
  vi.stubEnv("SITE_ONLY", "");
  vi.stubEnv("COACH_ONLY", "");
});

afterEach(() => vi.unstubAllEnvs());

const at = (path: string, method = "GET", headers: Record<string, string> = {}) => new NextRequest(`http://localhost${path}`, { method, headers });

const PUBLIC = ["/", "/privacy", "/terms", "/checkout", "/checkout/done", "/intake", "/intake?t=abc", "/api/stripe/webhook", "/api/cron/purge", "/nope"];

const isPlain404 = (res: Response) => res.status === 404 && res.headers.get("location") === null && res.headers.get("x-middleware-next") === null;

describe("proxy", () => {
  it("runs on every page, route and transport form, but not on Next's files, the brand images or metadata files", () => {
    const pages = ["/app", "/app/pipeline", "/app/clients/x", "/sign-in", ...PUBLIC, "/Checkout", "/%63heckout", "/app.rsc", "/app/pipeline.segments/_tree.segment.rsc", "/index.rsc", "/file.svg", "/about/stage.jpg", "/robots.txt"];
    for (const url of pages) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
    const files = ["/_next/static/chunks/main.js", "/_next/image?url=%2Fbrand%2Fx.svg&w=64&q=75", "/brand/logo-wordmark-colour.svg", "/favicon.ico", "/icon.svg", "/icon.svg?abc123", "/apple-icon.png", "/opengraph-image.png", "/opengraph-image.alt.txt"];
    for (const url of files) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(false);
  });

  it("takes transport forms back to their page", () => {
    expect(routePath("/app.rsc")).toBe("/app");
    expect(routePath("/app/pipeline.segments/_tree.segment.rsc")).toBe("/app/pipeline");
    expect(routePath("/app.segments/$c$x/__PAGE__.segment")).toBe("/app");
    expect(routePath("/index.rsc")).toBe("/");
    expect(routePath("/index.segments/_tree.segment.rsc")).toBe("/");
    expect(routePath("/sign-in/")).toBe("/sign-in");
    expect(routePath("/")).toBe("/");
    expect(routePath("/checkout.rsc")).toBe("/checkout");
  });

  it("answers a plain 404 on the public-only copy, a POST to /app included", () => {
    vi.stubEnv("SITE_ONLY", "1");
    for (const path of ["/app", "/app/pipeline", "/sign-in"]) {
      const res = proxy(at(path));
      expect(res.status).toBe(404);
      expect(res.headers.get("location")).toBeNull();
    }
    expect(proxy(at("/app", "POST")).status).toBe(404);
  });

  it("closes escaped spellings of the coach routes on the public-only copy, as Next routes on the decoded path", () => {
    vi.stubEnv("SITE_ONLY", "1");
    for (const path of ["/%61pp", "/%61pp/pipeline", "/sign%2Din", "/%61pp.rsc"]) {
      for (const method of ["GET", "POST"]) expect(isPlain404(proxy(at(path, method))), `${method} ${path}`).toBe(true);
    }
    // A bad escape decodes to nothing, so only the raw path counts: a public page stays a public page.
    expect(proxy(at("/privacy%E0")).headers.get("x-middleware-next")).toBe("1");
  });

  it("sends escaped spellings of /app to sign-in without a session, without either flag", () => {
    for (const path of ["/%61pp", "/%61pp/pipeline"]) {
      const res = proxy(at(path));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost/sign-in");
    }
  });

  it("otherwise sends /app to sign-in without a session, and lets /sign-in through", () => {
    for (const path of ["/app", "/app/pipeline"]) {
      const res = proxy(at(path));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost/sign-in");
    }
    const signIn = proxy(at("/sign-in"));
    expect(signIn.status).toBe(200);
    expect(signIn.headers.get("location")).toBeNull();
    expect(signIn.headers.get("x-middleware-next")).toBe("1");
  });

  it("leaves every other path alone without either flag, as before", () => {
    for (const path of PUBLIC) {
      for (const method of ["GET", "POST"]) {
        const res = proxy(at(path, method));
        expect(res.status, path).toBe(200);
        expect(res.headers.get("x-middleware-next")).toBe("1");
      }
    }
  });

  it("lets the public site through on the public-only copy", () => {
    vi.stubEnv("SITE_ONLY", "1");
    for (const path of PUBLIC) expect(proxy(at(path, "POST")).headers.get("x-middleware-next"), path).toBe("1");
    // The About photos in public/.
    expect(proxy(at("/about/stage.jpg")).headers.get("x-middleware-next")).toBe("1");
    for (const path of ["/app.rsc", "/app/pipeline.segments/_tree.segment.rsc", "/sign-in/"]) expect(isPlain404(proxy(at(path))), path).toBe(true);
  });

  it("answers 404 everywhere when both copies' flags are set", () => {
    vi.stubEnv("SITE_ONLY", "1");
    vi.stubEnv("COACH_ONLY", "1");
    for (const path of [...PUBLIC, "/app", "/app/pipeline", "/sign-in"]) {
      for (const method of ["GET", "POST"]) expect(isPlain404(proxy(at(path, method))), `${method} ${path}`).toBe(true);
    }
  });
});

describe("proxy on the coach-only copy", () => {
  beforeEach(() => vi.stubEnv("COACH_ONLY", "1"));

  it("sends / to the app", () => {
    for (const path of ["/", "/index.rsc", "/?x=1"]) {
      const res = proxy(at(path));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost/app");
    }
    expect(proxy(at("/", "HEAD")).status).toBe(307);
  });

  it("answers a plain 404 on every public route and unknown path, GET and POST", () => {
    for (const path of PUBLIC.filter((p) => p !== "/")) {
      for (const method of ["GET", "POST"]) expect(isPlain404(proxy(at(path, method))), `${method} ${path}`).toBe(true);
    }
    // A server action posted to `/` is not sent on to the app.
    expect(isPlain404(proxy(at("/", "POST")))).toBe(true);
  });

  it("closes case, encoded and dot-segment variants of public routes", () => {
    for (const path of ["/Checkout", "/CHECKOUT/done", "/%63heckout", "/intake%2F", "/app/../checkout", "/app/%2e%2e/checkout", "/sign-in/../privacy", "/App", "/APP/pipeline", "/sign-in-x", "/application", "/app.html", "/checkout.rsc", "/checkout.segments/_tree.segment.rsc"]) {
      expect(isPlain404(proxy(at(path))), path).toBe(true);
    }
  });

  it("closes files the matcher does not leave out, like the starter images in public/", () => {
    expect(isPlain404(proxy(at("/file.svg")))).toBe(true);
    expect(isPlain404(proxy(at("/about/stage.jpg")))).toBe(true);
  });

  it("lets sign-in through and sends /app to sign-in without a session, client navigations and prefetches included", () => {
    for (const method of ["GET", "POST"]) expect(proxy(at("/sign-in", method)).headers.get("x-middleware-next")).toBe("1");
    expect(proxy(at("/sign-in.rsc", "GET", { rsc: "1" })).headers.get("x-middleware-next")).toBe("1");
    const navigations = [
      at("/app"),
      at("/app/pipeline", "POST"),
      at("/app/clients/x", "GET", { rsc: "1", "next-router-prefetch": "1" }),
      at("/app/pipeline?_rsc=abc", "GET", { rsc: "1" }),
      at("/app.rsc"),
      at("/app/pipeline.segments/_tree.segment.rsc", "GET", { rsc: "1", "next-router-segment-prefetch": "/_tree" }),
      at("/app/"),
    ];
    for (const req of navigations) {
      const res = proxy(req);
      expect(res.status, req.nextUrl.pathname).toBe(307);
      expect(res.headers.get("location")).toBe("http://localhost/sign-in");
    }
  });

  it("lets a signed-in coach through, client navigations, prefetches and action posts included", () => {
    const cookie = { cookie: `${SESSION_COOKIE}=${createSessionToken("x".repeat(40))}` };
    const requests = [
      at("/app", "GET", cookie),
      at("/app/pipeline", "POST", { ...cookie, "next-action": "abc" }),
      at("/app.rsc", "GET", { ...cookie, rsc: "1" }),
      at("/app/pipeline?_rsc=abc", "GET", { ...cookie, rsc: "1" }),
      at("/app/pipeline.segments/_tree.segment.rsc", "GET", { ...cookie, rsc: "1", "next-router-segment-prefetch": "/_tree" }),
      at("/app/clients/x/checkins/y", "GET", cookie),
    ];
    for (const req of requests) expect(proxy(req).headers.get("x-middleware-next"), req.nextUrl.pathname).toBe("1");
    // A session does not open anything outside the coach app.
    expect(isPlain404(proxy(at("/checkout", "GET", cookie)))).toBe(true);
    expect(isPlain404(proxy(at("/%61pp", "GET", cookie)))).toBe(true);
  });

  it("requires sign-in even for the demo opted in for production", () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("COACH_PASSWORD_HASH", "");
    vi.stubEnv("ALLOW_DEMO_IN_PRODUCTION", "1");
    // Sign-in not configured: the layout answers it, so the proxy passes the request on rather than open the app.
    expect(proxy(at("/app")).headers.get("x-middleware-next")).toBe("1");
  });
});

describe("proxy: Google's callback", () => {
  const CALLBACK = "/app/settings/google/callback";

  it("lets the exact callback path through without a session, its query included", () => {
    for (const coachOnly of ["", "1"]) {
      vi.stubEnv("COACH_ONLY", coachOnly);
      const res = proxy(at(`${CALLBACK}?state=abc&code=fake-code`));
      expect(res.headers.get("x-middleware-next"), coachOnly).toBe("1");
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("still sends its siblings and other spellings of it to sign-in", () => {
    for (const path of ["/app/settings/google", "/app/settings", `${CALLBACK}/`, `${CALLBACK}/x`, `${CALLBACK}.rsc`, "/app/settings/google/callbackx", "/app/settings/google/%63allback"]) {
      const res = proxy(at(path));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location"), path).toBe("http://localhost/sign-in");
    }
  });

  it("is a 404 on the public-only copy", () => {
    vi.stubEnv("SITE_ONLY", "1");
    expect(isPlain404(proxy(at(CALLBACK)))).toBe(true);
  });
});

describe("proxy: the coach cron", () => {
  const CRON = "/api/cron/coach";

  it("lets the exact path through without a session on the coach-only copy, and without either flag", () => {
    for (const coachOnly of ["1", ""]) {
      vi.stubEnv("COACH_ONLY", coachOnly);
      const res = proxy(at(CRON, "GET", { authorization: "Bearer not-checked-here" }));
      expect(res.headers.get("x-middleware-next"), coachOnly).toBe("1");
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("gives other spellings of it no exemption", () => {
    vi.stubEnv("COACH_ONLY", "1");
    // A trailing slash or transport form is still the coach route, so it goes to sign-in; an escaped one is a 404 there.
    for (const path of [`${CRON}/`, `${CRON}.rsc`]) {
      const res = proxy(at(path));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location"), path).toBe("http://localhost/sign-in");
    }
    for (const path of ["/api/cron/%63oach", "/api/cron/Coach", `${CRON}x`, `${CRON}/x`]) expect(isPlain404(proxy(at(path))), path).toBe(true);
    vi.stubEnv("COACH_ONLY", "");
    for (const path of ["/api/cron/%63oach", `${CRON}/`]) expect(proxy(at(path)).headers.get("location"), path).toBe("http://localhost/sign-in");
  });

  it("is a 404 on the public-only copy, escaped spellings included", () => {
    vi.stubEnv("SITE_ONLY", "1");
    for (const path of [CRON, `${CRON}/`, "/api/cron/%63oach"]) expect(isPlain404(proxy(at(path))), path).toBe(true);
  });
});

describe("proxy: the vercel.app aliases", () => {
  const ALIAS = "https://coach-platform-abc123.vercel.app";
  const on = (url: string, method = "GET") => proxy(new NextRequest(url, { method }));
  const copies = [
    { flags: { COACH_ONLY: "1", SITE_ONLY: "" }, env: "COACH_URL", origin: "https://coach.777training.com" },
    { flags: { COACH_ONLY: "", SITE_ONLY: "1" }, env: "SITE_URL", origin: "https://777training.com" },
  ];
  const stub = (vars: Record<string, string>) => {
    for (const [key, value] of Object.entries(vars)) vi.stubEnv(key, value);
  };

  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("COACH_URL", "https://coach.777training.com");
    vi.stubEnv("SITE_URL", "https://777training.com");
  });

  it("sends a Production alias request to the copy's custom domain with a 308, path and query kept", () => {
    for (const { flags, origin } of copies) {
      stub(flags);
      for (const path of ["/", "/app/pipeline?tab=new&x=1", "/privacy", "/nope?a=%20b", "/api/stripe/webhook/", "//evil.example/x"]) {
        for (const method of ["GET", "POST"]) {
          const res = on(`${ALIAS}${path}`, method);
          expect(res.status, `${origin} ${method} ${path}`).toBe(308);
          const location = new URL(res.headers.get("location")!);
          expect(location.origin, path).toBe(origin);
          expect(location.pathname + location.search, path).toBe(path);
        }
      }
    }
  });

  it("redirects a trailing-dot alias, HEAD requests and paths that only look like the crons", () => {
    for (const { flags, origin } of copies) {
      stub(flags);
      expect(on(`https://coach-platform-abc123.vercel.app./privacy`).headers.get("location")).toBe(`${origin}/privacy`);
      expect(on(`${ALIAS}/privacy`, "HEAD").status).toBe(308);
      for (const path of ["/api/cron", "/api/cronx", "/api/cronx/coach"]) expect(on(`${ALIAS}${path}`).status, path).toBe(308);
    }
  });

  it("leaves the deployment's own URL alone (VERCEL_URL)", () => {
    vi.stubEnv("VERCEL_URL", "coach-platform-abc123.vercel.app");
    for (const { flags } of copies) {
      stub(flags);
      expect(on(`${ALIAS}/privacy`).status).not.toBe(308);
      expect(on("https://coach-platform.vercel.app/privacy").status).toBe(308);
    }
  });

  it("takes only the target's origin, and the alias host in any case", () => {
    vi.stubEnv("COACH_URL", "https://coach.777training.com/some/path?q=1");
    stub(copies[0].flags);
    expect(on("https://COACH-PLATFORM.Vercel.App/app?x=1").headers.get("location")).toBe("https://coach.777training.com/app?x=1");
  });

  it("leaves the crons and the exact Stripe webhook path alone", () => {
    for (const { flags } of copies) {
      stub(flags);
      for (const path of ["/api/cron/coach", "/api/cron/purge", "/api/stripe/webhook"]) {
        expect(on(`${ALIAS}${path}`, "POST").headers.get("location"), path).toBeNull();
        expect(on(`${ALIAS}${path}`).status, path).not.toBe(308);
      }
    }
  });

  it("leaves Previews, custom domains and other environments alone", () => {
    for (const { flags, origin } of copies) {
      stub(flags);
      for (const env of ["preview", "development", ""]) {
        vi.stubEnv("VERCEL_ENV", env);
        expect(on(`${ALIAS}/privacy`).status, env).not.toBe(308);
      }
      vi.stubEnv("VERCEL_ENV", "production");
      expect(on(`${origin}/privacy`).status).not.toBe(308);
      expect(on("https://vercel.app.example.com/privacy").status).not.toBe(308);
    }
  });

  it("does not redirect without a valid https target, or with neither or both flags", () => {
    for (const { flags, env } of copies) {
      stub(flags);
      for (const bad of ["", "not a url", "http://coach.777training.com", "ftp://777training.com", "https://other.vercel.app"]) {
        vi.stubEnv(env, bad);
        expect(on(`${ALIAS}/privacy`).status, `${env}=${bad}`).not.toBe(308);
      }
    }
    for (const flags of [{ COACH_ONLY: "", SITE_ONLY: "" }, { COACH_ONLY: "1", SITE_ONLY: "1" }]) {
      stub(flags);
      expect(on(`${ALIAS}/privacy`).status).not.toBe(308);
    }
  });
});
