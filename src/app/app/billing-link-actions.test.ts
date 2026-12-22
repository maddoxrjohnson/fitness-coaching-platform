import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import type { CoachStripe } from "@/lib/billing/link-history";
import { ACTION_FAILED } from "@/lib/log/safe-action";

// Fictional people only: made-up names and example.com addresses.

// Each refusal before the step must come before any database access, so the stand-in fails the test if it is touched.
const refuseDb = async (): Promise<unknown> => {
  throw new Error("the refusal should come before any database access");
};
const getDb = vi.fn(refuseDb);
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
vi.mock("@/lib/auth", () => ({ requireCoach }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), redirect: () => {} }));

// Stripe never answers for real: the actions get this fake account, whose calls a test counts or makes fail.
let customers: Stripe.Customer[];
/** Customers deleted in Stripe: retrieveCustomer gives null for them, as for one Stripe never had. */
let deleted: Set<string>;
let sessions: Stripe.Checkout.Session[];
let invoices: Stripe.Invoice[];
let intents: Stripe.PaymentIntent[];
let subs: Stripe.Subscription[];
let calls: string[];
let failWith: Error | null;
const read = async <T,>(name: string, value: T): Promise<T> => {
  calls.push(name);
  if (failWith) throw failWith;
  return value;
};
const fake: CoachStripe = {
  customersByEmail: (email) => read("customersByEmail", customers.filter((c) => c.email === email)),
  customersByName: (name) => read("customersByName", customers.filter((c) => c.name === name)),
  retrieveCustomer: (id) => read("retrieveCustomer", customers.find((c) => c.id === id) ?? null),
  customerDeleted: (id) => read("customerDeleted", deleted.has(id)),
  completeSessionsByEmail: (email) => read("completeSessionsByEmail", sessions.filter((s) => s.customer_details?.email === email)),
  retrieveSession: (id) => read("retrieveSession", sessions.find((s) => s.id === id) ?? null),
  paidInvoices: (customer) => read("paidInvoices", invoices.filter((i) => i.customer === customer)),
  paymentIntents: (customer) => read("paymentIntents", intents.filter((p) => p.customer === customer)),
  retrievePaymentIntent: (id) => read("retrievePaymentIntent", intents.find((p) => p.id === id) ?? null),
  subscriptions: (customer) => read("subscriptions", subs.filter((s) => s.customer === customer)),
};
vi.mock("@/lib/billing/stripe", () => ({ coachStripe: () => fake, coachStripeConfigured: () => Boolean(process.env.STRIPE_COACH_KEY) }));

const { findStripeAction, previewStripeLinkAction, saveStripeLinkAction } = await import("./billing-link-actions");

const unix = (iso: string) => Date.parse(iso) / 1000;
const ID = "00000000-0000-4000-8000-000000000001";

function intent(id: string, cus: string | null, amount: number, paidAt: string): Stripe.PaymentIntent {
  const pi = {
    id,
    object: "payment_intent",
    customer: cus,
    status: "succeeded",
    amount,
    amount_received: amount,
    currency: "usd",
    created: unix(paidAt),
    latest_charge: { id: `ch_${id}`, created: unix(paidAt), refunded: false, amount_refunded: 0 },
  } as unknown as Stripe.PaymentIntent;
  intents.push(pi);
  return pi;
}

function paidInvoice(id: string, sub: string, cus: string, paidAt: string, periodEnd: string, amount = 16000) {
  const pi = intent(`pi_${id}`, cus, amount, paidAt);
  invoices.push({
    id,
    object: "invoice",
    customer: cus,
    status: "paid",
    amount_paid: amount,
    currency: "usd",
    created: unix(paidAt),
    status_transitions: { paid_at: unix(paidAt) },
    parent: { type: "subscription_details", subscription_details: { subscription: sub, metadata: null } },
    lines: { object: "list", data: [{ id: `il_${id}`, period: { start: unix(paidAt), end: unix(periodEnd) }, parent: null }] },
    payments: { object: "list", data: [{ id: `inpay_${id}`, status: "paid", payment: { type: "payment_intent", payment_intent: pi.id } }] },
  } as unknown as Stripe.Invoice);
}

function guestSession(id: string, email: string, amount: number, paidAt: string) {
  intent(`pi_${id}`, null, amount, paidAt);
  sessions.push({
    id,
    object: "checkout.session",
    status: "complete",
    payment_status: "paid",
    customer: null,
    customer_details: { email },
    payment_intent: `pi_${id}`,
    amount_total: amount,
    currency: "usd",
    created: unix(paidAt),
  } as unknown as Stripe.Checkout.Session);
}

/** A client with a guest one-off and then a monthly subscription under a customer with their email. */
function account() {
  guestSession("cs_test_G1", "casey@example.com", 39000, "2026-10-19T16:00:00Z");
  customers.push({ id: "cus_T1", object: "customer", name: "Casey Fixture", email: "casey@example.com", created: unix("2026-11-21T15:00:00Z") } as unknown as Stripe.Customer);
  subs.push({ id: "sub_T1", object: "subscription", customer: "cus_T1", status: "active", created: unix("2026-11-21T15:00:00Z"), cancel_at: null, cancel_at_period_end: false, canceled_at: null, ended_at: null, items: { data: [] } } as unknown as Stripe.Subscription);
  paidInvoice("in_T1", "sub_T1", "cus_T1", "2026-11-21T15:00:00Z", "2026-12-21T15:00:00Z");
}

beforeEach(() => {
  customers = [];
  deleted = new Set();
  sessions = [];
  invoices = [];
  intents = [];
  subs = [];
  calls = [];
  failWith = null;
  getDb.mockClear();
  revalidatePath.mockClear();
  requireCoach.mockClear();
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("STRIPE_COACH_KEY", "rk_test_placeholder"); // gitleaks:allow (fake key prefix)
});
afterEach(() => vi.unstubAllEnvs());

describe("refusals before the step", () => {
  // None of these may reach the database or Stripe, or revalidate a page.
  afterEach(() => {
    expect(getDb).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  const ok = { clientId: ID, customerId: "cus_T1", guestSessionIds: ["cs_test_G1"], months: { pi_cs_test_G1: 3 } };
  const all = [
    () => findStripeAction({ clientId: ID }),
    () => previewStripeLinkAction(ok),
    () => saveStripeLinkAction(ok),
  ];

  it("refuses in the demo", async () => {
    vi.stubEnv("DATABASE_URL", "");
    for (const step of all) expect(await step()).toEqual({ status: "error", message: "Stripe can't be linked in the demo." });
    expect(requireCoach).toHaveBeenCalledTimes(3);
  });

  it("says when the app has no Stripe key", async () => {
    vi.stubEnv("STRIPE_COACH_KEY", "");
    for (const step of all) expect(await step()).toEqual({ status: "error", message: "Stripe isn't set up on this app yet (STRIPE_COACH_KEY)." });
  });

  it("refuses a client id that is not one", async () => {
    for (const clientId of ["", "nope", 7, null, "00000000-0000-4000-8000-00000000000Z"]) {
      expect(await findStripeAction({ clientId })).toEqual({ status: "error", message: "That client no longer exists." });
      expect(await saveStripeLinkAction({ ...ok, clientId })).toEqual({ status: "error", message: "That client no longer exists." });
    }
  });

  it("refuses a customer id, session ids or months that are not what the page sends", async () => {
    expect(await findStripeAction({ clientId: ID, customerId: "sub_123" })).toEqual({ status: "error", message: "That isn't a Stripe customer id. It starts with cus_." });
    const unreadable = { status: "error", message: "The form could not be read. Reload the page and try again." };
    const bad = [
      { ...ok, customerId: "cus_x/../evil" },
      { ...ok, guestSessionIds: "cs_test_G1" },
      { ...ok, guestSessionIds: ["pi_123"] },
      { ...ok, guestSessionIds: Array.from({ length: 51 }, (_, i) => `cs_test_${i}`) },
      { ...ok, months: { pi_cs_test_G1: 0 } },
      { ...ok, months: { pi_cs_test_G1: 49 } },
      { ...ok, months: { pi_cs_test_G1: 1.5 } },
      { ...ok, months: { pi_cs_test_G1: "3" } },
      { ...ok, months: { "drop table": 3 } },
      { ...ok, months: [3] },
      // Nothing chosen.
      { ...ok, customerId: null, guestSessionIds: [] },
    ];
    for (const input of bad) {
      expect(await previewStripeLinkAction(input)).toEqual(unreadable);
      expect(await saveStripeLinkAction(input)).toEqual(unreadable);
    }
  });

  it("lets a signed-out request's redirect through", async () => {
    const signedOut = Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
    requireCoach.mockRejectedValueOnce(signedOut);
    await expect(findStripeAction({ clientId: ID })).rejects.toBe(signedOut);
  });
});

describe("the steps on a database", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let clientId: string;

  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((q) => pg.exec(q));
    db = drizzle(pg, { schema });
  });
  beforeEach(async () => {
    await db.delete(schema.subscriptions);
    await db.delete(schema.payments);
    await db.delete(schema.auditLog);
    await db.delete(schema.clients);
    [{ id: clientId }] = await db.insert(schema.clients).values({ displayName: "Casey Fixture", email: "casey@example.com", timezone: "America/Chicago", status: "active" }).returning({ id: schema.clients.id });
    getDb.mockImplementation(async () => db);
    account();
  });
  afterEach(() => getDb.mockImplementation(refuseDb));

  it("finds the customer and the guest payment, dated in the client's zone", async () => {
    expect(await findStripeAction({ clientId })).toEqual({
      status: "done",
      fixedCustomerId: null,
      goneCustomerId: null,
      searchedId: null,
      customers: [{ id: "cus_T1", name: "Casey Fixture", email: "casey@example.com", createdOn: "2026-11-21", paidInvoices: 1, oneOffs: 0, subscriptions: 1, linkedTo: null }],
      guestPayments: [{ sessionId: "cs_test_G1", email: "casey@example.com", paidOn: "2026-10-19", amountCents: 39000, currency: "USD", recorded: false, recordedElsewhere: false }],
    });
  });

  it("passes the link's own refusals through as they are", async () => {
    expect(await findStripeAction({ clientId, customerId: "cus_Nobody" })).toEqual({ status: "error", message: "No Stripe customer has that id." });
    await db.insert(schema.clients).values({ displayName: "Dana Other", timezone: "UTC", stripeCustomerId: "cus_T1" });
    expect(await saveStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [], months: {} })).toEqual({ status: "error", message: "That Stripe customer is already linked to Dana Other." });
  });

  it("puts Stripe's failures in plain words, never its own message", async () => {
    failWith = new Stripe.errors.StripePermissionError({ message: "rk_test_secret lacks rak_customer_read" }); // gitleaks:allow (fake key prefix)
    expect(await findStripeAction({ clientId })).toEqual({ status: "error", message: "The Stripe key can't read what linking needs. Check its permissions (STRIPE_COACH_KEY)." });
    failWith = new Stripe.errors.StripeAuthenticationError({ message: "Invalid API key" });
    expect(await previewStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [] })).toEqual({ status: "error", message: "Stripe refused the key. Check STRIPE_COACH_KEY." });
    failWith = new Stripe.errors.StripeInvalidRequestError({ message: "No such customer: 'cus_T1'", code: "resource_missing" });
    expect(await findStripeAction({ clientId })).toEqual({ status: "error", message: "That Stripe customer or payment no longer exists in Stripe." });
    failWith = new Stripe.errors.StripeConnectionError({ message: "socket hang up" });
    expect(await saveStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [], months: {} })).toEqual({ status: "error", message: "Stripe didn't answer. Try again." });
    failWith = new Error("something else");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await findStripeAction({ clientId })).toEqual({ status: "error", message: ACTION_FAILED });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("previews with a guessed months box, and with the months given", async () => {
    const choice = { clientId, customerId: "cus_T1", guestSessionIds: ["cs_test_G1"] };
    const first = await previewStripeLinkAction(choice);
    expect(first).toMatchObject({
      status: "done",
      add: [
        { id: "pi_cs_test_G1", paidOn: "2026-10-19", kind: "upfront", amountCents: 39000, months: 2, paidThrough: "2026-12-19" },
        { id: "in_T1", paidOn: "2026-11-21", kind: "monthly", amountCents: 16000, months: 1, paidThrough: "2026-12-21" },
      ],
      alreadyRecorded: 0,
      subscriptions: [{ id: "sub_T1", status: "active", endsOn: null }],
      // 39000 / the subscription's 16000 a month, rounded.
      months: { pi_cs_test_G1: 2 },
      paidThrough: "2026-12-21",
      currentPaidThrough: null,
    });
    const three = await previewStripeLinkAction({ ...choice, months: { pi_cs_test_G1: 3 } });
    expect(three).toMatchObject({ status: "done", months: { pi_cs_test_G1: 3 }, paidThrough: "2027-01-19" });
    expect(getDb).toHaveBeenCalled();
    expect(await db.select().from(schema.payments)).toEqual([]);
  });

  it("saves from a fresh read of Stripe, taking only the ids and months from the page", async () => {
    const before = calls.length;
    const posted = { clientId, customerId: "cus_T1", guestSessionIds: ["cs_test_G1"], months: { pi_cs_test_G1: 3 }, add: [{ id: "pi_forged", amountCents: 1 }], paidThrough: "2099-01-01" };
    expect(await saveStripeLinkAction(posted)).toEqual({ status: "done", message: "Recorded 2 payments. Paid through Jan 19, 2027." });
    expect(calls.slice(before)).toEqual(expect.arrayContaining(["paidInvoices", "paymentIntents", "subscriptions", "retrieveSession", "retrievePaymentIntent"]));
    expect((await db.select().from(schema.payments)).map((p) => p.stripeObjectId).sort()).toEqual(["in_T1", "pi_cs_test_G1"]);
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect(c).toMatchObject({ stripeCustomerId: "cus_T1", paidThrough: "2027-01-19" });
    expect(revalidatePath).toHaveBeenCalledWith("/app");
    expect(await saveStripeLinkAction(posted)).toEqual({ status: "done", message: "Nothing new to record. Paid through Jan 19, 2027." });
  });

  it("refuses in the preview, as Save does, a customer linked to another client or a payment recorded for one", async () => {
    const [other] = await db.insert(schema.clients).values({ displayName: "Dana Other", timezone: "UTC", stripeCustomerId: "cus_T1" }).returning({ id: schema.clients.id });
    expect(await previewStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [] })).toEqual({ status: "error", message: "That Stripe customer is already linked to Dana Other." });
    await db.update(schema.clients).set({ stripeCustomerId: null }).where(eq(schema.clients.id, other.id));
    await db.insert(schema.payments).values({ clientId: other.id, stripeObjectId: "pi_cs_test_G1", kind: "upfront", amountCents: 39000, currency: "USD", paidAt: new Date("2026-10-19T16:00:00Z"), paidThrough: "2027-01-19", source: "linked" });
    expect(await previewStripeLinkAction({ clientId, customerId: null, guestSessionIds: ["cs_test_G1"] })).toEqual({
      status: "error",
      message: "A payment from Stripe is already recorded for another client, or kept for a deleted person.",
    });
  });

  it("shows on a Refresh the paid-through Save then writes, for a client with payments already recorded", async () => {
    const choice = { clientId, customerId: "cus_T1", guestSessionIds: [] as string[] };
    expect(await saveStripeLinkAction({ ...choice, months: {} })).toMatchObject({ status: "done" });
    // A renewal lands in Stripe, and the coach later refreshes with the older guest one-off too.
    paidInvoice("in_T2", "sub_T1", "cus_T1", "2026-12-21T15:00:00Z", "2027-01-21T15:00:00Z");
    const refresh = { ...choice, guestSessionIds: ["cs_test_G1"], months: { pi_cs_test_G1: 3 } };
    const shown = await previewStripeLinkAction(refresh);
    expect(shown).toMatchObject({ status: "done", alreadyRecorded: 1, paidThrough: "2027-01-21" });
    expect(await saveStripeLinkAction(refresh)).toEqual({ status: "done", message: "Recorded 2 payments. Paid through Jan 21, 2027." });
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect(c.paidThrough).toBe(shown.status === "done" ? shown.paidThrough : "not shown");
    const oneOff = (await db.select().from(schema.payments)).find((p) => p.stripeObjectId === "pi_cs_test_G1");
    expect(oneOff?.paidThrough).toBe(shown.status === "done" ? shown.add.find((a) => a.id === "pi_cs_test_G1")?.paidThrough : "not shown");
  });

  it("refuses a one-off without months on Save", async () => {
    expect(await saveStripeLinkAction({ clientId, customerId: null, guestSessionIds: ["cs_test_G1"], months: {} })).toEqual({
      status: "error",
      message: "Enter the months covered for every one-off payment.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("keeps a linked client on its own customer: Find uses it, and another one is refused", async () => {
    await db.update(schema.clients).set({ stripeCustomerId: "cus_T1" }).where(eq(schema.clients.id, clientId));
    customers.push({ id: "cus_T2", object: "customer", name: "Someone Else", email: "else@example.com", created: unix("2026-01-01T00:00:00Z") } as unknown as Stripe.Customer);
    expect(await findStripeAction({ clientId, customerId: "cus_T2" })).toMatchObject({ status: "done", fixedCustomerId: "cus_T1", goneCustomerId: null, searchedId: "cus_T1" });
    expect(await previewStripeLinkAction({ clientId, customerId: "cus_T2", guestSessionIds: [] })).toEqual({
      status: "error",
      message: "This client is already linked to a Stripe customer; Refresh uses that customer.",
    });
    expect(await saveStripeLinkAction({ clientId, customerId: null, guestSessionIds: ["cs_test_G1"], months: { pi_cs_test_G1: 2 } })).toMatchObject({ status: "error" });
  });

  it("asks Stripe whether the customer was deleted only for a client that has one", async () => {
    expect(await findStripeAction({ clientId })).toMatchObject({ status: "done" });
    expect(await previewStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [] })).toMatchObject({ status: "done" });
    expect(await saveStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [], months: {} })).toMatchObject({ status: "done" });
    expect(calls).not.toContain("customerDeleted");
  });

  describe("a client whose Stripe customer was deleted in Stripe", () => {
    const dead = "cus_Dead";
    const stored = async () => (await db.select({ id: schema.clients.stripeCustomerId }).from(schema.clients).where(eq(schema.clients.id, clientId)))[0].id;
    beforeEach(async () => {
      await db.update(schema.clients).set({ stripeCustomerId: dead }).where(eq(schema.clients.id, clientId));
      deleted.add(dead);
    });

    it("is found as an unlinked client, with the deleted customer named", async () => {
      expect(await findStripeAction({ clientId })).toMatchObject({
        status: "done",
        fixedCustomerId: null,
        goneCustomerId: dead,
        searchedId: null,
        customers: [{ id: "cus_T1", linkedTo: null }],
      });
      expect(await findStripeAction({ clientId, customerId: "cus_T1" })).toMatchObject({ status: "done", fixedCustomerId: null, goneCustomerId: dead, searchedId: "cus_T1" });
    });

    it("previews and saves another customer, which replaces the deleted one", async () => {
      const choice = { clientId, customerId: "cus_T1", guestSessionIds: [] as string[] };
      expect(await previewStripeLinkAction(choice)).toMatchObject({ status: "done", add: [{ id: "in_T1" }] });
      expect(await saveStripeLinkAction({ ...choice, months: {} })).toEqual({
        status: "done",
        message: "Recorded 1 payment. Paid through Dec 21, 2026. Linked to the new Stripe customer.",
      });
      expect(await stored()).toBe("cus_T1");
      const [audit] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "billing.linked"));
      expect(audit.meta).toMatchObject({ customerLinked: true, customerReplaced: true });
    });

    it("saves guest payments only with no customer, keeping the deleted one stored", async () => {
      expect(await saveStripeLinkAction({ clientId, customerId: null, guestSessionIds: ["cs_test_G1"], months: { pi_cs_test_G1: 3 } })).toEqual({
        status: "done",
        message: "Recorded 1 payment. Paid through Jan 19, 2027.",
      });
      expect(await stored()).toBe(dead);
    });

    it("refuses the deleted customer itself", async () => {
      const refused = { status: "error", message: "This client's Stripe customer was deleted in Stripe. Close this and open Refresh again to pick another customer, or No customer." };
      expect(await previewStripeLinkAction({ clientId, customerId: dead, guestSessionIds: [] })).toEqual(refused);
      expect(await saveStripeLinkAction({ clientId, customerId: dead, guestSessionIds: [], months: {} })).toEqual(refused);
    });

    it("still refuses another customer when Stripe never had the stored one (not a deletion)", async () => {
      deleted.delete(dead);
      // Searched as the client's own customer, so Find says Stripe has no such id, as before.
      expect(await findStripeAction({ clientId })).toEqual({ status: "error", message: "No Stripe customer has that id." });
      const refused = { status: "error", message: "This client is already linked to a Stripe customer; Refresh uses that customer." };
      expect(await previewStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [] })).toEqual(refused);
      expect(await saveStripeLinkAction({ clientId, customerId: "cus_T1", guestSessionIds: [], months: {} })).toEqual(refused);
      expect(await stored()).toBe(dead);
    });
  });
});
