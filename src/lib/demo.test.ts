import { afterEach, describe, expect, it, vi } from "vitest";
import { isHostedDemo } from "./demo";

afterEach(() => vi.unstubAllEnvs());

type Env = { NODE_ENV?: string; DATABASE_URL?: string; SITE_ONLY?: string; COACH_ONLY?: string; ALLOW_DEMO_IN_PRODUCTION?: string };

function env(e: Env) {
  for (const key of ["DATABASE_URL", "SITE_ONLY", "COACH_ONLY", "ALLOW_DEMO_IN_PRODUCTION"] as const) vi.stubEnv(key, e[key] ?? "");
  vi.stubEnv("NODE_ENV", e.NODE_ENV ?? "production");
}

describe("isHostedDemo", () => {
  it("is a production build on demo data, whatever the demo flag says", () => {
    for (const ALLOW_DEMO_IN_PRODUCTION of ["1", "", "true"]) {
      env({ ALLOW_DEMO_IN_PRODUCTION });
      expect(isHostedDemo(), ALLOW_DEMO_IN_PRODUCTION).toBe(true);
    }
  });

  it("is not the local demo in development, even with the flag", () => {
    env({ NODE_ENV: "development", ALLOW_DEMO_IN_PRODUCTION: "1" });
    expect(isHostedDemo()).toBe(false);
  });

  it("is never a copy with a real database or either hosted role, even with the flag", () => {
    for (const e of [{ DATABASE_URL: "postgres://db.test/app" }, { SITE_ONLY: "1" }, { COACH_ONLY: "1" }]) {
      env({ ...e, ALLOW_DEMO_IN_PRODUCTION: "1" });
      expect(isHostedDemo(), JSON.stringify(e)).toBe(false);
    }
  });
});
