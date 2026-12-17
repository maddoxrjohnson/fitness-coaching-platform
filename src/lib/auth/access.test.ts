import { afterEach, describe, expect, it, vi } from "vitest";
import { isDemo } from "../demo";
import { type AccessInputs, accessFor, authConfigured, decideAccess, sessionCookieBase, sessionCookieName } from "./access";
import { base32Encode, hashPassword } from "./crypto";

const ENVS = ["development", "production", "test", undefined];
const BOOLS = [true, false];

function allInputs(siteOnly = false, coachOnly = false): AccessInputs[] {
  const out: AccessInputs[] = [];
  for (const isDemo of BOOLS)
    for (const nodeEnv of ENVS)
      for (const allowDemoInProd of BOOLS)
        for (const authConfigured of BOOLS)
          for (const hasValidSession of BOOLS) out.push({ siteOnly, coachOnly, isDemo, nodeEnv, allowDemoInProd, authConfigured, hasValidSession });
  return out;
}

describe("decideAccess", () => {
  it("never opens real data without a valid session", () => {
    for (const i of allInputs().filter((i) => !i.isDemo)) {
      expect(["open", "signed-in"]).not.toContain(decideAccess({ ...i, hasValidSession: false }));
      expect(decideAccess(i)).not.toBe("open");
    }
  });

  it("fails closed when real data has no sign-in configured, whatever the other flags", () => {
    for (const i of allInputs().filter((i) => !i.isDemo && !i.authConfigured)) {
      expect(decideAccess(i)).toBe("not-configured");
    }
  });

  it("requires sign-in whenever sign-in is configured, demo or not", () => {
    for (const i of allInputs().filter((i) => i.authConfigured)) {
      expect(decideAccess(i)).toBe(i.hasValidSession ? "signed-in" : "needs-sign-in");
    }
  });

  it("opens the demo without sign-in only in development or when opted in for production", () => {
    const base = { siteOnly: false, coachOnly: false, isDemo: true, authConfigured: false, hasValidSession: false };
    expect(decideAccess({ ...base, nodeEnv: "development", allowDemoInProd: false })).toBe("open");
    expect(decideAccess({ ...base, nodeEnv: "test", allowDemoInProd: false })).toBe("open");
    expect(decideAccess({ ...base, nodeEnv: "production", allowDemoInProd: false })).toBe("not-found");
    expect(decideAccess({ ...base, nodeEnv: "production", allowDemoInProd: true })).toBe("open");
  });

  it("ignores a session cookie when sign-in is not configured", () => {
    const base = { siteOnly: false, coachOnly: false, allowDemoInProd: false, authConfigured: false, hasValidSession: true };
    expect(decideAccess({ ...base, isDemo: false, nodeEnv: "production" })).toBe("not-configured");
    expect(decideAccess({ ...base, isDemo: true, nodeEnv: "production" })).toBe("not-found");
  });
});

describe("the public-only copy (SITE_ONLY=1)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is not-found for every combination of the other inputs", () => {
    const all = allInputs(true);
    expect(all).toHaveLength(64);
    for (const i of all) expect(decideAccess(i)).toBe("not-found");
  });

  it("reports sign-in as not configured even when every auth variable is set, and is never the demo", async () => {
    vi.stubEnv("COACH_PASSWORD_HASH", await hashPassword("correct horse battery"));
    vi.stubEnv("COACH_TOTP_SECRET", base32Encode(Buffer.from("12345678901234567890")));
    vi.stubEnv("AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("SITE_ONLY", "");
    expect(authConfigured()).toBe(true);
    expect(isDemo()).toBe(true);
    vi.stubEnv("SITE_ONLY", "1");
    expect(authConfigured()).toBe(false);
    expect(isDemo()).toBe(false);
    expect(accessFor(undefined)).toBe("not-found");
    // Only exactly "1" turns it on.
    for (const off of ["0", "true", "yes", " 1"]) {
      vi.stubEnv("SITE_ONLY", off);
      expect(authConfigured()).toBe(true);
    }
  });
});

describe("the coach-only copy (COACH_ONLY=1)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("always requires sign-in, even for the demo opted in for production, and fails closed without it", () => {
    const all = allInputs(false, true);
    expect(all).toHaveLength(64);
    for (const i of all) {
      const expected = !i.authConfigured ? "not-configured" : i.hasValidSession ? "signed-in" : "needs-sign-in";
      expect(decideAccess(i)).toBe(expected);
    }
  });

  it("is still a 404 when the public-only flag is set too", () => {
    for (const i of allInputs(true, true)) expect(decideAccess(i)).toBe("not-found");
  });

  it("is never the demo, and needs sign-in set up", () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("SITE_ONLY", "");
    vi.stubEnv("ALLOW_DEMO_IN_PRODUCTION", "1");
    vi.stubEnv("COACH_PASSWORD_HASH", "");
    vi.stubEnv("COACH_ONLY", "1");
    expect(isDemo()).toBe(false);
    expect(accessFor(undefined)).toBe("not-configured");
    vi.stubEnv("COACH_ONLY", "true");
    expect(isDemo()).toBe(true);
  });
});

describe("session cookie", () => {
  it("takes the __Host- prefix only when Secure, as the prefix requires", () => {
    expect(sessionCookieName(true)).toBe("__Host-coach_session");
    expect(sessionCookieName(false)).toBe("coach_session");
  });

  it("sets Path=/ and no Domain, which a __Host- cookie needs", () => {
    expect(sessionCookieBase()).toMatchObject({ path: "/", httpOnly: true, sameSite: "strict" });
    expect(sessionCookieBase()).not.toHaveProperty("domain");
  });
});

describe("session cookie in a production build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses the __Host- name together with Secure", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const prod = await import("./access");
    expect(prod.SESSION_COOKIE).toBe("__Host-coach_session");
    expect(prod.sessionCookieOptions()).toMatchObject({ secure: true, path: "/" });
  });
});
