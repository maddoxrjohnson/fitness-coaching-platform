import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import { applyMigrations } from "../src/db/migrate-sql";
import { testPg } from "../src/db/test-pg";
import { type CheckoutInput, type CreateSession, type PaidCheckoutInput, chooseTerm, startCheckout } from "../src/lib/billing/checkout";
import type { Billing } from "../src/lib/billing/checkout-text";
import type { StripeCalls } from "../src/lib/billing/event-types";
import { handleStripeEvent } from "../src/lib/billing/events";
import { moveRenewals } from "../src/lib/billing/move-renewal";
import { saveStartDate } from "../src/lib/billing/start-date";
import { type OfferStripe, offerSpot, payOffer, readOffer } from "../src/lib/billing/offer";
import { WAITLIST_MAX, isCountedClient, joinWaitlist, purgeWaitlist } from "../src/lib/billing/waitlist";
import { countUnpaidCheckouts, purgeUnpaidCheckouts } from "../src/lib/billing/unpaid-checkouts";
import { intakeLink, intakeLinkState, submitIntake } from "../src/lib/intake/submit";
import { WAIVER } from "../src/lib/intake/waiver";
import { recordSiteFailure } from "../src/lib/log/site-failure";
import { purgeOldApplications } from "../src/lib/people/purge";
import { insertQuestion, purgeOldQuestions } from "../src/lib/questions/store";
import type { Pricing } from "../src/lib/site/pricing";
import { capacityStatus, readSiteFull, saveMaxClients } from "../src/lib/site/capacity-store";
import { getPricing, savePricing } from "../src/lib/site/pricing-store";

// Runs every public code path as `site_public` with exactly the grants in site-role.sql, so a missing grant fails
// here rather than on the hosted site. Fictional people only: example.com addresses and 555 numbers.

const SITE_SQL = readFileSync("scripts/site-role.sql", "utf8");
const NOW = new Date("2026-11-15T03:00:00Z");
const DAY = 86_400_000;
const SAVED: Pricing = { currency: "USD", perMonth: { 1: 200, 3: 160, 6: 130 } };
const PAYER = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago" };
const APPLICANT = { ...PAYER, goal: "Stronger", experience: "Some", trainingDays: 3, notes: null };
const ANSWERS = { goal: "Build muscle", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4", call: "no", agree: "on", signedName: "Avery Test", waiverVersion: "1", waiverSha256: WAIVER.sha256 };

let pg: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

/** Runs `fn` as site_public, then goes back to the owner (PGlite's superuser) for set-up and checks. */
async function asSite<T>(fn: () => Promise<T>): Promise<T> {
  await pg.exec("set role site_public");
  try {
    return await fn();
  } finally {
    await pg.exec("reset role");
  }
}

/** Runs site-role.sql expecting a refusal matching `message`, then rolls back its open transaction. */
async function refuses(message: RegExp) {
  await expect(pg.exec(SITE_SQL)).rejects.toThrow(message);
  await pg.exec("rollback");
}

/** Expects every query to be refused to a role that was granted nothing. */
async function refusedToOthers(...queries: string[]) {
  await pg.exec("create role someone_else nologin");
  try {
    await pg.exec("set role someone_else");
    for (const q of queries) await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
  } finally {
    await pg.exec("reset role");
    await pg.exec("drop role someone_else");
  }
}

// A fake Stripe, as in events.test.ts: subscriptions it knows by id, and every cancel asked of it.
let stripeSubs: Map<string, Stripe.Subscription>;
let cancelled: string[];
let moved: [string, string][];
const fakeStripe: StripeCalls = {
  async retrieveSubscription(id) {
    return stripeSubs.get(id) ?? null;
  },
  async cancelSubscription(id) {
    cancelled.push(id);
  },
  async setTrialEnd(id, at) {
    moved.push([id, at.toISOString()]);
  },
};

/** The sessions startCheckout asked Stripe to close. */
let closed: string[];

/** startCheckout with a fake Stripe, as site_public would run it; returns the checkout id, session id and intake token. */
async function start(plan: "monthly" | "upfront", months: number, payer = PAYER) {
  const choice = chooseTerm(SAVED, months);
  if (!choice) throw new Error("no such plan");
  const input: PaidCheckoutInput = { ...payer, billing: plan === "monthly" ? "renew" : "once", ...choice };
  let checkoutId = "";
  let token = "";
  const sessionId = `cs_test_${++n}`;
  const fake: CreateSession = async (params) => {
    checkoutId = params.client_reference_id ?? "";
    token = new URL(params.success_url ?? "").searchParams.get("t") ?? "";
    return { id: sessionId, url: `https://checkout.stripe.example/c/pay/${sessionId}` };
  };
  expect(await startCheckout(db, input, "https://site.example", fake, async (id) => void closed.push(id), NOW)).toMatchObject({ ok: true });
  return { id: checkoutId, sessionId, plan, token };
}

// Shapes as in events.test.ts.
function session(c: { id: string; sessionId: string; plan: string }, over: Partial<Stripe.Checkout.Session> = {}): Stripe.Checkout.Session {
  return {
    id: c.sessionId,
    object: "checkout.session",
    client_reference_id: c.id,
    payment_status: "paid",
    mode: c.plan === "monthly" ? "subscription" : "payment",
    customer: `cus_${c.id.slice(0, 8)}`,
    subscription: c.plan === "monthly" ? `sub_${c.id.slice(0, 8)}` : null,
    invoice: c.plan === "monthly" ? `in_${c.id.slice(0, 8)}` : null,
    payment_intent: c.plan === "upfront" ? `pi_${c.id.slice(0, 8)}` : null,
    amount_total: 20000,
    currency: "usd",
    created: NOW.getTime() / 1000,
    ...over,
  } as unknown as Stripe.Checkout.Session;
}

function event(object: unknown, type = "checkout.session.completed", id = `evt_${++n}`, created = NOW): Stripe.Event {
  return { id, object: "event", type, created: created.getTime() / 1000, data: { object } } as unknown as Stripe.Event;
}

const unix = (iso: string) => Date.parse(iso) / 1000;

function invoice(id: string, sub: string, cus: string, periodEnd: string): Stripe.Invoice {
  return {
    id,
    object: "invoice",
    customer: cus,
    amount_paid: 20000,
    currency: "usd",
    billing_reason: "subscription_cycle",
    parent: { type: "subscription_details", quote_details: null, subscription_details: { subscription: sub, metadata: null } },
    lines: { object: "list", data: [{ id: `il_${id}`, object: "line_item", period: { start: unix(periodEnd) - 30 * 86400, end: unix(periodEnd) }, parent: null }] },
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

beforeAll(async () => {
  pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  // The role is made outside the SQL file (in Neon, by hand), so the test makes it here.
  await pg.exec("create role site_public nologin");
  await pg.exec(SITE_SQL);
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  stripeSubs = new Map();
  cancelled = [];
  moved = [];
  closed = [];
  for (const t of [schema.subscriptions, schema.payments, schema.checkouts, schema.stripeEvents, schema.applications, schema.questions, schema.auditLog, schema.siteSettings]) {
    await db.delete(t);
  }
  await db.delete(schema.clients);
});

describe("site_public grants", () => {
  it("reads the saved prices and takes checkouts", async () => {
    await savePricing(db, SAVED);
    expect(await asSite(() => getPricing(db))).toEqual(SAVED);
    const c = await asSite(() => start("monthly", 1));
    const [row] = await db.select().from(schema.checkouts);
    expect(row).toMatchObject({ id: c.id, stripeSessionId: c.sessionId, status: "open", intakeTokenHash: expect.any(String) });
  });

  it("finds and closes the payment page the same email opened before", async () => {
    await savePricing(db, SAVED);
    const first = await asSite(() => start("monthly", 1));
    expect(closed).toEqual([]);
    await asSite(() => start("monthly", 1));
    expect(closed).toEqual([first.sessionId]);
  });

  it("drops the checkout when Stripe fails or gives no payment page", async () => {
    await savePricing(db, SAVED);
    const choice = chooseTerm(SAVED, 1);
    if (!choice) throw new Error("no such plan");
    const input: PaidCheckoutInput = { ...PAYER, billing: "renew", ...choice };
    const fails: CreateSession = async () => {
      throw new Error("stripe down");
    };
    await expect(asSite(() => startCheckout(db, input, "https://site.example", fails, async () => {}, NOW))).rejects.toThrow("stripe down");
    const noUrl: CreateSession = async () => ({ id: "cs_test_nourl", url: null });
    expect(await asSite(() => startCheckout(db, input, "https://site.example", noUrl, async () => {}, NOW))).toEqual({ ok: false });
    expect(await db.select().from(schema.checkouts)).toEqual([]);
  });

  it("handles the webhook: paid checkouts, renewals, subscription changes and failures", async () => {
    // An application with the payer's email (sent through the earlier apply form, so inserted as the owner), so the paid
    // checkout converts it.
    await db.insert(schema.applications).values(APPLICANT);
    const outcomes = await asSite(async () => {
      const out: string[] = [];
      const monthly = await start("monthly", 1);
      const paid = event(session(monthly));
      out.push(await handleStripeEvent(db, paid, fakeStripe, NOW));
      out.push(await handleStripeEvent(db, paid, fakeStripe, NOW));
      const sub = `sub_${monthly.id.slice(0, 8)}`;
      const cus = `cus_${monthly.id.slice(0, 8)}`;
      const renewal = event(invoice("in_renew_1", sub, cus, "2027-01-15T04:00:00Z"), "invoice.paid", undefined, new Date("2026-12-15T05:00:00Z"));
      out.push(await handleStripeEvent(db, renewal, fakeStripe, NOW));
      const cancelling = subscription(sub, cus, { cancel_at_period_end: true, items: { object: "list", data: [{ id: "si_1", current_period_end: unix("2027-01-15T04:00:00Z") }] } });
      out.push(await handleStripeEvent(db, event(cancelling, "customer.subscription.updated", undefined, new Date("2026-12-20T00:00:00Z")), fakeStripe, NOW));
      const failed = event(invoice("in_fail_1", sub, cus, "2027-02-15T04:00:00Z"), "invoice.payment_failed", undefined, new Date("2027-01-15T05:00:00Z"));
      out.push(await handleStripeEvent(db, failed, fakeStripe, NOW));
      // The same person pays upfront: the existing client gets it.
      const upfront = await start("upfront", 3);
      out.push(await handleStripeEvent(db, event(session(upfront)), fakeStripe, NOW));
      // A session that expires unpaid.
      const expired = await start("monthly", 1, { ...PAYER, email: "blake@example.com" });
      out.push(await handleStripeEvent(db, event(session(expired, { payment_status: "unpaid" }), "checkout.session.expired"), fakeStripe, NOW));
      // A delayed monthly payment that settles, and one that fails.
      const later = await start("monthly", 1, { ...PAYER, email: "casey@example.com" });
      out.push(await handleStripeEvent(db, event(session(later, { payment_status: "unpaid" })), fakeStripe, NOW));
      const laterSub = `sub_${later.id.slice(0, 8)}`;
      stripeSubs.set(laterSub, subscription(laterSub, `cus_${later.id.slice(0, 8)}`));
      out.push(await handleStripeEvent(db, event(session(later), "checkout.session.async_payment_succeeded"), fakeStripe, NOW));
      const bounced = await start("monthly", 1, { ...PAYER, email: "drew@example.com" });
      out.push(await handleStripeEvent(db, event(session(bounced, { payment_status: "unpaid" })), fakeStripe, NOW));
      out.push(await handleStripeEvent(db, event(session(bounced, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), fakeStripe, NOW));
      return out;
    });
    expect(outcomes).toEqual(["paid", "duplicate", "renewed", "subscription", "failed", "paid", "expired", "pending", "paid", "pending", "payment_failed"]);
    expect(cancelled).toHaveLength(1);
    const [app] = await db.select().from(schema.applications);
    expect(app.status).toBe("converted");
    expect(await db.select({ id: schema.clients.id }).from(schema.clients)).toHaveLength(2);
    expect(await db.select({ id: schema.payments.id }).from(schema.payments)).toHaveLength(4);
    // Whether each payer is asked for the intake was recorded as site_public (UPDATE on intake_needed).
    const decided = await db.select({ status: schema.checkouts.status, intakeNeeded: schema.checkouts.intakeNeeded }).from(schema.checkouts);
    expect(decided.filter((r) => r.status !== "open").map((r) => r.intakeNeeded)).toEqual([true, true, true]);
  });

  it("records a paid session whose checkout is gone, once, and acknowledges it", async () => {
    // Purged before Stripe stopped retrying: the reference and return link are ours, the row is gone.
    const lost = session({ id: "11111111-2222-4333-8444-555555555555", sessionId: "cs_test_lost", plan: "upfront" }, { success_url: "https://site.example/intake?t=tok" });
    const e = event(lost);
    vi.stubEnv("SITE_URL", "https://site.example");
    try {
      const outcomes = await asSite(async () => [await handleStripeEvent(db, e, fakeStripe, NOW), await handleStripeEvent(db, e, fakeStripe, NOW)]);
      expect(outcomes).toEqual(["lost", "lost"]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toEqual(["checkout.lost"]);
  });

  it("records a dispute and a fraud warning on a payment", async () => {
    const outcomes = await asSite(async () => [
      await handleStripeEvent(db, event({ id: "du_1", object: "dispute", charge: "ch_1", payment_intent: "pi_1" }, "charge.dispute.created"), fakeStripe, NOW),
      await handleStripeEvent(db, event({ id: "issfr_1", object: "radar.early_fraud_warning", charge: "ch_1", payment_intent: "pi_1" }, "radar.early_fraud_warning.created"), fakeStripe, NOW),
    ]);
    expect(outcomes).toEqual(["reported", "reported"]);
    expect((await db.select().from(schema.auditLog)).map((a) => a.action).sort()).toEqual(["payment.disputed", "payment.fraud_warning"]);
  });

  it("records a site failure once per kind in six hours, however many there are", async () => {
    const err = Object.assign(new Error("a visitor's details"), { code: "api_key_expired" });
    const at = (h: number) => new Date(Date.parse("2026-11-23T00:00:00Z") + h * 3_600_000);
    const wrote = await asSite(async () => [
      await recordSiteFailure(db, "checkout", err, at(0)),
      await recordSiteFailure(db, "checkout", err, at(5.9)),
      await recordSiteFailure(db, "webhook", err, at(5.9)),
      await recordSiteFailure(db, "checkout", err, at(6)),
    ]);
    expect(wrote).toEqual([true, false, true, true]);
    const rows = await db.select().from(schema.auditLog);
    expect(rows.map((r) => [r.action, r.entity, r.entityId, r.meta])).toEqual(
      ["checkout", "webhook", "checkout"].map((what) => ["site.failed", "site", null, { what, error: "Error", code: "api_key_expired" }]),
    );
  });

  it("takes intakes and links them on payment, in either order, seeding the check-in schedule", async () => {
    const states = await asSite(async () => {
      const out: string[] = [];
      // A bank payer sends the intake while the payment settles; the webhook links it when it does.
      const later = await start("upfront", 3);
      out.push(await handleStripeEvent(db, event(session(later, { payment_status: "unpaid" })), fakeStripe, NOW));
      out.push(await intakeLinkState(db, later.token));
      expect(await submitIntake(db, later.token, ANSWERS, NOW)).toEqual({ ok: true });
      out.push(await handleStripeEvent(db, event(session(later), "checkout.session.async_payment_succeeded"), fakeStripe, NOW));
      // A card payer whose payment was recorded before the form was sent.
      const card = await start("upfront", 3, { ...PAYER, email: "blake@example.com" });
      out.push(await handleStripeEvent(db, event(session(card)), fakeStripe, NOW));
      expect(await submitIntake(db, card.token, { ...ANSWERS, checkinDay: "1" }, NOW)).toEqual({ ok: true });
      out.push(await intakeLinkState(db, card.token));
      return out;
    });
    expect(states).toEqual(["pending", "form", "paid", "paid", "submitted"]);
    const intakes = await db.select().from(schema.intakes);
    expect(intakes).toHaveLength(2);
    expect(intakes.every((i) => i.clientId)).toBe(true);
    const schedules = await db.select().from(schema.checkinSchedules);
    expect(schedules.map((r) => r.mainWeekday).sort()).toEqual([1, 4]);
  });

  it("moves a renewal to follow the start date the coach entered, and records one charged while the move waits", async () => {
    const card = await start("monthly", 1);
    const [sub, cus] = [`sub_${card.id.slice(0, 8)}`, `cus_${card.id.slice(0, 8)}`];
    await asSite(() => handleStripeEvent(db, event(session(card)), fakeStripe, NOW));
    const [client] = await db.select().from(schema.clients);
    expect(await saveStartDate(db, client.id, "2026-11-20", NOW)).toMatchObject({ ok: true, paidThrough: "2026-12-20" });
    const charged = new Date("2026-12-15T04:00:00Z");
    expect(await asSite(() => handleStripeEvent(db, event(invoice("in_waiting", sub, cus, "2027-01-15T03:00:00Z"), "invoice.paid", undefined, charged), fakeStripe, charged))).toBe("renewed");
    const items = { object: "list", data: [{ id: "si_1", current_period_start: unix("2026-12-15T03:00:00Z"), current_period_end: unix("2027-01-15T03:00:00Z") }] };
    stripeSubs.set(sub, subscription(sub, cus, { items }));
    expect(await asSite(() => moveRenewals(db, fakeStripe, charged))).toBe(1);
    expect(moved).toEqual([[sub, "2027-01-20T18:00:00.000Z"]]);
    expect((await db.select().from(schema.checkouts))[0].renewalMovedAt).toEqual(charged);
    // One that came through the waitlist, on whose row the site may change little else.
    await db.update(schema.checkouts).set({ waitlistedAt: NOW, renewalMovedAt: null });
    expect(await asSite(() => moveRenewals(db, fakeStripe, charged))).toBe(1);
  });

  it("deletes an intake with its checkout on a failed bank payment and in the unpaid-checkout purge", async () => {
    const out: string[] = [];
    const lost = await asSite(async () => {
      const bounced = await start("upfront", 3);
      out.push(await handleStripeEvent(db, event(session(bounced, { payment_status: "unpaid" })), fakeStripe, NOW));
      expect(await submitIntake(db, bounced.token, ANSWERS, NOW)).toEqual({ ok: true });
      out.push(await handleStripeEvent(db, event(session(bounced, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), fakeStripe, NOW));
      // A settling payment whose result never arrived: purged after 30 days.
      const settling = await start("upfront", 3, { ...PAYER, email: "blake@example.com" });
      out.push(await handleStripeEvent(db, event(session(settling, { payment_status: "unpaid" })), fakeStripe, NOW));
      expect(await submitIntake(db, settling.token, ANSWERS, NOW)).toEqual({ ok: true });
      return settling;
    });
    await db.update(schema.checkouts).set({ createdAt: new Date(Date.now() - 31 * DAY) }).where(eq(schema.checkouts.id, lost.id));
    out.push(String(await asSite(() => purgeUnpaidCheckouts(db, new Date()))));
    expect(out).toEqual(["pending", "payment_failed", "pending", "1"]);
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    expect(await db.select().from(schema.intakes)).toHaveLength(0);
  });

  it("runs the three cron purges", async () => {
    await db.insert(schema.checkouts).values({ ...PAYER, plan: "monthly", months: 1, amountCents: 20000, currency: "USD", createdAt: new Date(NOW.getTime() - 3 * DAY) });
    await db.insert(schema.applications).values({ ...APPLICANT, email: "old@example.com", createdAt: new Date(NOW.getTime() - 400 * DAY) });
    await db.insert(schema.questions).values([
      { name: "Old Asker", email: "old@example.com", body: "Old question", createdAt: new Date(NOW.getTime() - 400 * DAY) },
      { name: "New Asker", email: "new@example.com", body: "New question", createdAt: new Date(NOW.getTime() - 10 * DAY) },
    ]);
    expect(await asSite(() => purgeUnpaidCheckouts(db, NOW))).toBe(1);
    expect(await asSite(() => purgeOldApplications(db, NOW))).toBe(1);
    expect(await asSite(() => purgeOldQuestions(db, NOW))).toBe(1);
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(0);
    expect(await db.select({ id: schema.applications.id }).from(schema.applications)).toHaveLength(0);
    expect(await db.select({ name: schema.questions.name }).from(schema.questions)).toEqual([{ name: "New Asker" }]);
    expect(await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog).where(eq(schema.auditLog.action, "question.purge"))).toEqual([
      { action: "question.purge", meta: { count: 1 } },
    ]);
  });

  it("takes questions from /ask, and can never read or change them, or delete them directly", async () => {
    await asSite(() => insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "Do you coach beginners?", callTimes: null }));
    await asSite(() => insertQuestion(db, { name: "Sam Test", email: "sam@example.com", body: "Can we talk first?", callTimes: "Weekday evenings, EST" }));
    expect(
      await db.select({ name: schema.questions.name, callTimes: schema.questions.callTimes, answeredAt: schema.questions.answeredAt }).from(schema.questions).orderBy(schema.questions.name),
    ).toEqual([
      { name: "Riley Test", callTimes: null, answeredAt: null },
      { name: "Sam Test", callTimes: "Weekday evenings, EST", answeredAt: null },
    ]);
    const denied = [
      "select * from questions",
      "select id from questions",
      "select body from questions",
      "select call_times from questions",
      "insert into questions (name, email, body, call_times) values ('A', 'a@example.com', 'Q', 'Mornings') returning call_times",
      "update questions set call_times = 'x'",
      "insert into questions (name, email, body) values ('A', 'a@example.com', 'Q') returning id",
      "insert into questions (name, email, body, answered_at) values ('A', 'a@example.com', 'Q', now())",
      "insert into questions (name, email, body, created_at) values ('A', 'a@example.com', 'Q', now() - interval '2 years')",
      "update questions set answered_at = now()",
      "update questions set body = 'x'",
      "delete from questions",
    ];
    await asSite(async () => {
      for (const q of denied) await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("cannot purge a question under 12 months old, whatever cut-off it passes", async () => {
    await db.insert(schema.questions).values({ name: "Recent Asker", email: "recent@example.com", body: "A question", createdAt: new Date(Date.now() - DAY) });
    for (const cut of ["'infinity'", "now()", "now() - interval '1 day' + interval '1 minute'"]) {
      expect(await asSite(async () => (await pg.query<{ n: number }>(`select site_purge_questions(${cut}) as n`)).rows[0].n), cut).toBe(0);
    }
    expect(await db.select({ name: schema.questions.name }).from(schema.questions)).toEqual([{ name: "Recent Asker" }]);
    // One just over 12 months old goes even with the later cut-off: the clamp only ever makes it earlier.
    await db.insert(schema.questions).values({ name: "Old Asker", email: "old@example.com", body: "A question", createdAt: new Date(Date.now() - 370 * DAY) });
    expect(await asSite(async () => (await pg.query<{ n: number }>("select site_purge_questions('infinity') as n")).rows[0].n)).toBe(1);
    expect(await db.select({ name: schema.questions.name }).from(schema.questions)).toEqual([{ name: "Recent Asker" }]);
  });

  it("cannot read coach data or change what it only appends", async () => {
    const denied = [
      "select * from checkins",
      "select * from photos",
      "select * from plan_versions",
      "select * from checkin_messages",
      "select * from tracker_days",
      "select * from audit_log",
      "select * from sheet_backups",
      "insert into sheet_backups (client_id, kind, data) values (gen_random_uuid(), 'convert', '{}')",
      "select display_name from clients",
      "select sheet_file_id from clients",
      "select * from clients",
      "select coach_note from applications",
      "select * from applications",
      "insert into applications (name, email, phone, timezone) values ('A', 'a@example.com', '1', 'UTC')",
      "select answers from intakes",
      "select signed_name from intakes",
      "select * from intakes",
      "delete from intakes",
      "update intakes set seen_at = now()",
      // Only site_link_intake links an intake to its client, and a new intake is neither linked nor marked read.
      "update intakes set client_id = null",
      `insert into intakes (checkout_id, client_id, form_version, answers, checkin_weekday, waiver_version, waiver_sha256, signed_name, signed_at)
        values (gen_random_uuid(), gen_random_uuid(), 1, '{}', 1, 1, 'x', 'A', now())`,
      `insert into intakes (checkout_id, form_version, answers, checkin_weekday, waiver_version, waiver_sha256, signed_name, signed_at, seen_at)
        values (gen_random_uuid(), 1, '{}', 1, 1, 'x', 'A', now(), now())`,
      // Schedules are added only by site_link_intake, and only a client's first.
      "select * from checkin_schedules",
      "select client_id from checkin_schedules",
      "insert into checkin_schedules (client_id, effective_from, days, main_weekday) values (gen_random_uuid(), '2026-11-14', '{1}', 1)",
      "update checkin_schedules set main_weekday = 0",
      "delete from checkin_schedules",
      "update checkouts set intake_token_hash = null",
      // Checkouts are deleted only through site_delete_checkout and site_purge_checkouts, which keep paid ones (and
      // their intakes), and a new one is inserted open, with no client, paid time or Stripe ids.
      "delete from checkouts",
      "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, status) values ('A', 'a@example.com', '1', 'UTC', 'upfront', 3, 1, 'USD', 'paid')",
      "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, client_id) values ('A', 'a@example.com', '1', 'UTC', 'upfront', 3, 1, 'USD', gen_random_uuid())",
      "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, paid_at) values ('A', 'a@example.com', '1', 'UTC', 'upfront', 3, 1, 'USD', now())",
      "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, stripe_session_id) values ('A', 'a@example.com', '1', 'UTC', 'upfront', 3, 1, 'USD', 'cs_x')",
      // A new client takes only its name, contact details, zone and stage.
      "insert into clients (display_name, timezone, paid_through) values ('A', 'UTC', '2027-01-01')",
      "insert into clients (display_name, timezone, stripe_customer_id) values ('A', 'UTC', 'cus_x')",
      "insert into clients (display_name, timezone, sheet_file_id) values ('A', 'UTC', 'x')",
      "update subscriptions set client_id = null",
      "delete from clients",
      "update payments set amount_cents = 0",
      "update payments set paid_through = '2030-01-01'",
      // A start date is the coach's alone; the site only reads it, and marks the renewal that follows it.
      "update checkouts set starts_on = '2030-01-01'",
      "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, starts_on) values ('A', 'a@example.com', '1', 'UTC', 'upfront', 3, 1, 'USD', '2030-01-01')",
      "update clients set start_date = '2030-01-01'",
      "delete from payments",
      "update site_settings set value = '{}'",
      "delete from stripe_events",
      // The sign-in throttle and TOTP replay guard are the coach app's alone.
      "select * from auth_throttle",
      "insert into auth_throttle (key, failures, window_start) values ('k:x', 1, now())",
      "update auth_throttle set failures = 0",
      "delete from auth_throttle",
      "select * from auth_totp",
      "insert into auth_totp (id, last_step) values ('coach', 0)",
      "update auth_totp set last_step = 0",
      "delete from auth_totp",
      // The coach alerts' sent keys are the coach app's alone.
      "select * from coach_alerts_sent",
      "insert into coach_alerts_sent (key, sent_at) values ('k', now())",
      "update coach_alerts_sent set sent_at = now()",
      "delete from coach_alerts_sent",
    ];
    await asSite(async () => {
      for (const q of denied) await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("holds no privilege at all on coach_settings, the coach-only settings", async () => {
    // The standard-text defaults live in coach_settings, apart from site_settings, whose prices the site reads through
    // site_pricing.
    // The same check release.md runs on production: no table privilege, and no column grant either.
    const { rows } = await pg.query<{ table: boolean; column: boolean }>(
      `select has_table_privilege('site_public', 'coach_settings', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as table,
        has_any_column_privilege('site_public', 'coach_settings', 'SELECT, INSERT, UPDATE, REFERENCES') as column`,
    );
    expect(rows[0]).toEqual({ table: false, column: false });
    await asSite(async () => {
      for (const q of [
        "select * from coach_settings",
        "select key from coach_settings",
        "insert into coach_settings (key, value) values ('standard_texts', '{}')",
        "update coach_settings set value = '{}'",
        "delete from coach_settings",
      ]) {
        await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("holds no privilege at all on site_settings, which also holds coach-only keys", async () => {
    await savePricing(db, SAVED);
    await db.insert(schema.siteSettings).values([
      { key: "checkin_import", value: { coachNames: ["Coach Test"], phoneTimezone: "America/Chicago" } },
      { key: "checkin_inbox_status", value: { at: NOW.toISOString(), ok: true } },
    ]);
    const { rows } = await pg.query<{ table: boolean; column: boolean }>(
      `select has_table_privilege('site_public', 'site_settings', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as table,
        has_any_column_privilege('site_public', 'site_settings', 'SELECT, INSERT, UPDATE, REFERENCES') as column`,
    );
    expect(rows[0]).toEqual({ table: false, column: false });
    await asSite(async () => {
      for (const q of [
        "select * from site_settings",
        "select key from site_settings",
        "select value from site_settings where key = 'pricing'",
        "insert into site_settings (key, value) values ('pricing', '{}')",
        "update site_settings set value = '{}' where key = 'checkin_import'",
        "delete from site_settings",
      ]) {
        await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("reads only the pricing row through site_pricing, and null when none is saved", async () => {
    await db.insert(schema.siteSettings).values({ key: "checkin_import", value: { coachNames: ["Coach Test"] } });
    const read = () => asSite(async () => (await pg.query<{ value: unknown }>("select site_pricing() as value")).rows[0].value);
    expect(await read()).toBeNull();
    await savePricing(db, SAVED);
    expect(await read()).toEqual(SAVED);
  });

  it("is the only role besides the owner that may call site_pricing", async () => {
    await refusedToOthers("select site_pricing()");
  });

  it("closes a PUBLIC grant on site_pricing when rerun (a restore with --no-privileges loses the migration's revoke)", async () => {
    await pg.exec("grant execute on function site_pricing() to public");
    await pg.exec(SITE_SQL);
    await refusedToOthers("select site_pricing()");
  });

  it("runs each definer function as its owner with a search_path no other role can create in", async () => {
    for (const name of ["site_pricing", "site_link_intake", "site_delete_checkout", "site_purge_checkouts", "site_purge_questions", "site_capacity", "site_purge_waitlist", "site_drop_unstarted_waitlist", "site_offer", "site_lock_offer", "site_start_offer", "site_offer_pending", "site_offer_paid", "site_offer_session_ended", "site_release_stale_offers"]) {
      const { rows } = await pg.query<{ prosecdef: boolean; proconfig: string[] | null }>("select prosecdef, proconfig from pg_proc where proname = $1", [name]);
      expect(rows, name).toHaveLength(1);
      expect(rows[0].prosecdef, name).toBe(true);
      expect(rows[0].proconfig, name).toEqual(["search_path=pg_catalog, pg_temp"]);
    }
  });

  it("is the only role besides the owner that may call site_link_intake", async () => {
    await refusedToOthers("select site_link_intake(gen_random_uuid(), now())");
    expect(await asSite(async () => (await pg.query<{ ok: boolean }>("select site_link_intake(gen_random_uuid(), now()) as ok")).rows[0].ok)).toBe(false);
  });

  it("closes a PUBLIC grant on site_link_intake when rerun (a restore with --no-privileges loses the migration's revoke)", async () => {
    await pg.exec("grant execute on function site_link_intake(uuid, timestamptz) to public");
    await pg.exec(SITE_SQL);
    await refusedToOthers("select site_link_intake(gen_random_uuid(), now())");
  });

  it("is the only role besides the owner that may call the checkout delete functions, also after a rerun", async () => {
    await pg.exec("grant execute on function site_delete_checkout(uuid, text[]) to public; grant execute on function site_purge_checkouts(timestamptz, timestamptz) to public");
    await pg.exec(SITE_SQL);
    await refusedToOthers(
      "select site_delete_checkout(gen_random_uuid(), '{open}')",
      "select site_purge_checkouts(now(), now())",
    );
  });

  it("is the only role here besides the owner that may call site_purge_questions, also after a rerun", async () => {
    await pg.exec("grant execute on function site_purge_questions(timestamptz) to public");
    await pg.exec(SITE_SQL);
    await refusedToOthers("select site_purge_questions(now())");
    expect(await asSite(async () => (await pg.query<{ n: number }>("select site_purge_questions('-infinity') as n")).rows[0].n)).toBe(0);
  });

  it("never deletes a paid checkout, or its intake, through the delete functions", async () => {
    const c = await asSite(() => start("upfront", 3));
    await asSite(() => handleStripeEvent(db, event(session(c)), fakeStripe, NOW));
    await asSite(() => submitIntake(db, c.token, ANSWERS, NOW));
    // Old enough that only being paid keeps it.
    await db.update(schema.checkouts).set({ createdAt: new Date(Date.now() - 60 * DAY) }).where(eq(schema.checkouts.id, c.id));
    const call = <T>(q: string, params: unknown[] = []) => asSite(async () => (await pg.query<{ v: T }>(q, params)).rows[0].v);
    expect(await call<boolean>("select site_delete_checkout($1, '{paid,open,pending}') as v", [c.id])).toBe(false);
    expect(await call<number>("select site_purge_checkouts('infinity', 'infinity') as v")).toBe(0);
    expect(await db.select({ status: schema.checkouts.status }).from(schema.checkouts)).toEqual([{ status: "paid" }]);
    expect(await db.select({ id: schema.intakes.id }).from(schema.intakes)).toHaveLength(1);
    // An open one goes only when open is asked for.
    const open = await asSite(() => start("upfront", 3, { ...PAYER, email: "blake@example.com" }));
    const del = (statuses: string) => asSite(async () => (await pg.query<{ v: boolean }>("select site_delete_checkout($1, $2) as v", [open.id, statuses])).rows[0].v);
    expect(await del("{pending}")).toBe(false);
    expect(await del("{open}")).toBe(true);
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(1);
  });

  it("clamps the unpaid-checkout purge to 48 hours open and 30 days pending, whatever cut-offs it is given", async () => {
    const HOUR = 3_600_000;
    const row = async (email: string, status: "open" | "pending", ageMs: number) =>
      db.insert(schema.checkouts).values({ ...PAYER, email, plan: "monthly", months: 1, amountCents: 20000, currency: "USD", status, createdAt: new Date(Date.now() - ageMs) });
    await row("open-47h@example.com", "open", 47 * HOUR);
    await row("open-49h@example.com", "open", 49 * HOUR);
    await row("pending-29d@example.com", "pending", 29 * DAY);
    await row("pending-31d@example.com", "pending", 31 * DAY);
    const left = async () => (await db.select({ email: schema.checkouts.email }).from(schema.checkouts)).map((r) => r.email).sort();
    const purge = (cut: string) => asSite(async () => (await pg.query<{ n: number }>(`select site_purge_checkouts(${cut}) as n`)).rows[0].n);
    // An earlier cut-off is kept as given.
    expect(await purge("now() - interval '50 hours', now() - interval '32 days'")).toBe(0);
    // The count for a dry run is clamped the same way.
    expect(await countUnpaidCheckouts(db, new Date(Date.now() + 365 * DAY))).toBe(2);
    expect(await purge("'infinity', 'infinity'")).toBe(2);
    expect(await left()).toEqual(["open-47h@example.com", "pending-29d@example.com"]);
    expect(await purge("now(), now()")).toBe(0);
  });

  it("cannot move a paid checkout off paid, or change its client or paid time, so it cannot delete it that way", async () => {
    const c = await asSite(() => start("upfront", 3));
    await asSite(() => handleStripeEvent(db, event(session(c)), fakeStripe, NOW));
    const [other] = await db.insert(schema.clients).values({ displayName: "Blake Test", timezone: "UTC" }).returning({ id: schema.clients.id });
    await asSite(async () => {
      for (const set of ["status = 'open'", "status = 'pending'", "client_id = null", `client_id = '${other.id}'`, "paid_at = null", "paid_at = now()"]) {
        await expect(pg.query(`update checkouts set ${set} where id = $1`, [c.id]), set).rejects.toMatchObject({ code: "42501" });
      }
      // What the webhook still sets on a paid checkout's other columns, and its row lock, go through.
      await pg.query("update checkouts set intake_needed = true where id = $1", [c.id]);
      await pg.query("select id from checkouts where id = $1 for update", [c.id]);
    });
    const [row] = await db.select().from(schema.checkouts);
    expect(row).toMatchObject({ status: "paid", clientId: expect.any(String), paidAt: expect.any(Date) });
    expect(row.clientId).not.toBe(other.id);
    // The owner (and so the definer functions and foreign key actions) is not checked.
    await db.update(schema.checkouts).set({ status: "open" });
    await db.update(schema.checkouts).set({ status: "paid" });
  });

  it("sets the role's time limits", async () => {
    const { rows } = await pg.query<{ rolconfig: string[] }>("select rolconfig from pg_roles where rolname = 'site_public'");
    expect(rows[0].rolconfig).toEqual(expect.arrayContaining(["statement_timeout=15s", "idle_in_transaction_session_timeout=30s", "lock_timeout=10s"]));
    expect(rows[0].rolconfig.some((c) => c.startsWith("idle_session_timeout"))).toBe(false);
  });

  it("refuses a role that holds another role, like Neon's console roles", async () => {
    await pg.exec("grant pg_read_all_data to site_public");
    try {
      await expect(pg.exec(SITE_SQL)).rejects.toThrow(/holds other roles \(pg_read_all_data\)/);
      await pg.exec("rollback");
    } finally {
      await pg.exec("revoke pg_read_all_data from site_public");
    }
  });

  it("refuses a role that owns a table", async () => {
    await pg.exec("create table owned_elsewhere (id int); alter table owned_elsewhere owner to site_public");
    try {
      await refuses(/site_public owns tables, functions or schemas/);
    } finally {
      await pg.exec("drop table owned_elsewhere");
    }
  });

  it("refuses when PUBLIC may create in schema public, rolling the whole file back", async () => {
    await pg.exec("grant create on schema public to public");
    try {
      await pg.exec("revoke execute on function site_pricing() from site_public");
      await refuses(/site_public can create in schema public/);
      // Rolled back: the grant the file makes is not there.
      expect((await pg.query<{ ok: boolean }>("select has_function_privilege('site_public', 'site_pricing()', 'EXECUTE') as ok")).rows[0].ok).toBe(false);
    } finally {
      await pg.exec("revoke create on schema public from public");
      await pg.exec(SITE_SQL);
    }
  });

  it("refuses when the role owns the database", async () => {
    const { o: owner, d: name } = (await pg.query<{ o: string; d: string }>("select pg_get_userbyid(datdba) as o, current_database() as d from pg_database where datname = current_database()")).rows[0];
    await pg.exec(`alter database "${name}" owner to site_public`);
    try {
      await refuses(/site_public owns this database/);
    } finally {
      await pg.exec(`alter database "${name}" owner to "${owner}"`);
    }
  });

  it("refuses when the role may create schemas in the database", async () => {
    const name = (await pg.query<{ d: string }>("select current_database() as d")).rows[0].d;
    await pg.exec(`grant create on database "${name}" to site_public`);
    try {
      await refuses(/site_public may create schemas in this database/);
    } finally {
      await pg.exec(`revoke create on database "${name}" from site_public`);
    }
  });
});

describe("site_public and the waitlist", () => {
  const WAITER = { ...PAYER, name: "Jordan Test", email: "jordan@example.com" };
  const input = (payer = WAITER): CheckoutInput => {
    const choice = chooseTerm(SAVED, 3);
    if (!choice) throw new Error("no such plan");
    return { ...payer, billing: null, ...choice };
  };
  const full = () => asSite(() => readSiteFull(db));
  /** joinWaitlist as the site's role, expecting a new entry; returns its intake link token. */
  const join = async (payer = WAITER) => {
    const r = await asSite(() => joinWaitlist(db, input(payer)));
    if (!r.ok) throw new Error("already on the waitlist");
    return r.token;
  };
  const client = (email: string, status: (typeof schema.clients.$inferInsert)["status"]) =>
    db.insert(schema.clients).values({ displayName: "Client Test", email, timezone: "UTC", status });
  /** A waitlist entry made as the owner, with its intake in unless `intake` is false, offered `offeredDaysAgo` days ago. */
  async function entry(email: string, opts: { intake?: boolean; offeredDaysAgo?: number; waitlistedAt?: Date } = {}) {
    const at = opts.waitlistedAt ?? new Date();
    const [row] = await db
      .insert(schema.checkouts)
      .values({
        ...WAITER,
        email,
        plan: "upfront",
        months: 3,
        amountCents: 48000,
        currency: "USD",
        status: "waitlist",
        intakeNeeded: true,
        waitlistedAt: at,
        createdAt: at,
        offeredAt: opts.offeredDaysAgo === undefined ? null : new Date(Date.now() - opts.offeredDaysAgo * DAY),
      })
      .returning({ id: schema.checkouts.id });
    if (opts.intake !== false) {
      await db.insert(schema.intakes).values({ checkoutId: row.id, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: WAITER.name, signedAt: at });
    }
    return row.id;
  }

  it("joins the waitlist with no Stripe session, takes its intake without a client, and says so on the link", async () => {
    await saveMaxClients(db, 1);
    await client("active@example.com", "active");
    expect(await full()).toBe(true);
    expect(await asSite(() => isCountedClient(db, "ACTIVE@example.com"))).toBe(true);
    expect(await asSite(() => isCountedClient(db, WAITER.email))).toBe(false);
    const token = await join();
    expect(await asSite(() => intakeLink(db, token, new Date()))).toEqual({ state: "form", payment: "waitlist", lastDay: expect.any(String) });
    expect(await asSite(() => submitIntake(db, token, ANSWERS, new Date()))).toEqual({ ok: true, waitlisted: true });
    expect(await asSite(() => intakeLink(db, token, new Date()))).toEqual({ state: "waitlisted", payment: "waitlist", lastDay: expect.any(String) });
    const [row] = await db.select().from(schema.checkouts);
    expect(row).toMatchObject({ status: "waitlist", stripeSessionId: null, clientId: null, intakeNeeded: true, waitlistedAt: expect.any(Date), offeredAt: null });
    const [intake] = await db.select().from(schema.intakes);
    expect(intake.clientId).toBeNull();
    expect(await db.select().from(schema.checkinSchedules)).toEqual([]);
  });

  it("dates a waitlist entry by the database's clock, and inserts nothing but an open checkout or a waitlist entry", async () => {
    await asSite(() =>
      pg.query(
        "insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, status, waitlisted_at, intake_needed) values ('A', 'a@example.com', '555', 'UTC', 'monthly', 1, 100, 'USD', 'waitlist', now() - interval '2 years', true)",
      ),
    );
    const [row] = await db.select({ waitlistedAt: schema.checkouts.waitlistedAt }).from(schema.checkouts);
    expect(Math.abs((row.waitlistedAt?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    const cols = "name, email, phone, timezone, plan, months, amount_cents, currency";
    const vals = "'A', 'a@example.com', '555', 'UTC', 'monthly', 1, 100, 'USD'";
    await asSite(async () => {
      for (const [extra, extraVals] of [
        [", status", ", 'paid'"],
        [", status", ", 'pending'"],
        [", status", ", 'waitlist'"],
        [", status, intake_needed", ", 'waitlist', false"],
        [", intake_needed", ", false"],
        [", waitlisted_at", ", now()"],
      ]) {
        const q = `insert into checkouts (${cols}${extra}) values (${vals}${extraVals})`;
        await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
      for (const q of [
        `insert into checkouts (${cols}, offered_at) values (${vals}, now())`,
        `insert into checkouts (${cols}, offer_token_hash) values (${vals}, 'h')`,
        `insert into checkouts (${cols}, client_id) values (${vals}, null)`,
      ]) {
        await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
    });
  });

  it("cannot move a waitlist entry, read its offer, or delete it through the checkout functions or the webhook", async () => {
    await saveMaxClients(db, 1);
    await client("active@example.com", "active");
    const token = await join();
    await asSite(() => submitIntake(db, token, ANSWERS, new Date()));
    const [{ id }] = await db.select({ id: schema.checkouts.id }).from(schema.checkouts);
    const open = await asSite(() => start("upfront", 3, { ...PAYER, email: "blake@example.com" }));
    // Both past the purge's 48 hours, so only being on the waitlist keeps the entry.
    await db.update(schema.checkouts).set({ createdAt: new Date(Date.now() - 60 * DAY) });
    await asSite(async () => {
      for (const set of ["status = 'open'", "status = 'pending'", "status = 'paid'", "waitlisted_at = null", "offered_at = now()", "offer_token_hash = 'h'"]) {
        await expect(pg.query(`update checkouts set ${set} where id = $1`, [id]), set).rejects.toMatchObject({ code: "42501" });
      }
      await expect(pg.query("update checkouts set status = 'waitlist' where id = $1", [open.id])).rejects.toMatchObject({ code: "42501" });
      for (const q of ["select offer_token_hash from checkouts", "select offered_at from checkouts", "select * from checkouts"]) {
        await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
      }
      expect((await pg.query<{ v: boolean }>("select site_delete_checkout($1, '{open,pending,paid,waitlist}') as v", [id])).rows[0].v).toBe(false);
      expect((await pg.query<{ v: number }>("select site_purge_checkouts('infinity', 'infinity') as v")).rows[0].v).toBe(1);
      // What the webhook's other paths set, and its row lock, still go through.
      await pg.query("update checkouts set intake_needed = true where id = $1", [id]);
      await pg.query("select id from checkouts where id = $1 for update", [id]);
    });
    // A session naming the entry is not its own (it has none), so every session event ignores it.
    const fake = { id, sessionId: "cs_test_waitlist", plan: "upfront" };
    for (const type of ["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_failed", "checkout.session.async_payment_succeeded"]) {
      expect(await asSite(() => handleStripeEvent(db, event(session(fake), type), fakeStripe, NOW)), type).toBe("ignored");
    }
    expect(await db.select({ status: schema.checkouts.status }).from(schema.checkouts)).toEqual([{ status: "waitlist" }]);
    expect(await db.select({ id: schema.intakes.id }).from(schema.intakes)).toHaveLength(1);
  });

  it("keeps one entry per email: replaces an unfinished one, and saves none while one with its intake is in", async () => {
    const first = await join();
    const second = await join({ ...WAITER, email: "JORDAN@example.com" });
    expect(await asSite(() => intakeLinkState(db, first, new Date()))).toBe("invalid");
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(1);
    await asSite(() => submitIntake(db, second, ANSWERS, new Date()));
    expect(await asSite(() => joinWaitlist(db, input()))).toEqual({ ok: false, already: true });
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(1);
    // Another email is untouched.
    await join({ ...WAITER, email: "other@example.com" });
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(2);
  });

  it("saves no entry once 50 are queued, with their intake or not, but never counts the email's own unfinished one", async () => {
    expect(WAITLIST_MAX).toBe(50);
    for (let i = 0; i < 48; i++) await entry(`queued${i}@example.com`, { intake: i % 2 === 0 });
    // Only open checkouts and anything not on the waitlist never count.
    await db.insert(schema.checkouts).values({ ...WAITER, email: "open@example.com", plan: "monthly", months: 1, amountCents: 20000, currency: "USD" });
    await join({ ...WAITER, email: "fortyninth@example.com" });
    // 49 queued: the 50th joins.
    await join();
    // 50 queued, Jordan's own unfinished one among them: Jordan sending the form again replaces it rather than counting it.
    await join({ ...WAITER, email: "JORDAN@example.com" });
    const count = async () => (await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).length;
    expect(await count()).toBe(51);
    expect(await asSite(() => joinWaitlist(db, input({ ...WAITER, email: "late@example.com" })))).toEqual({ ok: false, full: true });
    expect(await count()).toBe(51);
    // Someone already queued with their intake still hears they are on the waitlist, not that it is full.
    expect(await asSite(() => joinWaitlist(db, input({ ...WAITER, email: "queued0@example.com" })))).toEqual({ ok: false, already: true });
    // Every join takes the shared join lock (pg_advisory_xact_lock(777, 1)), which PUBLIC may call, so no grant is needed.
    expect((await pg.query<{ ok: boolean }>("select has_function_privilege('site_public', 'pg_advisory_xact_lock(integer, integer)', 'execute') as ok")).rows[0].ok).toBe(true);
  });

  it("counts the email's own unfinished entry against the cap once it has a Stripe session, as the drop would keep it", async () => {
    for (let i = 0; i < 49; i++) await entry(`queued${i}@example.com`, { intake: false });
    const own = await entry(WAITER.email, { intake: false });
    await db.update(schema.checkouts).set({ stripeSessionId: "cs_test_own" }).where(eq(schema.checkouts.id, own));
    expect(await asSite(() => joinWaitlist(db, input()))).toEqual({ ok: false, full: true });
    await db.update(schema.checkouts).set({ stripeSessionId: null }).where(eq(schema.checkouts.id, own));
    await join();
  });

  it("drops only unfinished, never-offered waitlist entries under the email through site_drop_unstarted_waitlist", async () => {
    await entry("jordan@example.com");
    await entry("jordan@example.com", { intake: false, offeredDaysAgo: 1 });
    await entry("Jordan@example.com", { intake: false });
    await db.insert(schema.checkouts).values({ ...WAITER, plan: "monthly", months: 1, amountCents: 20000, currency: "USD" });
    const drop = () => asSite(async () => (await pg.query<{ n: number }>("select site_drop_unstarted_waitlist('JORDAN@EXAMPLE.COM') as n")).rows[0].n);
    expect(await drop()).toBe(1);
    expect(await drop()).toBe(0);
    expect((await db.select({ status: schema.checkouts.status }).from(schema.checkouts)).map((r) => r.status).sort()).toEqual(["open", "waitlist", "waitlist"]);
    expect(await db.select({ id: schema.intakes.id }).from(schema.intakes)).toHaveLength(1);
  });

  describe("site_capacity", () => {
    it("is never full without a max, or with no limit saved", async () => {
      await client("a@example.com", "active");
      await entry("queued@example.com");
      expect(await full()).toBe(false);
      await saveMaxClients(db, null);
      expect(await full()).toBe(false);
      await db.update(schema.siteSettings).set({ value: { maxClients: "3" } });
      expect(await full()).toBe(false);
    });

    it("counts clients at paid, plan in progress and active, and no other stage", async () => {
      await saveMaxClients(db, 3);
      await client("a@example.com", "paid");
      await client("b@example.com", "plan_in_progress");
      for (const s of ["applied", "approved", "lapsed", "archived"] as const) await client(`${s}@example.com`, s);
      expect(await full()).toBe(false);
      await client("c@example.com", "active");
      expect(await full()).toBe(true);
      await saveMaxClients(db, 4);
      expect(await full()).toBe(false);
    });

    it("counts a settling payment once per email, and not for a client already counted", async () => {
      await saveMaxClients(db, 2);
      await client("a@example.com", "active");
      const pending = (email: string) =>
        db.insert(schema.checkouts).values({ ...PAYER, email, plan: "monthly", months: 1, amountCents: 20000, currency: "USD", status: "pending" });
      await pending("A@example.com");
      expect(await full()).toBe(false);
      await pending("new@example.com");
      await pending("NEW@example.com");
      expect(await full()).toBe(true);
      await saveMaxClients(db, 3);
      expect(await full()).toBe(false);
    });

    it("stays full while anyone is queued, counts live offers, and counts an expired offer as queued", async () => {
      await saveMaxClients(db, 2);
      await entry("unstarted@example.com", { intake: false });
      expect(await full()).toBe(false);
      const queued = await entry("queued@example.com");
      expect(await full()).toBe(true);
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - DAY) }).where(eq(schema.checkouts.id, queued));
      expect(await full()).toBe(false);
      await client("a@example.com", "active");
      expect(await full()).toBe(true);
      await saveMaxClients(db, 3);
      expect(await full()).toBe(false);
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 15 * DAY) }).where(eq(schema.checkouts.id, queued));
      expect(await full()).toBe(true);
    });

    it("tells the site's role whether it is full and nothing else", async () => {
      await saveMaxClients(db, 1);
      expect(await asSite(async () => (await pg.query<{ v: unknown }>("select site_capacity() as v")).rows[0].v)).toEqual({ full: false });
      await asSite(async () => {
        for (const q of ["select * from site_settings where key = 'capacity'", "select offered_at from checkouts"]) {
          await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
        }
      });
    });
  });

  it("purges waitlist entries only when due, whatever cut-offs it passes", async () => {
    const recentUnstarted = await entry("recent@example.com", { intake: false, waitlistedAt: new Date(Date.now() - 20 * 3_600_000) });
    const recentQueued = await entry("queued@example.com", { waitlistedAt: new Date(Date.now() - 300 * DAY) });
    for (const cut of ["'infinity', 'infinity'", "now(), now()"]) {
      expect(await asSite(async () => (await pg.query<{ n: number }>(`select site_purge_waitlist(${cut}) as n`)).rows[0].n), cut).toBe(0);
    }
    await entry("unstarted@example.com", { intake: false, waitlistedAt: new Date(Date.now() - 30 * 3_600_000) });
    await entry("old@example.com", { waitlistedAt: new Date(Date.now() - 370 * DAY) });
    // Not a waitlist entry: left to the unpaid-checkout purge.
    await db.insert(schema.checkouts).values({ ...PAYER, plan: "monthly", months: 1, amountCents: 20000, currency: "USD", createdAt: new Date(Date.now() - 3 * DAY) });
    expect(await asSite(() => purgeWaitlist(db, new Date()))).toBe(2);
    const left = await db.select({ id: schema.checkouts.id, status: schema.checkouts.status }).from(schema.checkouts);
    expect(left.filter((r) => r.status === "waitlist").map((r) => r.id).sort()).toEqual([recentUnstarted, recentQueued].sort());
    expect(await db.select({ id: schema.intakes.id }).from(schema.intakes)).toHaveLength(1);
    expect(await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog)).toEqual([{ action: "waitlist.purge", meta: { count: 2 } }]);
  });

  describe("offers (Offer a spot)", () => {
    /** A queued entry with its intake, offered a spot by the coach (as the owner here; coach-role.test.ts runs it as coach_app). */
    async function offered(email = "jordan@example.com", opts: { waitlistedAt?: Date } = {}) {
      const id = await entry(email, opts);
      const r = await offerSpot(db, id);
      if (!r.ok) throw new Error(r.message);
      return { id, token: r.token };
    }
    /** A fake Stripe for the Pay button: sessions it made, by id, with the status a test sets. */
    let sessions: Map<string, NonNullable<Awaited<ReturnType<OfferStripe["retrieve"]>>>>;
    let expired: string[];
    let made: Stripe.Checkout.SessionCreateParams[];
    const offerStripe: OfferStripe = {
      async create(params) {
        made.push(params);
        const id = `cs_test_offer_${++n}`;
        const price = params.line_items?.[0].price_data;
        sessions.set(id, { status: "open", url: `https://checkout.stripe.example/c/pay/${id}`, mode: params.mode ?? null, amountCents: price?.unit_amount ?? null, currency: price?.currency ?? null });
        return { id, url: `https://checkout.stripe.example/c/pay/${id}` };
      },
      async retrieve(id) {
        const s = sessions.get(id);
        return s ? { ...s } : null;
      },
      async expire(id) {
        expired.push(id);
        const s = sessions.get(id);
        if (s?.status === "open") Object.assign(s, { status: "expired", url: null });
      },
    };
    const pay = (token: string, billing: Billing = "once") => asSite(() => payOffer(db, token, billing, SAVED, "https://site.example", offerStripe));
    const rowOf = async (id: string) => (await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, id)))[0];
    const asOffer = (row: { id: string; stripeSessionId: string | null }) => ({ id: row.id, sessionId: row.stripeSessionId ?? "", plan: "upfront" });

    beforeEach(async () => {
      sessions = new Map();
      expired = [];
      made = [];
      await savePricing(db, SAVED);
    });

    it("shows a live offer by first name, plan and months only, and nothing for an unknown or replaced link", async () => {
      const { id, token } = await offered();
      expect(await asSite(() => readOffer(db, token))).toEqual({ state: "live", firstName: "Jordan", months: 3 });
      expect(await asSite(() => readOffer(db, "A".repeat(43)))).toEqual({ state: "gone" });
      expect(await asSite(() => readOffer(db, "not a token"))).toEqual({ state: "gone" });
      const again = await offerSpot(db, id);
      expect(await asSite(() => readOffer(db, token))).toEqual({ state: "gone" });
      if (again.ok) expect((await asSite(() => readOffer(db, again.token))).state).toBe("live");
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 15 * DAY) }).where(eq(schema.checkouts.id, id));
      if (again.ok) expect(await asSite(() => readOffer(db, again.token))).toEqual({ state: "gone" });
    });

    it("starts the payment at today's price, reuses an open session, and replaces an expired one", async () => {
      const { id, token } = await offered();
      await savePricing(db, { ...SAVED, perMonth: { ...SAVED.perMonth, 3: 150 } });
      const pricing = await getPricing(db);
      const first = await asSite(() => payOffer(db, token, "once", pricing, "https://site.example", offerStripe));
      expect(first).toMatchObject({ ok: true, url: expect.stringContaining("cs_test_offer_") });
      expect(made[0]).toMatchObject({ client_reference_id: id, mode: "payment", success_url: "https://site.example/checkout/done", cancel_url: `https://site.example/checkout/offer?t=${token}` });
      let row = await rowOf(id);
      expect(row).toMatchObject({ status: "waitlist", amountCents: 45000, stripeSessionId: expect.stringContaining("cs_test_offer_"), sessionStartedAt: expect.any(Date) });
      // A second press: the same open session, none made.
      expect(await asSite(() => payOffer(db, token, "once", pricing, "https://site.example", offerStripe))).toEqual(first);
      expect(made).toHaveLength(1);
      // Paid in Stripe, the webhook not here yet: being processed.
      sessions.get(row.stripeSessionId!)!.status = "complete";
      expect(await pay(token)).toEqual({ ok: false, reason: "paid" });
      // Expired: a new session replaces it.
      sessions.get(row.stripeSessionId!)!.status = "expired";
      const third = await pay(token);
      expect(third.ok).toBe(true);
      expect(made).toHaveLength(2);
      row = await rowOf(id);
      expect(third.ok && third.url.endsWith(row.stripeSessionId!)).toBe(true);
    });

    it("closes an open page for the other way to pay, or for an older price, before opening the one picked", async () => {
      const { id, token } = await offered();
      expect((await pay(token, "once")).ok).toBe(true);
      const first = (await rowOf(id)).stripeSessionId!;
      const second = await pay(token, "renew");
      expect(second.ok).toBe(true);
      expect(expired).toEqual([first]);
      expect(made.map((p) => p.mode)).toEqual(["payment", "subscription"]);
      const row = await rowOf(id);
      expect(row.stripeSessionId).not.toBe(first);
      // The closed page's expired event arrives now: it is not the entry's session any more, so nothing is undone.
      expect(await asSite(() => handleStripeEvent(db, event(session({ id, sessionId: first, plan: "upfront" }, { payment_status: "unpaid" }), "checkout.session.expired"), fakeStripe, NOW))).toBe("ignored");
      expect((await rowOf(id)).stripeSessionId).toBe(row.stripeSessionId);
      // The same choice at a new price: the page left open shows the old one.
      const dearer = { ...SAVED, perMonth: { ...SAVED.perMonth, 3: 170 } };
      expect((await asSite(() => payOffer(db, token, "renew", dearer, "https://site.example", offerStripe))).ok).toBe(true);
      expect(expired).toEqual([first, row.stripeSessionId]);
      expect(made[2].line_items?.[0].price_data?.unit_amount).toBe(51000);
      expect((await rowOf(id)).amountCents).toBe(51000);
    });

    it("never opens a second page when the first was paid, or could not be closed, in the meantime", async () => {
      const { id, token } = await offered();
      await pay(token, "once");
      const open = sessions.get((await rowOf(id)).stripeSessionId!)!;
      const refusing = (after: string): OfferStripe => ({ ...offerStripe, expire: async () => void Object.assign(open, { status: after }) });
      const renew = (stripe: OfferStripe) => asSite(() => payOffer(db, token, "renew", SAVED, "https://site.example", stripe));
      expect(await renew(refusing("open"))).toEqual({ ok: false, reason: "unavailable" });
      expect(await renew(refusing("complete"))).toEqual({ ok: false, reason: "paid" });
      expect(made).toHaveLength(1);
    });

    it("refuses a gone link, and a term no longer sold", async () => {
      expect(await pay("A".repeat(43))).toEqual({ ok: false, reason: "gone" });
      const { id, token } = await offered();
      await db.update(schema.checkouts).set({ months: 4 }).where(eq(schema.checkouts.id, id));
      expect(await pay(token)).toEqual({ ok: false, reason: "not_sold" });
      expect(made).toHaveLength(0);
    });

    it("pays through the webhook: a client at Paid with the intake linked and a schedule seeded", async () => {
      await saveMaxClients(db, 1);
      const { id, token } = await offered();
      await pay(token);
      const row = await rowOf(id);
      expect(await asSite(() => handleStripeEvent(db, event(session(asOffer(row), { success_url: "https://site.example/checkout/done" })), fakeStripe, NOW))).toBe("paid");
      const [c] = await db.select().from(schema.clients);
      expect(c).toMatchObject({ email: WAITER.email, status: "paid" });
      expect(await rowOf(id)).toMatchObject({ status: "paid", clientId: c.id, intakeNeeded: true });
      const [intake] = await db.select().from(schema.intakes);
      expect(intake.clientId).toBe(c.id);
      expect(await db.select().from(schema.checkinSchedules)).toHaveLength(1);
      expect(await asSite(() => readOffer(db, token))).toMatchObject({ state: "paid" });
      expect(await pay(token)).toEqual({ ok: false, reason: "paid" });
    });

    it("pays with a plan that renews through the webhook, and records its renewals", async () => {
      const { id, token } = await offered();
      await pay(token, "renew");
      const row = await rowOf(id);
      const paid = session({ id, sessionId: row.stripeSessionId!, plan: "upfront" }, { mode: "subscription", subscription: "sub_offer", invoice: "in_offer", payment_intent: null, customer: "cus_offer", success_url: "https://site.example/checkout/done" });
      expect(await asSite(() => handleStripeEvent(db, event(paid), fakeStripe, NOW))).toBe("paid");
      // Without lines, the site's role reads the plan's months from the payment before.
      const bare = { ...invoice("in_offer_2", "sub_offer", "cus_offer", "2027-05-15T03:00:00Z"), lines: { object: "list", data: [] } };
      expect(await asSite(() => handleStripeEvent(db, event(bare, "invoice.paid"), fakeStripe, NOW))).toBe("renewed");
      const rows = await db.select().from(schema.payments);
      expect(rows.map((p) => [p.stripeObjectId, p.kind, p.months]).sort()).toEqual([["in_offer", "monthly", 3], ["in_offer_2", "monthly", 3]]);
    });

    it("keeps the entry and its offer when the session expires, so the link can pay again", async () => {
      const { id, token } = await offered();
      await pay(token);
      const row = await rowOf(id);
      expect(await asSite(() => handleStripeEvent(db, event(session(asOffer(row), { payment_status: "unpaid" }), "checkout.session.expired"), fakeStripe, NOW))).toBe("expired");
      expect(await rowOf(id)).toMatchObject({ status: "waitlist", stripeSessionId: null, sessionStartedAt: null, offerTokenHash: expect.any(String) });
      expect((await asSite(() => readOffer(db, token))).state).toBe("live");
      expect((await pay(token)).ok).toBe(true);
    });

    it("moves a settling bank payment to pending, then back to the waitlist when it fails, cancelling a monthly plan", async () => {
      const { id, token } = await offered();
      await db.update(schema.checkouts).set({ plan: "monthly", months: 1 }).where(eq(schema.checkouts.id, id));
      await pay(token);
      const row = await rowOf(id);
      const s = { id, sessionId: row.stripeSessionId!, plan: "monthly" };
      expect(await asSite(() => handleStripeEvent(db, event(session(s, { payment_status: "unpaid" })), fakeStripe, NOW))).toBe("pending");
      expect((await rowOf(id)).status).toBe("pending");
      const audited = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkout.pending"));
      expect(audited.filter((a) => a.entityId === id)).toHaveLength(1);
      expect(await asSite(() => readOffer(db, token))).toMatchObject({ state: "paid" });
      expect(await asSite(() => handleStripeEvent(db, event(session(s, { payment_status: "unpaid" }), "checkout.session.async_payment_failed"), fakeStripe, NOW))).toBe("payment_failed");
      expect(cancelled).toEqual([`sub_${id.slice(0, 8)}`]);
      expect(await rowOf(id)).toMatchObject({ status: "waitlist", stripeSessionId: null });
      expect(await db.select({ id: schema.intakes.id }).from(schema.intakes)).toHaveLength(1);
    });

    it("records a settled bank payment, and one paid after the offer ran out", async () => {
      const { id, token } = await offered();
      await pay(token);
      const row = await rowOf(id);
      await asSite(() => handleStripeEvent(db, event(session(asOffer(row), { payment_status: "unpaid" })), fakeStripe, NOW));
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 20 * DAY) }).where(eq(schema.checkouts.id, id));
      expect(await asSite(() => handleStripeEvent(db, event(session(asOffer(row)), "checkout.session.async_payment_succeeded"), fakeStripe, NOW))).toBe("paid");
      expect((await rowOf(id)).status).toBe("paid");
    });

    it("cannot move a paying entry itself, or pay it to a client with another email", async () => {
      const { id, token } = await offered();
      await pay(token);
      const row = await rowOf(id);
      const other = await db.insert(schema.clients).values({ displayName: "Other", email: "other@example.com", timezone: "UTC", status: "paid" }).returning({ id: schema.clients.id });
      await asSite(async () => {
        for (const set of ["stripe_session_id = null", "stripe_customer_id = 'cus_x'", `client_id = '${other[0].id}'`]) {
          await expect(pg.query(`update checkouts set ${set} where id = $1`, [id]), set).rejects.toMatchObject({ code: "42501" });
        }
        const q = "select site_offer_paid($1, $2, $3, now(), null, null, true) as ok";
        expect((await pg.query<{ ok: boolean }>(q, [id, row.stripeSessionId, other[0].id])).rows[0].ok).toBe(false);
        expect((await pg.query<{ ok: boolean }>("select site_offer_pending($1, 'cs_not_this_one') as ok", [id])).rows[0].ok).toBe(false);
        expect((await pg.query<{ ok: boolean }>("select site_start_offer($1, 'h', null, 'cs_x', 100, 'USD') as ok", [id])).rows[0].ok).toBe(false);
      });
      expect((await rowOf(id)).status).toBe("waitlist");
    });

    it("purges no entry with a live offer or a payment in flight, and times a pending one from its session", async () => {
      const old = new Date(Date.now() - 400 * DAY);
      const live = await offered("live@example.com", { waitlistedAt: old });
      const paying = await offered("paying@example.com", { waitlistedAt: old });
      await pay(paying.token);
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 20 * DAY) }).where(eq(schema.checkouts.id, paying.id));
      const settling = await offered("settling@example.com", { waitlistedAt: old });
      await pay(settling.token);
      const s = await rowOf(settling.id);
      await asSite(() => handleStripeEvent(db, event(session(asOffer(s), { payment_status: "unpaid" })), fakeStripe, NOW));
      expect((await rowOf(settling.id)).status).toBe("pending");
      expect(await asSite(() => purgeWaitlist(db, new Date()))).toBe(0);
      expect(await asSite(() => purgeUnpaidCheckouts(db, new Date()))).toBe(0);
      expect((await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).map((r) => r.id).sort()).toEqual([live.id, paying.id, settling.id].sort());
      // Its 30 days run from the session; then it goes back on the waitlist, never deleted, with its intake.
      await db.update(schema.checkouts).set({ sessionStartedAt: new Date(Date.now() - 31 * DAY) }).where(eq(schema.checkouts.id, settling.id));
      expect(await countUnpaidCheckouts(db, new Date())).toBe(1);
      expect(await asSite(() => purgeUnpaidCheckouts(db, new Date()))).toBe(1);
      expect(await rowOf(settling.id)).toMatchObject({ status: "waitlist", stripeSessionId: null, sessionStartedAt: null, offerTokenHash: expect.any(String) });
      expect(await db.select().from(schema.intakes).where(eq(schema.intakes.checkoutId, settling.id))).toHaveLength(1);
    });

    it("releases an offer session whose expiry never came after 48 hours, and a settling payment after 30 days, with an audit row", async () => {
      const stale = await offered("stale@example.com");
      await pay(stale.token);
      const fresh = await offered("fresh@example.com");
      await pay(fresh.token);
      // An ordinary pending checkout past 30 days is still deleted.
      await db.insert(schema.checkouts).values({ ...PAYER, email: "plain@example.com", plan: "monthly", months: 1, amountCents: 20000, currency: "USD", status: "pending", createdAt: new Date(Date.now() - 31 * DAY) });
      // A later cut-off cannot cut a live payment short: the clamp keeps 48 hours.
      expect(await asSite(async () => (await pg.query<{ v: unknown }>("select site_release_stale_offers('infinity', 'infinity') as v")).rows[0].v)).toEqual({ sessions: 0, pending: 0 });
      await db.update(schema.checkouts).set({ sessionStartedAt: new Date(Date.now() - 49 * 3_600_000) }).where(eq(schema.checkouts.id, stale.id));
      expect(await countUnpaidCheckouts(db, new Date())).toBe(2);
      expect(await asSite(() => purgeUnpaidCheckouts(db, new Date()))).toBe(2);
      expect(await rowOf(stale.id)).toMatchObject({ status: "waitlist", stripeSessionId: null, offerTokenHash: expect.any(String) });
      expect((await rowOf(fresh.id)).stripeSessionId).not.toBeNull();
      expect(await db.select({ email: schema.checkouts.email }).from(schema.checkouts).where(eq(schema.checkouts.email, "plain@example.com"))).toEqual([]);
      expect(await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog).where(eq(schema.auditLog.action, "waitlist.release"))).toEqual([
        { action: "waitlist.release", meta: { sessions: 1, pending: 0 } },
      ]);
      // No longer paying: it can be offered again, and its link pays again while the offer is live.
      expect((await pay(stale.token)).ok).toBe(true);
    });

    it("reuses an open session past the offer's 14 days, refuses an open one without a page, and refuses a new one once out of time", async () => {
      const { id, token } = await offered();
      const first = await pay(token);
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 15 * DAY) }).where(eq(schema.checkouts.id, id));
      expect((await asSite(() => readOffer(db, token))).state).toBe("live");
      expect(await pay(token)).toEqual(first);
      // The other way to pay would need a new page, which is out of time; the open one is left alone.
      expect(await pay(token, "renew")).toEqual({ ok: false, reason: "gone" });
      expect(expired).toEqual([]);
      const sessionId = (await rowOf(id)).stripeSessionId!;
      sessions.set(sessionId, { ...sessions.get(sessionId)!, url: null });
      expect(await pay(token)).toEqual({ ok: false, reason: "unavailable" });
      sessions.set(sessionId, { ...sessions.get(sessionId)!, status: "expired" });
      expect(await pay(token)).toEqual({ ok: false, reason: "gone" });
      expect(made).toHaveLength(1);
    });

    it("keeps one entry per email while that entry's bank payment is settling", async () => {
      const { id, token } = await offered();
      await pay(token);
      const row = await rowOf(id);
      await asSite(() => handleStripeEvent(db, event(session(asOffer(row), { payment_status: "unpaid" })), fakeStripe, NOW));
      expect((await rowOf(id)).status).toBe("pending");
      expect(await asSite(() => joinWaitlist(db, input()))).toEqual({ ok: false, already: true });
    });

    it("never drops an entry with a session as unstarted", async () => {
      const id = await entry("jordan@example.com", { intake: false });
      await db.update(schema.checkouts).set({ stripeSessionId: "cs_test_held" }).where(eq(schema.checkouts.id, id));
      expect(await asSite(async () => (await pg.query<{ n: number }>("select site_drop_unstarted_waitlist('jordan@example.com') as n")).rows[0].n)).toBe(0);
    });

    it("counts a payment in flight as a spot taken, not as queued, even once its offer has run out", async () => {
      await saveMaxClients(db, 2);
      const { id, token } = await offered();
      expect(await full()).toBe(false);
      await pay(token);
      await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 20 * DAY) }).where(eq(schema.checkouts.id, id));
      expect(await full()).toBe(false);
      await client("a@example.com", "active");
      expect(await full()).toBe(true);
      expect(await capacityStatus(db)).toMatchObject({ taken: 1, offered: 1, waiting: 0, full: true });
    });
  });

  it("is the only role besides the owner that may call the waitlist functions, also after a rerun", async () => {
    await pg.exec(
      "grant execute on function site_capacity() to public; grant execute on function site_purge_waitlist(timestamptz, timestamptz) to public; grant execute on function site_drop_unstarted_waitlist(text) to public; grant execute on function site_offer(text) to public; grant execute on function site_lock_offer(text) to public; grant execute on function site_start_offer(uuid, text, text, text, integer, text) to public; grant execute on function site_offer_pending(uuid, text) to public; grant execute on function site_offer_paid(uuid, text, uuid, timestamptz, text, text, boolean) to public; grant execute on function site_offer_session_ended(uuid, text) to public; grant execute on function site_release_stale_offers(timestamptz, timestamptz) to public",
    );
    await pg.exec(SITE_SQL);
    await refusedToOthers(
      "select site_capacity()",
      "select site_purge_waitlist(now(), now())",
      "select site_drop_unstarted_waitlist('a@example.com')",
      "select site_offer('h')",
      "select site_lock_offer('h')",
      "select site_start_offer(gen_random_uuid(), 'h', null, 'cs', 100, 'USD')",
      "select site_offer_pending(gen_random_uuid(), 'cs')",
      "select site_offer_paid(gen_random_uuid(), 'cs', gen_random_uuid(), now(), null, null, true)",
      "select site_offer_session_ended(gen_random_uuid(), 'cs')",
      "select site_release_stale_offers(now(), now())",
    );
  });
});
