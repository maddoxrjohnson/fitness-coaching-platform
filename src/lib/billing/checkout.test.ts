import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { hashIntakeToken } from "../intake/token";
import { PRICING, type Pricing } from "../site/pricing";
import { savePricing } from "../site/pricing-store";
import { type CheckoutInput, type CreateSession, choosePlan, countUnpaidCheckouts, hasCents, offerSessionParams, OPEN_CHECKOUT_TTL_MS, PENDING_CHECKOUT_TTL_MS, purgeUnpaidCheckouts, sessionParams, siteOrigin, startCheckout, validateCheckout } from "./checkout";

// Fictional payers only: example.com addresses and 555 numbers.
const FORM = { name: "  Avery   Test ", email: "Avery@Example.com", phone: "(555) 555-0100", timezone: "america/chicago", agree: "on", plan: "monthly", months: "1" };

const SAVED: Pricing = { currency: "USD", monthly: { perMonth: 200 }, upfront: { perMonth: 160, minMonths: 4 } };

describe("choosePlan", () => {
  it("prices monthly at the monthly rate, and upfront at the minimum and twice it", () => {
    expect(choosePlan(SAVED, "monthly", "1")).toEqual({ plan: "monthly", months: 1, amountCents: 20000, perMonthCents: 20000, currency: "USD" });
    expect(choosePlan(SAVED, "upfront", "4")).toMatchObject({ plan: "upfront", months: 4, amountCents: 64000, perMonthCents: 16000 });
    expect(choosePlan(SAVED, "upfront", "8")).toMatchObject({ months: 8, amountCents: 128000 });
  });

  it("refuses plans and lengths not on offer", () => {
    for (const [plan, months] of [
      ["monthly", "3"],
      ["monthly", "0"],
      ["upfront", "1"],
      ["upfront", "3"],
      ["upfront", "6"],
      ["upfront", "12"],
      ["upfront", "4.0"],
      ["yearly", "1"],
      [undefined, undefined],
      ["upfront", ["4"]],
    ]) {
      expect(choosePlan(SAVED, plan, months)).toBeNull();
    }
  });
});

describe("validateCheckout", () => {
  it("tidies the details and prices the plan on the server", () => {
    const r = validateCheckout(FORM, PRICING);
    expect(r).toEqual({
      ok: true,
      value: { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", plan: "monthly", months: 1, amountCents: 15000, perMonthCents: 15000, currency: "USD" },
    });
  });

  it("drops control characters, which the database refuses", () => {
    const r = validateCheckout({ ...FORM, name: "Avery\u0000 Test\u0007", phone: "(555) 555-0100\u0000" }, PRICING);
    expect(r.ok && [r.value.name, r.value.phone]).toEqual(["Avery Test", "(555) 555-0100"]);
    expect(validateCheckout({ ...FORM, name: "\u0000" }, PRICING)).toMatchObject({ ok: false, errors: { name: "Enter your name." } });
  });

  it("ignores any price the form sends", () => {
    const r = validateCheckout({ ...FORM, amountCents: "1", price: "1" }, PRICING);
    expect(r.ok && r.value.amountCents).toBe(15000);
  });

  it("needs the 18-or-over tick", () => {
    expect(validateCheckout({ ...FORM, agree: "" }, PRICING)).toEqual({ ok: false, errors: { agree: expect.any(String) } });
  });

  it("refuses a bad name, email, phone and time zone", () => {
    const r = validateCheckout({ name: "", email: "nope", phone: "12", timezone: "EST", agree: "on", plan: "monthly", months: "1" }, PRICING);
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(["email", "name", "phone", "timezone"]);
  });

  it("refuses a plan or month count not on offer", () => {
    expect(validateCheckout({ ...FORM, plan: "upfront", months: "5" }, PRICING)).toEqual({ ok: false, errors: { plan: expect.any(String) } });
    expect(validateCheckout({ ...FORM, plan: "monthly", months: "3" }, PRICING)).toEqual({ ok: false, errors: { plan: expect.any(String) } });
  });
});

const input = (over: Partial<CheckoutInput> = {}): CheckoutInput => ({
  name: "Avery Test",
  email: "avery@example.com",
  phone: "(555) 555-0100",
  timezone: "America/Chicago",
  plan: "monthly",
  months: 1,
  amountCents: 15000,
  perMonthCents: 15000,
  currency: "USD",
  ...over,
});

// A made-up intake link token (32 bytes, base64url).
const TOKEN = "A".repeat(43);
const NOW = new Date("2026-12-18T12:00:00.900Z");

describe("sessionParams", () => {
  it("makes monthly a subscription with a monthly recurring price", () => {
    expect(sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW)).toEqual({
      mode: "subscription",
      customer_email: "avery@example.com",
      client_reference_id: "chk-1",
      allow_promotion_codes: true,
      success_url: `https://site.example/intake?t=${TOKEN}`,
      cancel_url: "https://site.example/#pricing",
      expires_at: Date.parse("2026-12-18T12:35:00Z") / 1000,
      subscription_data: { metadata: { checkoutId: "chk-1" } },
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 15000, recurring: { interval: "month" }, product_data: { name: "Coaching, month to month" } } }],
    });
  });

  it("leaves a waitlist offer's session Stripe's own 24 hours, as it holds its spot", () => {
    expect(offerSessionParams("chk-1", input(), "https://site.example", TOKEN)).not.toHaveProperty("expires_at");
  });

  it("makes upfront one payment for the block, with a Stripe customer", () => {
    const p = sessionParams("chk-2", input({ plan: "upfront", months: 6, amountCents: 75000, perMonthCents: 12500 }), "https://site.example", TOKEN, NOW);
    expect(p).toMatchObject({ mode: "payment", customer_creation: "always", client_reference_id: "chk-2", allow_promotion_codes: true });
    expect(p.line_items).toEqual([{ quantity: 1, price_data: { currency: "usd", unit_amount: 75000, product_data: { name: "Coaching, 6 months paid upfront" } } }]);
    expect(p).not.toHaveProperty("line_items.0.price_data.recurring");
  });

  it("lists no payment methods, so the ones turned on in the Stripe Dashboard apply", () => {
    for (const p of [sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW), sessionParams("chk-2", input({ plan: "upfront", months: 3, amountCents: 37500 }), "https://site.example", TOKEN, NOW)]) {
      expect(p).not.toHaveProperty("allowed_payment_method_types");
      expect(p).not.toHaveProperty("payment_method_types");
    }
  });

  it("never passes an existing customer, so a payer cannot see someone else's saved cards", () => {
    expect(sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW)).not.toHaveProperty("customer");
    expect(sessionParams("chk-2", input({ plan: "upfront", months: 3, amountCents: 37500 }), "https://site.example", TOKEN, NOW)).not.toHaveProperty("customer");
  });
});

describe("hasCents", () => {
  it("accepts currencies with 2 decimal places and refuses others and nonsense", () => {
    expect(hasCents("USD")).toBe(true);
    expect(hasCents("eur")).toBe(true);
    expect(hasCents("JPY")).toBe(false);
    expect(hasCents("KWD")).toBe(false);
    expect(hasCents("not a currency")).toBe(false);
  });
});

describe("siteOrigin", () => {
  it("prefers SITE_URL, and otherwise uses the request's host", () => {
    const h = new Headers({ host: "evil.example" });
    expect(siteOrigin("https://site.example/some/path", h)).toBe("https://site.example");
    expect(siteOrigin(undefined, new Headers({ host: "localhost:3000" }))).toBe("http://localhost:3000");
    expect(siteOrigin(undefined, new Headers({ host: "site.example" }))).toBe("https://site.example");
    expect(siteOrigin(undefined, new Headers({ "x-forwarded-host": "site.example", "x-forwarded-proto": "https" }))).toBe("https://site.example");
    expect(siteOrigin(undefined, new Headers({ host: "bad host/x" }))).toBeNull();
    expect(siteOrigin("not a url", h)).toBeNull();
  });
});

describe("startCheckout", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const noExpire = async () => {};

  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
  });

  beforeEach(async () => {
    await db.delete(schema.checkouts);
    await db.delete(schema.siteSettings);
  });

  it("saves the checkout, hands the fake Stripe its params and stores the session id", async () => {
    const calls: Parameters<CreateSession>[] = [];
    const fake: CreateSession = async (params, options) => {
      calls.push([params, options]);
      return { id: "cs_test_fake", url: "https://checkout.stripe.example/c/pay/cs_test_fake" };
    };
    const r = await startCheckout(db, input(), "https://site.example", fake, noExpire, NOW);
    expect(r).toEqual({ ok: true, url: "https://checkout.stripe.example/c/pay/cs_test_fake" });
    const [row] = await db.select().from(schema.checkouts);
    expect(row).toMatchObject({ email: "avery@example.com", plan: "monthly", months: 1, amountCents: 15000, currency: "USD", status: "open", stripeSessionId: "cs_test_fake" });
    expect(calls).toHaveLength(1);
    // Stripe returns the payer to their intake link; only the token's hash is kept.
    const token = new URL(String(calls[0][0].success_url)).searchParams.get("t");
    expect(row.intakeTokenHash).toBe(hashIntakeToken(token));
    expect(calls[0][0]).toEqual(sessionParams(row.id, input(), "https://site.example", token ?? "", NOW));
    expect(calls[0][1]).toEqual({ idempotencyKey: `checkout-${row.id}` });
  });

  it("prices from the saved pricing end to end", async () => {
    await savePricing(db, SAVED);
    const { getPricing } = await import("../site/pricing-store");
    const checked = validateCheckout({ ...FORM, plan: "upfront", months: "8" }, await getPricing(db));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    let sent: number | null | undefined;
    await startCheckout(db, checked.value, "https://site.example", async (params) => {
      sent = params.line_items?.[0].price_data?.unit_amount;
      return { id: "cs_test_saved", url: "https://checkout.stripe.example/x" };
    }, noExpire);
    expect(sent).toBe(160 * 8 * 100);
  });

  it("deletes the row when Stripe gives no page", async () => {
    expect(await startCheckout(db, input(), "https://site.example", async () => ({ id: "cs_x", url: null }), noExpire)).toEqual({ ok: false });
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
  });

  it("deletes the row and passes the error on when Stripe throws", async () => {
    const boom = new Error("stripe down");
    await expect(startCheckout(db, input(), "https://site.example", async () => { throw boom; }, noExpire)).rejects.toBe(boom);
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
  });

  it("first deletes open checkouts older than 48 hours, and keeps paid ones and newer open ones", async () => {
    const now = new Date("2026-11-15T12:00:00Z");
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000);
    const values = { ...input(), stripeSessionId: null };
    const [stale] = await db.insert(schema.checkouts).values({ ...values, createdAt: hoursAgo(49) }).returning();
    const [recent] = await db.insert(schema.checkouts).values({ ...values, createdAt: hoursAgo(47), stripeSessionId: "cs_recent" }).returning();
    const [paid] = await db.insert(schema.checkouts).values({ ...values, createdAt: hoursAgo(500), status: "paid", stripeSessionId: "cs_paid" }).returning();
    await startCheckout(db, input(), "https://site.example", async () => ({ id: "cs_new", url: "https://checkout.stripe.example/x" }), noExpire, now);
    const ids = (await db.select().from(schema.checkouts)).map((r) => r.id);
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain(stale.id);
    expect(ids).toEqual(expect.arrayContaining([recent.id, paid.id]));
  });

  it("deletes pending checkouts only after 30 days, and still deletes old open ones", async () => {
    const now = new Date("2026-11-15T12:00:00Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const day = 24 * 60 * 60 * 1000;
    const values = { ...input(), stripeSessionId: null };
    const [freshPending] = await db.insert(schema.checkouts).values({ ...values, createdAt: ago(29 * day), status: "pending", stripeSessionId: "cs_p1" }).returning();
    const [oldPending] = await db.insert(schema.checkouts).values({ ...values, createdAt: ago(PENDING_CHECKOUT_TTL_MS + 1000), status: "pending", stripeSessionId: "cs_p2" }).returning();
    const [oldOpen] = await db.insert(schema.checkouts).values({ ...values, createdAt: ago(3 * day) }).returning();
    await startCheckout(db, input(), "https://site.example", async () => ({ id: "cs_new", url: "https://checkout.stripe.example/x" }), noExpire, now);
    const ids = (await db.select().from(schema.checkouts)).map((r) => r.id);
    expect(ids).toHaveLength(2);
    expect(ids).toContain(freshPending.id);
    expect(ids).not.toContain(oldPending.id);
    expect(ids).not.toContain(oldOpen.id);
  });

  describe("closing the payment pages the same email opened before", () => {
    const start = (id: string, expire: (id: string) => Promise<void>) =>
      startCheckout(db, input(), "https://site.example", async () => ({ id, url: `https://checkout.stripe.example/${id}` }), expire);
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

    it("closes the earlier open ones, whatever the email's capitals, and nothing else", async () => {
      const row = (stripeSessionId: string | null, over: Partial<typeof schema.checkouts.$inferInsert> = {}) => ({ ...input(), stripeSessionId, createdAt: ago(5), ...over });
      await db.insert(schema.checkouts).values([
        row("cs_mine"),
        row("cs_capitals", { email: "AVERY@example.com", createdAt: ago(9) }),
        row(null),
        row("cs_paid", { status: "paid" }),
        row("cs_pending", { status: "pending" }),
        row("cs_offer", { status: "waitlist", waitlistedAt: ago(60) }),
        row("cs_someone_else", { email: "other@example.com" }),
        row("cs_newer", { createdAt: new Date(Date.now() + 60_000) }),
      ]);
      const closed: string[] = [];
      expect(await start("cs_new", async (id) => void closed.push(id))).toMatchObject({ ok: true });
      expect(closed).toEqual(["cs_mine", "cs_capitals"]);
    });

    it("still opens the new page when Stripe cannot close an old one", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await start("cs_1", noExpire);
      const r = await start("cs_2", async () => {
        throw new Error("stripe down for avery@example.com");
      });
      expect(r).toEqual({ ok: true, url: "https://checkout.stripe.example/cs_2" });
      expect(warn.mock.calls).toEqual([["earlier checkout not closed", { failed: 1 }]]);
      warn.mockRestore();
    });

    it("closes nothing when the new page could not be made", async () => {
      await start("cs_1", noExpire);
      const expire = vi.fn(noExpire);
      await startCheckout(db, input(), "https://site.example", async () => ({ id: "cs_x", url: null }), expire);
      expect(expire).not.toHaveBeenCalled();
    });
  });

  it("purgeUnpaidCheckouts keeps rows at exactly the limit, deletes those just past it, and never touches paid ones", async () => {
    const now = new Date("2026-11-15T12:00:00Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const values = { ...input(), stripeSessionId: null };
    const row = async (createdAt: Date, status: "open" | "pending" | "paid") =>
      (await db.insert(schema.checkouts).values({ ...values, createdAt, status }).returning({ id: schema.checkouts.id }))[0].id;
    const openAtLimit = await row(ago(OPEN_CHECKOUT_TTL_MS), "open");
    const openPast = await row(ago(OPEN_CHECKOUT_TTL_MS + 1), "open");
    const pendingAtLimit = await row(ago(PENDING_CHECKOUT_TTL_MS), "pending");
    const pendingPast = await row(ago(PENDING_CHECKOUT_TTL_MS + 1), "pending");
    // A pending one past the open limit but inside its own.
    const pendingRecent = await row(ago(OPEN_CHECKOUT_TTL_MS + 1), "pending");
    const paidOld = await row(ago(PENDING_CHECKOUT_TTL_MS * 3), "paid");
    expect(await countUnpaidCheckouts(db, now)).toBe(2);
    expect(await purgeUnpaidCheckouts(db, now)).toBe(2);
    const ids = (await db.select().from(schema.checkouts)).map((r) => r.id);
    expect(ids.sort()).toEqual([openAtLimit, pendingAtLimit, pendingRecent, paidOld].sort());
    expect(ids).not.toContain(openPast);
    expect(ids).not.toContain(pendingPast);
    expect(await purgeUnpaidCheckouts(db, now)).toBe(0);
  });

  it("refuses a monthly row with more than one month, in the database too", async () => {
    await expect(db.insert(schema.checkouts).values({ ...input(), months: 3 })).rejects.toThrow();
  });
});
