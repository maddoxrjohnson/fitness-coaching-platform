import { describe, expect, it } from "vitest";
import { PRICING, TERMS, formatPrice, monthsLabel, termSaving, termTotal, validatePricing } from "./pricing";

describe("pricing", () => {
  it("formats whole dollars", () => {
    expect(formatPrice(150)).toBe("$150");
  });
  it("charges each term in full: $150, $420 and $750", () => {
    expect(TERMS.map((t) => termTotal(PRICING, t))).toEqual([150, 420, 750]);
  });
  it("works out what a term saves against the 1 month price, never less than nothing", () => {
    expect(TERMS.map((t) => termSaving(PRICING, t))).toEqual([0, 30, 150]);
    expect(TERMS.map((t) => termSaving({ ...PRICING, perMonth: { 1: 100, 3: 100, 6: 110 } }, t))).toEqual([0, 0, 0]);
  });
  it("names a term", () => {
    expect(TERMS.map(monthsLabel)).toEqual(["1 month", "3 months", "6 months"]);
  });
});

describe("validatePricing", () => {
  it("accepts whole dollars, with or without a dollar sign", () => {
    const r = validatePricing({ 1: "$160", 3: "130", 6: " 130 " });
    expect(r).toEqual({ ok: true, value: { currency: "USD", perMonth: { 1: 160, 3: 130, 6: 130 } } });
  });
  it("rejects blanks, decimals, zero and huge prices, each on its own field", () => {
    for (const bad of ["", "12.50", "0", "-5", "abc", "10001", "1e3", undefined, null]) {
      expect(validatePricing({ 1: "150", 3: bad, 6: "125" }), String(bad)).toEqual({ ok: false, errors: { 3: expect.stringMatching(/^Enter a whole price/) } });
    }
    expect(validatePricing({})).toEqual({ ok: false, errors: { 1: expect.any(String), 3: expect.any(String), 6: expect.any(String) } });
  });
  it("rejects a longer term that costs more per month than a shorter one", () => {
    expect(validatePricing({ 1: "100", 3: "120", 6: "90" })).toEqual({ ok: false, errors: { 3: "3 months should not cost more per month than 1 month." } });
    expect(validatePricing({ 1: "150", 3: "120", 6: "121" })).toEqual({ ok: false, errors: { 6: "6 months should not cost more per month than 3 months." } });
    // With the middle one unreadable, the longest is still checked against the shortest.
    expect(validatePricing({ 1: "100", 3: "x", 6: "120" })).toEqual({ ok: false, errors: { 3: expect.any(String), 6: "6 months should not cost more per month than 1 month." } });
  });
});
