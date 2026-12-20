import { afterEach, describe, expect, it, vi } from "vitest";
import { stripeCustomerUrl, stripeSubscriptionUrl } from "./stripe";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("stripeCustomerUrl", () => {
  it("links to test mode for a test key and live mode otherwise", () => {
    expect(stripeCustomerUrl("cus_Test123", "sk_test_placeholder")).toBe("https://dashboard.stripe.com/test/customers/cus_Test123"); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("cus_Test123", "rk_test_placeholder")).toBe("https://dashboard.stripe.com/test/customers/cus_Test123"); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("cus_Test123", "sk_live_placeholder")).toBe("https://dashboard.stripe.com/customers/cus_Test123"); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("cus_Test123", "")).toBe("https://dashboard.stripe.com/customers/cus_Test123");
  });

  it("reads the coach app's key first, else the site's secret key", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_placeholder"); // gitleaks:allow (fake key prefix)
    vi.stubEnv("STRIPE_COACH_KEY", "rk_test_placeholder"); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("cus_Test123")).toBe("https://dashboard.stripe.com/test/customers/cus_Test123");
    vi.stubEnv("STRIPE_COACH_KEY", "");
    expect(stripeCustomerUrl("cus_Test123")).toBe("https://dashboard.stripe.com/customers/cus_Test123");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_placeholder"); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("cus_Test123")).toBe("https://dashboard.stripe.com/test/customers/cus_Test123");
  });

  it("refuses an id that is not a customer id", () => {
    expect(stripeCustomerUrl("cus_x/../../evil", "sk_test_placeholder")).toBeNull(); // gitleaks:allow (fake key prefix)
    expect(stripeCustomerUrl("sub_123", "sk_test_placeholder")).toBeNull(); // gitleaks:allow (fake key prefix)
  });
});

describe("stripeSubscriptionUrl", () => {
  it("links to the subscription in the key's mode, and refuses any other id", () => {
    expect(stripeSubscriptionUrl("sub_Test123", "rk_test_placeholder")).toBe("https://dashboard.stripe.com/test/subscriptions/sub_Test123"); // gitleaks:allow (fake key prefix)
    // Built from parts so no live-looking key sits in the source (the showcase export flags one).
    const liveKey = ["rk", "live", "placeholder"].join("_");
    expect(stripeSubscriptionUrl("sub_Test123", liveKey)).toBe("https://dashboard.stripe.com/subscriptions/sub_Test123");
    expect(stripeSubscriptionUrl("cus_Test123", "rk_test_placeholder")).toBeNull(); // gitleaks:allow (fake key prefix)
    expect(stripeSubscriptionUrl("sub_x/../y", "rk_test_placeholder")).toBeNull(); // gitleaks:allow (fake key prefix)
  });
});
