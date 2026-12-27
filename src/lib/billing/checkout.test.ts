import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { hashIntakeToken } from "../intake/token";
import { PRICING, type Pricing } from "../site/pricing";
import { savePricing } from "../site/pricing-store";
import { type CreateSession, type PaidCheckoutInput, chooseTerm, hasCents, offerSessionParams, sessionParams, siteOrigin, startCheckout, storedPlan, validateCheckout } from "./checkout";
import { billingTerms } from "./checkout-text";
import { countUnpaidCheckouts, OPEN_CHECKOUT_TTL_MS, PENDING_CHECKOUT_TTL_MS, purgeUnpaidCheckouts } from "./unpaid-checkouts";

// Fictional payers only: example.com addresses and 555 numbers.
const FORM = { name: "  Avery   Test ", email: "Avery@Example.com", phone: "(555) 555-0100", timezone: "america/chicago", agree: "on", months: "1", billing: "renew" };

const SAVED: Pricing = { currency: "USD", perMonth: { 1: 200, 3: 160, 6: 130 } };

describe("chooseTerm", () => {
  it("prices each term at its own rate, in full", () => {
    expect(chooseTerm(SAVED, "1")).toEqual({ months: 1, amountCents: 20000, perMonthCents: 20000, currency: "USD" });
    expect(chooseTerm(SAVED, "3")).toEqual({ months: 3, amountCents: 48000, perMonthCents: 16000, currency: "USD" });
    expect(chooseTerm(SAVED, 6)).toEqual({ months: 6, amountCents: 78000, perMonthCents: 13000, currency: "USD" });
  });

  it("refuses terms not on offer", () => {
    for (const months of ["0", "2", "4", "12", "3.0", " 3", "03", "", undefined, null, ["3"], NaN]) expect(chooseTerm(SAVED, months), String(months)).toBeNull();
  });
});

describe("storedPlan", () => {
  it("keeps to what the checkouts table's check allows: monthly only for 1 month that renews", () => {
    const of = (months: 1 | 3 | 6, billing: "renew" | "once" | null) => storedPlan({ months, billing });
    expect([of(1, "renew"), of(1, "once"), of(3, "renew"), of(3, "once"), of(6, "renew")]).toEqual(["monthly", "upfront", "upfront", "upfront", "upfront"]);
    // A waitlist entry has not chosen: as it was always stored.
    expect([of(1, null), of(3, null), of(6, null)]).toEqual(["monthly", "upfront", "upfront"]);
  });
});

describe("validateCheckout", () => {
  it("tidies the details and prices the plan on the server", () => {
    const r = validateCheckout(FORM, PRICING);
    expect(r).toEqual({
      ok: true,
      value: { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", billing: "renew", months: 1, amountCents: 15000, perMonthCents: 15000, currency: "USD" },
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
    const r = validateCheckout({ name: "", email: "nope", phone: "12", timezone: "EST", agree: "on", months: "1", billing: "renew" }, PRICING);
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(["email", "name", "phone", "timezone"]);
  });

  it("asks for the whole phone number, by the time zone picked too", () => {
    const phone = (number: string, timezone = "America/New_York") => {
      const r = validateCheckout({ ...FORM, phone: number, timezone }, PRICING);
      return r.ok ? r.value.phone : (r.errors.phone ?? "").slice(0, 27);
    };
    expect(phone("555-0100")).toBe("Enter your full number with");
    expect(phone("9876543210", "Asia/Kolkata")).toBe("Start with + and your count");
    expect(phone("+44 7700 900123", "Europe/London")).toBe("+44 7700 900123");
    // Copied from a contact card: direction marks around it and non-breaking hyphens in it.
    expect(phone("\u202A+1 (555) 555\u20110100\u202C")).toBe("+1 (555) 555-0100");
  });

  it("refuses a term not on offer", () => {
    expect(validateCheckout({ ...FORM, months: "5" }, PRICING)).toEqual({ ok: false, errors: { plan: expect.any(String) } });
  });

  it("needs Renew or Pay once picked, and never assumes one", () => {
    for (const billing of [undefined, "", "on", "monthly", ["renew"]]) {
      expect(validateCheckout({ ...FORM, billing }, PRICING), String(billing)).toEqual({ ok: false, errors: { billing: "Choose Renew automatically or Pay once." } });
    }
    const once = validateCheckout({ ...FORM, billing: "once" }, PRICING);
    expect(once.ok && once.value).toMatchObject({ billing: "once", months: 1 });
  });

  it("does not read a plan from the form, so an old link's cannot pick the way to pay", () => {
    expect(validateCheckout({ ...FORM, plan: "monthly", billing: "" }, PRICING)).toMatchObject({ ok: false, errors: { billing: expect.any(String) } });
  });
});

const input = (over: Partial<PaidCheckoutInput> = {}): PaidCheckoutInput => ({
  name: "Avery Test",
  email: "avery@example.com",
  phone: "(555) 555-0100",
  timezone: "America/Chicago",
  billing: "renew",
  months: 1,
  amountCents: 15000,
  perMonthCents: 15000,
  currency: "USD",
  ...over,
});
/** A checkouts row as an earlier start would have left it. */
const saved = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD" };

// A made-up intake link token (32 bytes, base64url).
const TOKEN = "A".repeat(43);
const NOW = new Date("2026-12-18T12:00:00.900Z");

describe("sessionParams", () => {
  const LINK = "https://billing.stripe.com/p/login/test_placeholder";
  afterEach(() => vi.unstubAllEnvs());

  it("makes one that renews a subscription charged for the whole term, with its terms and how to cancel on it", () => {
    vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", LINK);
    const note = `Renews every 3 months at $420 until you cancel. Cancel online any time, and coaching runs to the end of the term already paid for: ${LINK}`;
    expect(sessionParams("chk-1", input({ months: 3, amountCents: 42000, perMonthCents: 14000 }), "https://site.example", TOKEN, NOW)).toEqual({
      mode: "subscription",
      customer_email: "avery@example.com",
      client_reference_id: "chk-1",
      allow_promotion_codes: true,
      success_url: `https://site.example/intake?t=${TOKEN}`,
      cancel_url: "https://site.example/checkout?months=3&back=1",
      expires_at: Date.parse("2026-12-18T12:35:00Z") / 1000,
      custom_text: { submit: { message: note.replace(LINK, `[Manage or cancel your plan](${LINK})`) } },
      subscription_data: { metadata: { checkoutId: "chk-1" }, description: note, invoice_settings: { description: note } },
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 42000, recurring: { interval: "month", interval_count: 3 }, product_data: { name: "Coaching, renews every 3 months" } } }],
    });
  });

  it("renews every 1, 3 or 6 months at that term's total", () => {
    for (const [months, amountCents, terms] of [
      [1, 15000, "Renews every month at $150 until you cancel."],
      [3, 42000, "Renews every 3 months at $420 until you cancel."],
      [6, 75000, "Renews every 6 months at $750 until you cancel."],
    ] as const) {
      const p = sessionParams("chk-1", input({ months, amountCents }), "https://site.example", TOKEN, NOW);
      expect(p.line_items?.[0].price_data).toMatchObject({ unit_amount: amountCents, recurring: { interval: "month", interval_count: months } });
      expect(p.subscription_data?.description).toContain(terms);
      // Stripe's limits: 500 characters on the subscription, 1200 by its button.
      expect(p.subscription_data?.description?.length).toBeLessThan(500);
      expect(billingTerms("renew", months, `$${amountCents / 100}`)).toBe(terms);
    }
  });

  it("points to the terms for cancelling when no portal link is set", () => {
    vi.stubEnv("STRIPE_PORTAL_LOGIN_URL", "");
    expect(sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW).subscription_data?.description).toMatch(/: https:\/\/site\.example\/terms$/);
  });

  it("leaves a waitlist offer's session Stripe's own 24 hours, as it holds its spot", () => {
    expect(offerSessionParams("chk-1", input(), "https://site.example", TOKEN)).not.toHaveProperty("expires_at");
  });

  it("makes one paid once a single payment for the term, 1 month included, with a Stripe customer", () => {
    for (const [months, amountCents, name] of [
      [1, 15000, "Coaching, 1 month, paid once"],
      [6, 75000, "Coaching, 6 months, paid once"],
    ] as const) {
      const p = sessionParams("chk-2", input({ billing: "once", months, amountCents }), "https://site.example", TOKEN, NOW);
      expect(p).toMatchObject({ mode: "payment", customer_creation: "always", client_reference_id: "chk-2", allow_promotion_codes: true });
      expect(p.line_items).toEqual([{ quantity: 1, price_data: { currency: "usd", unit_amount: amountCents, product_data: { name } } }]);
      expect(p).not.toHaveProperty("subscription_data");
      expect(p.custom_text).toEqual({ submit: { message: `One payment of $${amountCents / 100} for ${months === 1 ? "1 month" : "6 months"}. It does not renew.` } });
    }
  });

  it("lists no payment methods, so the ones turned on in the Stripe Dashboard apply", () => {
    for (const p of [sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW), sessionParams("chk-2", input({ billing: "once", months: 3, amountCents: 42000 }), "https://site.example", TOKEN, NOW)]) {
      expect(p).not.toHaveProperty("allowed_payment_method_types");
      expect(p).not.toHaveProperty("payment_method_types");
    }
  });

  it("never passes an existing customer, so a payer cannot see someone else's saved cards", () => {
    expect(sessionParams("chk-1", input(), "https://site.example", TOKEN, NOW)).not.toHaveProperty("customer");
    expect(sessionParams("chk-2", input({ billing: "once", months: 3, amountCents: 42000 }), "https://site.example", TOKEN, NOW)).not.toHaveProperty("customer");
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

  it("saves every term and way to pay, within what the table allows", async () => {
    let n = 0;
    for (const months of [1, 3, 6] as const) {
      for (const billing of ["renew", "once"] as const) {
        const r = await startCheckout(db, input({ months, billing, email: `payer${++n}@example.com` }), "https://site.example", async () => ({ id: `cs_term_${n}`, url: "https://checkout.stripe.example/x" }), noExpire);
        expect(r.ok, `${months} ${billing}`).toBe(true);
      }
    }
    const rows = await db.select({ plan: schema.checkouts.plan, months: schema.checkouts.months }).from(schema.checkouts).orderBy(schema.checkouts.stripeSessionId);
    expect(rows.map((r) => `${r.plan} ${r.months}`)).toEqual(["monthly 1", "upfront 1", "upfront 3", "upfront 3", "upfront 6", "upfront 6"]);
  });

  it("prices from the saved pricing end to end", async () => {
    await savePricing(db, SAVED);
    const { getPricing } = await import("../site/pricing-store");
    const checked = validateCheckout({ ...FORM, months: "6", billing: "once" }, await getPricing(db));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    let sent: number | null | undefined;
    await startCheckout(db, { ...checked.value, billing: "once" }, "https://site.example", async (params) => {
      sent = params.line_items?.[0].price_data?.unit_amount;
      return { id: "cs_test_saved", url: "https://checkout.stripe.example/x" };
    }, noExpire);
    expect(sent).toBe(130 * 6 * 100);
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
    const values = { ...saved, stripeSessionId: null };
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
    const values = { ...saved, stripeSessionId: null };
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
      const row = (stripeSessionId: string | null, over: Partial<typeof schema.checkouts.$inferInsert> = {}) => ({ ...saved, stripeSessionId, createdAt: ago(5), ...over });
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
    const values = { ...saved, stripeSessionId: null };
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
    await expect(db.insert(schema.checkouts).values({ ...saved, months: 3 })).rejects.toThrow();
  });
});
