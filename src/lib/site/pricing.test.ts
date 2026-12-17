import { describe, expect, it } from "vitest";
import { PRICING, formatPrice, upfrontSummary, validatePricing } from "./pricing";

describe("pricing", () => {
  it("formats whole dollars", () => {
    expect(formatPrice(150)).toBe("$150");
  });
  it("works out the upfront total and saving", () => {
    expect(upfrontSummary(PRICING)).toEqual({ total: 375, saved: 75 });
  });
});

describe("validatePricing", () => {
  it("accepts whole dollars, with or without a dollar sign", () => {
    const r = validatePricing({ monthly: "$160", upfront: "130", minMonths: "6" });
    expect(r).toEqual({ ok: true, value: { currency: "USD", monthly: { perMonth: 160 }, upfront: { perMonth: 130, minMonths: 6 } } });
  });
  it("rejects blanks, decimals, zero and huge prices", () => {
    for (const bad of ["", "12.50", "0", "-5", "abc", "10001", "1e3"]) {
      const r = validatePricing({ monthly: bad, upfront: "100", minMonths: "3" });
      expect(r.ok, bad).toBe(false);
    }
  });
  it("rejects an upfront price above the monthly one", () => {
    const r = validatePricing({ monthly: "100", upfront: "120", minMonths: "3" });
    expect(r).toMatchObject({ ok: false, errors: { upfront: expect.any(String) } });
  });
  it("limits the minimum months", () => {
    expect(validatePricing({ monthly: "150", upfront: "125", minMonths: "1" }).ok).toBe(false);
    expect(validatePricing({ monthly: "150", upfront: "125", minMonths: "25" }).ok).toBe(false);
  });
});
