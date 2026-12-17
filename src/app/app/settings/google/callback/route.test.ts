import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newOAuthState, OAUTH_COOKIE, signOAuthState } from "@/lib/google/oauth-state";
import { GET } from "./route";

// `connection()` needs Next's request scope, which a test has not; everything else in next/server is the real one.
vi.mock("next/server", async (real) => ({ ...(await real<typeof import("next/server")>()), connection: async () => {} }));

// Made-up values only. Paths that reach the database or Google are covered in src/lib/google/connect.test.ts.
const SECRET = "x".repeat(40);
const at = (query: string, cookie?: string) =>
  new NextRequest(`http://localhost/app/settings/google/callback${query}`, { headers: cookie ? { cookie: `${OAUTH_COOKIE}=${cookie}` } : {} });

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("SITE_ONLY", "");
  vi.stubEnv("COACH_ONLY", "");
  vi.stubEnv("GOOGLE_STORE", "db");
});

afterEach(() => vi.unstubAllEnvs());

describe("Google callback route", () => {
  it("is a 404 in disk mode, the demo and the public-only copy", async () => {
    for (const env of [{ GOOGLE_STORE: "" }, { DATABASE_URL: "" }, { SITE_ONLY: "1" }, { GOOGLE_STORE: "bogus" }]) {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      const res = await GET(at("?state=a&code=b"));
      expect(res.status, JSON.stringify(env)).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_ONLY", "");
      vi.stubEnv("GOOGLE_STORE", "db");
    }
  });

  it("answers a missing state cookie with a page to Settings, deleting the cookie with its own attributes", async () => {
    const res = await GET(at("?state=a&code=b"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("/app/settings?google=expired_state#google");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(new RegExp(`^${OAUTH_COOKIE}=;`));
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    // Secure only in production builds, as the session cookie.
    expect(/Secure/i.test(cookie)).toBe(process.env.NODE_ENV === "production");
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("keeps a valid cookie when the state does not match", async () => {
    const valid = signOAuthState(newOAuthState(), SECRET);
    const res = await GET(at("?state=not-the-one&code=b", valid));
    expect(await res.text()).toContain("google=expired_state");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
