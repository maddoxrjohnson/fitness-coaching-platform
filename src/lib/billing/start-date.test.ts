import { drizzle } from "drizzle-orm/pglite";
import { asc, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import type Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { StripeCalls } from "./event-types";
import { handleStripeEvent } from "./events";
import { MOVE_HOUR_UTC, moveRenewal, moveRenewals, nextMoveRun } from "./move-renewal";
import { saveStartDate, startDateOf, startDatesMissing } from "./start-date";
import { currentPayments, getBillingPanel } from "./summary";

// Saving a client's start date, and Stripe following it. Fictional people only: example.com addresses and 555 numbers.

const PAYER = { name: "Avery Test", phone: "(555) 555-0100", timezone: "America/New_York" };
// Tuesday 22 Dec 2026, 1 PM in New York.
const PAID = new Date("2026-12-22T18:00:00Z");
const NOW = new Date("2026-12-23T18:00:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

// A fake Stripe: subscriptions by id, their period moved as Stripe moves it. Tests set `down` to make every call fail,
// and `during` to run something while the date is being set.
let subs: Map<string, Record<string, unknown>>;
let moved: [string, string][];
let down: Set<string>;
let during: (() => Promise<unknown>) | null;
const unix = (at: Date | string) => new Date(at).getTime() / 1000;
const items = (start: Date | string, end: Date | string) => ({ data: [{ current_period_start: unix(start), current_period_end: unix(end) }] });
const stripe: StripeCalls = {
  async retrieveSubscription(id) {
    if (down.has(id)) throw new Error("stripe down");
    return (subs.get(id) as unknown as Stripe.Subscription) ?? null;
  },
  async cancelSubscription() {},
  async setTrialEnd(id, at) {
    const run = during;
    during = null;
    await run?.();
    moved.push([id, at.toISOString()]);
    subs.set(id, { ...subs.get(id), status: "trialing", items: items(NOW, at) });
  },
};

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  vi.stubEnv("SITE_URL", "");
  subs = new Map();
  moved = [];
  down = new Set();
  during = null;
  for (const t of [schema.subscriptions, schema.payments, schema.checkouts, schema.stripeEvents, schema.auditLog, schema.checkins]) await db.delete(t);
  await db.delete(schema.clients);
});

const event = (object: unknown, type: string, at: Date) => ({ id: `evt_${++n}`, object: "event", type, created: unix(at), data: { object } }) as unknown as Stripe.Event;

type SignUp = { months?: number; renews?: boolean; timezone?: string; paidAt?: Date; email?: string };

/** A sign-up paid through the site, recorded by the webhook. */
async function signUp({ months = 1, renews = true, timezone = PAYER.timezone, paidAt = PAID, email }: SignUp = {}) {
  const id = ++n;
  const [row] = await db
    .insert(schema.checkouts)
    .values({ ...PAYER, email: email ?? `avery${id}@example.com`, timezone, plan: "upfront", months, amountCents: 15000 * months, currency: "USD", stripeSessionId: `cs_${id}` })
    .returning();
  const sub = `sub_${id}`;
  const session = { id: `cs_${id}`, object: "checkout.session", client_reference_id: row.id, payment_status: "paid", mode: renews ? "subscription" : "payment", customer: `cus_${id}`, subscription: renews ? sub : null, invoice: renews ? `in_${id}` : null, payment_intent: renews ? null : `pi_${id}`, amount_total: 15000, currency: "usd", success_url: "https://site.example/intake?t=tok" };
  expect(await handleStripeEvent(db, event(session, "checkout.session.completed", paidAt), stripe, paidAt)).toBe("paid");
  if (renews) subs.set(sub, { id: sub, status: "active", items: items(paidAt, new Date(paidAt.getTime() + 31 * 86_400_000)) });
  return { id: row.id, clientId: (await checkoutOf(row.id)).clientId!, sub, cus: `cus_${id}` };
}

type Signed = Awaited<ReturnType<typeof signUp>>;

/** Stripe charges a renewal covering `start` to `end`, and its paid invoice arrives an hour later. */
async function renew(s: Signed, start: string, end: string) {
  const at = new Date(Date.parse(start) + 3_600_000);
  subs.set(s.sub, { ...subs.get(s.sub), status: "active", items: items(start, end) });
  const invoice = { id: `in_${++n}`, object: "invoice", customer: s.cus, amount_paid: 15000, currency: "usd", billing_reason: "subscription_cycle", parent: { subscription_details: { subscription: s.sub } }, lines: { data: [{ period: { start: unix(start), end: unix(end) } }] } };
  expect(await handleStripeEvent(db, event(invoice, "invoice.paid", at), stripe, at)).toBe("renewed");
}

/** A payment from somewhere else than the client's sign-up. */
const otherPayment = (clientId: string, paidAt: string, paidThrough: string, over: Partial<typeof schema.payments.$inferInsert> = {}) =>
  db.insert(schema.payments).values({ clientId, stripeObjectId: `pi_other_${++n}`, kind: "upfront", amountCents: 15000, currency: "USD", paidAt: new Date(paidAt), paidThrough, months: 1, source: "linked", ...over });

const save = (s: { clientId: string }, date: unknown, now = NOW) => saveStartDate(db, s.clientId, date, now);
const checkoutOf = async (id: string) => (await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, id)))[0];
const clientOf = async (id: string) => (await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];
const paidThroughs = async (id: string) =>
  (await db.select().from(schema.payments).where(eq(schema.payments.clientId, id)).orderBy(asc(schema.payments.paidAt))).map((p) => p.paidThrough);
const start = async (id: string, now = NOW) => startDateOf(db, await clientOf(id), now);
const everything = async () => [await db.select().from(schema.clients), await db.select().from(schema.checkouts), await db.select().from(schema.payments), await db.select().from(schema.auditLog)];

describe("saveStartDate", () => {
  it("has no date until the coach saves one, and counts from the payment until then", async () => {
    const s = await signUp();
    expect(await start(s.clientId)).toEqual({ paidOn: "2026-12-22", startsOn: null, renewal: null });
    expect((await clientOf(s.clientId)).startDate).toBeNull();
    expect(await paidThroughs(s.clientId)).toEqual(["2027-01-22"]);
    expect(await moveRenewals(db, stripe, NOW)).toBe(0);
    expect(moved).toEqual([]);
  });

  it("counts a term paid once from the date, later and then earlier, moving the payment with the client", async () => {
    const s = await signUp({ months: 3, renews: false });
    for (const [date, through] of [["2027-01-04", "2027-04-04"], ["2027-01-18", "2027-04-18"], ["2026-12-28", "2027-03-28"], ["2026-12-22", "2027-03-22"]]) {
      expect(await save(s, date)).toEqual({ ok: true, changed: true, paidThrough: through, missed: null });
      const client = await clientOf(s.clientId);
      expect(client).toMatchObject({ paidThrough: through, startDate: date });
      expect(await paidThroughs(s.clientId)).toEqual([through]);
      expect((await currentPayments(db, [client], NOW)).get(client.id)).toEqual({ kind: "upfront", subscription: null });
      expect((await getBillingPanel(db, client.id, NOW))?.start).toEqual({ paidOn: "2026-12-22", startsOn: date, renewal: null });
    }
    expect(await moveRenewals(db, stripe, NOW)).toBe(0);
  });

  it("counts a renewing plan from the date, and makes its renewal wait again at each change", async () => {
    const s = await signUp();
    expect(await save(s, "2027-01-04")).toMatchObject({ changed: true, paidThrough: "2027-02-04" });
    expect(await start(s.clientId)).toMatchObject({ startsOn: "2027-01-04", renewal: "waiting" });
    expect(await moveRenewals(db, stripe, NOW)).toBe(1);
    expect(await start(s.clientId)).toMatchObject({ renewal: "moved" });
    // Later, then earlier than Stripe has.
    await save(s, "2027-01-11");
    expect(await start(s.clientId)).toMatchObject({ renewal: "waiting" });
    await moveRenewals(db, stripe, NOW);
    await save(s, "2026-12-30");
    await moveRenewals(db, stripe, NOW);
    expect(moved.map(([, at]) => at)).toEqual(["2027-02-04T17:00:00.000Z", "2027-02-11T17:00:00.000Z", "2027-01-30T17:00:00.000Z"]);
    expect(await paidThroughs(s.clientId)).toEqual(["2027-01-30"]);
    expect((await clientOf(s.clientId)).paidThrough).toBe("2027-01-30");
  });

  it("changes nothing when the same date is saved again", async () => {
    const s = await signUp();
    await save(s, "2027-01-04");
    await moveRenewals(db, stripe, NOW);
    const before = await everything();
    expect(await save(s, " 2027-01-04 ", new Date("2027-01-05T18:00:00Z"))).toEqual({ ok: true, changed: false });
    expect(await everything()).toEqual(before);
  });

  it("ends in one consistent state when two dates are saved at once", async () => {
    const s = await signUp();
    await Promise.all([save(s, "2027-01-04"), save(s, "2027-01-11")]);
    const [checkout, client] = [await checkoutOf(s.id), await clientOf(s.clientId)];
    expect(client.startDate).toBe(checkout.startsOn);
    expect(await paidThroughs(s.clientId)).toEqual([client.paidThrough]);
    expect(client.paidThrough).toBe(checkout.startsOn === "2027-01-04" ? "2027-02-04" : "2027-02-11");
  });

  it("adds up the months of renewals already charged, in the order they were paid, from the date itself", async () => {
    const s = await signUp();
    await renew(s, "2027-01-22T18:00:00Z", "2027-02-22T18:00:00Z");
    const now = new Date("2027-01-24T18:00:00Z");
    // 31 Jan: the last day of February, then 31 March, not the 28th again.
    expect(await save(s, "2027-01-31", now)).toMatchObject({ paidThrough: "2027-03-31" });
    expect(await paidThroughs(s.clientId)).toEqual(["2027-02-28", "2027-03-31"]);
    // A payment with no months recorded counts as the sign-up's.
    await db.update(schema.payments).set({ months: null });
    expect(await save(s, "2027-01-04", now)).toMatchObject({ paidThrough: "2027-03-04" });
  });

  it("counts month ends to the month's last day", async () => {
    const s = await signUp({ months: 6, renews: false });
    for (const [date, through] of [["2026-12-31", "2027-06-30"], ["2027-03-31", "2027-09-30"], ["2027-02-28", "2027-08-28"]]) expect(await save(s, date)).toMatchObject({ paidThrough: through });
  });

  it("sets week 1 only while there are no check-ins", async () => {
    const s = await signUp();
    await save(s, "2027-01-04");
    await db.insert(schema.checkins).values({ clientId: s.clientId, receivedAt: NOW, week: 1, body: "" });
    await save(s, "2027-01-11");
    expect(await clientOf(s.clientId)).toMatchObject({ startDate: "2027-01-04", paidThrough: "2027-02-11" });
  });

  it("writes an audit row with dates only", async () => {
    const s = await signUp();
    await save(s, "2027-01-04");
    await save(s, "2027-01-11");
    const rows = (await db.select().from(schema.auditLog).orderBy(asc(schema.auditLog.at), asc(schema.auditLog.id))).filter((a) => a.action === "billing.start_date");
    expect(rows.map((a) => a.meta)).toEqual(
      expect.arrayContaining([
        { from: null, to: "2027-01-04", paidThrough: "2027-02-04" },
        { from: "2027-01-04", to: "2027-01-11", paidThrough: "2027-02-11" },
      ]),
    );
    expect(rows.every((a) => a.entityId === s.clientId)).toBe(true);
  });

  it("refuses a date that is not real, too early, too late or already over, and changes nothing", async () => {
    const s = await signUp();
    const before = await everything();
    const refused = async (date: unknown, message: string, now = NOW) => expect(await save(s, date, now), String(date)).toEqual({ ok: false, errors: { startsOn: message } });
    for (const date of ["", null, "2027-02-30", "0027-01-04", "4 January"]) await refused(date, "Enter a real date");
    await refused("2026-12-21", "This is before the day they paid");
    await refused("2027-06-21", "This is more than 180 days after they paid. Check the year");
    // Paid through 22 Jan: over on that day, not the day before.
    const over = "With this date their paid time would already be over";
    await refused("2026-12-22", over, new Date("2027-01-22T18:00:00Z"));
    await refused("2026-12-22", over, new Date("2027-02-22T18:00:00Z"));
    expect(await everything()).toEqual(before);
    expect(await save(s, "2027-06-20")).toMatchObject({ ok: true });
    expect(await save(s, "2026-12-22", new Date("2027-01-21T18:00:00Z"))).toMatchObject({ ok: true });
    expect(await saveStartDate(db, "nobody", "2027-01-04", NOW)).toEqual({ ok: false, message: "That client no longer exists." });
    expect(await saveStartDate(db, "00000000-0000-4000-8000-000000000000", "2027-01-04", NOW)).toEqual({ ok: false, message: "That client no longer exists." });
  });

  it("reads the day they paid in the client's zone", async () => {
    const paidAt = new Date("2026-12-22T11:00:00Z");
    // Already the 23rd in Auckland, still the 22nd in Honolulu.
    const nz = await signUp({ timezone: "Pacific/Auckland", paidAt });
    expect(await start(nz.clientId)).toMatchObject({ paidOn: "2026-12-23" });
    expect(await save(nz, "2026-12-22")).toMatchObject({ ok: false });
    expect(await save(nz, "2026-12-23")).toMatchObject({ ok: true });
    const hi = await signUp({ timezone: "Pacific/Honolulu", paidAt });
    expect(await start(hi.clientId)).toMatchObject({ paidOn: "2026-12-22" });
    expect(await save(hi, "2026-12-22")).toMatchObject({ ok: true });
  });
});

describe("who may have a start date", () => {
  /** No field, a refused save, and nothing changed. */
  async function none(clientId: string) {
    const before = await everything();
    expect(await start(clientId)).toBeNull();
    expect((await getBillingPanel(db, clientId, NOW))?.start).toBeNull();
    expect(await saveStartDate(db, clientId, "2027-01-04", NOW)).toEqual({ ok: false, message: expect.stringContaining("cannot count from a start date") });
    expect(await everything()).toEqual(before);
  }

  it("is not a client added by hand, or linked from Stripe", async () => {
    const [added] = await db.insert(schema.clients).values({ displayName: "Blake Test", timezone: "UTC", status: "active" }).returning();
    await none(added.id);
    const [linked] = await db.insert(schema.clients).values({ displayName: "Casey Test", timezone: "UTC", status: "active", paidThrough: "2027-01-10" }).returning();
    await otherPayment(linked.id, "2026-12-10T12:00:00Z", "2027-01-10", { kind: "monthly", stripeSubscriptionId: "sub_linked" });
    await none(linked.id);
  });

  it("is not one whose earlier payment still covered the day they paid, but is one whose had run out", async () => {
    const email = "blake@example.com";
    const [running] = await db.insert(schema.clients).values({ displayName: "Blake Test", email, timezone: PAYER.timezone, status: "active", paidThrough: "2026-12-22" }).returning();
    await otherPayment(running.id, "2026-11-22T18:00:00Z", "2026-12-22");
    await signUp({ email });
    await none(running.id);
    await db.update(schema.payments).set({ paidThrough: "2026-12-21" }).where(eq(schema.payments.source, "linked"));
    expect(await start(running.id)).toEqual({ paidOn: "2026-12-22", startsOn: null, renewal: null });
    expect(await saveStartDate(db, running.id, "2027-01-04", NOW)).toMatchObject({ ok: true, paidThrough: "2027-02-04" });
    expect(await paidThroughs(running.id)).toEqual(["2026-12-21", "2027-02-04"]);
  });

  it("is not one with a later payment from somewhere else, or a second sign-up over the first", async () => {
    const s = await signUp();
    await otherPayment(s.clientId, "2026-12-23T12:00:00Z", "2027-02-22");
    await none(s.clientId);
    const email = "casey@example.com";
    const first = await signUp({ renews: false, email });
    await signUp({ renews: false, email, paidAt: NOW });
    await none(first.clientId);
  });

  it("is not one whose subscription has ended, but is one only set to cancel", async () => {
    const s = await signUp();
    const row = { stripeSubscriptionId: s.sub, clientId: s.clientId, eventAt: NOW };
    await db.insert(schema.subscriptions).values({ ...row, status: "cancelling", endsOn: "2027-01-22" });
    await save(s, "2027-01-04");
    expect(await start(s.clientId)).toEqual({ paidOn: "2026-12-22", startsOn: "2027-01-04", renewal: null });
    await db.update(schema.subscriptions).set({ endsOn: "2026-12-22" });
    await none(s.clientId);
    await db.update(schema.subscriptions).set({ status: "ended", endsOn: "2026-12-23" });
    await none(s.clientId);
  });
});

describe("a date Stripe cannot follow in time, or at all", () => {
  it("knows when the daily job runs next", () => {
    expect(readFileSync("vercel.ts", "utf8")).toContain(`{ path: "/api/cron/purge", schedule: "0 ${MOVE_HOUR_UTC} * * *" }`);
    expect(nextMoveRun(new Date("2026-12-31T08:59:59Z"))).toEqual(new Date("2026-12-31T09:00:00Z"));
    expect(nextMoveRun(new Date("2026-12-31T09:00:00Z"))).toEqual(new Date("2027-01-01T09:00:00Z"));
  });

  it("says when Stripe may renew or end the plan before the job can move it", async () => {
    // 21 Jan, noon in New York: the job next runs on the 22nd, the day Stripe has.
    const late = new Date("2027-01-21T17:00:00Z");
    const s = await signUp();
    expect(await save(s, "2027-01-10", late)).toEqual({ ok: true, changed: true, paidThrough: "2027-02-10", missed: { on: "2027-01-22", cancelling: false } });
    // Changed again before the job ran: Stripe still has the 22nd.
    expect(await save(s, "2027-01-12", late)).toMatchObject({ missed: { on: "2027-01-22", cancelling: false } });
    const other = await signUp();
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: other.sub, clientId: other.clientId, status: "cancelling", endsOn: "2027-01-22", eventAt: NOW });
    expect(await save(other, "2027-01-10", late)).toMatchObject({ missed: { on: "2027-01-22", cancelling: true } });
  });

  it("says nothing when there is time, for a term paid once, or once Stripe has a later date", async () => {
    const s = await signUp();
    expect(await save(s, "2027-01-04")).toMatchObject({ missed: null });
    await moveRenewals(db, stripe, NOW);
    expect(await save(s, "2027-01-10", new Date("2027-01-21T17:00:00Z"))).toMatchObject({ missed: null });
    expect(await save(await signUp({ renews: false }), "2027-01-10", new Date("2027-01-21T17:00:00Z"))).toMatchObject({ missed: null });
  });

  it("refuses to count a $0 payment after the first, and does not ask for a date then", async () => {
    const s = await signUp();
    const free = { kind: "monthly" as const, amountCents: 0, stripeSubscriptionId: s.sub, source: "renewal" as const };
    await otherPayment(s.clientId, "2026-12-23T15:00:00Z", "2027-02-04", free);
    await db.update(schema.clients).set({ paidThrough: "2027-02-04" }).where(eq(schema.clients.id, s.clientId));
    const before = await everything();
    const refused = await save(s, "2027-01-04");
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/\$0 payment.*Change their next payment date in Stripe instead\.$/) });
    expect(await everything()).toEqual(before);
    expect(await startDatesMissing(db, new Date("2027-02-01T18:00:00Z"))).toEqual([]);

    // Extended while a bank payment settled, so dated before the sign-up's own payment: refused the same.
    await db.update(schema.payments).set({ paidAt: new Date("2026-12-21T15:00:00Z"), paidThrough: "2026-12-21" }).where(eq(schema.payments.amountCents, 0));
    expect(await save(s, "2027-01-04")).toMatchObject({ ok: false, message: expect.stringContaining("$0 payment") });
  });

  it("does not send the coach to Stripe once a date is saved, as a change there is not read back", async () => {
    const s = await signUp();
    await save(s, "2027-01-04");
    await otherPayment(s.clientId, "2027-02-04T17:00:00Z", "2027-03-04", { kind: "monthly", amountCents: 0, stripeSubscriptionId: s.sub, source: "renewal" });
    const refused = await save(s, "2027-01-05");
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/cannot be counted from a new start date\.$/) });
  });

  it("still counts a first payment a promotion code made free", async () => {
    const s = await signUp();
    await db.update(schema.payments).set({ amountCents: 0 }).where(eq(schema.payments.clientId, s.clientId));
    expect(await save(s, "2027-01-04")).toMatchObject({ ok: true, paidThrough: "2027-02-04" });
  });
});

describe("a renewal charged around a start date", () => {
  it("covers its months counted from the start date while the move waits, then Stripe follows", async () => {
    const s = await signUp();
    await save(s, "2027-01-04");
    await renew(s, "2027-01-22T18:00:00Z", "2027-02-22T18:00:00Z");
    expect(await paidThroughs(s.clientId)).toEqual(["2027-02-04", "2027-03-04"]);
    expect((await clientOf(s.clientId)).paidThrough).toBe("2027-03-04");
    await moveRenewals(db, stripe, new Date("2027-01-23T09:00:00Z"));
    expect(moved).toEqual([[s.sub, "2027-03-04T17:00:00.000Z"]]);
    // Once Stripe follows, its own period dates the next one.
    await renew(s, "2027-03-04T17:00:00Z", "2027-04-04T16:00:00Z");
    expect((await clientOf(s.clientId)).paidThrough).toBe("2027-04-04");
  });

  it("counts from the date itself while the move waits, so a month end is not shortened twice", async () => {
    const s = await signUp();
    await save(s, "2027-01-31");
    expect(await paidThroughs(s.clientId)).toEqual(["2027-02-28"]);
    await renew(s, "2027-01-22T18:00:00Z", "2027-02-22T18:00:00Z");
    expect(await paidThroughs(s.clientId)).toEqual(["2027-02-28", "2027-03-31"]);
  });

  it("follows Stripe's period as before with no start date", async () => {
    const s = await signUp();
    await renew(s, "2027-01-22T18:00:00Z", "2027-02-22T18:00:00Z");
    expect(await paidThroughs(s.clientId)).toEqual(["2027-01-22", "2027-02-22"]);
  });
});

describe("moveRenewal", () => {
  async function dated(over: SignUp = {}, date = "2027-01-04") {
    const s = await signUp(over);
    expect(await save(s, date)).toMatchObject({ ok: true });
    return s;
  }
  const isWaiting = async (s: Signed) => (await checkoutOf(s.id)).renewalMovedAt === null;

  it("moves it to noon on the client's clock, once", async () => {
    const s = await dated();
    expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(true);
    expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(false);
    expect(moved).toEqual([[s.sub, "2027-02-04T17:00:00.000Z"]]);
    expect((await checkoutOf(s.id)).renewalMovedAt).toEqual(NOW);
  });

  it("is noon after a clock change, on both sides of UTC", async () => {
    // Clocks go forward in New York on 14 March 2027, and back in Auckland on 4 April.
    for (const timezone of ["America/New_York", "Pacific/Auckland"]) await moveRenewal(db, stripe, (await dated({ months: 3, timezone }, "2027-01-06")).id, NOW);
    expect(moved.map(([, at]) => at)).toEqual(["2027-04-06T16:00:00.000Z", "2027-04-06T00:00:00.000Z"]);
  });

  it("only marks it when the plan is gone or over, or already ends that day", async () => {
    for (const state of [null, { status: "canceled" }, { status: "incomplete_expired" }, { status: "active", items: items(PAID, "2027-02-04T06:00:00Z") }, { status: "trialing", items: items(NOW, "2027-02-04T17:00:00Z") }]) {
      const s = await dated();
      if (state) subs.set(s.sub, state);
      else subs.delete(s.sub);
      expect(await moveRenewal(db, stripe, s.id, NOW), JSON.stringify(state)).toBe(true);
      expect(await isWaiting(s)).toBe(false);
    }
    expect(moved).toEqual([]);
  });

  it("waits while a renewal has failed, is not recorded yet, or has no period, even if the period ends that day", async () => {
    const s = await dated();
    const late = items("2027-01-22T18:00:00Z", "2027-02-04T17:00:00Z");
    for (const state of [...["past_due", "unpaid", "paused", "incomplete"].map((status) => ({ status, items: late })), { status: "active", items: late }, { status: "active", items: { data: [] } }]) {
      subs.set(s.sub, state);
      expect(await moveRenewal(db, stripe, s.id, NOW), JSON.stringify(state)).toBe(false);
    }
    expect(await isWaiting(s)).toBe(true);
    expect(moved).toEqual([]);
  });

  it("waits when the date is no longer in the future, then follows the renewal Stripe charges", async () => {
    const s = await dated({}, "2027-01-11");
    await moveRenewal(db, stripe, s.id, NOW);
    await save(s, "2026-12-24");
    // Noon on 24 Jan in New York has just passed.
    expect(await moveRenewal(db, stripe, s.id, new Date("2027-01-24T17:00:00Z"))).toBe(false);
    expect(moved).toHaveLength(1);
    await renew(s, "2027-02-11T17:00:00Z", "2027-03-11T17:00:00Z");
    expect(await moveRenewal(db, stripe, s.id, new Date("2027-02-12T09:00:00Z"))).toBe(true);
    expect(moved[1]).toEqual([s.sub, "2027-02-24T17:00:00.000Z"]);
  });

  it("does nothing for a term paid once, or with no date", async () => {
    const once = await dated({ renews: false });
    const undated = await signUp();
    for (const s of [once, undated]) expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(false);
    expect(moved).toEqual([]);
  });

  it("leaves it waiting when the date changes while it runs, and the next run follows the new one", async () => {
    const s = await dated();
    during = () => save(s, "2027-01-11");
    expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(false);
    expect(await isWaiting(s)).toBe(true);
    expect(await moveRenewals(db, stripe, NOW)).toBe(1);
    expect(moved.at(-1)).toEqual([s.sub, "2027-02-11T17:00:00.000Z"]);
  });

  it("waits again when another run marked the new date before this one set the old", async () => {
    const s = await dated();
    during = async () => {
      await save(s, "2027-01-11");
      expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(true);
    };
    // Stripe ends on the old date, so the mark the other run made must not stand.
    expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(false);
    expect(await isWaiting(s)).toBe(true);
    await moveRenewals(db, stripe, NOW);
    expect(moved.map(([, at]) => at.slice(0, 10))).toEqual(["2027-02-11", "2027-02-04", "2027-02-11"]);
  });

  it("leaves it waiting when a renewal is recorded while it runs", async () => {
    const s = await dated();
    during = () => renew(s, "2027-01-22T18:00:00Z", "2027-02-22T18:00:00Z");
    expect(await moveRenewal(db, stripe, s.id, NOW)).toBe(false);
    expect(await isWaiting(s)).toBe(true);
    expect(await paidThroughs(s.clientId)).toEqual(["2027-02-04", "2027-03-04"]);
  });

  it("tries every one, marks none that failed, and moves it the next day", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const [a, b, c] = [await dated(), await dated(), await dated()];
    down = new Set([a.sub, b.sub]);
    await expect(moveRenewals(db, stripe, NOW)).rejects.toThrow("stripe down");
    // The first is thrown for the cron to log.
    expect(log.mock.calls).toEqual([["renewal not moved", { error: "Error" }]]);
    log.mockRestore();
    expect([await isWaiting(a), await isWaiting(b), await isWaiting(c)]).toEqual([true, true, false]);
    down.clear();
    expect(await moveRenewals(db, stripe, new Date(NOW.getTime() + 86_400_000))).toBe(2);
  });
});

describe("startDatesMissing", () => {
  it("names sign-ups with no date whose paid time ends within a week, today counted", async () => {
    const s = await signUp();
    const once = await signUp({ renews: false, timezone: "Pacific/Auckland", paidAt: new Date("2026-12-22T18:30:00Z") });
    const dated = await signUp();
    await save(dated, "2026-12-22");
    const on = async (iso: string) => (await startDatesMissing(db, new Date(iso))).map((c) => [c.id, c.paidThrough]);
    expect(await on("2027-01-14T18:00:00Z")).toEqual([]);
    expect(await on("2027-01-15T18:00:00Z")).toEqual([[s.clientId, "2027-01-22"], [once.clientId, "2027-01-23"]]);
    expect(await on("2027-01-22T18:00:00Z")).toEqual([[s.clientId, "2027-01-22"], [once.clientId, "2027-01-23"]]);
    expect(await on("2027-01-24T18:00:00Z")).toEqual([]);
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: s.sub, clientId: s.clientId, status: "ended", endsOn: "2027-01-15", eventAt: NOW });
    expect(await on("2027-01-15T18:00:00Z")).toEqual([[once.clientId, "2027-01-23"]]);
  });
});
