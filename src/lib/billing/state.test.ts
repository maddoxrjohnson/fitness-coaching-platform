import { describe, expect, it } from "vitest";
import { type BillingInput, billingState, billingStateAt, billingStateLabel, endedOrCancelling } from "./state";

const base: BillingInput = { paidThrough: null, billingLapsed: false, plan: null, subscription: null };
const TODAY = "2026-11-15";

describe("billingState", () => {
  it("is none with no payments", () => {
    expect(billingState(base, TODAY)).toEqual({ kind: "none" });
  });

  it("is a payment problem, still retrying, while the current subscription is past due", () => {
    const input: BillingInput = { ...base, billingLapsed: true, plan: "monthly", paidThrough: "2026-12-01", subscription: { status: "past_due", endsOn: null } };
    expect(billingState(input, TODAY)).toEqual({ kind: "payment_problem", retrying: true });
    // Past due counts even if the flag was cleared (a fresh checkout on another subscription would make that one current).
    expect(billingState({ ...input, billingLapsed: false }, TODAY)).toEqual({ kind: "payment_problem", retrying: true });
  });

  it("is a payment problem, no longer retrying, while the current subscription is unpaid", () => {
    const input: BillingInput = { ...base, billingLapsed: true, plan: "monthly", paidThrough: "2026-12-01", subscription: { status: "unpaid", endsOn: null } };
    const state = billingState(input, TODAY);
    expect(state).toEqual({ kind: "payment_problem", retrying: false });
    expect(billingStateLabel(state)).not.toMatch(/retries/);
  });

  it("shows a problem only from the current subscription's row, never from the lapsed flag alone", () => {
    const lapsed: BillingInput = { ...base, billingLapsed: true, plan: "monthly", paidThrough: "2026-12-14" };
    expect(billingState(lapsed, TODAY)).toEqual({ kind: "paid", through: "2026-12-14" });
    // An upfront plan has no current subscription, so an older one's failure never shows.
    expect(billingState({ ...lapsed, plan: "upfront", subscription: { status: "past_due", endsOn: null } }, TODAY)).toEqual({ kind: "paid", through: "2026-12-14" });
    // A newer state wins: active, cancelling, and ended (which beats a stale problem).
    expect(billingState({ ...lapsed, subscription: { status: "active", endsOn: null } }, TODAY)).toEqual({ kind: "paid", through: "2026-12-14" });
    expect(billingState({ ...lapsed, subscription: { status: "cancelling", endsOn: "2026-12-14" } }, TODAY)).toEqual({ kind: "cancelling", endsOn: "2026-12-14" });
    expect(billingState({ ...lapsed, subscription: { status: "ended", endsOn: "2027-01-04" } }, TODAY)).toEqual({ kind: "ended", on: "2026-12-14" });
  });

  it("is paid through the date for an active monthly plan, with or without a subscription row", () => {
    expect(billingState({ ...base, plan: "monthly", paidThrough: "2026-12-14" }, TODAY)).toEqual({ kind: "paid", through: "2026-12-14" });
    const active = { ...base, plan: "monthly" as const, paidThrough: "2026-12-14", subscription: { status: "active" as const, endsOn: null } };
    expect(billingState(active, TODAY)).toEqual({ kind: "paid", through: "2026-12-14" });
  });

  it("is cancelling until the end date, then ended", () => {
    const input: BillingInput = { ...base, plan: "monthly", paidThrough: "2026-12-14", subscription: { status: "cancelling", endsOn: "2026-12-14" } };
    expect(billingState(input, TODAY)).toEqual({ kind: "cancelling", endsOn: "2026-12-14" });
    expect(billingState(input, "2026-12-14")).toEqual({ kind: "cancelling", endsOn: "2026-12-14" });
    expect(billingState(input, "2026-12-15")).toEqual({ kind: "ended", on: "2026-12-14" });
  });

  it("is ended when the subscription has ended, on the earlier of the end date and paid-through", () => {
    const input: BillingInput = { ...base, plan: "monthly", paidThrough: "2026-12-14", subscription: { status: "ended", endsOn: "2026-11-20" } };
    expect(billingState(input, TODAY)).toEqual({ kind: "ended", on: "2026-11-20" });
    // Ended after weeks of failed retries: never later than the last day paid for.
    expect(billingState({ ...input, subscription: { status: "ended", endsOn: "2027-01-04" } }, TODAY)).toEqual({ kind: "ended", on: "2026-12-14" });
    expect(billingState({ ...input, subscription: { status: "ended", endsOn: null } }, TODAY)).toEqual({ kind: "ended", on: "2026-12-14" });
  });

  it("ends an upfront block once paid-through is before today", () => {
    const input: BillingInput = { ...base, plan: "upfront", paidThrough: "2026-11-15" };
    expect(billingState(input, TODAY)).toEqual({ kind: "paid", through: "2026-11-15" });
    expect(billingState(input, "2026-11-16")).toEqual({ kind: "ended", on: "2026-11-15" });
  });

  it("follows the latest payment: an upfront block after an ended subscription is paid", () => {
    const input: BillingInput = { ...base, plan: "upfront", paidThrough: "2027-02-01", subscription: null };
    expect(billingState(input, TODAY)).toEqual({ kind: "paid", through: "2027-02-01" });
  });
});

describe("billingStateAt", () => {
  // 15 Nov 2026, 3:00 AM UTC: still the 14th in Chicago.
  const NOW = new Date("2026-11-15T03:00:00Z");
  const block: BillingInput = { ...base, plan: "upfront", paidThrough: "2026-11-14" };

  it("judges today in the client's zone around midnight", () => {
    expect(billingStateAt(block, NOW, "America/Chicago")).toEqual({ kind: "paid", through: "2026-11-14" });
    expect(billingStateAt(block, NOW, "UTC")).toEqual({ kind: "ended", on: "2026-11-14" });
    // One minute to midnight and midnight in Chicago (CST, UTC-6).
    expect(billingStateAt(block, new Date("2026-11-15T05:59:00Z"), "America/Chicago").kind).toBe("paid");
    expect(billingStateAt(block, new Date("2026-11-15T06:00:00Z"), "America/Chicago").kind).toBe("ended");
  });
});

describe("labels", () => {
  it("names each state", () => {
    expect(billingStateLabel({ kind: "paid", through: "2026-12-14" })).toBe("Paid through Dec 14, 2026.");
    expect(billingStateLabel({ kind: "cancelling", endsOn: "2026-12-14" })).toBe("Cancelling: ends Dec 14, 2026.");
    expect(billingStateLabel({ kind: "ended", on: "2026-12-14" })).toBe("Ended Dec 14, 2026.");
    expect(billingStateLabel({ kind: "ended", on: null })).toBe("Ended.");
    expect(billingStateLabel({ kind: "payment_problem", retrying: true })).toBe("Payment problem: the last renewal failed. Stripe retries it.");
    expect(billingStateLabel({ kind: "payment_problem", retrying: false })).toBe("Payment problem: a renewal failed.");
    expect(endedOrCancelling({ kind: "ended", on: null })).toBe(true);
    expect(endedOrCancelling({ kind: "payment_problem", retrying: true })).toBe(false);
  });
});
