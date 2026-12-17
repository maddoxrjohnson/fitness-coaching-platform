import { afterEach, describe, expect, it, vi } from "vitest";
import { databaseUrl } from "./client";

afterEach(() => vi.unstubAllEnvs());

describe("databaseUrl", () => {
  it("refuses to fall back to the demo on the public-only copy", () => {
    vi.stubEnv("SITE_ONLY", "1");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => databaseUrl()).toThrow(/DATABASE_URL is not set/);
  });

  it("uses the real database when the URL is set, site-only or not", () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_ONLY", "1");
    expect(databaseUrl()).toBe("postgres://example.invalid/db");
    vi.stubEnv("SITE_ONLY", "");
    expect(databaseUrl()).toBe("postgres://example.invalid/db");
  });

  it("is the demo without a URL when not site-only", () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("SITE_ONLY", "");
    expect(databaseUrl()).toBeNull();
  });

  it("refuses to fall back to the demo on the coach-only copy, and uses the URL when set", () => {
    vi.stubEnv("SITE_ONLY", "");
    vi.stubEnv("COACH_ONLY", "1");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => databaseUrl()).toThrow(/COACH_ONLY=1 never uses the demo/);
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    expect(databaseUrl()).toBe("postgres://example.invalid/db");
  });

  it("refuses to open anything when both copies' flags are set, URL or not", () => {
    vi.stubEnv("SITE_ONLY", "1");
    vi.stubEnv("COACH_ONLY", "1");
    for (const url of ["", "postgres://example.invalid/db"]) {
      vi.stubEnv("DATABASE_URL", url);
      expect(() => databaseUrl()).toThrow(/both set/);
    }
  });

  it("only turns coach-only on for exactly \"1\"", () => {
    vi.stubEnv("SITE_ONLY", "");
    vi.stubEnv("DATABASE_URL", "");
    for (const off of ["0", "true", "yes", " 1", ""]) {
      vi.stubEnv("COACH_ONLY", off);
      expect(databaseUrl()).toBeNull();
    }
  });
});
