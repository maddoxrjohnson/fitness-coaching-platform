import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { afterEach, describe, expect, it, vi } from "vitest";

// next.config.ts reads its environment once per build, so each case loads it fresh. The demo's settings start unset,
// whatever the shell running the tests has.
async function loadConfig(env: Record<string, string>) {
  // The demo build guard reads every variable, so any forbidden one in the shell is blanked too. The demo settings are
  // blanked before the first load, which runs the guard: a shell carrying the demo flag would otherwise throw here.
  for (const key of ["ALLOW_DEMO_IN_PRODUCTION", "DATABASE_URL", "VERCEL", "VERCEL_ENV"]) vi.stubEnv(key, "");
  vi.resetModules();
  const { DEMO_FORBIDDEN, DEMO_FORBIDDEN_PREFIXES } = await import("../next.config");
  const forbidden = Object.keys(process.env).filter((k) => DEMO_FORBIDDEN.includes(k) || DEMO_FORBIDDEN_PREFIXES.some((p) => k.startsWith(p)));
  const blank = Object.fromEntries(forbidden.map((k) => [k, ""]));
  for (const [key, value] of Object.entries({ ...blank, ...env })) vi.stubEnv(key, value);
  vi.resetModules();
  return (await import("../next.config")).default;
}

async function headersFor(env: Record<string, string>) {
  const rules = await (await loadConfig(env)).headers!();
  expect(rules.map((r) => r.source)).toEqual(["/:path*", "/(intake|checkout/offer)"]);
  return Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const SITE = { COACH_ONLY: "", SITE_ONLY: "1" };
const COACH = { COACH_ONLY: "1", SITE_ONLY: "" };

describe("next.config headers", () => {
  it("sends HSTS with includeSubDomains in production builds only, without preload", async () => {
    expect((await headersFor({ ...SITE, NODE_ENV: "production", VERCEL_ENV: "production" }))["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains",
    );
    expect((await headersFor({ ...SITE, NODE_ENV: "development", VERCEL_ENV: "" }))["Strict-Transport-Security"]).toBeUndefined();
    expect((await headersFor({ ...COACH, NODE_ENV: "production", VERCEL_ENV: "production" }))["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains",
    );
  });

  it("keeps the public site's Production indexable", async () => {
    expect((await headersFor({ ...SITE, NODE_ENV: "production", VERCEL_ENV: "production" }))["X-Robots-Tag"]).toBeUndefined();
    expect((await headersFor({ COACH_ONLY: "", SITE_ONLY: "", NODE_ENV: "development", VERCEL_ENV: "" }))["X-Robots-Tag"]).toBeUndefined();
  });

  it("marks the site's Previews and every coach build noindex", async () => {
    expect((await headersFor({ ...SITE, NODE_ENV: "production", VERCEL_ENV: "preview" }))["X-Robots-Tag"]).toBe("noindex, nofollow");
    for (const VERCEL_ENV of ["production", "preview", ""]) {
      expect((await headersFor({ ...COACH, NODE_ENV: "production", VERCEL_ENV }))["X-Robots-Tag"], VERCEL_ENV).toBe("noindex, nofollow");
    }
  });
});

describe("next.config hosted demo", () => {
  const DEMO = { COACH_ONLY: "", SITE_ONLY: "", NODE_ENV: "production", VERCEL_ENV: "production" };

  it("marks a production build on demo data noindex, with or without the demo flag", async () => {
    for (const ALLOW_DEMO_IN_PRODUCTION of ["1", "", "true"]) {
      expect((await headersFor({ ...DEMO, ALLOW_DEMO_IN_PRODUCTION }))["X-Robots-Tag"], ALLOW_DEMO_IN_PRODUCTION).toBe("noindex, nofollow");
    }
  });

  it("refuses to build the public site with the demo flag", async () => {
    await expect(headersFor({ ...SITE, NODE_ENV: "production", VERCEL_ENV: "production", ALLOW_DEMO_IN_PRODUCTION: "1" })).rejects.toThrow(
      /must not set: SITE_ONLY\./,
    );
  });

  it("agrees with isHostedDemo, which decides the banner, wherever the flag is unset", async () => {
    const cases = [
      DEMO,
      { ...DEMO, NODE_ENV: "development", VERCEL_ENV: "" },
      { ...DEMO, DATABASE_URL: "postgres://db.test/app" },
      { ...SITE, NODE_ENV: "production", VERCEL_ENV: "production" },
    ];
    for (const env of cases) {
      const noindex = (await headersFor(env))["X-Robots-Tag"] !== undefined;
      const { isHostedDemo } = await import("./lib/demo");
      expect(noindex, JSON.stringify(env)).toBe(isHostedDemo());
    }
  });
});

describe("next.config token pages", () => {
  it("sends no Referer from the intake and offer pages only (a later rule wins for the same key)", async () => {
    const rules = await (await loadConfig({ COACH_ONLY: "", SITE_ONLY: "1" })).headers!();
    const last = rules[rules.length - 1];
    expect(last.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    // Next's own matcher for header sources (next start; Vercel compiles the same source to the same paths).
    const match = getPathMatch(last.source);
    for (const path of ["/intake", "/checkout/offer"]) expect(match(path), path).not.toBe(false);
    for (const path of ["/", "/checkout", "/checkout/done", "/ask", "/intakes", "/intake/x", "/checkout/offer/x", "/app"]) {
      expect(match(path), path).toBe(false);
    }
  });
});

describe("next.config images", () => {
  const imagesFor = async (env: Record<string, string>) => (await loadConfig(env)).images;

  it("optimizes only the brand images on the coach copy, so the site's photos are not served there", async () => {
    expect(await imagesFor(COACH)).toEqual({ qualities: [75, 90], localPatterns: [{ pathname: "/brand/**", search: "" }] });
    expect(await imagesFor(SITE)).toEqual({ qualities: [75, 90] });
  });
});

describe("next.config demo build guard", () => {
  // A fictional value: the message must name the variable and never repeat it.
  const FAKE = "sk_test_fake_value_123";
  // Loaded as an ordinary build, so the module's own check on the real environment passes.
  const check = async (env: Record<string, string | undefined>) => (await headersFor({}), (await import("../next.config")).assertDemoBuildEnv(env));
  const PROD = { NODE_ENV: "production" };

  it("throws on the demo flag with a forbidden variable, naming it without its value", async () => {
    for (const NODE_ENV of ["production", "development"]) {
      let message = "";
      try {
        await check({ NODE_ENV, ALLOW_DEMO_IN_PRODUCTION: "1", AUTH_SECRET: FAKE });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, NODE_ENV).toMatch(/must not set: AUTH_SECRET\./);
      expect(message).not.toContain(FAKE);
    }
  });

  it("catches every forbidden prefix and lists them all", async () => {
    const env = { ...PROD, ALLOW_DEMO_IN_PRODUCTION: "1", STRIPE_SECRET_KEY: FAKE, GOOGLE_CLIENT_SECRET: FAKE, BLOB_READ_WRITE_TOKEN: FAKE, PHOTO_STORE: "blob" };
    await expect(check(env)).rejects.toThrow("must not set: BLOB_READ_WRITE_TOKEN, GOOGLE_CLIENT_SECRET, PHOTO_STORE, STRIPE_SECRET_KEY.");
  });

  it("guards a hosted demo built on Vercel without the flag", async () => {
    await expect(check({ ...PROD, VERCEL: "1", CRON_SECRET: FAKE })).rejects.toThrow(/must not set: CRON_SECRET\./);
    await check({ ...PROD, VERCEL: "1", SITE_URL: "https://demo.example" });
  });

  it("throws on each forbidden name and prefix on its own", async () => {
    // Written out, not read from the config, so dropping one there fails here.
    const names = ["DATABASE_URL", "SITE_ONLY", "COACH_ONLY", "PGLITE_DIR", "CRON_SECRET", "AUTH_SECRET", "COACH_PASSWORD_HASH", "COACH_TOTP_SECRET", "INBOX_ENABLED"];
    const prefixed = ["STRIPE_", "GOOGLE_", "BLOB_", "PHOTO_"].map((p) => `${p}ANY`);
    for (const name of [...names, ...prefixed]) {
      await expect(check({ ...PROD, ALLOW_DEMO_IN_PRODUCTION: "1", [name]: FAKE }), name).rejects.toThrow(`must not set: ${name}.`);
    }
  });

  it("takes a local build with Vercel's pulled development settings for a local one", async () => {
    await check({ ...PROD, VERCEL: "1", VERCEL_ENV: "development", AUTH_SECRET: FAKE });
    for (const VERCEL_ENV of ["preview", "production", undefined]) {
      await expect(check({ ...PROD, VERCEL: "1", VERCEL_ENV, AUTH_SECRET: FAKE }), String(VERCEL_ENV)).rejects.toThrow(/AUTH_SECRET/);
    }
  });

  it("leaves a local, CI or export build with no database alone", async () => {
    await check({ ...PROD, STRIPE_SECRET_KEY: FAKE, AUTH_SECRET: FAKE });
    await check({ ...PROD, CI: "1" });
  });

  it("leaves real deployments alone", async () => {
    for (const role of [{ SITE_ONLY: "1" }, { COACH_ONLY: "1" }]) {
      await check({ ...PROD, VERCEL: "1", DATABASE_URL: "postgres://db.test/app", ...role, STRIPE_SECRET_KEY: FAKE, AUTH_SECRET: FAKE });
    }
  });

  it("ignores empty values", async () => {
    await check({ ...PROD, VERCEL: "1", ALLOW_DEMO_IN_PRODUCTION: "1", DATABASE_URL: "", SITE_ONLY: "", COACH_ONLY: "", STRIPE_SECRET_KEY: "", GOOGLE_STORE: undefined });
  });

  it("stops the config from loading at all", async () => {
    await expect(headersFor({ NODE_ENV: "production", COACH_ONLY: "", SITE_ONLY: "", ALLOW_DEMO_IN_PRODUCTION: "1", STRIPE_WEBHOOK_SECRET: FAKE })).rejects.toThrow(
      /STRIPE_WEBHOOK_SECRET/,
    );
  });
});
