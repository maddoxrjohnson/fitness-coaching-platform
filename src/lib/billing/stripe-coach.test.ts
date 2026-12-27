import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every client made in this file has its customers.retrieve and paymentIntents.retrieve replaced, so no request leaves the test.
const retrieve = vi.hoisted(() => vi.fn());
const retrievePayment = vi.hoisted(() => vi.fn());
vi.mock("stripe", async (importOriginal) => {
  const Real = ((await importOriginal()) as { default: typeof Stripe }).default;
  class Fake extends Real {
    constructor(...args: ConstructorParameters<typeof Real>) {
      super(...args);
      (this.customers as unknown as { retrieve: typeof retrieve }).retrieve = retrieve;
      (this.paymentIntents as unknown as { retrieve: typeof retrievePayment }).retrieve = retrievePayment;
    }
  }
  return { default: Fake };
});

const { coachStripe, expireSession, getStripe, paymentCustomer } = await import("./stripe");

const missing = () => Stripe.errors.StripeError.generate({ type: "invalid_request_error", code: "resource_missing", message: "No such customer" });

beforeEach(() => {
  vi.stubEnv("STRIPE_COACH_KEY", "rk_test_placeholder"); // gitleaks:allow (fake key prefix)
  retrieve.mockReset();
  retrievePayment.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

// This one call decides whether a linked customer may be replaced, so a key mix-up (resource_missing) must never count.
describe("coachStripe().customerDeleted", () => {
  it("is true only for Stripe's deleted-customer stub", async () => {
    retrieve.mockResolvedValueOnce({ id: "cus_Gone", object: "customer", deleted: true });
    expect(await coachStripe().customerDeleted("cus_Gone")).toBe(true);
    retrieve.mockResolvedValueOnce({ id: "cus_Live", object: "customer", email: "a@example.com" });
    expect(await coachStripe().customerDeleted("cus_Live")).toBe(false);
    expect(retrieve).toHaveBeenCalledWith("cus_Gone");
  });

  it("is false for a customer Stripe never had", async () => {
    retrieve.mockRejectedValueOnce(missing());
    expect(await coachStripe().customerDeleted("cus_Never")).toBe(false);
  });

  it("throws any other Stripe error", async () => {
    retrieve.mockRejectedValueOnce(Stripe.errors.StripeError.generate({ type: "api_error", message: "down" }));
    await expect(coachStripe().customerDeleted("cus_X")).rejects.toBeInstanceOf(Stripe.errors.StripeError);
  });
});

describe("paymentCustomer", () => {
  it("gives the payment's customer, sent as an id or whole, in one short try", async () => {
    retrievePayment.mockResolvedValueOnce({ id: "pi_1", customer: "cus_1" }).mockResolvedValueOnce({ id: "pi_1", customer: { id: "cus_1", object: "customer" } });
    expect(await paymentCustomer("pi_1")).toBe("cus_1");
    expect(await paymentCustomer("pi_1")).toBe("cus_1");
    expect(retrievePayment).toHaveBeenCalledWith("pi_1", {}, { timeout: 4000, maxNetworkRetries: 0 });
  });

  it("is null for a guest's payment and for one Stripe does not have, and passes any other failure on", async () => {
    retrievePayment.mockResolvedValueOnce({ id: "pi_1", customer: null }).mockRejectedValueOnce(missing());
    expect(await paymentCustomer("pi_1")).toBeNull();
    expect(await paymentCustomer("pi_never")).toBeNull();
    const down = Stripe.errors.StripeError.generate({ type: "api_error", message: "down" });
    retrievePayment.mockRejectedValueOnce(down);
    await expect(paymentCustomer("pi_1")).rejects.toBe(down);
  });
});

describe("expireSession", () => {
  it("closes the session, leaves one Stripe will not close, and passes any other failure on", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_placeholder"); // gitleaks:allow (fake key prefix)
    const expire = vi.spyOn(getStripe().checkout.sessions, "expire");
    expire.mockResolvedValueOnce({} as never);
    await expireSession("cs_open");
    // Short and not retried: the visitor is waiting.
    expect(expire).toHaveBeenCalledWith("cs_open", {}, { timeout: 4000, maxNetworkRetries: 0 });
    expire.mockRejectedValueOnce(new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", statusCode: 400, message: "Only Checkout Sessions with a status in [open] can be expired" } as never));
    await expect(expireSession("cs_paid")).resolves.toBeUndefined();
    const down = new Stripe.errors.StripeConnectionError({ type: "api_error", message: "down" } as never);
    expire.mockRejectedValueOnce(down);
    await expect(expireSession("cs_open")).rejects.toBe(down);
    expire.mockRestore();
  });
});
