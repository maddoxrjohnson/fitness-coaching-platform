import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { PRICING } from "../site/pricing";
import type { StripeCalls } from "./event-types";
import { handleStripeEvent } from "./events";
import { applyLink, isCustomerConflict, previewLink } from "./link";
import { type CoachStripe, LinkError, readStripeHistory } from "./link-history";
import { guessMonths, monthlyGuessCents, planLink } from "./link-plan";
import { findStripeMatches } from "./link-search";

// Fictional people only: example.com/example.net addresses and made-up names.
const TZ = "America/Chicago";
// 13 Dec 2026, noon in Chicago.
const NOW = new Date("2026-12-13T18:00:00Z");
const READ_AT = new Date("2026-12-13T17:59:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;

const unix = (iso: string) => Date.parse(iso) / 1000;

// The fake Stripe account: everything a test puts in it, read the way the real calls filter.
let customers: Stripe.Customer[];
let sessions: Stripe.Checkout.Session[];
let invoices: Stripe.Invoice[];
let intents: Stripe.PaymentIntent[];
let subs: Stripe.Subscription[];

const fake: CoachStripe = {
  async customersByEmail(email) {
    return customers.filter((c) => c.email === email);
  },
  async customersByName(name) {
    return customers.filter((c) => c.name === name);
  },
  async retrieveCustomer(id) {
    return customers.find((c) => c.id === id) ?? null;
  },
  async customerDeleted() {
    return false;
  },
  async completeSessionsByEmail(email) {
    return sessions.filter((s) => s.status === "complete" && s.customer_details?.email === email);
  },
  async retrieveSession(id) {
    return sessions.find((s) => s.id === id) ?? null;
  },
  async paidInvoices(customer) {
    return invoices.filter((i) => i.customer === customer && i.status === "paid");
  },
  async paymentIntents(customer) {
    return intents.filter((p) => p.customer === customer);
  },
  async retrievePaymentIntent(id) {
    return intents.find((p) => p.id === id) ?? null;
  },
  async subscriptions(customer) {
    return subs.filter((s) => s.customer === customer);
  },
};

const webhookStripe: StripeCalls = {
  async retrieveSubscription() {
    return null;
  },
  async cancelSubscription() {},
  async setTrialEnd() {},
};

function customer(id: string, name: string | null, email: string | null, created: string): Stripe.Customer {
  const c = { id, object: "customer", name, email, created: unix(created) } as unknown as Stripe.Customer;
  customers.push(c);
  return c;
}

function intent(id: string, cus: string | null, amount: number, paidAt: string, over: Record<string, unknown> = {}, charge: Record<string, unknown> = {}): Stripe.PaymentIntent {
  const pi = {
    id,
    object: "payment_intent",
    customer: cus,
    status: "succeeded",
    amount,
    amount_received: amount,
    currency: "usd",
    created: unix(paidAt) - 60,
    latest_charge: { id: `ch_${id}`, object: "charge", created: unix(paidAt), refunded: false, amount_refunded: 0, ...charge },
    ...over,
  } as unknown as Stripe.PaymentIntent;
  intents.push(pi);
  return pi;
}

/** A paid subscription invoice and the payment intent that paid it. */
function paidInvoice(id: string, sub: string | null, cus: string, paidAt: string, periodEnd: string, amount = 16000, over: Record<string, unknown> = {}): Stripe.Invoice {
  const pi = intent(`pi_${id}`, cus, amount, paidAt);
  const inv = {
    id,
    object: "invoice",
    customer: cus,
    status: "paid",
    amount_paid: amount,
    currency: "usd",
    created: unix(paidAt) - 3600,
    billing_reason: "subscription_cycle",
    status_transitions: { paid_at: unix(paidAt) },
    parent: sub ? { type: "subscription_details", quote_details: null, subscription_details: { subscription: sub, metadata: null } } : null,
    lines: { object: "list", data: [{ id: `il_${id}`, object: "line_item", period: { start: unix(paidAt), end: unix(periodEnd) }, parent: null }] },
    payments: { object: "list", data: [{ id: `inpay_${id}`, object: "invoice_payment", status: "paid", payment: { type: "payment_intent", payment_intent: pi.id } }] },
    ...over,
  } as unknown as Stripe.Invoice;
  invoices.push(inv);
  return inv;
}

function subscription(id: string, cus: string, created: string, over: Record<string, unknown> = {}): Stripe.Subscription {
  const s = {
    id,
    object: "subscription",
    customer: cus,
    status: "active",
    created: unix(created),
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: null,
    ended_at: null,
    items: { object: "list", data: [{ id: `si_${id}`, current_period_end: unix("2027-01-03T15:00:00Z") }] },
    ...over,
  } as unknown as Stripe.Subscription;
  subs.push(s);
  return s;
}

/** A guest's paid Payment Link session and its payment intent (no customer). */
function guestSession(id: string, email: string, amount: number, paidAt: string, over: Record<string, unknown> = {}): Stripe.Checkout.Session {
  intent(`pi_${id}`, null, amount, paidAt);
  const s = {
    id,
    object: "checkout.session",
    status: "complete",
    payment_status: "paid",
    mode: "payment",
    customer: null,
    customer_details: { email },
    payment_intent: `pi_${id}`,
    amount_total: amount,
    currency: "usd",
    created: unix(paidAt),
    ...over,
  } as unknown as Stripe.Checkout.Session;
  sessions.push(s);
  return s;
}

async function client(name: string, email: string | null, over: Partial<typeof schema.clients.$inferInsert> = {}) {
  const [c] = await db.insert(schema.clients).values({ displayName: name, email, timezone: TZ, status: "active", ...over }).returning();
  return c;
}

const clientRow = async (id: string) => (await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];
const paymentRows = () => db.select().from(schema.payments).orderBy(schema.payments.paidAt);
const RECORDED_NONE = new Set<string>();

/**
 * Shape A: a monthly subscription from a Payment Link under a customer whose email is not the client's (found by
 * name), four invoices paid; and a stray customer with the same name holding only a draft invoice.
 */
async function shapeA(over: Partial<typeof schema.clients.$inferInsert> = {}) {
  const c = await client("Morgan Sample", "morgan@example.com", over);
  customer("cus_A1", "Morgan Sample", "m.sample@example.net", "2026-09-01T15:00:00Z");
  subscription("sub_A1", "cus_A1", "2026-09-03T15:00:00Z");
  paidInvoice("in_A1", "sub_A1", "cus_A1", "2026-09-03T15:00:00Z", "2026-10-03T15:00:00Z");
  paidInvoice("in_A2", "sub_A1", "cus_A1", "2026-10-03T15:00:00Z", "2026-11-03T15:00:00Z");
  paidInvoice("in_A3", "sub_A1", "cus_A1", "2026-11-03T15:00:00Z", "2026-12-03T15:00:00Z");
  paidInvoice("in_A4", "sub_A1", "cus_A1", "2026-12-03T15:00:00Z", "2027-01-03T15:00:00Z");
  customer("cus_A2", "Morgan Sample", null, "2026-10-10T15:00:00Z");
  invoices.push({ id: "in_A2draft", object: "invoice", customer: "cus_A2", status: "draft", amount_paid: 0, currency: "usd" } as unknown as Stripe.Invoice);
  return c;
}

/** Shape B: no customer at all; one guest one-off, found by the payer's email. */
async function shapeB(over: Partial<typeof schema.clients.$inferInsert> = {}) {
  const c = await client("Riley Example", "riley@example.com", over);
  guestSession("cs_B1", "riley@example.com", 48000, "2026-11-02T16:00:00Z");
  return c;
}

/** Shape C: a guest one-off, then a monthly subscription under a customer with the client's email. */
async function shapeC() {
  const c = await client("Casey Fixture", "casey@example.com");
  guestSession("cs_C1", "casey@example.com", 39000, "2026-10-19T16:00:00Z");
  customer("cus_C1", "Casey Fixture", "casey@example.com", "2026-11-21T15:00:00Z");
  subscription("sub_C1", "cus_C1", "2026-11-21T15:00:00Z");
  paidInvoice("in_C1", "sub_C1", "cus_C1", "2026-11-21T15:00:00Z", "2026-12-21T15:00:00Z", 16000, { billing_reason: "subscription_create" });
  return c;
}

const link = async (clientId: string, customerId: string | null, guestSessionIds: string[] = [], months: Record<string, number> = {}, replaceCustomerId?: string | null) =>
  applyLink(db, { clientId, customerId, history: await readStripeHistory(fake, { customerId, guestSessionIds }), months, now: NOW, readAt: READ_AT, replaceCustomerId });

function invoiceEvent(inv: Stripe.Invoice, id: string, created = NOW): Stripe.Event {
  return { id, object: "event", type: "invoice.paid", created: created.getTime() / 1000, data: { object: inv } } as unknown as Stripe.Event;
}

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  customers = [];
  sessions = [];
  invoices = [];
  intents = [];
  subs = [];
  await db.delete(schema.subscriptions);
  await db.delete(schema.payments);
  await db.delete(schema.stripeEvents);
  await db.delete(schema.auditLog);
  await db.delete(schema.clients);
});

describe("findStripeMatches", () => {
  it("finds a customer by exact name when the email differs, and the stray one with nothing paid (shape A)", async () => {
    const c = await shapeA();
    const found = await findStripeMatches(db, fake, c);
    expect(found.customers).toEqual([
      expect.objectContaining({ id: "cus_A1", email: "m.sample@example.net", paidInvoices: 4, oneOffs: 0, subscriptions: 1, linkedTo: null }),
      expect.objectContaining({ id: "cus_A2", paidInvoices: 0, oneOffs: 0, subscriptions: 0, linkedTo: null }),
    ]);
    expect(found.guestPayments).toEqual([]);
  });

  it("finds a guest payment by the client's email when there is no customer (shape B)", async () => {
    const c = await shapeB();
    const found = await findStripeMatches(db, fake, c);
    expect(found.customers).toEqual([]);
    expect(found.guestPayments).toEqual([
      {
        sessionId: "cs_B1",
        paymentIntentId: "pi_cs_B1",
        email: "riley@example.com",
        paidAt: new Date("2026-11-02T16:00:00Z"),
        amountCents: 48000,
        currency: "USD",
        recorded: false,
        recordedElsewhere: false,
      },
    ]);
  });

  it("finds both the customer and the earlier guest payment (shape C), and marks a recorded guest payment", async () => {
    const c = await shapeC();
    let found = await findStripeMatches(db, fake, c);
    expect(found.customers.map((x) => [x.id, x.paidInvoices, x.subscriptions])).toEqual([["cus_C1", 1, 1]]);
    expect(found.guestPayments.map((g) => [g.sessionId, g.recorded])).toEqual([["cs_C1", false]]);
    await link(c.id, "cus_C1", ["cs_C1"], { pi_cs_C1: 3 });
    found = await findStripeMatches(db, fake, (await clientRow(c.id))!);
    expect(found.guestPayments.map((g) => [g.sessionId, g.recorded])).toEqual([["cs_C1", true]]);
  });

  it("adds a pasted customer and searches guest payments under its email; refuses a bad or unknown id", async () => {
    const c = await client("Jordan Paste", "jordan@example.com");
    customer("cus_P1", "J. Paste", "jp@example.net", "2026-08-01T15:00:00Z");
    guestSession("cs_P1", "jp@example.net", 20000, "2026-08-02T15:00:00Z");
    const found = await findStripeMatches(db, fake, c, " cus_P1 ");
    expect(found.customers.map((x) => x.id)).toEqual(["cus_P1"]);
    expect(found.guestPayments.map((g) => g.sessionId)).toEqual(["cs_P1"]);
    await expect(findStripeMatches(db, fake, c, "sub_123")).rejects.toThrow(LinkError);
    await expect(findStripeMatches(db, fake, c, "cus_Nobody")).rejects.toThrow("No Stripe customer has that id.");
  });

  it("names the other client a customer is already linked to", async () => {
    const c = await shapeA();
    const other = await client("Dana Other", "dana@example.com", { stripeCustomerId: "cus_A1" });
    const found = await findStripeMatches(db, fake, c);
    expect(found.customers[0].linkedTo).toEqual({ clientId: other.id, name: "Dana Other" });
  });
});

describe("findStripeMatches: refunds, case and payments recorded elsewhere", () => {
  it("searches the stored and the lower-case email, for customers and for guest payments", async () => {
    const c = await client("Quinn Case", "Quinn.Case@Example.com");
    customer("cus_Q1", "Q. Case", "quinn.case@example.com", "2026-08-01T15:00:00Z");
    customer("cus_Q2", "Q Case", "Quinn.Case@Example.com", "2026-08-02T15:00:00Z");
    guestSession("cs_Q1", "quinn.case@example.com", 20000, "2026-08-03T15:00:00Z");
    guestSession("cs_Q2", "Quinn.Case@Example.com", 20000, "2026-08-04T15:00:00Z");
    const found = await findStripeMatches(db, fake, c);
    expect(found.customers.map((x) => x.id)).toEqual(["cus_Q1", "cus_Q2"]);
    expect(found.guestPayments.map((g) => g.sessionId)).toEqual(["cs_Q1", "cs_Q2"]);
  });

  it("leaves out a fully refunded guest payment and shows a partly refunded one at the amount kept", async () => {
    const c = await shapeB();
    guestSession("cs_B2", "riley@example.com", 30000, "2026-11-05T16:00:00Z");
    guestSession("cs_B3", "riley@example.com", 30000, "2026-11-06T16:00:00Z");
    intents.find((p) => p.id === "pi_cs_B2")!.latest_charge = { created: unix("2026-11-05T16:00:00Z"), refunded: true, amount_refunded: 30000 } as Stripe.Charge;
    intents.find((p) => p.id === "pi_cs_B3")!.latest_charge = { created: unix("2026-11-06T16:00:00Z"), refunded: false, amount_refunded: 5000 } as Stripe.Charge;
    const found = await findStripeMatches(db, fake, c);
    expect(found.guestPayments.map((g) => [g.sessionId, g.amountCents])).toEqual([
      ["cs_B1", 48000],
      ["cs_B3", 25000],
    ]);
  });

  it("marks a guest payment recorded for another client, and a link with it is refused", async () => {
    const c = await shapeB();
    const other = await client("Dana Other", "dana@example.com");
    await db.insert(schema.payments).values({
      clientId: other.id,
      stripeObjectId: "pi_cs_B1",
      kind: "upfront",
      amountCents: 48000,
      currency: "USD",
      paidAt: new Date("2026-11-02T16:00:00Z"),
      paidThrough: "2027-02-02",
      source: "linked",
    });
    const found = await findStripeMatches(db, fake, c);
    expect(found.guestPayments.map((g) => [g.recorded, g.recordedElsewhere])).toEqual([[false, true]]);
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 3 })).rejects.toThrow("already recorded for another client");
    // A deleted person's kept payment (no client) is elsewhere too.
    await db.update(schema.payments).set({ clientId: null });
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 3 })).rejects.toThrow(LinkError);
  });
});

describe("readStripeHistory", () => {
  it("drops a fully refunded invoice and records a partly refunded one at the amount kept", async () => {
    await shapeA();
    intents.find((p) => p.id === "pi_in_A2")!.latest_charge = { created: unix("2026-10-03T15:00:00Z"), refunded: true, amount_refunded: 16000 } as Stripe.Charge;
    intents.find((p) => p.id === "pi_in_A3")!.latest_charge = { created: unix("2026-11-03T15:00:00Z"), refunded: false, amount_refunded: 6000 } as Stripe.Charge;
    const h = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
    expect(h.invoices.map((i) => [i.id, i.amountCents])).toEqual([
      ["in_A1", 16000],
      ["in_A3", 10000],
      ["in_A4", 16000],
    ]);
    // The refunded invoice's payment is not taken for a one-off either.
    expect(h.oneOffs).toEqual([]);
  });

  it("refuses a paid invoice read without its payments", async () => {
    await shapeA();
    delete (invoices[0] as { payments?: unknown }).payments;
    await expect(readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] })).rejects.toThrow(LinkError);
  });

  it("leaves invoice payments out of the one-offs, and drops a refunded one-off while netting a partly refunded one", async () => {
    await shapeA();
    intent("pi_full_refund", "cus_A1", 30000, "2026-09-10T15:00:00Z", {}, { refunded: true, amount_refunded: 30000 });
    intent("pi_part_refund", "cus_A1", 30000, "2026-09-11T15:00:00Z", {}, { amount_refunded: 10000 });
    intent("pi_failed", "cus_A1", 30000, "2026-09-12T15:00:00Z", { status: "requires_payment_method", amount_received: 0 });
    const h = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
    expect(h.invoices.map((i) => i.id)).toEqual(["in_A1", "in_A2", "in_A3", "in_A4"]);
    expect(h.oneOffs).toEqual([{ id: "pi_part_refund", amountCents: 20000, currency: "USD", paidAt: new Date("2026-09-11T15:00:00Z") }]);
    expect(h.subscriptions.map((s) => s.id)).toEqual(["sub_A1"]);
  });

  it("keeps only subscriptions with a paid invoice, never an incomplete one", async () => {
    await shapeA();
    subscription("sub_A_unpaid", "cus_A1", "2026-11-01T15:00:00Z", { status: "incomplete_expired" });
    const h = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
    expect(h.subscriptions.map((s) => s.id)).toEqual(["sub_A1"]);
  });

  it("refuses a guest session that is no longer a paid guest session", async () => {
    await shapeB();
    sessions[0] = { ...sessions[0], customer: "cus_Late" } as Stripe.Checkout.Session;
    await expect(readStripeHistory(fake, { customerId: null, guestSessionIds: ["cs_B1"] })).rejects.toThrow(LinkError);
    await expect(readStripeHistory(fake, { customerId: null, guestSessionIds: ["cs_missing"] })).rejects.toThrow(LinkError);
  });
});

describe("planLink and guessMonths", () => {
  it("dates each invoice as the webhook would (shape A)", async () => {
    await shapeA();
    const h = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
    const plan = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: null }, [], {}, null);
    expect(plan.add.map((p) => [p.stripeObjectId, p.kind, p.paidThrough, p.subscriptionId, p.months])).toEqual([
      ["in_A1", "monthly", "2026-10-03", "sub_A1", 1],
      ["in_A2", "monthly", "2026-11-03", "sub_A1", 1],
      ["in_A3", "monthly", "2026-12-03", "sub_A1", 1],
      ["in_A4", "monthly", "2027-01-03", "sub_A1", 1],
    ]);
    expect(plan.paidThrough).toBe("2027-01-03");
    expect(plan.needsMonths).toEqual([]);
    expect(plan.subscriptions.map((s) => s.id)).toEqual(["sub_A1"]);
  });

  it("asks for months for a one-off, with a guess, and counts them from the day paid (shape B)", async () => {
    await shapeB();
    const h = await readStripeHistory(fake, { customerId: null, guestSessionIds: ["cs_B1"] });
    const guess = monthlyGuessCents(h, PRICING);
    expect(guess).toBe(PRICING.perMonth[6] * 100);
    const asked = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: null }, [], {}, guess);
    expect(asked.add).toEqual([]);
    expect(asked.needsMonths).toEqual([{ id: "pi_cs_B1", amountCents: 48000, currency: "USD", paidAt: new Date("2026-11-02T16:00:00Z"), guess: 4 }]);
    const plan = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: null }, [], { pi_cs_B1: 3 }, guess);
    expect(plan.add).toEqual([expect.objectContaining({ stripeObjectId: "pi_cs_B1", kind: "upfront", months: 3, paidThrough: "2027-02-02", subscriptionId: null })]);
    expect(plan.paidThrough).toBe("2027-02-02");
  });

  it("walks a one-off then a subscription oldest first, never moving paid-through back (shape C)", async () => {
    await shapeC();
    const h = await readStripeHistory(fake, { customerId: "cus_C1", guestSessionIds: ["cs_C1"] });
    expect(monthlyGuessCents(h, PRICING)).toBe(16000);
    const plan = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: null }, [], { pi_cs_C1: 3 }, 16000);
    expect(plan.add.map((p) => [p.stripeObjectId, p.kind, p.paidThrough])).toEqual([
      ["pi_cs_C1", "upfront", "2027-01-19"],
      // The invoice covers to 21 Dec, inside the one-off's time, so paid-through stays.
      ["in_C1", "monthly", "2027-01-19"],
    ]);
    expect(plan.paidThrough).toBe("2027-01-19");
  });

  it("records the months a 3 month subscription's invoice covers, and guesses a one-off by its price per month", () => {
    const invoice = { id: "in_x", amountCents: 42000, currency: "USD", subscriptionId: "sub_x", lineEnds: [unix("2027-03-01T16:00:00Z")], months: 3, paidAt: new Date("2026-12-01T16:00:00Z"), movedRenewal: false };
    const h = { customerId: "cus_x", invoices: [invoice], subscriptions: [{ id: "sub_x" } as Stripe.Subscription], oneOffs: [] };
    expect(monthlyGuessCents(h, PRICING)).toBe(14000);
    const plan = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: null }, [], {}, null);
    expect(plan.add).toEqual([expect.objectContaining({ kind: "monthly", months: 3, paidThrough: "2027-03-01" })]);
  });

  it("chains a one-off bought while time is still paid onto the end of that time", () => {
    const h = { customerId: null, invoices: [], subscriptions: [], oneOffs: [{ id: "pi_x", amountCents: 26000, currency: "USD", paidAt: new Date("2026-12-01T16:00:00Z") }] };
    const earlier = [{ paidAt: new Date("2026-11-10T16:00:00Z"), paidThrough: "2027-01-10" }];
    const plan = planLink(h, RECORDED_NONE, { timezone: TZ, paidThrough: "2027-01-10" }, earlier, { pi_x: 2 }, null);
    expect(plan.add[0].paidThrough).toBe("2027-03-10");
    expect(plan.paidThrough).toBe("2027-03-10");
  });

  it("skips payments already recorded and keeps a later current paid-through", async () => {
    await shapeA();
    const h = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
    const recorded = [
      { paidAt: new Date("2026-09-03T15:00:00Z"), paidThrough: "2026-10-03" },
      { paidAt: new Date("2026-10-03T15:00:00Z"), paidThrough: "2026-11-03" },
    ];
    const plan = planLink(h, new Set(["in_A1", "in_A2"]), { timezone: TZ, paidThrough: "2027-06-01" }, recorded, {}, null);
    expect(plan.alreadyRecorded).toEqual(["in_A1", "in_A2"]);
    // Each payment is dated from the payments before it; the client's later paid-through is only a floor on the result.
    expect(plan.add.map((p) => [p.stripeObjectId, p.paidThrough])).toEqual([
      ["in_A3", "2026-12-03"],
      ["in_A4", "2027-01-03"],
    ]);
    expect(plan.paidThrough).toBe("2027-06-01");
  });

  it("guesses at least 1 month and at most 48", () => {
    expect(guessMonths(48000, 13000)).toBe(4);
    expect(guessMonths(5000, 16000)).toBe(1);
    expect(guessMonths(10_000_000, 16000)).toBe(48);
    expect(guessMonths(48000, null)).toBe(1);
  });
});

describe("previewLink", () => {
  it("fills a one-off's months with the guess, and its plan is what applyLink then records", async () => {
    const c = await shapeC();
    const history = await readStripeHistory(fake, { customerId: "cus_C1", guestSessionIds: ["cs_C1"] });
    const shown = await previewLink(db, c.id, history, {}, monthlyGuessCents(history, PRICING));
    expect(shown).toMatchObject({ months: { pi_cs_C1: 2 }, currentPaidThrough: null, timezone: TZ, recordedElsewhere: false });
    expect(shown!.plan.add.map((p) => [p.stripeObjectId, p.paidThrough])).toEqual([
      ["pi_cs_C1", "2026-12-19"],
      ["in_C1", "2026-12-21"],
    ]);
    expect(await link(c.id, "cus_C1", ["cs_C1"], shown!.months)).toMatchObject({ added: 2, paidThrough: shown!.plan.paidThrough });
    expect((await paymentRows()).map((p) => p.paidThrough)).toEqual(shown!.plan.add.map((p) => p.paidThrough));
  });

  it("keeps the months given, plans from the client's recorded payments, and writes nothing", async () => {
    const c = await shapeC();
    await link(c.id, "cus_C1");
    const history = await readStripeHistory(fake, { customerId: "cus_C1", guestSessionIds: ["cs_C1"] });
    const shown = await previewLink(db, c.id, history, { pi_cs_C1: 3 }, 16000);
    expect(shown).toMatchObject({ months: { pi_cs_C1: 3 }, currentPaidThrough: "2026-12-21" });
    expect(shown!.plan.alreadyRecorded).toEqual(["in_C1"]);
    expect(shown!.plan.add.map((p) => [p.stripeObjectId, p.paidThrough])).toEqual([["pi_cs_C1", "2027-01-19"]]);
    expect(await paymentRows()).toHaveLength(1);
  });

  it("refuses a customer linked to another client, flags a payment recorded for one, and is null for no client", async () => {
    const c = await shapeB();
    const other = await client("Dana Other", "dana@example.com");
    customer("cus_O", "Riley Example", "riley@example.com", "2026-01-01T00:00:00Z");
    await db.update(schema.clients).set({ stripeCustomerId: "cus_O" }).where(eq(schema.clients.id, other.id));
    await expect(previewLink(db, c.id, { customerId: "cus_O", invoices: [], oneOffs: [], subscriptions: [] }, {}, 16000)).rejects.toThrow("already linked to Dana Other");
    await db.insert(schema.payments).values({ clientId: other.id, stripeObjectId: "pi_cs_B1", kind: "upfront", amountCents: 48000, currency: "USD", paidAt: new Date("2026-11-02T16:00:00Z"), paidThrough: "2027-02-02", source: "linked" });
    const history = await readStripeHistory(fake, { customerId: null, guestSessionIds: ["cs_B1"] });
    expect((await previewLink(db, c.id, history, {}, 16000))?.recordedElsewhere).toBe(true);
    expect(await previewLink(db, "00000000-0000-4000-8000-000000000000", history, {}, 16000)).toBeNull();
  });
});

describe("applyLink", () => {
  it("records shape A: payments, customer, paid-through, subscription, one audit row without names", async () => {
    const c = await shapeA();
    const result = await link(c.id, "cus_A1");
    expect(result).toEqual({ added: 4, alreadyRecorded: 0, subscriptions: 1, paidThrough: "2027-01-03", customerLinked: true, customerReplaced: false, lapsedCleared: false });
    expect(await clientRow(c.id)).toMatchObject({ stripeCustomerId: "cus_A1", paidThrough: "2027-01-03", billingLapsed: false });
    const rows = await paymentRows();
    expect(rows.map((p) => [p.stripeObjectId, p.source, p.kind, p.months, p.stripeSubscriptionId, p.amountCents, p.currency])).toEqual([
      ["in_A1", "linked", "monthly", 1, "sub_A1", 16000, "USD"],
      ["in_A2", "linked", "monthly", 1, "sub_A1", 16000, "USD"],
      ["in_A3", "linked", "monthly", 1, "sub_A1", 16000, "USD"],
      ["in_A4", "linked", "monthly", 1, "sub_A1", 16000, "USD"],
    ]);
    expect(rows.every((p) => p.recordedAt.getTime() === NOW.getTime() && p.clientId === c.id)).toBe(true);
    expect(await db.select().from(schema.subscriptions)).toEqual([expect.objectContaining({ stripeSubscriptionId: "sub_A1", clientId: c.id, status: "active", eventAt: READ_AT })]);
    const audit = await db.select().from(schema.auditLog);
    expect(audit).toEqual([expect.objectContaining({ action: "billing.linked", entity: "client", entityId: c.id, meta: { added: 4, alreadyRecorded: 0, subscriptions: 1, customerLinked: true, customerReplaced: false, lapsedCleared: false } })]);
    expect(JSON.stringify(audit)).not.toMatch(/Morgan|example\.(com|net)/);
  });

  it("records shape B with the months given, and no customer", async () => {
    const c = await shapeB();
    const result = await link(c.id, null, ["cs_B1"], { pi_cs_B1: 3 });
    expect(result).toMatchObject({ added: 1, customerLinked: false, paidThrough: "2027-02-02" });
    expect(await clientRow(c.id)).toMatchObject({ stripeCustomerId: null, paidThrough: "2027-02-02" });
    expect((await paymentRows())[0]).toMatchObject({ stripeObjectId: "pi_cs_B1", kind: "upfront", months: 3, source: "linked", amountCents: 48000 });
  });

  it("records shape C, and a second link adds nothing", async () => {
    const c = await shapeC();
    expect(await link(c.id, "cus_C1", ["cs_C1"], { pi_cs_C1: 3 })).toMatchObject({ added: 2, paidThrough: "2027-01-19" });
    expect(await link(c.id, "cus_C1", ["cs_C1"])).toEqual({ added: 0, alreadyRecorded: 2, subscriptions: 1, paidThrough: "2027-01-19", customerLinked: false, customerReplaced: false, lapsedCleared: false });
    expect(await paymentRows()).toHaveLength(2);
  });

  it("never moves paid-through back", async () => {
    const c = await shapeA({ paidThrough: "2027-06-01" });
    expect(await link(c.id, "cus_A1")).toMatchObject({ added: 4, paidThrough: "2027-06-01" });
    expect((await clientRow(c.id)).paidThrough).toBe("2027-06-01");
  });

  it("refuses a customer linked to another client, naming them, and changes nothing", async () => {
    const c = await shapeA();
    await client("Dana Other", "dana@example.com", { stripeCustomerId: "cus_A1" });
    await expect(link(c.id, "cus_A1")).rejects.toThrow("That Stripe customer is already linked to Dana Other.");
    expect(await paymentRows()).toEqual([]);
    expect(await db.select().from(schema.auditLog)).toEqual([]);
  });

  it("refuses a client already linked to a different customer", async () => {
    const c = await shapeA({ stripeCustomerId: "cus_Elsewhere" });
    await expect(link(c.id, "cus_A1")).rejects.toThrow("already linked to a different Stripe customer");
  });

  it("replaces a stored customer the caller found deleted, only when the locked row still holds that one", async () => {
    const c = await shapeA({ stripeCustomerId: "cus_Gone" });
    // No id to replace, or another one than the client holds: refused as before, and nothing written.
    await expect(link(c.id, "cus_A1")).rejects.toThrow("already linked to a different Stripe customer");
    await expect(link(c.id, "cus_A1", [], {}, "cus_Other")).rejects.toThrow("Stripe link changed meanwhile");
    expect(await paymentRows()).toEqual([]);
    const result = await link(c.id, "cus_A1", [], {}, "cus_Gone");
    expect(result).toMatchObject({ added: 4, customerLinked: true, customerReplaced: true });
    expect((await clientRow(c.id)).stripeCustomerId).toBe("cus_A1");
    const audit = await db.select().from(schema.auditLog);
    expect(audit).toEqual([expect.objectContaining({ action: "billing.linked", meta: { added: 4, alreadyRecorded: 0, subscriptions: 1, customerLinked: true, customerReplaced: true, lapsedCleared: false } })]);
    expect(JSON.stringify(audit)).not.toMatch(/cus_/);
  });

  it("keeps a deleted stored customer on a link with no customer", async () => {
    const c = await shapeB({ stripeCustomerId: "cus_Gone" });
    expect(await link(c.id, null, ["cs_B1"], { pi_cs_B1: 3 }, "cus_Gone")).toMatchObject({ added: 1, customerLinked: false, customerReplaced: false });
    expect((await clientRow(c.id)).stripeCustomerId).toBe("cus_Gone");
  });

  it("refuses a guest-only link once another tab replaced the deleted customer", async () => {
    const c = await shapeB({ stripeCustomerId: "cus_New" });
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 3 }, "cus_Gone")).rejects.toThrow("Stripe link changed meanwhile");
    expect((await clientRow(c.id)).stripeCustomerId).toBe("cus_New");
    expect(await paymentRows()).toEqual([]);
  });

  it("still refuses, when replacing a deleted customer, one linked to another client", async () => {
    const c = await shapeA({ stripeCustomerId: "cus_Gone" });
    await client("Dana Other", "dana@example.com", { stripeCustomerId: "cus_A1" });
    await expect(link(c.id, "cus_A1", [], {}, "cus_Gone")).rejects.toThrow("That Stripe customer is already linked to Dana Other.");
    expect((await clientRow(c.id)).stripeCustomerId).toBe("cus_Gone");
    expect(await paymentRows()).toEqual([]);
  });

  it("refuses a one-off without months, or months outside 1 to 48", async () => {
    const c = await shapeB();
    await expect(link(c.id, null, ["cs_B1"])).rejects.toThrow("Enter the months covered");
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 0 })).rejects.toThrow(LinkError);
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 49 })).rejects.toThrow(LinkError);
    await expect(link(c.id, null, ["cs_B1"], { pi_cs_B1: 1.5 })).rejects.toThrow(LinkError);
    expect(await paymentRows()).toEqual([]);
  });

  it("applies a past-due subscription: the row is past due and, as the current one, billing lapsed", async () => {
    const c = await shapeA();
    subs[0] = { ...subs[0], status: "past_due" } as Stripe.Subscription;
    await link(c.id, "cus_A1");
    expect(await db.select().from(schema.subscriptions)).toEqual([expect.objectContaining({ status: "past_due" })]);
    expect((await clientRow(c.id)).billingLapsed).toBe(true);
  });

  it("applies a cancelling subscription with its end date", async () => {
    const c = await shapeA();
    subs[0] = { ...subs[0], cancel_at_period_end: true } as Stripe.Subscription;
    await link(c.id, "cus_A1");
    expect(await db.select().from(schema.subscriptions)).toEqual([expect.objectContaining({ status: "cancelling", endsOn: "2027-01-03" })]);
  });
});

describe("applyLink: dating, alerts and the lapsed flag", () => {
  it("dates an older one-off added on a later Refresh from the payments before it, not the client's later time", async () => {
    const c = await shapeC();
    expect(await link(c.id, "cus_C1")).toMatchObject({ added: 1, paidThrough: "2026-12-21" });
    const renewal = paidInvoice("in_C2", "sub_C1", "cus_C1", "2026-12-21T15:00:00Z", "2027-01-21T15:00:00Z");
    expect(await handleStripeEvent(db, invoiceEvent(renewal, "evt_link_5", new Date("2026-12-21T15:00:00Z")), webhookStripe, NOW)).toBe("renewed");
    expect((await clientRow(c.id)).paidThrough).toBe("2027-01-21");
    expect(await link(c.id, "cus_C1", ["cs_C1"], { pi_cs_C1: 3 })).toMatchObject({ added: 1, paidThrough: "2027-01-21" });
    const oneOff = (await paymentRows()).find((p) => p.stripeObjectId === "pi_cs_C1");
    expect(oneOff).toMatchObject({ paidThrough: "2027-01-19", months: 3 });
    expect((await clientRow(c.id)).paidThrough).toBe("2027-01-21");
  });

  it("writes no subscription.status audit rows for an ended or a cancelling subscription, only billing.linked", async () => {
    const c = await shapeA();
    subs[0] = { ...subs[0], status: "canceled", canceled_at: unix("2026-12-10T15:00:00Z"), ended_at: unix("2026-12-10T15:00:00Z") } as Stripe.Subscription;
    subscription("sub_A2", "cus_A1", "2026-12-11T15:00:00Z", { cancel_at_period_end: true });
    paidInvoice("in_A2_1", "sub_A2", "cus_A1", "2026-12-11T15:00:00Z", "2027-01-11T15:00:00Z");
    await link(c.id, "cus_A1");
    expect((await db.select().from(schema.subscriptions)).map((s) => [s.stripeSubscriptionId, s.status]).sort()).toEqual([
      ["sub_A1", "ended"],
      ["sub_A2", "cancelling"],
    ]);
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toEqual(["billing.linked"]);
  });

  it("clears a stale lapsed flag when the current subscription is not failing", async () => {
    const c = await shapeA({ billingLapsed: true });
    expect(await link(c.id, "cus_A1")).toMatchObject({ lapsedCleared: true });
    expect((await clientRow(c.id)).billingLapsed).toBe(false);
  });

  it("keeps the lapsed flag when the current subscription is past due", async () => {
    const c = await shapeA({ billingLapsed: true });
    subs[0] = { ...subs[0], status: "past_due" } as Stripe.Subscription;
    expect(await link(c.id, "cus_A1")).toMatchObject({ lapsedCleared: false });
    expect((await clientRow(c.id)).billingLapsed).toBe(true);
  });

  it("keeps the lapsed flag when a linked one-off is newer than a past-due subscription", async () => {
    const c = await shapeA({ billingLapsed: true });
    subs[0] = { ...subs[0], status: "past_due" } as Stripe.Subscription;
    intent("pi_A_oneoff", "cus_A1", 40000, "2026-12-10T15:00:00Z");
    expect(await link(c.id, "cus_A1", [], { pi_A_oneoff: 2 })).toMatchObject({ added: 5, lapsedCleared: false });
    expect((await paymentRows()).at(-1)).toMatchObject({ stripeObjectId: "pi_A_oneoff", kind: "upfront", source: "linked" });
    expect((await clientRow(c.id)).billingLapsed).toBe(true);
  });

  it("sets the lapsed flag when linking a past-due subscription behind a newer linked one-off, auditing only the link", async () => {
    const c = await shapeA();
    subs[0] = { ...subs[0], status: "past_due" } as Stripe.Subscription;
    intent("pi_A_oneoff", "cus_A1", 40000, "2026-12-10T15:00:00Z");
    expect(await link(c.id, "cus_A1", [], { pi_A_oneoff: 2 })).toMatchObject({ added: 5, lapsedCleared: false });
    expect((await clientRow(c.id)).billingLapsed).toBe(true);
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toEqual(["billing.linked"]);
  });

  it("tells a customer-index conflict (a link of the same customer committed first) from other errors", () => {
    expect(isCustomerConflict({ code: "23505", constraint_name: "clients_stripe_customer_id_uq" })).toBe(true);
    expect(isCustomerConflict({ message: "Failed query", cause: { code: "23505", constraint: "clients_stripe_customer_id_uq" } })).toBe(true);
    expect(isCustomerConflict({ code: "23505", constraint_name: "payments_stripe_object_id_uq" })).toBe(false);
    expect(isCustomerConflict(new Error("boom"))).toBe(false);
  });
});

describe("a Refresh after a renewal was moved in Stripe", () => {
  const moved = () => paidInvoice("in_moved", "sub_A1", "cus_A1", "2026-12-10T15:00:00Z", "2027-01-20T18:00:00Z", 0, { billing_reason: "subscription_update" });

  it("leaves out its $0 invoice, in the preview too, but not a $0 renewal", async () => {
    const c = await shapeA();
    await link(c.id, "cus_A1");
    const co = { name: "Morgan Sample", email: "morgan@example.com", phone: "(555) 555-0100", timezone: TZ, plan: "monthly" as const, months: 1, amountCents: 16000, currency: "USD" };
    const [row] = await db.insert(schema.checkouts).values({ ...co, status: "paid", clientId: c.id, paidAt: NOW, stripeSubscriptionId: "sub_A1", startsOn: "2026-12-20", renewalMovedAt: NOW }).returning();
    try {
      moved();
      const history = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
      expect((await previewLink(db, c.id, history, {}, 16000))!.plan.add).toEqual([]);
      expect(await link(c.id, "cus_A1")).toMatchObject({ added: 0, alreadyRecorded: 4, paidThrough: "2027-01-03" });
      paidInvoice("in_free", "sub_A1", "cus_A1", "2027-01-03T15:00:00Z", "2027-02-03T15:00:00Z", 0);
      expect(await link(c.id, "cus_A1")).toMatchObject({ added: 1, paidThrough: "2027-02-03" });
    } finally {
      await db.delete(schema.checkouts).where(eq(schema.checkouts.id, row.id));
    }
  });

  it("counts a renewal from the start date while Stripe does not follow it yet, in the preview too", async () => {
    const c = await shapeA();
    await link(c.id, "cus_A1");
    const co = { name: "Morgan Sample", email: "morgan@example.com", phone: "(555) 555-0100", timezone: TZ, plan: "monthly" as const, months: 1, amountCents: 16000, currency: "USD" };
    const [row] = await db.insert(schema.checkouts).values({ ...co, status: "paid", clientId: c.id, paidAt: NOW, stripeSubscriptionId: "sub_A1", startsOn: "2026-09-20" }).returning();
    try {
      const fifth = paidInvoice("in_A5", "sub_A1", "cus_A1", "2027-01-03T15:00:00Z", "2027-02-03T15:00:00Z");
      const history = await readStripeHistory(fake, { customerId: "cus_A1", guestSessionIds: [] });
      // Four months are recorded, so the fifth ends five months after the date: not on Stripe's 3 Feb.
      expect((await previewLink(db, c.id, history, {}, 16000))!.plan).toMatchObject({ add: [{ stripeObjectId: "in_A5", paidThrough: "2027-02-20" }], paidThrough: "2027-02-20" });
      expect(await link(c.id, "cus_A1")).toMatchObject({ added: 1, paidThrough: "2027-02-20" });
      // Its own event, delivered late, changes nothing.
      expect(await handleStripeEvent(db, invoiceEvent(fifth, "evt_late"), webhookStripe, NOW)).toBe("ignored");
      expect((await clientRow(c.id)).paidThrough).toBe("2027-02-20");
    } finally {
      await db.delete(schema.checkouts).where(eq(schema.checkouts.id, row.id));
    }
  });

  it("still records one for a client with no start date, as before", async () => {
    const c = await shapeA();
    moved();
    expect(await link(c.id, "cus_A1")).toMatchObject({ added: 5, paidThrough: "2027-01-20" });
  });
});

describe("linking and the webhook", () => {
  it("records an invoice once when the link comes first and its invoice.paid after", async () => {
    const c = await shapeA();
    await link(c.id, "cus_A1");
    expect(await handleStripeEvent(db, invoiceEvent(invoices[3], "evt_link_1"), webhookStripe, NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(4);
  });

  it("records an invoice once when the webhook records it before a refresh", async () => {
    const c = await shapeA();
    // Linked while only three invoices were paid; the fourth then arrives through the webhook.
    const fourth = invoices.splice(3, 1)[0];
    const paidBy = intents.splice(3, 1);
    await link(c.id, "cus_A1");
    invoices.splice(3, 0, fourth);
    intents.splice(3, 0, ...paidBy);
    expect(await handleStripeEvent(db, invoiceEvent(fourth, "evt_link_2"), webhookStripe, NOW)).toBe("renewed");
    expect(await link(c.id, "cus_A1")).toMatchObject({ added: 0, alreadyRecorded: 4 });
    const rows = await paymentRows();
    expect(rows.map((p) => [p.stripeObjectId, p.source])).toEqual([
      ["in_A1", "linked"],
      ["in_A2", "linked"],
      ["in_A3", "linked"],
      ["in_A4", "renewal"],
    ]);
  });

  it("records renewals after linking, on the linked subscription and on a new one found by the customer", async () => {
    const c = await shapeA();
    await link(c.id, "cus_A1");
    const next = paidInvoice("in_A5", "sub_A1", "cus_A1", "2027-01-03T15:00:00Z", "2027-02-03T15:00:00Z");
    expect(await handleStripeEvent(db, invoiceEvent(next, "evt_link_3"), webhookStripe, NOW)).toBe("renewed");
    // A subscription made in the Stripe dashboard later: no checkout and no payment yet, so only the customer finds it.
    const fresh = paidInvoice("in_N1", "sub_New", "cus_A1", "2027-02-03T15:00:00Z", "2027-03-03T15:00:00Z", 17000, { billing_reason: "subscription_create" });
    expect(await handleStripeEvent(db, invoiceEvent(fresh, "evt_link_4"), webhookStripe, NOW)).toBe("renewed");
    expect((await paymentRows()).slice(-2).map((p) => [p.stripeObjectId, p.source, p.clientId])).toEqual([
      ["in_A5", "renewal", c.id],
      ["in_N1", "renewal", c.id],
    ]);
    expect((await clientRow(c.id)).paidThrough).toBe("2027-03-03");
  });
});
