import { afterEach, describe, expect, it, vi } from "vitest";
import { portalLoginUrl } from "./portal";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("portalLoginUrl", () => {
  it("is null when unset or blank", () => {
    vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", "");
    expect(portalLoginUrl()).toBeNull();
    vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", "   ");
    expect(portalLoginUrl()).toBeNull();
  });

  it("trims and accepts an https URL", () => {
    vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", "  https://billing.stripe.com/p/login/test_example  ");
    expect(portalLoginUrl()).toBe("https://billing.stripe.com/p/login/test_example");
  });

  it("refuses anything that is not an https URL", () => {
    for (const bad of ["http://billing.stripe.com/p/login/x", "javascript:alert(1)", "billing.stripe.com/p/login/x", "not a url"]) {
      vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", bad);
      expect(portalLoginUrl()).toBeNull();
    }
  });
});
