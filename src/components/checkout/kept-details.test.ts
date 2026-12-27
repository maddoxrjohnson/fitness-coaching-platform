import { describe, expect, it } from "vitest";
import { CHECKOUT_SESSION_MS } from "@/lib/billing/checkout-text";
import { CHECKOUT_KEPT, forgetDetails, keepDetails, readDetails, takeDetails } from "./kept-details";

const tab = () => {
  const m = new Map<string, string>();
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  return { m, store: () => s };
};
const WHO = { name: "Avery Test", email: "avery@example.com", phone: "5550100", timezone: "America/Chicago" };
const NOW = Date.parse("2026-12-22T12:00:00Z");

describe("the payment form's kept details", () => {
  it("come back once: reading leaves them, taking removes them", () => {
    const { m, store } = tab();
    keepDetails(WHO, NOW, store);
    expect(readDetails(NOW + 1000, store)).toEqual(WHO);
    expect(takeDetails(NOW + 1000, store)).toEqual(WHO);
    expect(m.size).toBe(0);
    expect(readDetails(NOW + 1000, store)).toEqual({});
  });

  it("never hold the agreement or the way to pay, even handed them", () => {
    const { m, store } = tab();
    keepDetails({ ...WHO, agree: "on", billing: "renew" } as typeof WHO, NOW, store);
    expect(m.get(CHECKOUT_KEPT)).not.toMatch(/agree|billing|renew/);
  });

  it("are gone once Stripe's page can no longer be paid, and when they have no time or one ahead of the clock", () => {
    const { m, store } = tab();
    keepDetails(WHO, NOW, store);
    expect(readDetails(NOW + CHECKOUT_SESSION_MS - 1, store)).toEqual(WHO);
    expect(readDetails(NOW + CHECKOUT_SESSION_MS, store)).toEqual({});
    expect(readDetails(NOW - 1, store)).toEqual({});
    m.set(CHECKOUT_KEPT, JSON.stringify(WHO));
    expect(takeDetails(NOW, store)).toEqual({});
    expect(m.size).toBe(0);
  });

  it("are forgotten on request, which the intake page does under the same key", () => {
    const { m, store } = tab();
    keepDetails(WHO, NOW, store);
    forgetDetails(store);
    expect(m.size).toBe(0);
    expect(CHECKOUT_KEPT).toBe("checkout-form");
  });
});
