import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import RootLayout from "./layout";

// next/font needs Next's compiler; the layout only uses the generated class names.
vi.mock("next/font/google", () => ({ Exo_2: () => ({ variable: "font-exo2" }), Rubik: () => ({ variable: "font-rubik" }) }));

vi.mock("@/components/site/SiteAnalytics", () => ({ default: () => <i id="analytics-stub" /> }));

afterEach(() => vi.unstubAllEnvs());

function render(env: Partial<Record<string, string>>) {
  for (const key of ["DATABASE_URL", "SITE_ONLY", "COACH_ONLY", "ALLOW_DEMO_IN_PRODUCTION", "VERCEL_ENV"]) vi.stubEnv(key, env[key] ?? "");
  vi.stubEnv("NODE_ENV", env.NODE_ENV ?? "production");
  return renderToStaticMarkup(RootLayout({ children: <main>page</main>, params: Promise.resolve({}) }));
}

describe("RootLayout's demo notice", () => {
  it("names the live site above every page of the hosted demo", () => {
    const html = render({ ALLOW_DEMO_IN_PRODUCTION: "1" });
    expect(html).toContain('<aside class="demo-banner surface-panel" aria-label="Demo notice">');
    expect(html).toContain('The live site is <a href="https://777training.com">777training.com</a>.');
    expect(html.indexOf("demo-banner")).toBeLessThan(html.indexOf("<main>"));
  });

  it("is absent from the local demo and from the real copies", () => {
    for (const env of [
      { NODE_ENV: "development" },
      { SITE_ONLY: "1", DATABASE_URL: "postgres://db.test/app", ALLOW_DEMO_IN_PRODUCTION: "1" },
      { COACH_ONLY: "1", DATABASE_URL: "postgres://db.test/app" },
    ]) {
      expect(render(env), JSON.stringify(env)).not.toContain("demo-banner");
    }
  });
});

describe("RootLayout's analytics", () => {
  const site = { SITE_ONLY: "1", DATABASE_URL: "postgres://db.test/app" };

  it("renders on the public site's Vercel Production and Preview", () => {
    // The package's component is a client component that needs the router; the layout only decides whether to render it.
    for (const VERCEL_ENV of ["production", "preview"]) {
      expect(render({ ...site, VERCEL_ENV }), VERCEL_ENV).toContain("analytics-stub");
    }
  });

  it("is absent from a local run, the coach app, both flags together and every demo", () => {
    for (const env of [
      { ...site, VERCEL_ENV: "development" },
      { ...site },
      { COACH_ONLY: "1", DATABASE_URL: "postgres://db.test/app", VERCEL_ENV: "production" },
      { ...site, COACH_ONLY: "1", VERCEL_ENV: "production" },
      { ALLOW_DEMO_IN_PRODUCTION: "1", VERCEL_ENV: "production" },
      { VERCEL_ENV: "preview" },
      { NODE_ENV: "development", VERCEL_ENV: "development" },
    ]) {
      expect(render(env), JSON.stringify(env)).not.toContain("analytics-stub");
    }
  });
});
