import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { PRICING } from "../site/pricing";
import { type PaidCheckoutInput, startCheckout, validateCheckout } from "./checkout";
import type { StripeCalls } from "./event-types";
import { handleStripeEvent as handle } from "./events";
import { deleteClient } from "../people/delete";
import { countNewPayments } from "./payment-notice";
import { billingStateLabel } from "./state";
import { firstPaidThrough, invoiceMonths } from "./stripe-objects";
import { CheckoutNotRecordedError } from "./subscription-events";
import { billingAlerts, getBillingPanel, termsEnding } from "./summary";
import { OPEN_CHECKOUT_TTL_MS, PENDING_CHECKOUT_TTL_MS } from "./unpaid-checkouts";

// Fictional payers only: example.com addresses and 555 numbers.
const PAYER = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago" };

// 15 Nov 2026, 3:00 AM UTC: still 14 Nov in Chicago.
const NOW = new Date("2026-11-15T03:00:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

// A fake Stripe: subscriptions it knows by id, and every cancel asked of it. Tests set `cancelError` to make cancels fail.
let stripeSubs: Map<string, Stripe.Subscription>;
let cancelled: string[];
let cancelError: Error | null;
const fakeStripe: StripeCalls = {
  async retrieveSubscription(id) {
    return stripeSubs.get(id) ?? null;
  },
  async cancelSubscription(id) {
    cancelled.push(id);
    if (cancelError) throw cancelError;
  },
  async setTrialEnd() {
    throw new Error("an event never moves a renewal");
  },
};
const handleStripeEvent = (d: typeof db, e: Stripe.Event, now?: Date) => handle(d, e, fakeStripe, now);

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  // No SITE_URL, as on a local copy, whatever the shell has: which sessions count as our site's (see "lost" below).
  vi.stubEnv("SITE_URL", "");
  stripeSubs = new Map();
  cancelled = [];
  cancelError = null;
  await db.delete(schema.subscriptions);
  await db.delete(schema.payments);
  await db.delete(schema.checkouts);
  await db.delete(schema.stripeEvents);
  await db.delete(schema.applications);
  await db.delete(schema.auditLog);
  await db.delete(schema.clients);
});

async function checkout(over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
  n += 1;
  const [row] = await db
    .insert(schema.checkouts)
    .values({ ...PAYER, plan: "monthly", months: 1, amountCents: 15000, currency: "USD", stripeSessionId: `cs_test_${n}`, ...over })
    .returning();
  return row;
}

function session(row: { id: string; stripeSessionId: string | null; plan: string }, over: Partial<Stripe.Checkout.Session> = {}): Stripe.Checkout.Session {
  return {
    id: row.stripeSessionId,
    object: "checkout.session",
    client_reference_id: row.id,
    payment_status: "paid",
    mode: row.plan === "monthly" ? "subscription" : "payment",
    customer: `cus_${row.id.slice(0, 8)}`,
    subscription: row.plan === "monthly" ? `sub_${row.id.slice(0, 8)}` : null,
    invoice: row.plan === "monthly" ? `in_${row.id.slice(0, 8)}` : null,
    payment_intent: row.plan === "upfront" ? `pi_${row.id.slice(0, 8)}` : null,
    amount_total: 12000,
    currency: "usd",
    // As startCheckout makes it; with no SITE_URL (as here unless a test sets it) any origin's /intake link counts.
    success_url: "https://site.example/intake?t=tok",
    ...over,
  } as unknown as Stripe.Checkout.Session;
}

// Stripe's own time for the event; tests that care pass a different one from the processing time.
function event(object: unknown, type = "checkout.session.completed", id = `evt_${++n}`, created = NOW): Stripe.Event {
  return { id, object: "event", type, created: created.getTime() / 1000, data: { object } } as unknown as Stripe.Event;
}

const clientRows = () => db.select().from(schema.clients);
const paymentRows = () => db.select().from(schema.payments);
const actions = async () => (await db.select().from(schema.auditLog)).map((a) => a.action).sort();

describe("firstPaidThrough", () => {
  it("counts from today in the client's time zone", () => {
    const s = session({ id: "x", stripeSessionId: "cs", plan: "upfront" });
    expect(firstPaidThrough(s, 3, "America/Chicago", NOW)).toBe("2027-02-14");
    expect(firstPaidThrough(s, 3, "UTC", NOW)).toBe("2027-02-15");
    expect(firstPaidThrough(s, 1, "America/Chicago", NOW)).toBe("2026-12-14");
    // Without a period end, one that renews every 6 months covers 6 too.
    expect(firstPaidThrough(session({ id: "x", stripeSessionId: "cs", plan: "monthly" }), 6, "America/Chicago", NOW)).toBe("2027-05-14");
  });

  it("uses an expanded subscription's period end for one that renews", () => {
    const s = session({ id: "x", stripeSessionId: "cs", plan: "monthly" }, {
      subscription: { id: "sub_test", items: { data: [{ current_period_end: Date.parse("2026-12-15T04:00:00Z") / 1000 }] } } as unknown as Stripe.Subscription,
    });
    expect(firstPaidThrough(s, 1, "America/Chicago", NOW)).toBe("2026-12-14");
  });
});

describe("checkout.session.completed", () => {
  it("makes a new client at Paid from the form when nobody has the email", async () => {
    const row = await checkout();
    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    const [c] = await clientRows();
    expect(c).toMatchObject({ displayName: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", status: "paid", paidThrough: "2026-12-14", stripeCustomerId: `cus_${row.id.slice(0, 8)}` });
    const [p] = await paymentRows();
    // Stripe's amount (after a promotion code), not ours.
    expect(p).toMatchObject({ months: 1, clientId: c.id, kind: "monthly", amountCents: 12000, currency: "USD", stripeObjectId: `in_${row.id.slice(0, 8)}`, paidThrough: "2026-12-14" });
    const [after] = await db.select().from(schema.checkouts);
    expect(after).toMatchObject({ status: "paid", clientId: c.id });
    expect(await actions()).toEqual(["checkout.paid", "client.add"]);
    expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toMatch(/Avery|avery@|555-0100/);
  });

  it("converts an open application with the same email and puts the client at Paid", async () => {
    const [app] = await db
      .insert(schema.applications)
      .values({ ...PAYER, email: "AVERY@example.com", timezone: "America/Denver", goal: "Get stronger.", experience: "One year.", trainingDays: 4, status: "reviewed" })
      .returning();
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 42000 });
    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    const [c] = await clientRows();
    expect(c).toMatchObject({ status: "paid", timezone: "America/Denver", paidThrough: "2027-02-14" });
    const [a] = await db.select().from(schema.applications).where(eq(schema.applications.id, app.id));
    expect(a).toMatchObject({ status: "converted", clientId: c.id });
    expect((await paymentRows())[0]).toMatchObject({ kind: "upfront", stripeObjectId: `pi_${row.id.slice(0, 8)}`, months: 3, source: "checkout" });
    expect(await actions()).toEqual(["application.convert", "checkout.paid"]);
  });

  it("moves an existing approved client to Paid and audits the stage change", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "Avery@Example.com", timezone: "UTC", status: "approved" }).returning();
    const row = await checkout();
    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    const rows = await clientRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: c.id, status: "paid", paidThrough: "2026-12-15" });
    const stage = (await db.select().from(schema.auditLog)).find((a) => a.action === "client.stage");
    expect(stage).toMatchObject({ entityId: c.id, meta: { from: "approved", to: "paid" } });
  });

  it("treats an existing client at Applied like Approved", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "applied" }).returning();
    expect(await handleStripeEvent(db, event(session(await checkout())), NOW)).toBe("paid");
    expect((await clientRows())[0]).toMatchObject({ id: c.id, status: "paid" });
    const stage = (await db.select().from(schema.auditLog)).find((a) => a.action === "client.stage");
    expect(stage).toMatchObject({ entityId: c.id, meta: { from: "applied", to: "paid" } });
  });

  it("moves a returning lapsed client to Paid on any paid checkout, with the stage audit", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "lapsed" }).returning();
    expect(await handleStripeEvent(db, event(session(await checkout())), NOW)).toBe("paid");
    expect((await clientRows())[0]).toMatchObject({ id: c.id, status: "paid" });
    const stage = (await db.select().from(schema.auditLog)).find((a) => a.action === "client.stage");
    expect(stage).toMatchObject({ entityId: c.id, meta: { from: "lapsed", to: "paid" } });
  });

  it("records the customer and subscription ids on the checkout and the payment", async () => {
    const row = await checkout();
    await handleStripeEvent(db, event(session(row)), NOW);
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cus = `cus_${row.id.slice(0, 8)}`;
    expect((await db.select().from(schema.checkouts))[0]).toMatchObject({ stripeCustomerId: cus, stripeSubscriptionId: sub });
    expect((await paymentRows())[0]).toMatchObject({ stripeSubscriptionId: sub });
    expect((await clientRows())[0].stripeCustomerId).toBe(cus);
  });

  it("keeps a client's existing Stripe customer when a later checkout makes a new one", async () => {
    await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "active", stripeCustomerId: "cus_first" });
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 42000 });
    await handleStripeEvent(db, event(session(row)), NOW);
    expect((await clientRows())[0].stripeCustomerId).toBe("cus_first");
    // The checkout still records the customer this payment came through, and upfront has no subscription.
    expect((await db.select().from(schema.checkouts))[0]).toMatchObject({ stripeCustomerId: `cus_${row.id.slice(0, 8)}`, stripeSubscriptionId: null });
    expect((await paymentRows())[0].stripeSubscriptionId).toBeNull();
  });

  it("dates the payment by the event's time, and records when it was handled separately", async () => {
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 42000 });
    // Paid on 10 Nov in Chicago, delivered (after retries) on the 15th.
    const paidAt = new Date("2026-11-10T18:00:00Z");
    await handleStripeEvent(db, event(session(row), "checkout.session.completed", "evt_late", paidAt), NOW);
    expect((await paymentRows())[0]).toMatchObject({ paidAt, recordedAt: NOW, paidThrough: "2027-02-10" });
    expect((await clientRows())[0].paidThrough).toBe("2027-02-10");
    expect((await db.select().from(schema.checkouts))[0].paidAt).toEqual(paidAt);
  });

  describe("a client who pays again while a monthly plan still renews", () => {
    const metas = async () => (await db.select().from(schema.auditLog)).filter((a) => a.action === "checkout.paid").map((a) => (a.meta as Record<string, unknown>).alsoRenewing);
    const buy = async (over: Partial<typeof schema.checkouts.$inferInsert> = {}) => {
      const row = await checkout(over);
      expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
      return `sub_${row.id.slice(0, 8)}`;
    };

    it("is recorded as usual and marked for the coach's alert, on the second payment only", async () => {
      await buy();
      await buy({ email: "AVERY@example.com" });
      expect(await metas()).toEqual([undefined, true]);
      expect(await clientRows()).toHaveLength(1);
      expect(await paymentRows()).toHaveLength(2);
    });

    it("is marked for an upfront block over a monthly plan too, and not for upfront over upfront", async () => {
      await buy({ plan: "upfront", months: 3 });
      await buy({ plan: "upfront", months: 3 });
      await buy();
      await buy({ plan: "upfront", months: 3 });
      expect(await metas()).toEqual([undefined, undefined, undefined, true]);
    });

    it("is marked apart when the plan still renewing is an archived client's with the same email", async () => {
      const sub = await buy();
      await db.update(schema.clients).set({ status: "archived" });
      await buy();
      expect(await clientRows()).toHaveLength(2);
      const [p] = await db.select().from(schema.payments).where(eq(schema.payments.stripeSubscriptionId, sub));
      await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: p.clientId!, status: "ended", eventAt: NOW });
      await db.update(schema.clients).set({ status: "archived" }).where(eq(schema.clients.id, p.clientId!));
      await buy({ email: "other@example.com" });
      expect(await metas()).toEqual([undefined, "archived", undefined]);
    });

    it("is not marked once the earlier plan has ended or is set to cancel", async () => {
      for (const status of ["ended", "cancelling"] as const) {
        const sub = await buy({ email: `${status}@example.com` });
        const [p] = await db.select().from(schema.payments).where(eq(schema.payments.stripeSubscriptionId, sub));
        await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: p.clientId!, status, eventAt: NOW });
        await buy({ email: `${status}@example.com` });
      }
      expect(await metas()).toEqual([undefined, undefined, undefined, undefined]);
    });
  });

  it("leaves an active client active on a renewal, and never shortens time already paid", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "active", paidThrough: "2027-06-01" }).returning();
    await db.insert(schema.applications).values({ ...PAYER, goal: "x", experience: "y", trainingDays: 3 });
    const row = await checkout();
    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    const [after] = await clientRows();
    expect(after).toMatchObject({ id: c.id, status: "active", paidThrough: "2027-06-01" });
    expect(await actions()).toEqual(["checkout.paid"]);
    // The open application is not converted when a client already has the email.
    expect((await db.select().from(schema.applications))[0].status).toBe("new");
  });

  it("starts a new upfront block where time already paid for ends", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "active", paidThrough: "2027-01-10" }).returning();
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 42000 });
    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    const [after] = await clientRows();
    expect(after).toMatchObject({ id: c.id, paidThrough: "2027-04-10" });
    expect((await paymentRows())[0]).toMatchObject({ paidThrough: "2027-04-10" });
  });

  it("counts an upfront block from today when earlier paid time has run out", async () => {
    await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "lapsed", paidThrough: "2026-10-01" });
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 42000 });
    await handleStripeEvent(db, event(session(row)), NOW);
    expect((await clientRows())[0].paidThrough).toBe("2027-02-15");
  });

  it("records a checkout a 100% promotion code made free", async () => {
    const row = await checkout();
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "no_payment_required", amount_total: 0 })), NOW)).toBe("paid");
    expect((await clientRows())[0].status).toBe("paid");
    expect((await paymentRows())[0].amountCents).toBe(0);
  });

  it("ignores an archived client with the same email and makes a new one", async () => {
    await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "archived" });
    await handleStripeEvent(db, event(session(await checkout())), NOW);
    expect((await clientRows()).map((c) => c.status).sort()).toEqual(["archived", "paid"]);
  });

  it("changes nothing when the same event comes again", async () => {
    const row = await checkout();
    const e = event(session(row));
    expect(await handleStripeEvent(db, e, NOW)).toBe("paid");
    expect(await handleStripeEvent(db, e, NOW)).toBe("duplicate");
    expect(await clientRows()).toHaveLength(1);
    expect(await paymentRows()).toHaveLength(1);
  });

  it("records nothing for a second event on a checkout already paid", async () => {
    const row = await checkout();
    await handleStripeEvent(db, event(session(row)), NOW);
    expect(await handleStripeEvent(db, event(session(row), "checkout.session.async_payment_succeeded"), NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(1);
  });

  it("marks a session that is not paid yet pending, then acts on its async success", async () => {
    const row = await checkout();
    const completed = event(session(row, { payment_status: "unpaid" }));
    expect(await handleStripeEvent(db, completed, NOW)).toBe("pending");
    expect((await db.select().from(schema.checkouts))[0]).toMatchObject({ status: "pending", clientId: null, paidAt: null });
    expect(await clientRows()).toHaveLength(0);
    expect(await paymentRows()).toHaveLength(0);
    // The same delivery again, and a second completed event, change nothing.
    expect(await handleStripeEvent(db, completed, NOW)).toBe("duplicate");
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts))[0].status).toBe("pending");
    const audited = (await db.select().from(schema.auditLog)).filter((a) => a.action === "checkout.pending");
    expect(audited).toEqual([expect.objectContaining({ entity: "checkout", entityId: row.id, meta: {} })]);

    const succeeded = event(session(row), "checkout.session.async_payment_succeeded");
    expect(await handleStripeEvent(db, succeeded, NOW)).toBe("paid");
    const [c] = await clientRows();
    expect(c).toMatchObject({ email: "avery@example.com", status: "paid", paidThrough: "2026-12-14" });
    expect(await paymentRows()).toEqual([expect.objectContaining({ clientId: c.id, stripeObjectId: `in_${row.id.slice(0, 8)}`, amountCents: 12000 })]);
    expect((await db.select().from(schema.checkouts))[0]).toMatchObject({ status: "paid", clientId: c.id });
    expect(await handleStripeEvent(db, succeeded, NOW)).toBe("duplicate");
    // A completed event arriving late leaves the paid checkout alone.
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts))[0].status).toBe("paid");
    expect(await paymentRows()).toHaveLength(1);
  });

  it("records an upfront delayed payment once it settles", async () => {
    const row = await checkout({ plan: "upfront", months: 3, amountCents: 36000 });
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW)).toBe("pending");
    expect(await handleStripeEvent(db, event(session(row), "checkout.session.async_payment_succeeded"), NOW)).toBe("paid");
    expect(await paymentRows()).toEqual([expect.objectContaining({ kind: "upfront", stripeObjectId: `pi_${row.id.slice(0, 8)}` })]);
  });

  it("never pays a checkout from a session whose id is not the one stored for it, and ignores a reference not ours", async () => {
    const row = await checkout();
    // Our reference and return link with another session id: paid money with no checkout to record it against (below).
    expect(await handleStripeEvent(db, event(session(row, { id: "cs_test_other" })), NOW)).toBe("lost");
    // An unpaid (settling) one waits for its paid event, which is the one that counts.
    expect(await handleStripeEvent(db, event(session(row, { id: "cs_test_other_2", payment_status: "unpaid" })), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(session(row, { client_reference_id: null })), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(session(row, { client_reference_id: "not-a-uuid" })), NOW)).toBe("ignored");
    expect(await clientRows()).toHaveLength(0);
    expect((await db.select().from(schema.checkouts))[0].status).toBe("open");
  });

  it("records a paid session whose checkout is gone once, acknowledging every delivery", async () => {
    vi.stubEnv("SITE_URL", "https://site.example");
    try {
      // Purged at 48 hours while Stripe was still retrying: the reference and return link are ours, the row is gone.
      const ref = "11111111-2222-4333-8444-555555555555";
      const lost = session({ id: ref, stripeSessionId: "cs_test_lost", plan: "upfront" });
      const e = event(lost);
      for (const type of ["checkout.session.completed", "checkout.session.async_payment_succeeded"]) {
        expect(await handleStripeEvent(db, { ...e, type } as Stripe.Event, NOW)).toBe("lost");
      }
      // A retry, or a resend from Stripe's dashboard: the same event id, still not recorded, still one audit row.
      expect(await handleStripeEvent(db, e, NOW)).toBe("lost");
      const audit = await db.select().from(schema.auditLog);
      expect(audit).toEqual([
        expect.objectContaining({ action: "checkout.lost", entity: "checkout", entityId: ref, meta: { session: "cs_test_lost", mode: "payment", paymentStatus: "paid" } }),
      ]);
      expect((await db.select().from(schema.stripeEvents)).map((r) => r.id)).toEqual(["checkout.lost:cs_test_lost"]);
      expect(await clientRows()).toHaveLength(0);
      expect(await paymentRows()).toHaveLength(0);

      // A second lost session gets its own row.
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_test_lost_2" }), NOW)).toBe("lost");
      // Sessions our site did not make are ignored: no reference of ours, another site's return link (another
      // integration, or the other environment's endpoint), or a return link that is not the intake.
      const notOurs = [
        { id: "cs_other", client_reference_id: "order-17" },
        { id: "cs_none", client_reference_id: null },
        { id: "cs_dev", success_url: "https://dev.site.example/intake?t=tok" },
        { id: "cs_thanks", success_url: "https://site.example/thanks?t=tok" },
        { id: "cs_no_link", success_url: null },
      ];
      for (const over of notOurs) expect(await handleStripeEvent(db, event({ ...lost, ...over }), NOW), over.id).toBe("ignored");
      // Without SITE_URL (a local copy), any origin's /intake link with a token, and still not another path.
      vi.stubEnv("SITE_URL", "");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_local", success_url: "http://localhost:3000/intake?t=tok" }), NOW)).toBe("lost");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_local_2", success_url: "http://localhost:3000/intake" }), NOW)).toBe("ignored");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_local_3", success_url: "http://localhost:3000/checkout?t=tok" }), NOW)).toBe("ignored");
      // A waitlist entry's offer returns to exactly /checkout/done.
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_local_offer", success_url: "http://localhost:3000/checkout/done" }), NOW)).toBe("lost");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_local_4", success_url: "http://localhost:3000/checkout/done?x=1" }), NOW)).toBe("ignored");
      vi.stubEnv("SITE_URL", "https://site.example");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_offer", success_url: "https://site.example/checkout/done" }), NOW)).toBe("lost");
      expect(await handleStripeEvent(db, event({ ...lost, id: "cs_offer_dev", success_url: "https://dev.site.example/checkout/done" }), NOW)).toBe("ignored");
      expect(await actions()).toEqual(["checkout.lost", "checkout.lost", "checkout.lost", "checkout.lost", "checkout.lost"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rolls everything back, the event id included, when handling fails", async () => {
    const row = await checkout();
    // Another client already holds this Stripe customer, so the update breaks the unique index.
    await db.insert(schema.clients).values({ displayName: "Other", email: "other@example.com", timezone: "UTC", status: "active", stripeCustomerId: "cus_taken" });
    const e = event(session(row, { customer: "cus_taken" }));
    await expect(handleStripeEvent(db, e, NOW)).rejects.toThrow();
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
    expect(await paymentRows()).toHaveLength(0);
    expect(await clientRows()).toHaveLength(1);
  });
});

describe("other events", () => {
  it("records and ignores event types it does not act on", async () => {
    expect(await handleStripeEvent(db, event({ id: "ch_1" }, "charge.succeeded", "evt_unknown"), NOW)).toBe("ignored");
    expect(await db.select().from(schema.stripeEvents)).toEqual([expect.objectContaining({ id: "evt_unknown" })]);
    expect(await db.select().from(schema.auditLog)).toHaveLength(0);
  });

  it("deletes an open checkout when its session expires", async () => {
    const row = await checkout();
    const other = await checkout();
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("expired");
    expect((await db.select().from(schema.checkouts)).map((r) => r.id)).toEqual([other.id]);
  });

  it("ignores an expiry whose session id is not the one stored for the checkout", async () => {
    const row = await checkout();
    expect(await handleStripeEvent(db, event(session(row, { id: "cs_test_other", payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("ignored");
    expect(await db.select().from(schema.checkouts)).toHaveLength(1);
  });

  it("keeps a pending checkout when an expiry arrives for it", async () => {
    const row = await checkout();
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts))[0].status).toBe("pending");
  });

  it("deletes a pending or open checkout when its delayed payment fails", async () => {
    const pending = await checkout();
    const open = await checkout();
    const other = await checkout();
    await handleStripeEvent(db, event(session(pending, { payment_status: "unpaid" })), NOW);
    const failed = event(session(pending, { payment_status: "unpaid" }), "checkout.session.async_payment_failed");
    expect(await handleStripeEvent(db, failed, NOW)).toBe("payment_failed");
    expect(await handleStripeEvent(db, failed, NOW)).toBe("duplicate");
    // The failure can beat the completed event; that one is then ignored.
    expect(await handleStripeEvent(db, event(session(open, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(await handleStripeEvent(db, event(session(open, { payment_status: "unpaid" })), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts)).map((r) => r.id)).toEqual([other.id]);
    expect(await clientRows()).toHaveLength(0);
    expect(await paymentRows()).toHaveLength(0);
  });

  it("ignores a payment failure for a checkout already paid, or a session not ours", async () => {
    const row = await checkout();
    await handleStripeEvent(db, event(session(row)), NOW);
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts))[0].status).toBe("paid");
    expect(await paymentRows()).toHaveLength(1);
    const mine = await checkout();
    expect(await handleStripeEvent(db, event(session(mine, { id: "cs_test_other" }), "checkout.session.async_payment_failed"), NOW)).toBe("ignored");
    expect(await db.select().from(schema.checkouts)).toHaveLength(2);
  });

  it("ignores an expiry for a checkout already paid, and keeps it", async () => {
    const row = await checkout();
    await handleStripeEvent(db, event(session(row)), NOW);
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("ignored");
    expect((await db.select().from(schema.checkouts))[0].status).toBe("paid");
  });
});

// A monthly payer already through checkout: client, paid checkout and first payment, all on sub/cus ids of their own.
async function monthlyClient(timezone = "America/Chicago") {
  const row = await checkout({ timezone });
  await handleStripeEvent(db, event(session(row)), NOW);
  const [c] = await clientRows();
  return { client: c, sub: `sub_${row.id.slice(0, 8)}`, cus: `cus_${row.id.slice(0, 8)}`, firstInvoice: `in_${row.id.slice(0, 8)}` };
}

const unix = (iso: string) => Date.parse(iso) / 1000;

// An invoice in the API's current shape: the subscription under parent.subscription_details, the service period on
// the lines.
function invoice(id: string, sub: string | null, cus: string | null, periodEnd: string, over: Record<string, unknown> = {}): Stripe.Invoice {
  return {
    id,
    object: "invoice",
    customer: cus,
    amount_paid: 15000,
    currency: "usd",
    billing_reason: "subscription_cycle",
    parent: sub ? { type: "subscription_details", quote_details: null, subscription_details: { subscription: sub, metadata: null } } : null,
    lines: {
      object: "list",
      data: [{ id: `il_${id}`, object: "line_item", period: { start: unix(periodEnd) - 30 * 86400, end: unix(periodEnd) }, parent: null }],
    },
    ...over,
  } as unknown as Stripe.Invoice;
}

function subscription(id: string, cus: string, over: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id,
    object: "subscription",
    customer: cus,
    status: "active",
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: null,
    ended_at: null,
    items: { object: "list", data: [{ id: "si_1", current_period_end: unix("2026-12-15T04:00:00Z") }] },
    ...over,
  } as unknown as Stripe.Subscription;
}

const subRows = () => db.select().from(schema.subscriptions);

describe("invoice.paid", () => {
  it("records a renewal and moves paid-through to the period end in the client's zone", async () => {
    const { client, sub, cus } = await monthlyClient();
    expect(client.paidThrough).toBe("2026-12-14");
    const paidAt = new Date("2026-12-15T05:00:00Z");
    // Ends 15 Jan, 4:00 AM UTC: still the 14th in Chicago.
    const e = event(invoice("in_renew_1", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", "evt_renew", paidAt);
    expect(await handleStripeEvent(db, e, NOW)).toBe("renewed");
    expect((await clientRows())[0]).toMatchObject({ paidThrough: "2027-01-14", status: "paid", billingLapsed: false });
    const renewal = (await paymentRows()).find((p) => p.stripeObjectId === "in_renew_1");
    expect(renewal).toMatchObject({ clientId: client.id, kind: "monthly", amountCents: 15000, currency: "USD", stripeSubscriptionId: sub, paidAt, recordedAt: NOW, paidThrough: "2027-01-14" });
    const audit = (await db.select().from(schema.auditLog)).find((a) => a.action === "invoice.paid");
    expect(audit).toMatchObject({ entityId: client.id, meta: { amountCents: 15000, paidThrough: "2027-01-14" } });
    expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toMatch(/Avery|avery@|555-0100/);
  });

  it("audits a renewal with the client's stage only while they are at Lapsed or Archived", async () => {
    const { client, sub, cus } = await monthlyClient();
    for (const [i, status] of (["active", "lapsed", "archived"] as const).entries()) {
      await db.update(schema.clients).set({ status }).where(eq(schema.clients.id, client.id));
      const paidAt = new Date(`2027-0${i + 1}-15T05:00:00Z`);
      expect(await handleStripeEvent(db, event(invoice(`in_stage_${i}`, sub, cus, `2027-0${i + 2}-15T04:00:00Z`), "invoice.paid", undefined, paidAt), NOW)).toBe("renewed");
      expect((await clientRows())[0].status).toBe(status);
    }
    const audits = (await db.select().from(schema.auditLog)).filter((a) => a.action === "invoice.paid");
    expect(audits.map((a) => (a.meta as { stage?: unknown }).stage)).toEqual([undefined, "lapsed", "archived"]);
    // Nothing taken, as with a promotion code for all of it: nobody was charged.
    const free = { ...invoice("in_stage_free", sub, cus, "2027-05-15T04:00:00Z"), amount_paid: 0 };
    expect(await handleStripeEvent(db, event(free, "invoice.paid", undefined, new Date("2027-04-15T05:00:00Z")), NOW)).toBe("renewed");
    const last = (await db.select().from(schema.auditLog)).filter((a) => a.action === "invoice.paid" && (a.meta as { amountCents: number }).amountCents === 0);
    expect(last.map((a) => "stage" in (a.meta as object))).toEqual([false]);
  });

  it("ignores the $0 invoice of a moved renewal only for a sign-up with a start date", async () => {
    const { client, sub, cus } = await monthlyClient();
    const over = { amount_paid: 0, billing_reason: "subscription_update" };
    const paidInvoice = (id: string, end: string, o: Record<string, unknown> = {}) => handleStripeEvent(db, event(invoice(id, sub, cus, end, o), "invoice.paid"), NOW);
    // With no start date, the coach extended the plan in Stripe himself: paid-through follows, as it always has.
    expect(await paidInvoice("in_extended", "2027-01-20T18:00:00Z", over)).toBe("renewed");
    expect((await clientRows())[0].paidThrough).toBe("2027-01-20");

    await db.update(schema.checkouts).set({ startsOn: "2026-11-20", renewalMovedAt: NOW }).where(eq(schema.checkouts.clientId, client.id));
    const before = [await clientRows(), await paymentRows(), await actions()];
    expect(await paidInvoice("in_moved", "2027-02-20T18:00:00Z", over)).toBe("ignored");
    expect([await clientRows(), await paymentRows(), await actions()]).toEqual(before);
    // A renewal made free by a promotion code, and a plan changed for money, are still payments.
    expect(await paidInvoice("in_free", "2027-02-21T04:00:00Z", { amount_paid: 0 })).toBe("renewed");
    expect(await paidInvoice("in_changed", "2027-03-21T04:00:00Z", { billing_reason: "subscription_update" })).toBe("renewed");
  });

  it("does not count the first invoice twice", async () => {
    const { sub, cus, firstInvoice } = await monthlyClient();
    const e = event(invoice(firstInvoice, sub, cus, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" }), "invoice.paid");
    expect(await handleStripeEvent(db, e, NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(1);
    expect(await actions()).toEqual(["checkout.paid", "client.add"]);
  });

  it("ignores an invoice for a subscription and customer nobody has", async () => {
    await monthlyClient();
    expect(await handleStripeEvent(db, event(invoice("in_x", "sub_unknown", "cus_unknown", "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(invoice("in_y", null, "cus_unknown", "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(1);
  });

  it("falls back to the client's Stripe customer when the subscription is not known", async () => {
    const { client, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, event(invoice("in_other", "sub_new", cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("renewed");
    expect((await paymentRows()).find((p) => p.stripeObjectId === "in_other")).toMatchObject({ clientId: client.id, stripeSubscriptionId: "sub_new" });
  });

  it("finds the subscription on a line when the invoice has no parent", async () => {
    const { client, sub } = await monthlyClient();
    const inv = invoice("in_line", null, null, "2027-01-15T04:00:00Z");
    (inv.lines.data[0] as unknown as Record<string, unknown>).parent = { type: "subscription_item_details", subscription_item_details: { subscription: sub } };
    expect(await handleStripeEvent(db, event(inv, "invoice.paid"), NOW)).toBe("renewed");
    expect((await clientRows())[0]).toMatchObject({ id: client.id, paidThrough: "2027-01-14" });
  });

  it("never moves paid-through backwards", async () => {
    const { client, sub, cus } = await monthlyClient();
    await db.update(schema.clients).set({ paidThrough: "2027-03-01" }).where(eq(schema.clients.id, client.id));
    expect(await handleStripeEvent(db, event(invoice("in_old", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("renewed");
    expect((await clientRows())[0].paidThrough).toBe("2027-03-01");
  });

  it("changes nothing when the same event or invoice comes again", async () => {
    const { sub, cus } = await monthlyClient();
    const e = event(invoice("in_renew", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid");
    expect(await handleStripeEvent(db, e, NOW)).toBe("renewed");
    expect(await handleStripeEvent(db, e, NOW)).toBe("duplicate");
    expect(await handleStripeEvent(db, event(invoice("in_renew", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(2);
  });
});

describe("invoice.payment_failed", () => {
  it("sets the lapsed flag, and a later paid invoice clears it", async () => {
    const { client, sub, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, event(invoice("in_fail", sub, cus, "2027-01-15T04:00:00Z"), "invoice.payment_failed"), NOW)).toBe("failed");
    expect((await clientRows())[0]).toMatchObject({ billingLapsed: true, status: "paid", paidThrough: "2026-12-14" });
    const lapsed = (await db.select().from(schema.auditLog)).find((a) => a.action === "billing.lapsed");
    expect(lapsed).toMatchObject({ entityId: client.id, meta: { invoice: "in_fail" } });
    // A second failure (Stripe's retry) changes nothing more.
    expect(await handleStripeEvent(db, event(invoice("in_fail", sub, cus, "2027-01-15T04:00:00Z"), "invoice.payment_failed"), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(invoice("in_fail", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW)).toBe("renewed");
    expect((await clientRows())[0]).toMatchObject({ billingLapsed: false, paidThrough: "2027-01-14" });
    expect((await db.select().from(schema.auditLog)).find((a) => a.action === "invoice.paid")?.meta).toMatchObject({ lapsedCleared: true });
  });

  it("ignores a failure that arrives after its invoice was paid", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, event(invoice("in_late", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW);
    expect(await handleStripeEvent(db, event(invoice("in_late", sub, cus, "2027-01-15T04:00:00Z"), "invoice.payment_failed"), NOW)).toBe("ignored");
    expect((await clientRows())[0].billingLapsed).toBe(false);
  });

  it("ignores a failure for an unknown subscription", async () => {
    await monthlyClient();
    expect(await handleStripeEvent(db, event(invoice("in_z", "sub_unknown", "cus_unknown", "2027-01-15T04:00:00Z"), "invoice.payment_failed"), NOW)).toBe("ignored");
    expect((await clientRows())[0].billingLapsed).toBe(false);
  });
});

describe("customer.subscription.updated and deleted", () => {
  it("records cancel at period end with its end date, then clears it when undone", async () => {
    const { client, sub, cus } = await monthlyClient();
    const at = (iso: string) => new Date(iso);
    const cancel = subscription(sub, cus, { cancel_at_period_end: true, cancel_at: unix("2026-12-15T04:00:00Z") });
    expect(await handleStripeEvent(db, event(cancel, "customer.subscription.updated", "evt_c1", at("2026-11-20T00:00:00Z")), NOW)).toBe("subscription");
    expect(await subRows()).toEqual([expect.objectContaining({ stripeSubscriptionId: sub, clientId: client.id, status: "cancelling", endsOn: "2026-12-14" })]);
    const undo = subscription(sub, cus);
    expect(await handleStripeEvent(db, event(undo, "customer.subscription.updated", "evt_c2", at("2026-11-21T00:00:00Z")), NOW)).toBe("subscription");
    expect(await subRows()).toEqual([expect.objectContaining({ status: "active", endsOn: null })]);
    // The stage is the coach's to change.
    expect((await clientRows())[0].status).toBe("paid");
    const audits = (await db.select().from(schema.auditLog)).filter((a) => a.action === "subscription.status").map((a) => a.meta);
    expect(audits).toEqual(expect.arrayContaining([{ from: "active", to: "cancelling", endsOn: "2026-12-14" }, { from: "cancelling", to: "active", endsOn: null }]));
  });

  it("uses the items' period end when only cancel_at_period_end is set", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, event(subscription(sub, cus, { cancel_at_period_end: true }), "customer.subscription.updated"), NOW);
    expect((await subRows())[0]).toMatchObject({ status: "cancelling", endsOn: "2026-12-14" });
  });

  it("ignores an older update that arrives after a newer one", async () => {
    const { sub, cus } = await monthlyClient();
    const late = new Date("2026-11-21T00:00:00Z");
    const early = new Date("2026-11-20T00:00:00Z");
    await handleStripeEvent(db, event(subscription(sub, cus, { cancel_at_period_end: true }), "customer.subscription.updated", "evt_new", late), NOW);
    expect(await handleStripeEvent(db, event(subscription(sub, cus), "customer.subscription.updated", "evt_old", early), NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("cancelling");
  });

  it("records an active row, but no audit, for an update that changes nothing we track", async () => {
    const { sub, cus } = await monthlyClient();
    const at = new Date("2026-11-20T00:00:00Z");
    expect(await handleStripeEvent(db, event(subscription(sub, cus), "customer.subscription.updated", "evt_same", at), NOW)).toBe("ignored");
    expect(await subRows()).toEqual([expect.objectContaining({ status: "active", endsOn: null, eventAt: at })]);
    expect(await actions()).toEqual(["checkout.paid", "client.add"]);
  });

  const at = (iso: string) => new Date(iso);
  const statusAudits = async () => (await db.select().from(schema.auditLog)).filter((a) => a.action === "subscription.status").map((a) => a.meta);

  it("keeps an undo delivered before its cancel: the later undo wins", async () => {
    const { sub, cus } = await monthlyClient();
    const undo = event(subscription(sub, cus), "customer.subscription.updated", "evt_undo", at("2026-11-20T00:00:02Z"));
    const cancel = event(subscription(sub, cus, { cancel_at_period_end: true }), "customer.subscription.updated", "evt_cancel", at("2026-11-20T00:00:01Z"));
    expect(await handleStripeEvent(db, undo, NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, cancel, NOW)).toBe("ignored");
    expect(await subRows()).toEqual([expect.objectContaining({ status: "active", endsOn: null, eventAt: at("2026-11-20T00:00:02Z") })]);
    expect(await statusAudits()).toEqual([]);
  });

  it("applies cancel, undo, cancel delivered as 1, 3, 2: still cancelling", async () => {
    const { sub, cus } = await monthlyClient();
    const cancel = (id: string, t: string) => event(subscription(sub, cus, { cancel_at_period_end: true }), "customer.subscription.updated", id, at(t));
    expect(await handleStripeEvent(db, cancel("evt_1", "2026-11-20T00:00:01Z"), NOW)).toBe("subscription");
    expect(await handleStripeEvent(db, cancel("evt_3", "2026-11-20T00:00:03Z"), NOW)).toBe("ignored");
    const undo = event(subscription(sub, cus), "customer.subscription.updated", "evt_2", at("2026-11-20T00:00:02Z"));
    expect(await handleStripeEvent(db, undo, NOW)).toBe("ignored");
    expect(await subRows()).toEqual([expect.objectContaining({ status: "cancelling", endsOn: "2026-12-14", eventAt: at("2026-11-20T00:00:03Z") })]);
    expect(await statusAudits()).toEqual([{ from: "active", to: "cancelling", endsOn: "2026-12-14" }]);
  });

  it("changes nothing for a repeat at the same time under a new event id", async () => {
    const { sub, cus } = await monthlyClient();
    const t = at("2026-11-20T00:00:01Z");
    const cancel = (id: string) => event(subscription(sub, cus, { cancel_at_period_end: true }), "customer.subscription.updated", id, t);
    expect(await handleStripeEvent(db, cancel("evt_a"), NOW)).toBe("subscription");
    expect(await handleStripeEvent(db, cancel("evt_b"), NOW)).toBe("ignored");
    expect(await subRows()).toEqual([expect.objectContaining({ status: "cancelling", endsOn: "2026-12-14", eventAt: t })]);
    expect(await statusAudits()).toHaveLength(1);
  });

  it("records that a subscription ended, and keeps it ended", async () => {
    const { client, sub, cus } = await monthlyClient();
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2026-12-15T04:00:00Z"), canceled_at: unix("2026-11-20T00:00:00Z") });
    const e = event(ended, "customer.subscription.deleted", "evt_del", new Date("2026-12-15T04:00:05Z"));
    expect(await handleStripeEvent(db, e, NOW)).toBe("subscription");
    expect(await subRows()).toEqual([expect.objectContaining({ clientId: client.id, status: "ended", endsOn: "2026-12-14" })]);
    expect(await handleStripeEvent(db, e, NOW)).toBe("duplicate");
    expect(await handleStripeEvent(db, event(subscription(sub, cus), "customer.subscription.updated", "evt_after", new Date("2026-12-16T00:00:00Z")), NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("ended");
    expect((await clientRows())[0].status).toBe("paid");
  });

  it("falls back to the customer, and ignores a subscription nobody has", async () => {
    const { client, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, event(subscription("sub_nobody", "cus_nobody", { cancel_at_period_end: true }), "customer.subscription.updated"), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(subscription("sub_other", cus, { cancel_at_period_end: true }), "customer.subscription.updated"), NOW)).toBe("subscription");
    expect(await subRows()).toEqual([expect.objectContaining({ stripeSubscriptionId: "sub_other", clientId: client.id })]);
  });
});

describe("a payment problem belongs to its subscription", () => {
  const failed = (inv: string, sub: string, cus: string, t: string) =>
    event(invoice(inv, sub, cus, "2027-01-15T04:00:00Z"), "invoice.payment_failed", `evt_f_${inv}_${t}`, new Date(t));
  const lapsed = async () => (await clientRows())[0].billingLapsed;

  it("marks the subscription past due with the flag, and invoice.paid clears both", async () => {
    const { sub, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW)).toBe("failed");
    expect((await subRows())[0]).toMatchObject({ stripeSubscriptionId: sub, status: "past_due" });
    expect(await lapsed()).toBe(true);
    const paid = event(invoice("in_f", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", "evt_p", new Date("2026-12-17T05:00:00Z"));
    expect(await handleStripeEvent(db, paid, NOW)).toBe("renewed");
    expect((await subRows())[0]).toMatchObject({ status: "active", endsOn: null });
    expect(await lapsed()).toBe(false);
  });

  it("keeps the problem when a late paid invoice is older than a newer failure", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, failed("in_new", sub, cus, "2027-01-15T05:00:00Z"), NOW);
    const late = event(invoice("in_old", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", "evt_old_paid", new Date("2026-12-15T05:00:00Z"));
    expect(await handleStripeEvent(db, late, NOW)).toBe("renewed");
    expect((await subRows())[0].status).toBe("past_due");
    expect(await lapsed()).toBe(true);
  });

  it("ignores a failure older than the subscription's last event", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, event(subscription(sub, cus), "customer.subscription.updated", "evt_u", new Date("2026-12-16T00:00:00Z")), NOW);
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("active");
    expect(await lapsed()).toBe(false);
  });

  it.each(["monthly", "upfront"] as const)("is cleared by a fresh %s checkout", async (plan) => {
    const { client, sub, cus } = await monthlyClient();
    await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW);
    expect(await lapsed()).toBe(true);
    const row = await checkout({ plan, months: plan === "upfront" ? 3 : 1 });
    expect(await handleStripeEvent(db, event(session(row), "checkout.session.completed", `evt_new_${plan}`, new Date("2026-12-20T00:00:00Z")), NOW)).toBe("paid");
    const [c] = await clientRows();
    expect(c).toMatchObject({ id: client.id, billingLapsed: false });
    const panel = await getBillingPanel(db, client.id, new Date("2026-12-20T12:00:00Z"));
    expect(panel?.state.kind).toBe("paid");
    // The old subscription retrying and failing again does not bring the problem back.
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-22T05:00:00Z"), NOW)).toBe("ignored");
    expect(await lapsed()).toBe(false);
  });

  it.each(["monthly", "upfront"] as const)("ignores a previous subscription's failure after a fresh %s checkout", async (plan) => {
    const { client, sub, cus } = await monthlyClient();
    const row = await checkout({ plan, months: plan === "upfront" ? 3 : 1 });
    await handleStripeEvent(db, event(session(row), "checkout.session.completed", `evt_fresh_${plan}`, new Date("2026-12-10T00:00:00Z")), NOW);
    // The old subscription's renewal fails for the first time: its own row records it, and nothing else does.
    expect(await handleStripeEvent(db, failed("in_old", sub, cus, "2026-12-15T05:00:00Z"), NOW)).toBe("subscription");
    expect((await subRows()).find((r) => r.stripeSubscriptionId === sub)?.status).toBe("past_due");
    expect(await lapsed()).toBe(false);
    expect(await actions()).not.toContain("billing.lapsed");
    const unpaid = event(subscription(sub, cus, { status: "unpaid" }), "customer.subscription.updated", "evt_old_unpaid", new Date("2027-01-05T00:00:00Z"));
    expect(await handleStripeEvent(db, unpaid, NOW)).toBe("subscription");
    expect(await lapsed()).toBe(false);
    const panel = await getBillingPanel(db, client.id, new Date("2026-12-20T12:00:00Z"));
    expect(panel?.state.kind).toBe("paid");
  });

  it("records Stripe's unpaid as its own status: still a problem and still lapsed, but no longer retrying", async () => {
    const { client, sub, cus } = await monthlyClient();
    await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW);
    const unpaid = event(subscription(sub, cus, { status: "unpaid" }), "customer.subscription.updated", "evt_unpaid", new Date("2027-01-05T00:00:00Z"));
    expect(await handleStripeEvent(db, unpaid, NOW)).toBe("subscription");
    expect((await subRows())[0].status).toBe("unpaid");
    expect(await lapsed()).toBe(true);
    const panel = await getBillingPanel(db, client.id, new Date("2027-01-05T12:00:00Z"));
    expect(panel?.state).toEqual({ kind: "payment_problem", retrying: false });
    expect(billingStateLabel(panel!.state)).toBe("Payment problem: a renewal failed.");
    // A manual retry failing again keeps it unpaid.
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2027-01-06T05:00:00Z"), NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("unpaid");
    // Paying the invoice recovers it, as from past due.
    const paid = event(invoice("in_f", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", "evt_unpaid_paid", new Date("2027-01-07T05:00:00Z"));
    expect(await handleStripeEvent(db, paid, NOW)).toBe("renewed");
    expect((await subRows())[0].status).toBe("active");
    expect(await lapsed()).toBe(false);
  });

  it("sets the flag when the current subscription goes straight to unpaid, and clears it when it is active again", async () => {
    const { sub, cus } = await monthlyClient();
    const unpaid = event(subscription(sub, cus, { status: "unpaid" }), "customer.subscription.updated", "evt_u1", new Date("2027-01-05T00:00:00Z"));
    expect(await handleStripeEvent(db, unpaid, NOW)).toBe("subscription");
    expect(await lapsed()).toBe(true);
    const back = event(subscription(sub, cus), "customer.subscription.updated", "evt_u2", new Date("2027-01-06T00:00:00Z"));
    expect(await handleStripeEvent(db, back, NOW)).toBe("subscription");
    expect(await lapsed()).toBe(false);
  });

  it("ends when the failed subscription is deleted, on the last day paid for", async () => {
    const { client, sub, cus } = await monthlyClient();
    await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW);
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2027-01-05T00:00:00Z") });
    expect(await handleStripeEvent(db, event(ended, "customer.subscription.deleted", "evt_d", new Date("2027-01-05T00:00:01Z")), NOW)).toBe("subscription");
    expect((await subRows())[0]).toMatchObject({ status: "ended", endsOn: "2027-01-04" });
    expect(await lapsed()).toBe(false);
    const panel = await getBillingPanel(db, client.id, new Date("2027-01-06T00:00:00Z"));
    expect(panel?.state).toEqual({ kind: "ended", on: "2026-12-14" });
    expect(billingStateLabel(panel!.state)).toBe("Ended Dec 14, 2026.");
  });

  // A one-off linked from Stripe, paid after the subscription's first payment.
  const linkedOneOff = (clientId: string) =>
    db.insert(schema.payments).values({
      clientId,
      stripeObjectId: "pi_linked_oneoff",
      kind: "upfront",
      amountCents: 40000,
      currency: "USD",
      months: 2,
      paidAt: new Date("2026-12-01T00:00:00Z"),
      recordedAt: new Date("2026-12-01T00:00:00Z"),
      paidThrough: "2027-01-31",
      source: "linked",
    });

  it("sets the flag for a running subscription behind a newer linked one-off, and clears it when paid or ended", async () => {
    const { client, sub, cus } = await monthlyClient();
    await linkedOneOff(client.id);
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW)).toBe("failed");
    expect(await lapsed()).toBe(true);
    expect((await db.select().from(schema.auditLog)).find((a) => a.action === "billing.lapsed")).toMatchObject({ entityId: client.id, meta: { invoice: "in_f" } });
    const paid = event(invoice("in_f", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", "evt_p", new Date("2026-12-17T05:00:00Z"));
    expect(await handleStripeEvent(db, paid, NOW)).toBe("renewed");
    expect(await lapsed()).toBe(false);
    // Failing again, then ending, clears it too.
    expect(await handleStripeEvent(db, failed("in_g", sub, cus, "2027-01-15T05:00:00Z"), NOW)).toBe("failed");
    expect(await lapsed()).toBe(true);
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2027-01-20T00:00:00Z") });
    expect(await handleStripeEvent(db, event(ended, "customer.subscription.deleted", "evt_d", new Date("2027-01-20T00:00:01Z")), NOW)).toBe("subscription");
    expect(await lapsed()).toBe(false);
  });

  it("clears the flag when the subscription behind a newer linked one-off ends, with nothing newer recorded", async () => {
    const { sub, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-11-20T05:00:00Z"), NOW)).toBe("failed");
    expect(await lapsed()).toBe(true);
    await linkedOneOff((await clientRows())[0].id);
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2026-12-05T00:00:00Z") });
    expect(await handleStripeEvent(db, event(ended, "customer.subscription.deleted", "evt_d", new Date("2026-12-05T00:00:01Z")), NOW)).toBe("subscription");
    expect(await lapsed()).toBe(false);
  });

  it("clears the flag on a late paid invoice dated before the newer linked one-off", async () => {
    const { sub, cus } = await monthlyClient();
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-11-20T05:00:00Z"), NOW)).toBe("failed");
    await linkedOneOff((await clientRows())[0].id);
    const paid = event(invoice("in_f", sub, cus, "2026-12-15T04:00:00Z"), "invoice.paid", "evt_p", new Date("2026-11-25T05:00:00Z"));
    expect(await handleStripeEvent(db, paid, NOW)).toBe("renewed");
    expect(await lapsed()).toBe(false);
    expect((await db.select().from(schema.auditLog)).find((a) => a.action === "invoice.paid")?.meta).toMatchObject({ lapsedCleared: true });
  });

  it("changes nothing for a failed invoice of an ended subscription behind a linked one-off", async () => {
    const { client, sub, cus } = await monthlyClient();
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2026-11-20T00:00:00Z") });
    await handleStripeEvent(db, event(ended, "customer.subscription.deleted", "evt_d", new Date("2026-11-20T00:00:01Z")), NOW);
    await linkedOneOff(client.id);
    expect(await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("ended");
    expect(await lapsed()).toBe(false);
    expect(await actions()).not.toContain("billing.lapsed");
  });

  it("follows Stripe's past_due status on a subscription update, without a second audit", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, failed("in_f", sub, cus, "2026-12-15T05:00:00Z"), NOW);
    const pastDue = event(subscription(sub, cus, { status: "past_due" }), "customer.subscription.updated", "evt_pd", new Date("2026-12-15T05:00:01Z"));
    expect(await handleStripeEvent(db, pastDue, NOW)).toBe("ignored");
    expect((await subRows())[0].status).toBe("past_due");
    expect(await lapsed()).toBe(true);
    const back = event(subscription(sub, cus), "customer.subscription.updated", "evt_back", new Date("2026-12-17T05:00:00Z"));
    expect(await handleStripeEvent(db, back, NOW)).toBe("subscription");
    expect(await lapsed()).toBe(false);
  });
});

describe("events that arrive before their checkout is recorded", () => {
  it("fail so Stripe retries, keep no event id, and apply once the checkout is paid", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cus = `cus_${row.id.slice(0, 8)}`;
    const meta = { checkoutId: row.id };
    const early = event(subscription(sub, cus, { cancel_at_period_end: true, metadata: meta }), "customer.subscription.updated", "evt_early", new Date("2026-11-15T03:00:01Z"));
    await expect(handleStripeEvent(db, early, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    const inv = invoice(`in_${row.id.slice(0, 8)}`, sub, cus, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" });
    inv.parent!.subscription_details!.metadata = meta;
    const firstInvoice = event(inv, "invoice.paid", "evt_first_inv");
    await expect(handleStripeEvent(db, firstInvoice, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    expect(await db.select().from(schema.stripeEvents)).toEqual([]);

    await handleStripeEvent(db, event(session(row)), NOW);
    expect(await handleStripeEvent(db, early, NOW)).toBe("subscription");
    expect((await subRows())[0]).toMatchObject({ status: "cancelling" });
    // The first invoice is the checkout's payment, even under another invoice id.
    inv.id = "in_other_id";
    expect(await handleStripeEvent(db, firstInvoice, NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(1);
    expect((await db.select().from(schema.stripeEvents)).map((e) => e.id).sort()).toEqual(expect.arrayContaining(["evt_early", "evt_first_inv"]));
  });

  it("fail so Stripe retries when the checkout is paid between the look for its client and the look at the checkout", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cancel = event(subscription(sub, `cus_${row.id.slice(0, 8)}`, { cancel_at_period_end: true, metadata: { checkoutId: row.id } }), "customer.subscription.updated", "evt_between");
    // The tests' Postgres has one connection, so the other delivery's commit is played by paying the checkout just
    // before the event's own read of it (the only one that asks for sessionStartedAt).
    const paidInBetween = {
      transaction: (run: (tx: typeof db) => Promise<unknown>) =>
        db.transaction((tx) => {
          const select = (fields: Record<string, never>) => {
            if (!("sessionStartedAt" in fields)) return tx.select(fields);
            const where = async (which: ReturnType<typeof eq>) => {
              const [c] = await tx.insert(schema.clients).values({ displayName: PAYER.name, email: PAYER.email, timezone: PAYER.timezone, status: "paid" }).returning();
              await tx.update(schema.checkouts).set({ status: "paid", clientId: c.id, stripeSubscriptionId: sub }).where(eq(schema.checkouts.id, row.id));
              return tx.select(fields).from(schema.checkouts).where(which);
            };
            return { from: () => ({ where }) };
          };
          return run(new Proxy(tx, { get: (t, key) => (key === "select" ? select : Reflect.get(t, key)) }) as unknown as typeof db);
        }),
    } as unknown as typeof db;
    await expect(handleStripeEvent(paidInBetween, cancel, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    expect(await db.select().from(schema.stripeEvents)).toEqual([]);

    expect(await handleStripeEvent(db, event(session(row)), NOW)).toBe("paid");
    expect(await handleStripeEvent(db, cancel, NOW)).toBe("subscription");
    expect((await subRows())[0]).toMatchObject({ stripeSubscriptionId: sub, status: "cancelling" });
  });

  it("never wait for a paid checkout that cannot lead to their client: one with no client left, or for another subscription", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: PAYER.name, email: PAYER.email, timezone: PAYER.timezone, status: "paid" }).returning();
    const noClient = await checkout({ status: "paid", stripeSubscriptionId: "sub_gone" });
    const other = await checkout({ status: "paid", clientId: c.id, stripeSubscriptionId: "sub_theirs" });
    for (const [id, named] of [["sub_gone", noClient.id], ["sub_new", other.id]]) {
      const e = event(subscription(id, "cus_nobody", { metadata: { checkoutId: named } }), "customer.subscription.updated");
      expect(await handleStripeEvent(db, e, NOW), id).toBe("ignored");
    }
  });

  it("are ignored and recorded when the named open checkout is older than the open-checkout window", async () => {
    const eventAt = new Date("2026-11-20T00:00:00Z");
    const row = await checkout({ createdAt: new Date(eventAt.getTime() - OPEN_CHECKOUT_TTL_MS - 1000) });
    const sub = `sub_${row.id.slice(0, 8)}`;
    const e = event(subscription(sub, `cus_${row.id.slice(0, 8)}`, { cancel_at_period_end: true, metadata: { checkoutId: row.id } }), "customer.subscription.updated", "evt_stale", eventAt);
    expect(await handleStripeEvent(db, e, NOW)).toBe("ignored");
    expect((await db.select().from(schema.stripeEvents)).map((r) => r.id)).toEqual(["evt_stale"]);
    // Just inside the window it still waits for the checkout.
    const fresh = await checkout({ createdAt: new Date(eventAt.getTime() - OPEN_CHECKOUT_TTL_MS + 1000) });
    const e2 = event(subscription(`sub_${fresh.id.slice(0, 8)}`, `cus_${fresh.id.slice(0, 8)}`, { metadata: { checkoutId: fresh.id } }), "customer.subscription.updated", "evt_fresh", eventAt);
    await expect(handleStripeEvent(db, e2, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
  });

  it("wait for a pending checkout's delayed payment, then skip the first invoice once it is paid", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cus = `cus_${row.id.slice(0, 8)}`;
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    const inv = invoice(`in_${row.id.slice(0, 8)}`, sub, cus, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" });
    inv.parent!.subscription_details!.metadata = { checkoutId: row.id };
    // Days later, the first invoice is paid just before the checkout's async success arrives.
    const firstInvoice = event(inv, "invoice.paid", "evt_first_inv", new Date("2026-11-19T03:00:00Z"));
    await expect(handleStripeEvent(db, firstInvoice, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(1);
    expect(await handleStripeEvent(db, event(session(row), "checkout.session.async_payment_succeeded"), NOW)).toBe("paid");
    expect(await handleStripeEvent(db, firstInvoice, NOW)).toBe("ignored");
    expect(await paymentRows()).toHaveLength(1);
  });

  it("cancel a monthly plan whose delayed payment failed, so later invoices are not charged unrecorded", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cus = `cus_${row.id.slice(0, 8)}`;
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    const inv = invoice(`in_${row.id.slice(0, 8)}`, sub, cus, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" });
    inv.parent!.subscription_details!.metadata = { checkoutId: row.id };
    const failedInv = event(inv, "invoice.payment_failed", "evt_inv_failed");
    await expect(handleStripeEvent(db, failedInv, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(cancelled).toEqual([sub]);
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    expect(await handleStripeEvent(db, failedInv, NOW)).toBe("ignored");
    const cycle = invoice("in_cycle", sub, cus, "2027-01-15T04:00:00Z");
    cycle.parent!.subscription_details!.metadata = { checkoutId: row.id };
    expect(await handleStripeEvent(db, event(cycle, "invoice.paid", "evt_cycle", new Date("2026-12-15T05:00:00Z")), NOW)).toBe("ignored");
    expect(await clientRows()).toHaveLength(0);
    expect(await paymentRows()).toHaveLength(0);
    expect(cancelled).toEqual([sub]);
  });

  it("count a subscription already cancelled in Stripe as cancelled, and cancel nothing for upfront", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    cancelError = new Error("This subscription is already canceled");
    stripeSubs.set(sub, subscription(sub, "cus_x", { status: "canceled" }));
    expect(await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    // Gone from Stripe altogether counts the same.
    const gone = await checkout();
    expect(await handleStripeEvent(db, event(session(gone, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    cancelError = null;
    cancelled = [];
    const upfront = await checkout({ plan: "upfront", months: 3, amountCents: 36000 });
    expect(await handleStripeEvent(db, event(session(upfront, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(cancelled).toEqual([]);
  });

  it("keep the checkout and the event unrecorded when the cancel fails, so Stripe retries", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    cancelError = new Error("stripe down");
    stripeSubs.set(sub, subscription(sub, "cus_x"));
    const failed = event(session(row, { payment_status: "unpaid" }), "checkout.session.async_payment_failed", "evt_async_failed");
    await expect(handleStripeEvent(db, failed, NOW)).rejects.toBe(cancelError);
    expect((await db.select().from(schema.checkouts))[0].status).toBe("pending");
    expect((await db.select().from(schema.stripeEvents)).map((e) => e.id)).not.toContain("evt_async_failed");
    cancelError = null;
    expect(await handleStripeEvent(db, failed, NOW)).toBe("payment_failed");
  });

  it("ignore subscription changes while pending, then apply Stripe's state when the payment settles", async () => {
    const row = await checkout();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const cus = `cus_${row.id.slice(0, 8)}`;
    // Completed 15 Nov (14 Nov in Chicago); the period runs from then, to 15 Dec 4:00 AM UTC (the 14th in Chicago).
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid" })), NOW);
    const cancelling = subscription(sub, cus, { cancel_at_period_end: true, metadata: { checkoutId: row.id } });
    const early = event(cancelling, "customer.subscription.updated", "evt_cancel_pending", new Date("2026-11-16T00:00:00Z"));
    expect(await handleStripeEvent(db, early, NOW)).toBe("ignored");
    expect((await db.select().from(schema.stripeEvents)).map((e) => e.id)).toContain("evt_cancel_pending");
    stripeSubs.set(sub, cancelling);
    const settledAt = new Date("2026-11-20T15:00:00Z");
    const settled = event(session(row), "checkout.session.async_payment_succeeded", "evt_settled", settledAt);
    expect(await handleStripeEvent(db, settled, settledAt)).toBe("paid");
    expect((await clientRows())[0]).toMatchObject({ paidThrough: "2026-12-14", billingLapsed: false });
    expect((await paymentRows())[0]).toMatchObject({ paidThrough: "2026-12-14" });
    expect((await subRows())[0]).toMatchObject({ stripeSubscriptionId: sub, status: "cancelling", endsOn: "2026-12-14" });
  });

  it("date a settled monthly payment from the session's start when Stripe gives no period end", async () => {
    const row = await checkout();
    const created = NOW.getTime() / 1000;
    await handleStripeEvent(db, event(session(row, { payment_status: "unpaid", created })), NOW);
    const settledAt = new Date("2026-11-20T15:00:00Z");
    expect(await handleStripeEvent(db, event(session(row, { created }), "checkout.session.async_payment_succeeded", "evt_s", settledAt), settledAt)).toBe("paid");
    expect((await clientRows())[0].paidThrough).toBe("2026-12-14");
    expect(await subRows()).toHaveLength(0);
  });

  it("count a pending checkout older than 30 days as gone, but hold invoices for a younger one", async () => {
    const eventAt = new Date("2026-12-20T00:00:00Z");
    const stale = await checkout({ status: "pending", createdAt: new Date(eventAt.getTime() - PENDING_CHECKOUT_TTL_MS - 1000) });
    const staleInv = invoice("in_stale", `sub_${stale.id.slice(0, 8)}`, null, "2027-01-15T04:00:00Z");
    staleInv.parent!.subscription_details!.metadata = { checkoutId: stale.id };
    expect(await handleStripeEvent(db, event(staleInv, "invoice.paid", "evt_p_stale", eventAt), NOW)).toBe("ignored");
    // Older than the open-checkout window but inside the pending one, an invoice still waits.
    const fresh = await checkout({ status: "pending", createdAt: new Date(eventAt.getTime() - OPEN_CHECKOUT_TTL_MS * 5) });
    const freshInv = invoice("in_fresh", `sub_${fresh.id.slice(0, 8)}`, null, "2027-01-15T04:00:00Z");
    freshInv.parent!.subscription_details!.metadata = { checkoutId: fresh.id };
    await expect(handleStripeEvent(db, event(freshInv, "invoice.paid", "evt_p_fresh", eventAt), NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
  });

  it("are ignored as before when the named checkout is not open, or not ours", async () => {
    const meta = { checkoutId: "00000000-0000-4000-8000-000000000000" };
    expect(await handleStripeEvent(db, event(subscription("sub_x", "cus_x", { metadata: meta }), "customer.subscription.updated"), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(subscription("sub_y", "cus_y", { metadata: { checkoutId: "not-a-uuid" } }), "customer.subscription.updated"), NOW)).toBe("ignored");
    const failedInv = invoice("in_q", "sub_q", "cus_q", "2027-01-15T04:00:00Z");
    failedInv.parent!.subscription_details!.metadata = meta;
    expect(await handleStripeEvent(db, event(failedInv, "invoice.payment_failed"), NOW)).toBe("ignored");
  });
});

describe("renewals and the new payments notice", () => {
  it("records a checkout as a sign-up and invoice.paid as a renewal", async () => {
    const { sub, cus } = await monthlyClient();
    await handleStripeEvent(db, event(invoice("in_renew", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid"), NOW);
    expect((await paymentRows()).map((p) => p.source).sort()).toEqual(["checkout", "renewal"]);
    expect(await countNewPayments(db)).toBe(1);
  });
});

describe("late events for a person since deleted", () => {
  it("are acknowledged and change nothing, for every event type", async () => {
    const { client, sub, cus, firstInvoice } = await monthlyClient();
    const [row] = await db.select().from(schema.checkouts);
    const ended = subscription(sub, cus, { status: "canceled", ended_at: unix("2026-11-15T02:00:00Z"), metadata: { checkoutId: row.id } });
    expect(await handleStripeEvent(db, event(ended, "customer.subscription.deleted", "evt_end", new Date("2026-11-15T02:00:05Z")), NOW)).toBe("subscription");
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
    const files = { photoStore: async () => Promise.reject(new Error("no photos to remove")) };
    expect(await deleteClient(db, client.id, "Avery Test", files, NOW)).toMatchObject({ ok: true });
    vi.unstubAllEnvs();
    vi.stubEnv("SITE_URL", "");
    const before = { payments: await paymentRows(), events: (await db.select().from(schema.stripeEvents)).length };

    // The checkout they name, minutes old, would hold these events if it were still open; it went with the person.
    const meta = { checkoutId: row.id };
    const renewal = invoice("in_late", sub, cus, "2026-12-15T04:00:00Z");
    renewal.parent!.subscription_details!.metadata = meta;
    const late = [
      event({ ...renewal, id: "in_late_failed" }, "invoice.payment_failed"),
      event(invoice(firstInvoice, sub, cus, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" }), "invoice.paid"),
      event(subscription(sub, cus, { cancel_at_period_end: true, metadata: meta }), "customer.subscription.updated"),
      event(ended, "customer.subscription.deleted"),
      event(session(row, { payment_status: "unpaid" }), "checkout.session.completed"),
      event(session(row), "checkout.session.async_payment_failed"),
      event(session(row), "checkout.session.expired"),
    ];
    for (const e of late) expect(await handleStripeEvent(db, e, NOW)).toBe("ignored");
    // A paid session event the webhook never handled means money with nothing to record it against: it is listed for
    // the coach (with no name), as for a purged checkout.
    expect(await handleStripeEvent(db, event(session(row), "checkout.session.async_payment_succeeded"), NOW)).toBe("lost");
    expect((await db.select().from(schema.auditLog)).filter((a) => a.action === "checkout.lost")).toEqual([expect.objectContaining({ entityId: row.id })]);
    expect(await paymentRows()).toEqual(before.payments);
    expect(before.payments).toEqual([expect.objectContaining({ clientId: null, stripeSubscriptionId: sub })]);

    // Money Stripe took after all (a final invoice) is recorded, unlinked, once; the audit row holds ids only.
    const paidLate = event(renewal, "invoice.paid", "evt_paid_late", new Date("2026-12-15T05:00:00Z"));
    expect(await handleStripeEvent(db, paidLate, NOW)).toBe("renewed");
    expect(await handleStripeEvent(db, event(renewal, "invoice.paid"), NOW)).toBe("ignored");
    const recorded = (await paymentRows()).find((p) => p.stripeObjectId === "in_late");
    expect(recorded).toMatchObject({ clientId: null, kind: "monthly", source: "renewal", amountCents: 15000, currency: "USD", stripeSubscriptionId: sub, paidThrough: "2026-12-15" });
    const audit = (await db.select().from(schema.auditLog)).find((a) => a.entityId === recorded!.id);
    expect(audit).toMatchObject({ action: "invoice.paid", entity: "payment", meta: { amountCents: 15000, currency: "USD", unlinked: true } });
    expect(await countNewPayments(db)).toBe(1);
    expect(await clientRows()).toEqual([]);
    expect(await clientRows()).toEqual([]);
    expect(await subRows()).toEqual([]);
    expect(await db.select().from(schema.checkouts)).toEqual([]);
    expect(cancelled).toEqual([]);
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(before.events + late.length + 2 + 1); // + the lost session's mark
  });
});

describe("a waitlist entry paying through its offer", () => {
  // As payOffer leaves it: on the waitlist, joined long ago, offered, with its session stored and timed.
  async function entry(over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
    const joined = new Date(NOW.getTime() - 200 * 86_400_000);
    const row = await checkout({
      status: "waitlist",
      intakeNeeded: true,
      waitlistedAt: joined,
      createdAt: joined,
      offerTokenHash: `hash_${n}`,
      offeredAt: new Date(NOW.getTime() - 86_400_000),
      sessionStartedAt: new Date(NOW.getTime() - 60_000),
      ...over,
    });
    await db.insert(schema.intakes).values({ checkoutId: row.id, formVersion: 1, answers: {}, checkinWeekday: 2, waiverVersion: 1, waiverSha256: "x", signedName: PAYER.name, signedAt: joined });
    return row;
  }
  const offerSession = (row: { id: string; stripeSessionId: string | null; plan: string }, over: Partial<Stripe.Checkout.Session> = {}) =>
    session(row, { success_url: "https://site.example/checkout/done", ...over });
  const rowOf = async (id: string) => (await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, id)))[0];

  beforeEach(async () => {
    await db.delete(schema.intakes);
  });

  it("makes the client at Paid, links the intake it sent when it joined, and keeps the intake decision", async () => {
    const row = await entry();
    expect(await handleStripeEvent(db, event(offerSession(row)), NOW)).toBe("paid");
    const [c] = await clientRows();
    expect(c).toMatchObject({ email: PAYER.email, status: "paid" });
    expect(await rowOf(row.id)).toMatchObject({ status: "paid", clientId: c.id, intakeNeeded: true, stripeSubscriptionId: `sub_${row.id.slice(0, 8)}` });
    expect((await db.select().from(schema.intakes))[0].clientId).toBe(c.id);
    expect(await paymentRows()).toHaveLength(1);
  });

  it("never pays it from a session that is not the one stored on it (a paid one of ours is lost, for the coach)", async () => {
    const row = await entry();
    expect(await handleStripeEvent(db, event(offerSession({ ...row, stripeSessionId: "cs_other" })), NOW)).toBe("lost");
    expect(await handleStripeEvent(db, event(offerSession({ ...row, stripeSessionId: "cs_other" }), "checkout.session.expired"), NOW)).toBe("ignored");
    expect((await rowOf(row.id)).status).toBe("waitlist");
  });

  it("clears an expired session and keeps the entry and its offer", async () => {
    const row = await entry();
    expect(await handleStripeEvent(db, event(offerSession(row, { payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("expired");
    expect(await rowOf(row.id)).toMatchObject({ status: "waitlist", stripeSessionId: null, sessionStartedAt: null, offerTokenHash: row.offerTokenHash, offeredAt: row.offeredAt });
  });

  it("goes pending on a settling payment, then paid when it settles, or back on the waitlist when it fails", async () => {
    const paid = await entry();
    expect(await handleStripeEvent(db, event(offerSession(paid, { payment_status: "unpaid" })), NOW)).toBe("pending");
    expect(await rowOf(paid.id)).toMatchObject({ status: "pending", intakeNeeded: true });
    // An expiry cannot reach a completed session.
    expect(await handleStripeEvent(db, event(offerSession(paid, { payment_status: "unpaid" }), "checkout.session.expired"), NOW)).toBe("ignored");
    expect(await handleStripeEvent(db, event(offerSession(paid), "checkout.session.async_payment_succeeded"), NOW)).toBe("paid");
    expect((await rowOf(paid.id)).status).toBe("paid");

    const failed = await entry({ email: "blake@example.com" });
    await handleStripeEvent(db, event(offerSession(failed, { payment_status: "unpaid" })), NOW);
    expect(await handleStripeEvent(db, event(offerSession(failed, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(cancelled).toEqual([`sub_${failed.id.slice(0, 8)}`]);
    expect(await rowOf(failed.id)).toMatchObject({ status: "waitlist", stripeSessionId: null, offerTokenHash: failed.offerTokenHash });
    expect(await db.select().from(schema.intakes).where(eq(schema.intakes.checkoutId, failed.id))).toHaveLength(1);
  });

  it("holds its subscription's events while its session is open, timed from the session and not from when it joined", async () => {
    const row = await entry();
    const sub = `sub_${row.id.slice(0, 8)}`;
    const e = event(subscription(sub, `cus_${row.id.slice(0, 8)}`, { metadata: { checkoutId: row.id } }), "customer.subscription.updated", "evt_wait", NOW);
    await expect(handleStripeEvent(db, e, NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    // Once the session is over 48 hours old it counts as gone, as an open checkout's does.
    await db.update(schema.checkouts).set({ sessionStartedAt: new Date(NOW.getTime() - OPEN_CHECKOUT_TTL_MS - 1000) }).where(eq(schema.checkouts.id, row.id));
    expect(await handleStripeEvent(db, e, NOW)).toBe("ignored");
    // With no session (expired), nothing waits.
    const idle = await entry({ email: "blake@example.com", stripeSessionId: null, sessionStartedAt: null });
    const e2 = event(subscription("sub_idle", "cus_idle", { metadata: { checkoutId: idle.id } }), "customer.subscription.updated", "evt_idle", NOW);
    expect(await handleStripeEvent(db, e2, NOW)).toBe("ignored");
  });

  it("holds invoice events while pending, timed from the session", async () => {
    const row = await entry();
    await handleStripeEvent(db, event(offerSession(row, { payment_status: "unpaid" })), NOW);
    const inv = invoice(`in_${row.id.slice(0, 8)}`, `sub_${row.id.slice(0, 8)}`, `cus_${row.id.slice(0, 8)}`, "2026-12-15T04:00:00Z", { billing_reason: "subscription_create" });
    inv.parent!.subscription_details!.metadata = { checkoutId: row.id };
    await expect(handleStripeEvent(db, event(inv, "invoice.paid", "evt_inv", new Date(NOW.getTime() + 3 * 86_400_000)), NOW)).rejects.toBeInstanceOf(CheckoutNotRecordedError);
    expect(PENDING_CHECKOUT_TTL_MS).toBeGreaterThan(3 * 86_400_000);
  });
});

describe("the 1, 3 and 6 month terms", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  /** A 3 month term that renews, as startCheckout stores it (`upfront` in the plan column) and Stripe reports it (a subscription). */
  async function renewing(months = 3, over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
    const row = await checkout({ plan: "upfront", months, amountCents: 42000, ...over });
    const id = row.id.slice(0, 8);
    const s = (more: Partial<Stripe.Checkout.Session> = {}) =>
      session(row, { mode: "subscription", subscription: `sub_${id}`, invoice: `in_${id}`, payment_intent: null, amount_total: 42000, ...more });
    return { row, sub: `sub_${id}`, cus: `cus_${id}`, first: `in_${id}`, session: s };
  }
  function renewal(id: string, sub: string, cus: string, period: { start: string; end: string } | null, over: Record<string, unknown> = {}) {
    return {
      id,
      object: "invoice",
      customer: cus,
      amount_paid: 42000,
      currency: "usd",
      billing_reason: "subscription_cycle",
      parent: { type: "subscription_details", quote_details: null, subscription_details: { subscription: sub, metadata: null } },
      lines: { object: "list", data: period ? [{ period: { start: at(period.start), end: at(period.end) }, parent: null }] : [] },
      ...over,
    };
  }

  // The day paid, then the last day paid for by 1, 3 and 6 months: an ordinary day, and a month's last day (June has no 31st).
  const STARTS = [
    { paid: "2026-11-14", through: { 1: "2026-12-14", 3: "2027-02-14", 6: "2027-05-14" } },
    { paid: "2026-12-31", through: { 1: "2027-01-31", 3: "2027-03-31", 6: "2027-06-30" } },
  ] as const;
  const TOTALS = { 1: 15000, 3: 42000, 6: 75000 } as const;
  const combinations = STARTS.flatMap(({ paid, through }) =>
    ([1, 3, 6] as const).flatMap((months) => (["renew", "once"] as const).map((billing) => ({ months, billing, paid, through: through[months], cents: TOTALS[months] }))),
  );

  it.each(combinations)("takes $months month(s), $billing, paid on $paid, from the form to Stripe to the client: $cents cents, through $through", async ({ months, billing, paid, through, cents }) => {
    const now = new Date(`${paid}T18:00:00Z`);
    // As the form posts it: the term and the way to pay, no price.
    const form = validateCheckout({ ...PAYER, agree: "on", months: String(months), billing }, PRICING);
    if (!form.ok) throw new Error(JSON.stringify(form.errors));
    let asked: Stripe.Checkout.SessionCreateParams | undefined;
    const createSession = async (params: Stripe.Checkout.SessionCreateParams) => {
      asked = params;
      return { id: "cs_test_term", url: "https://pay.example/cs_test_term" };
    };
    expect(await startCheckout(db, form.value as PaidCheckoutInput, "https://site.example", createSession, async () => {}, now)).toMatchObject({ ok: true });

    const renews = billing === "renew";
    expect(asked!.mode).toBe(renews ? "subscription" : "payment");
    expect(asked!.line_items).toHaveLength(1);
    const { quantity, price_data: price } = asked!.line_items![0];
    expect([quantity, price!.unit_amount, price!.currency]).toEqual([1, cents, "usd"]);
    expect(price!.recurring).toEqual(renews ? { interval: "month", interval_count: months } : undefined);

    // Paid: Stripe's session has the mode and the amount it was made with.
    const done = {
      id: "cs_test_term",
      object: "checkout.session",
      client_reference_id: asked!.client_reference_id,
      payment_status: "paid",
      mode: asked!.mode,
      customer: "cus_term",
      subscription: renews ? "sub_term" : null,
      invoice: renews ? "in_term" : null,
      payment_intent: renews ? null : "pi_term",
      amount_total: price!.unit_amount,
      currency: price!.currency,
      success_url: asked!.success_url,
    };
    expect(await handleStripeEvent(db, event(done, "checkout.session.completed", undefined, now), now)).toBe("paid");
    expect(await paymentRows()).toEqual([
      expect.objectContaining({
        kind: renews ? "monthly" : "upfront",
        months,
        amountCents: cents,
        currency: "USD",
        stripeObjectId: renews ? "in_term" : "pi_term",
        stripeSubscriptionId: renews ? "sub_term" : null,
        paidThrough: through,
      }),
    ]);
    expect(await clientRows()).toEqual([expect.objectContaining({ status: "paid", paidThrough: through })]);
  });

  it("records a term that renews as a subscription's payment for its months, whatever the plan column says", async () => {
    const c = await renewing();
    expect(await handleStripeEvent(db, event(c.session()), NOW)).toBe("paid");
    expect(await clientRows()).toEqual([expect.objectContaining({ status: "paid", paidThrough: "2027-02-14" })]);
    expect(await paymentRows()).toEqual([expect.objectContaining({ kind: "monthly", months: 3, amountCents: 42000, stripeObjectId: c.first, stripeSubscriptionId: c.sub, paidThrough: "2027-02-14" })]);
    const paid = (await db.select().from(schema.auditLog)).find((a) => a.action === "checkout.paid");
    expect(paid?.meta).toMatchObject({ plan: "monthly", months: 3 });
    const [client] = await clientRows();
    expect(await getBillingPanel(db, client.id, NOW)).toMatchObject({ plan: "monthly", price: { amountCents: 42000, everyMonths: 3 }, payments: [{ kind: "monthly", months: 3 }] });
  });

  it("moves paid-through on by the term at each renewal, once per invoice and never back when they arrive out of order", async () => {
    const c = await renewing();
    await handleStripeEvent(db, event(c.session()), NOW);
    // The first invoice is the checkout's own payment.
    expect(await handleStripeEvent(db, event(renewal(c.first, c.sub, c.cus, { start: "2026-11-15T03:00:00Z", end: "2027-02-15T03:00:00Z" }, { billing_reason: "subscription_create" }), "invoice.paid"), NOW)).toBe("ignored");
    const second = renewal("in_second", c.sub, c.cus, { start: "2027-02-15T03:00:00Z", end: "2027-05-15T03:00:00Z" });
    const third = renewal("in_third", c.sub, c.cus, { start: "2027-05-15T03:00:00Z", end: "2027-08-15T03:00:00Z" });
    // The later one first.
    expect(await handleStripeEvent(db, event(third, "invoice.paid", "evt_third", new Date("2027-05-15T04:00:00Z")), NOW)).toBe("renewed");
    expect((await clientRows())[0].paidThrough).toBe("2027-08-14");
    expect(await handleStripeEvent(db, event(second, "invoice.paid", "evt_second", new Date("2027-02-15T04:00:00Z")), NOW)).toBe("renewed");
    expect((await clientRows())[0].paidThrough).toBe("2027-08-14");
    // Delivered again, and sent again under another event id.
    expect(await handleStripeEvent(db, event(third, "invoice.paid", "evt_third"), NOW)).toBe("duplicate");
    expect(await handleStripeEvent(db, event(third, "invoice.paid", "evt_third_again"), NOW)).toBe("ignored");
    const rows = (await paymentRows()).sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
    expect(rows.map((p) => [p.stripeObjectId, p.kind, p.months, p.source])).toEqual([
      [c.first, "monthly", 3, "checkout"],
      ["in_second", "monthly", 3, "renewal"],
      ["in_third", "monthly", 3, "renewal"],
    ]);
  });

  it("falls back to the plan's months for a renewal without lines", async () => {
    const c = await renewing(6);
    await handleStripeEvent(db, event(c.session()), NOW);
    expect(await handleStripeEvent(db, event(renewal("in_bare", c.sub, c.cus, null), "invoice.paid", undefined, new Date("2027-05-15T03:00:00Z")), NOW)).toBe("renewed");
    expect((await clientRows())[0].paidThrough).toBe("2027-11-14");
    expect((await paymentRows()).find((p) => p.stripeObjectId === "in_bare")).toMatchObject({ months: 6, paidThrough: "2027-11-14" });
  });

  it("dates a term's delayed bank payment from when billing started, and reads the subscription's state", async () => {
    const c = await renewing();
    expect(await handleStripeEvent(db, event(c.session({ payment_status: "unpaid" })), NOW)).toBe("pending");
    stripeSubs.set(c.sub, { id: c.sub, object: "subscription", status: "active", cancel_at: null, cancel_at_period_end: false, canceled_at: null, ended_at: null, items: { data: [{ current_period_end: at("2027-02-15T03:00:00Z") }] } } as unknown as Stripe.Subscription);
    const settled = new Date(NOW.getTime() + 5 * 86_400_000);
    expect(await handleStripeEvent(db, event(c.session(), "checkout.session.async_payment_succeeded", undefined, settled), settled)).toBe("paid");
    expect((await clientRows())[0].paidThrough).toBe("2027-02-14");
  });

  it("cancels the subscription of a term whose bank payment failed", async () => {
    const c = await renewing();
    await handleStripeEvent(db, event(c.session({ payment_status: "unpaid" })), NOW);
    expect(await handleStripeEvent(db, event(c.session({ payment_status: "unpaid" }), "checkout.session.async_payment_failed"), NOW)).toBe("payment_failed");
    expect(cancelled).toEqual([c.sub]);
    expect(await db.select().from(schema.checkouts)).toEqual([]);
  });

  it("records 1 month paid once as a one-time payment, from a waitlist row stored as monthly too", async () => {
    // A 1 month waitlist entry is stored as monthly before they choose; Stripe's session says they paid once.
    const row = await checkout({ plan: "monthly", months: 1 });
    const once = session(row, { mode: "payment", subscription: null, invoice: null, payment_intent: "pi_once" });
    expect(await handleStripeEvent(db, event(once), NOW)).toBe("paid");
    expect(await paymentRows()).toEqual([expect.objectContaining({ kind: "upfront", months: 1, stripeObjectId: "pi_once", stripeSubscriptionId: null, paidThrough: "2026-12-14" })]);
  });

  it("adds a term paid once after the time already paid for, and tells the coach when a plan still renews", async () => {
    const c = await renewing();
    await handleStripeEvent(db, event(c.session()), NOW);
    const more = await checkout({ plan: "upfront", months: 1 });
    expect(await handleStripeEvent(db, event(session(more)), NOW)).toBe("paid");
    expect((await clientRows())[0].paidThrough).toBe("2027-03-14");
    const paid = (await db.select().from(schema.auditLog)).filter((a) => a.action === "checkout.paid");
    expect(paid.map((a) => (a.meta as { alsoRenewing?: unknown }).alsoRenewing)).toEqual([undefined, true]);
  });

  it("keeps a newer plan that renews as the plan when the one before it renews once more and is then cancelled", async () => {
    const day = (iso: string) => new Date(`${iso}T18:00:00Z`);
    const send = (object: unknown, type: string, on: string) => handleStripeEvent(db, event(object, type, undefined, day(on)), day(on));
    const monthly = await checkout();
    const [sub, cus] = [`sub_${monthly.id.slice(0, 8)}`, `cus_${monthly.id.slice(0, 8)}`];
    await send(session(monthly), "checkout.session.completed", "2026-11-01");
    const six = await renewing(6);
    await send(six.session({ amount_total: 75000 }), "checkout.session.completed", "2026-11-29");
    await send(renewal("in_december", sub, cus, { start: "2026-12-01T18:00:00Z", end: "2027-01-01T18:00:00Z" }, { amount_paid: 15000 }), "invoice.paid", "2026-12-01");
    await send(subscription(sub, cus, { status: "canceled", ended_at: at("2026-12-02T18:00:00Z") }), "customer.subscription.deleted", "2026-12-02");
    const [client] = await clientRows();
    expect(await getBillingPanel(db, client.id, day("2026-12-03"))).toMatchObject({
      plan: "monthly",
      state: { kind: "paid", through: "2027-05-29" },
      price: { amountCents: 75000, everyMonths: 6 },
      renewing: [],
    });
    expect(await billingAlerts(db, day("2026-12-03"))).toEqual({ problems: [], endedOrCancelling: [] });
    expect(await termsEnding(db, day("2027-05-25"))).toEqual([]);
  });

  it("keeps a term paid once as the plan when the subscription behind it renews once more and is then cancelled", async () => {
    const day = (iso: string) => new Date(`${iso}T18:00:00Z`);
    const send = (object: unknown, type: string, on: string) => handleStripeEvent(db, event(object, type, undefined, day(on)), day(on));
    const monthly = await checkout();
    const [sub, cus] = [`sub_${monthly.id.slice(0, 8)}`, `cus_${monthly.id.slice(0, 8)}`];
    expect(await send(session(monthly), "checkout.session.completed", "2026-11-01")).toBe("paid");
    const once = await checkout({ plan: "upfront", months: 6, amountCents: 75000 });
    expect(await send(session(once, { amount_total: 75000 }), "checkout.session.completed", "2026-11-29")).toBe("paid");
    expect(await send(renewal("in_december", sub, cus, { start: "2026-12-01T18:00:00Z", end: "2027-01-01T18:00:00Z" }, { amount_paid: 15000 }), "invoice.paid", "2026-12-01")).toBe("renewed");
    await send(subscription(sub, cus, { status: "canceled", ended_at: at("2026-12-02T18:00:00Z") }), "customer.subscription.deleted", "2026-12-02");
    const [client] = await clientRows();
    expect(client.paidThrough).toBe("2027-06-01");

    // The coach is told in the last week of May: nothing renews it.
    const told = async (on: string) => (await termsEnding(db, day(on))).map((c) => [c.id, c.paidThrough]);
    expect(await told("2027-05-24")).toEqual([]);
    expect(await told("2027-05-25")).toEqual([[client.id, "2027-06-01"]]);
    // Billing shows what they have paid for, not the plan that ended.
    expect(await getBillingPanel(db, client.id, day("2026-12-03"))).toMatchObject({
      plan: "upfront",
      state: { kind: "paid", through: "2027-06-01" },
      price: { amountCents: 75000, months: 6 },
      renewing: [],
    });
  });

  it("reads an invoice's months from its lines", () => {
    const lines = (...periods: [string, string][]) => ({ lines: { data: periods.map(([start, end]) => ({ period: { start: at(start), end: at(end) } })) } }) as unknown as Stripe.Invoice;
    expect(invoiceMonths(lines(["2027-02-01T00:00:00Z", "2027-03-01T00:00:00Z"]))).toBe(1);
    expect(invoiceMonths(lines(["2026-12-31T00:00:00Z", "2027-03-31T00:00:00Z"]))).toBe(3);
    expect(invoiceMonths(lines(["2026-09-01T00:00:00Z", "2027-03-01T00:00:00Z"]))).toBe(6);
    // A trial, a proration beside the full line, and no lines.
    expect(invoiceMonths(lines(["2027-01-01T00:00:00Z", "2027-01-08T00:00:00Z"]))).toBe(1);
    expect(invoiceMonths(lines(["2027-03-20T00:00:00Z", "2027-04-01T00:00:00Z"], ["2027-01-01T00:00:00Z", "2027-04-01T00:00:00Z"]))).toBe(3);
    expect(invoiceMonths(lines())).toBeNull();
  });
});

describe("a dispute or fraud warning on a payment", () => {
  const dispute = (over: Record<string, unknown> = {}) => ({ id: "du_1", object: "dispute", charge: "ch_1", payment_intent: "pi_1", reason: "fraudulent", amount: 12000, ...over });
  const warning = { id: "issfr_1", object: "radar.early_fraud_warning", charge: "ch_1", payment_intent: "pi_1", fraud_type: "unauthorized_use_of_card", actionable: true };
  const audits = () => db.select({ action: schema.auditLog.action, entity: schema.auditLog.entity, entityId: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog);

  it("is recorded once with Stripe's ids only, and changes nothing about the client", async () => {
    const row = await checkout({ plan: "upfront", months: 3 });
    await handleStripeEvent(db, event(session(row, { payment_intent: "pi_1" })), NOW);
    const before = { clients: await clientRows(), payments: await paymentRows() };
    await db.delete(schema.auditLog);

    const disputed = event(dispute(), "charge.dispute.created");
    expect(await handleStripeEvent(db, disputed, NOW)).toBe("reported");
    expect(await handleStripeEvent(db, disputed, NOW)).toBe("duplicate");
    expect(await audits()).toEqual([{ action: "payment.disputed", entity: "payment", entityId: null, meta: { report: "du_1", charge: "ch_1", paymentIntent: "pi_1" } }]);

    await db.delete(schema.auditLog);
    expect(await handleStripeEvent(db, event(warning, "radar.early_fraud_warning.created"), NOW)).toBe("reported");
    expect(await audits()).toEqual([{ action: "payment.fraud_warning", entity: "payment", entityId: null, meta: { report: "issfr_1", charge: "ch_1", paymentIntent: "pi_1" } }]);
    expect({ clients: await clientRows(), payments: await paymentRows() }).toEqual(before);
  });

  it("is recorded for a charge with no payment intent, and for one sent whole", async () => {
    expect(await handleStripeEvent(db, event(dispute({ charge: { id: "py_2", object: "charge", billing_details: { name: "Avery Test" } }, payment_intent: null }), "charge.dispute.created"), NOW)).toBe("reported");
    expect((await audits()).map((a) => a.meta)).toEqual([{ report: "du_1", charge: "py_2", paymentIntent: null }]);
  });
});
