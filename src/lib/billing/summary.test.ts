import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { billingAlerts, getBillingPanel, planStillRuns, termsEnding } from "./summary";

// 15 Nov 2026, 3:00 AM UTC: still 14 Nov in Chicago.
const NOW = new Date("2026-11-15T03:00:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  // The Stripe link's mode comes from the coach app's key when set; these tests set the site's key instead.
  vi.stubEnv("STRIPE_COACH_KEY", "");
  await db.delete(schema.subscriptions);
  await db.delete(schema.payments);
  await db.delete(schema.clients);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type Stage = (typeof schema.clients.$inferInsert)["status"];

// Fictional clients only.
async function client(name: string, over: Partial<typeof schema.clients.$inferInsert> = {}) {
  const [c] = await db.insert(schema.clients).values({ displayName: name, timezone: "America/Chicago", status: "active" as Stage, ...over }).returning();
  return c;
}

async function pay(clientId: string, kind: "monthly" | "upfront", paidAt: Date, over: Partial<typeof schema.payments.$inferInsert> = {}) {
  n += 1;
  await db.insert(schema.payments).values({
    clientId,
    stripeObjectId: `obj_test_${n}`,
    kind,
    amountCents: 15000,
    currency: "USD",
    paidAt,
    recordedAt: paidAt,
    paidThrough: "2026-12-14",
    stripeSubscriptionId: kind === "monthly" ? `sub_test_${clientId.slice(0, 8)}` : null,
    ...over,
  });
}

describe("billingAlerts", () => {
  it("names payment problems and plans cancelling at onboarding, active or lapsed stages, and plans ended only before lapsed", async () => {
    const lapsed = await client("Blake Problem", { billingLapsed: true, paidThrough: "2026-12-14" });
    await pay(lapsed.id, "monthly", new Date("2026-11-01T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${lapsed.id.slice(0, 8)}`, clientId: lapsed.id, status: "past_due", eventAt: NOW });
    // An upfront block that ended yesterday in Chicago, on an active client.
    const block = await client("Casey Ended", { status: "active", paidThrough: "2026-11-13" });
    await pay(block.id, "upfront", new Date("2026-08-13T00:00:00Z"));
    // The same at lapsed: the coach has dealt with it, so it is left out.
    const handled = await client("Cleo Lapsed", { status: "lapsed", paidThrough: "2026-11-13" });
    await pay(handled.id, "upfront", new Date("2026-08-13T00:00:00Z"));
    // Lapsed still counts a payment problem (here unpaid: Stripe has stopped retrying) and a cancelling plan.
    const lapsedProblem = await client("Bo Lapsed Problem", { status: "lapsed", billingLapsed: true, paidThrough: "2026-12-14" });
    await pay(lapsedProblem.id, "monthly", new Date("2026-11-01T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${lapsedProblem.id.slice(0, 8)}`, clientId: lapsedProblem.id, status: "unpaid", eventAt: NOW });
    const lapsedCancelling = await client("Eve Lapsed Cancelling", { status: "lapsed", paidThrough: "2026-12-14" });
    await pay(lapsedCancelling.id, "monthly", new Date("2026-11-14T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${lapsedCancelling.id.slice(0, 8)}`, clientId: lapsedCancelling.id, status: "cancelling", endsOn: "2026-12-14", eventAt: NOW });
    // Ends today in Chicago (still the 14th): not ended yet.
    const today = await client("Dana Today", { status: "paid", paidThrough: "2026-11-14" });
    await pay(today.id, "upfront", new Date("2026-08-14T00:00:00Z"));
    const cancelling = await client("Eli Cancelling", { status: "plan_in_progress", paidThrough: "2026-12-14" });
    await pay(cancelling.id, "monthly", new Date("2026-11-14T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${cancelling.id.slice(0, 8)}`, clientId: cancelling.id, status: "cancelling", endsOn: "2026-12-14", eventAt: NOW });
    const ended = await client("Fran Ended", { paidThrough: "2026-12-14" });
    await pay(ended.id, "monthly", new Date("2026-11-14T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${ended.id.slice(0, 8)}`, clientId: ended.id, status: "ended", endsOn: "2026-11-14", eventAt: NOW });
    // Left out: archived and applied clients, and a client with no billing data.
    await client("Gale Archived", { status: "archived", billingLapsed: true, paidThrough: "2026-01-01" });
    await client("Hal Applied", { status: "applied", paidThrough: "2026-01-01" });
    await client("Ivy None");
    // Paid and fine.
    const fine = await client("Jo Fine", { paidThrough: "2026-12-14" });
    await pay(fine.id, "monthly", new Date("2026-11-14T00:00:00Z"));

    const alerts = await billingAlerts(db, NOW);
    expect(alerts.problems).toEqual([
      { id: lapsed.id, name: "Blake Problem" },
      { id: lapsedProblem.id, name: "Bo Lapsed Problem" },
    ]);
    expect(alerts.endedOrCancelling.map((c) => c.name)).toEqual(["Casey Ended", "Eli Cancelling", "Eve Lapsed Cancelling", "Fran Ended"]);
  });

  it("is empty with no clients", async () => {
    expect(await billingAlerts(db, NOW)).toEqual({ problems: [], endedOrCancelling: [] });
  });

  it("judges the current subscription by the latest payment, not an older ended one", async () => {
    const c = await client("Kit Resubscribed", { paidThrough: "2026-12-14" });
    await pay(c.id, "monthly", new Date("2026-09-01T00:00:00Z"), { stripeSubscriptionId: "sub_old" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: "sub_old", clientId: c.id, status: "ended", endsOn: "2026-10-01", eventAt: NOW });
    await pay(c.id, "monthly", new Date("2026-11-14T00:00:00Z"), { stripeSubscriptionId: "sub_new" });
    expect(await billingAlerts(db, NOW)).toEqual({ problems: [], endedOrCancelling: [] });
  });
});

describe("planStillRuns", () => {
  const sub = (clientId: string, id: string, status: typeof schema.subscriptions.$inferInsert["status"], endsOn: string | null = null) =>
    db.insert(schema.subscriptions).values({ stripeSubscriptionId: id, clientId, status, endsOn, eventAt: NOW });
  const runs = (id: string) => planStillRuns(db, id, NOW);

  it("is false with no such client, no payments, or an upfront block past its last day", async () => {
    expect(await runs("00000000-0000-4000-8000-000000000009")).toBe(false);
    expect(await runs((await client("No Payments")).id)).toBe(false);
    const block = await client("Block Over", { paidThrough: "2026-11-13" });
    await pay(block.id, "upfront", new Date("2026-08-13T00:00:00Z"));
    expect(await runs(block.id)).toBe(false);
  });

  it("counts an upfront block through its last day in the client's zone", async () => {
    const block = await client("Block Last Day", { status: "archived", paidThrough: "2026-11-14" });
    await pay(block.id, "upfront", new Date("2026-08-14T00:00:00Z"));
    expect(await runs(block.id)).toBe(true);
  });

  it("follows a monthly plan's subscription", async () => {
    const at = async (status: Parameters<typeof sub>[2] | null, endsOn: string | null = null) => {
      const c = await client("Monthly", { status: "archived", paidThrough: "2026-12-14" });
      await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"), { stripeSubscriptionId: `sub_${c.id}` });
      if (status) await sub(c.id, `sub_${c.id}`, status, endsOn);
      return runs(c.id);
    };
    expect(await at(null)).toBe(true); // Stripe has reported no change yet
    expect(await at("active")).toBe(true);
    expect(await at("past_due")).toBe(true);
    expect(await at("unpaid")).toBe(true);
    expect(await at("cancelling", "2026-11-14")).toBe(true);
    expect(await at("cancelling", "2026-11-13")).toBe(false);
    expect(await at("ended", "2026-11-10")).toBe(false);
  });

  it("counts a plan Stripe still renews behind the ended one shown", async () => {
    const c = await client("Two Plans", { status: "archived", paidThrough: "2026-12-14" });
    await pay(c.id, "monthly", new Date("2026-10-20T00:00:00Z"), { stripeSubscriptionId: "sub_older" });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"), { stripeSubscriptionId: "sub_newer" });
    await sub(c.id, "sub_newer", "ended", "2026-11-10");
    expect(await runs(c.id)).toBe(true);
    await sub(c.id, "sub_older", "ended", "2026-11-12");
    expect(await runs(c.id)).toBe(false);
  });
});

describe("termsEnding", () => {
  it("names those whose paid time ends within a week with nothing to renew it, however their plan stopped", async () => {
    /** An active client on a plan that renews, paid through a date, with its subscription's row (none: Stripe has reported no change). */
    const plan = async (name: string, paidThrough: string, status?: (typeof schema.subscriptions.$inferInsert)["status"], endsOn: string | null = null) => {
      const c = await client(name, { paidThrough });
      await pay(c.id, "monthly", new Date("2026-10-20T18:00:00Z"), { paidThrough });
      if (status) await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${c.id.slice(0, 8)}`, clientId: c.id, status, endsOn, eventAt: NOW });
      return c.id;
    };
    /** An earlier payment, outside that plan, that the time left comes from. */
    const before = (id: string, kind: "monthly" | "upfront", paidThrough: string) => pay(id, kind, new Date("2026-05-20T18:00:00Z"), { paidThrough, stripeSubscriptionId: kind === "monthly" ? `sub_before_${id}` : null });
    const once = async (name: string, paidThrough: string) => pay((await client(name, { paidThrough })).id, "upfront", new Date("2026-08-20T18:00:00Z"), { paidThrough });
    // It is 14 Nov in Chicago.
    await once("Once In A Week", "2026-11-21");
    await once("Once Later", "2026-11-22");
    // Time paid for outside a plan that stopped, or will stop, before it: by another plan, also over, and by a term paid once.
    const other = await plan("Ended Early", "2026-11-19", "ended", "2026-11-10");
    await before(other, "monthly", "2026-11-19");
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_before_${other}`, clientId: other, status: "ended", endsOn: "2026-11-12", eventAt: NOW });
    await before(await plan("Stops Early", "2026-11-20", "cancelling", "2026-11-16"), "upfront", "2026-11-20");
    // Stopped inside its own term, with nothing else paid for: cancelled at once and refunded, or for the end of a term
    // Stripe dates a day before the one recorded (a term over the clock change).
    await plan("Refunded", "2026-11-20", "ended", "2026-11-10");
    await plan("Clock Change", "2026-11-15", "cancelling", "2026-11-14");
    // Cancelled for the end of its own term: the coach was told when it was cancelled, and when it ended.
    await plan("Stops On Time", "2026-11-20", "cancelling", "2026-11-20");
    await plan("Ended On Time", "2026-11-14", "ended", "2026-11-14");
    // Stripe still renews or retries these.
    await plan("No Row", "2026-11-20");
    await plan("Active", "2026-11-20", "active");
    await plan("Past Due", "2026-11-20", "past_due");
    expect((await termsEnding(db, NOW)).map((c) => c.name)).toEqual(["Ended Early", "Stops Early", "Once In A Week"]);
  });
});

describe("getBillingPanel", () => {
  it("shows a client with no billing data as none, offering Link to Stripe; null only for no such client", async () => {
    const c = await client("Ivy None");
    expect(await getBillingPanel(db, c.id, NOW)).toEqual({
      plan: null,
      paidThrough: null,
      state: { kind: "none" },
      payments: [],
      stripeUrl: null,
      price: null,
      stripeAction: "link",
      renewing: [],
      endedStage: null,
      start: null,
    });
    expect(await getBillingPanel(db, "00000000-0000-4000-8000-000000000000", NOW)).toBeNull();
  });

  describe("plans Stripe still renews", () => {
    const status = (id: string, clientId: string, s: (typeof schema.subscriptions.$inferInsert)["status"]) =>
      db.insert(schema.subscriptions).values({ stripeSubscriptionId: id, clientId, status: s, eventAt: NOW });
    const renewing = async (id: string) => (await getBillingPanel(db, id, NOW))!.renewing;

    it("lists both when a client pays for two, the one shown marked, and stops once one is cancelled", async () => {
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_placeholder"); // gitleaks:allow (fake key prefix)
      const c = await client("Two Plans", { paidThrough: "2026-12-14" });
      await pay(c.id, "monthly", new Date("2026-10-10T18:00:00Z"), { stripeSubscriptionId: "sub_first" });
      await pay(c.id, "monthly", new Date("2026-11-10T18:00:00Z"), { stripeSubscriptionId: "sub_first" });
      expect(await renewing(c.id)).toEqual([]);
      await pay(c.id, "monthly", new Date("2026-11-12T18:00:00Z"), { stripeSubscriptionId: "sub_second" });
      const link = (id: string) => `https://dashboard.stripe.com/test/subscriptions/${id}`;
      expect(await renewing(c.id)).toEqual([
        { id: "sub_first", paidOn: "2026-11-10", url: link("sub_first"), shown: false, failing: false },
        { id: "sub_second", paidOn: "2026-11-12", url: link("sub_second"), shown: true, failing: false },
      ]);
      await status("sub_first", c.id, "ended");
      expect(await renewing(c.id)).toEqual([]);
    });

    it("lists the one plan shown too once the client is at Lapsed or Archived, until it is set to cancel", async () => {
      const c = await client("Left Coaching", { paidThrough: "2026-12-14" });
      await pay(c.id, "monthly", new Date("2026-11-10T18:00:00Z"), { stripeSubscriptionId: "sub_left" });
      expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ renewing: [], endedStage: null });
      for (const stage of ["lapsed", "archived"] as const) {
        await db.update(schema.clients).set({ status: stage }).where(eq(schema.clients.id, c.id));
        expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ renewing: [{ id: "sub_left", shown: true }], endedStage: stage });
      }
      await status("sub_left", c.id, "cancelling");
      expect(await renewing(c.id)).toEqual([]);
    });

    it("warns while the newer plan is set to cancel, then shows the one they keep", async () => {
      const c = await client("Newer Cancelled", { paidThrough: "2026-12-14" });
      await pay(c.id, "monthly", new Date("2026-11-10T18:00:00Z"), { stripeSubscriptionId: "sub_kept" });
      await pay(c.id, "monthly", new Date("2026-11-12T18:00:00Z"), { stripeSubscriptionId: "sub_dropped" });
      await status("sub_dropped", c.id, "cancelling");
      expect(await renewing(c.id)).toMatchObject([{ id: "sub_kept", shown: false, failing: false }]);
      await db.update(schema.subscriptions).set({ status: "ended", endsOn: "2026-11-13" }).where(eq(schema.subscriptions.stripeSubscriptionId, "sub_dropped"));
      expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", state: { kind: "paid", through: "2026-12-14" }, renewing: [] });
      expect(await billingAlerts(db, NOW)).toEqual({ problems: [], endedOrCancelling: [] });
      await status("sub_kept", c.id, "unpaid");
      expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "payment_problem", retrying: false });
    });

    it("warns about a monthly plan left running behind an upfront block, unless it is set to cancel", async () => {
      const c = await client("Upfront Over Monthly", { paidThrough: "2027-02-14" });
      await pay(c.id, "monthly", new Date("2026-11-01T18:00:00Z"), { stripeSubscriptionId: "sub_left" });
      await pay(c.id, "upfront", new Date("2026-11-12T18:00:00Z"), { months: 3 });
      expect(await renewing(c.id)).toMatchObject([{ id: "sub_left", shown: false }]);
      await status("sub_left", c.id, "cancelling");
      expect(await renewing(c.id)).toEqual([]);
    });
  });

  it("offers Refresh from Stripe once the client has a customer or a payment linked from Stripe", async () => {
    const withCustomer = await client("Ari Customer", { stripeCustomerId: "cus_TestAri" });
    expect((await getBillingPanel(db, withCustomer.id, NOW))?.stripeAction).toBe("refresh");
    const guestOnly = await client("Bo Guest", { paidThrough: "2027-01-14" });
    await pay(guestOnly.id, "upfront", new Date("2026-11-01T00:00:00Z"), { source: "checkout" });
    expect((await getBillingPanel(db, guestOnly.id, NOW))?.stripeAction).toBe("link");
    await pay(guestOnly.id, "upfront", new Date("2026-11-02T00:00:00Z"), { source: "linked", months: 2 });
    expect((await getBillingPanel(db, guestOnly.id, NOW))?.stripeAction).toBe("refresh");
  });

  it("shows the plan, paid-through, state, the latest five payments and a test-mode Stripe link", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_placeholder"); // gitleaks:allow (fake key prefix)
    const c = await client("Lee Monthly", { paidThrough: "2026-12-14", stripeCustomerId: "cus_TestLee" });
    for (let m = 5; m <= 11; m++) await pay(c.id, "monthly", new Date(`2026-${String(m).padStart(2, "0")}-15T03:00:00Z`));
    const panel = await getBillingPanel(db, c.id, NOW);
    expect(panel).toMatchObject({ plan: "monthly", paidThrough: "2026-12-14", state: { kind: "paid", through: "2026-12-14" }, stripeUrl: "https://dashboard.stripe.com/test/customers/cus_TestLee" });
    // Newest first, dated in the client's zone (3:00 AM UTC on the 15th is the 14th in Chicago).
    expect(panel?.payments.map((p) => p.paidOn)).toEqual(["2026-11-14", "2026-10-14", "2026-09-14", "2026-08-14", "2026-07-14"]);
    expect(panel?.payments[0]).toMatchObject({ kind: "monthly", amountCents: 15000, currency: "USD" });
    expect(panel?.price).toEqual({ amountCents: 15000, currency: "USD", everyMonths: 1 });
  });

  it("prices an upfront plan by its latest payment and the months it covers", async () => {
    const c = await client("Sam Upfront", { paidThrough: "2027-02-14" });
    await pay(c.id, "monthly", new Date("2026-09-01T00:00:00Z"));
    await pay(c.id, "upfront", new Date("2026-11-01T00:00:00Z"), { amountCents: 39000, months: 3 });
    expect((await getBillingPanel(db, c.id, NOW))?.price).toEqual({ amountCents: 39000, currency: "USD", months: 3 });
    const d = await client("Kit Unknown", { paidThrough: "2027-02-14" });
    await pay(d.id, "upfront", new Date("2026-11-01T00:00:00Z"));
    expect((await getBillingPanel(db, d.id, NOW))?.price).toEqual({ amountCents: 15000, currency: "USD", months: null });
  });

  it("prices by the latest payment that took money, skipping a $0 invoice", async () => {
    const c = await client("Pat Trial", { paidThrough: "2026-12-14" });
    await pay(c.id, "monthly", new Date("2026-10-01T00:00:00Z"), { amountCents: 16000 });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"), { amountCents: 0 });
    expect((await getBillingPanel(db, c.id, NOW))?.price).toEqual({ amountCents: 16000, currency: "USD", everyMonths: 1 });
  });

  it("links to live mode for a live key, and has no link without a customer", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_placeholder"); // gitleaks:allow (fake key prefix)
    const c = await client("Robin Live", { paidThrough: "2026-12-14", stripeCustomerId: "cus_LiveRobin" });
    await pay(c.id, "upfront", new Date("2026-11-01T00:00:00Z"));
    expect((await getBillingPanel(db, c.id, NOW))?.stripeUrl).toBe("https://dashboard.stripe.com/customers/cus_LiveRobin");
    const d = await client("Noor Nolink", { paidThrough: "2026-12-14" });
    await pay(d.id, "upfront", new Date("2026-11-01T00:00:00Z"));
    expect(await getBillingPanel(db, d.id, NOW)).toMatchObject({ plan: "upfront", stripeUrl: null });
  });

  it("shows a payment problem from the current subscription's row: retrying while past due, not once unpaid", async () => {
    const c = await client("Ola Lapsed", { billingLapsed: true, paidThrough: "2026-12-14" });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"));
    // The flag alone shows nothing: it is only ever set along with the row.
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "paid", through: "2026-12-14" });
    const sub = `sub_test_${c.id.slice(0, 8)}`;
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: c.id, status: "past_due", eventAt: NOW });
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "payment_problem", retrying: true });
    await db.update(schema.subscriptions).set({ status: "unpaid" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "payment_problem", retrying: false });
  });

  it("lets a running subscription set plan, price and state over a later one-off linked from Stripe", async () => {
    const c = await client("Rae Both", { paidThrough: "2027-02-13" });
    const sub = `sub_test_${c.id.slice(0, 8)}`;
    await pay(c.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 20000 });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"), { amountCents: 0 });
    await pay(c.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, paidThrough: "2027-02-13", source: "linked" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: c.id, status: "active", eventAt: NOW });
    // Priced by the subscription's latest paid invoice, past its $0 one and the later one-off.
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", state: { kind: "paid", through: "2027-02-13" }, price: { amountCents: 20000, currency: "USD", everyMonths: 1 } });
    await db.update(schema.subscriptions).set({ status: "past_due" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "payment_problem", retrying: true });
    expect((await billingAlerts(db, NOW)).problems.map((p) => p.name)).toEqual(["Rae Both"]);
    // Cancelling on a date still ahead (in Chicago it is 14 Nov) still runs.
    await db.update(schema.subscriptions).set({ status: "cancelling", endsOn: "2026-11-14" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "cancelling", endsOn: "2026-11-14" });
    // Once its end date has passed, or it has ended, the one-off is current again.
    await db.update(schema.subscriptions).set({ endsOn: "2026-11-13" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "upfront", state: { kind: "paid", through: "2027-02-13" }, price: { amountCents: 40000, months: 2 } });
    await db.update(schema.subscriptions).set({ status: "ended" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "upfront", state: { kind: "paid", through: "2027-02-13" } });
  });

  it("keeps the later one-off current for a site checkout or a subscription with no row; never prices a trial-only one by the one-off", async () => {
    const c = await client("Jo Norow", { paidThrough: "2027-02-13" });
    await pay(c.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 20000 });
    await pay(c.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "upfront", price: { amountCents: 40000, months: 2 } });
    // A monthly payment with no subscription id never overrides either.
    const f = await client("Vi Nosub", { paidThrough: "2027-02-13" });
    await pay(f.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 20000, stripeSubscriptionId: null });
    await pay(f.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    expect((await getBillingPanel(db, f.id, NOW))?.plan).toBe("upfront");
    // An upfront checkout on the site is the client's plan from then on, even with the old subscription's row running.
    const e = await client("Ty Switched", { paidThrough: "2027-02-13" });
    await pay(e.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 20000 });
    await pay(e.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "checkout" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${e.id.slice(0, 8)}`, clientId: e.id, status: "past_due", eventAt: NOW });
    expect(await getBillingPanel(db, e.id, NOW)).toMatchObject({ plan: "upfront", state: { kind: "paid", through: "2027-02-13" } });
    // A running subscription whose only invoice took no money: monthly plan, and no price (a one-off never prices it).
    const d = await client("Lou Trial", { paidThrough: "2027-02-13" });
    const sub = `sub_test_${d.id.slice(0, 8)}`;
    await pay(d.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 0 });
    await pay(d.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: d.id, status: "active", eventAt: NOW });
    expect(await getBillingPanel(db, d.id, NOW)).toMatchObject({ plan: "monthly", price: null });
  });

  it("prices a monthly plan with only $0 invoices by an older subscription's paid invoice, never by a one-off", async () => {
    const c = await client("Mo Zero", { paidThrough: "2026-12-14" });
    await pay(c.id, "upfront", new Date("2026-09-01T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"), { amountCents: 0 });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${c.id.slice(0, 8)}`, clientId: c.id, status: "active", eventAt: NOW });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", price: null });
    // A paid invoice of an older subscription is still a monthly price.
    await pay(c.id, "monthly", new Date("2026-06-01T00:00:00Z"), { amountCents: 18000, stripeSubscriptionId: "sub_test_older", source: "linked" });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", price: { amountCents: 18000, currency: "USD", everyMonths: 1 } });
  });

  it("never lets a linked one-off bring back a subscription a site upfront checkout replaced", async () => {
    const c = await client("Rowan Fixture", { paidThrough: "2027-02-13" });
    const sub = `sub_test_${c.id.slice(0, 8)}`;
    await pay(c.id, "monthly", new Date("2026-09-13T00:00:00Z"), { amountCents: 20000 });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: c.id, status: "past_due", eventAt: NOW });
    await pay(c.id, "upfront", new Date("2026-10-13T00:00:00Z"), { amountCents: 45000, months: 3, source: "checkout" });
    await pay(c.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "upfront", state: { kind: "paid", through: "2027-02-13" }, price: { amountCents: 40000, months: 2 } });
    expect((await billingAlerts(db, NOW)).problems).toEqual([]);
  });

  it("names a running subscription behind a linked one-off in the banner: unpaid as a problem, cancelling as ending", async () => {
    const c = await client("Uma Unpaid", { paidThrough: "2027-02-13" });
    const sub = `sub_test_${c.id.slice(0, 8)}`;
    await pay(c.id, "monthly", new Date("2026-10-13T00:00:00Z"), { amountCents: 20000 });
    await pay(c.id, "upfront", new Date("2026-11-13T00:00:00Z"), { amountCents: 40000, months: 2, source: "linked" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: c.id, status: "unpaid", eventAt: NOW });
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "payment_problem", retrying: false });
    expect(await billingAlerts(db, NOW)).toEqual({ problems: [{ id: c.id, name: "Uma Unpaid" }], endedOrCancelling: [] });
    await db.update(schema.subscriptions).set({ status: "cancelling", endsOn: "2026-12-13" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect(await billingAlerts(db, NOW)).toEqual({ problems: [], endedOrCancelling: [{ id: c.id, name: "Uma Unpaid" }] });
  });

  it("goes back to a term paid once, when that is what they are paid up to by, once the subscription behind it no longer runs", async () => {
    const c = await client("Sky Both", { paidThrough: "2027-05-01" });
    const sub = `sub_test_${c.id.slice(0, 8)}`;
    await pay(c.id, "upfront", new Date("2026-10-28T18:00:00Z"), { amountCents: 75000, months: 6, paidThrough: "2027-05-01" });
    await pay(c.id, "monthly", new Date("2026-11-01T18:00:00Z"), { paidThrough: "2027-05-01" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: sub, clientId: c.id, status: "cancelling", endsOn: "2026-11-14", eventAt: NOW });
    // In Chicago it is 14 Nov, its last day.
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", state: { kind: "cancelling", endsOn: "2026-11-14" } });
    const paidOnce = { plan: "upfront", state: { kind: "paid", through: "2027-05-01" }, price: { amountCents: 75000, months: 6 } };
    await db.update(schema.subscriptions).set({ endsOn: "2026-11-13" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject(paidOnce);
    await db.update(schema.subscriptions).set({ status: "ended" }).where(eq(schema.subscriptions.stripeSubscriptionId, sub));
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject(paidOnce);
    expect(await billingAlerts(db, NOW)).toEqual({ problems: [], endedOrCancelling: [] });
    expect(await planStillRuns(db, c.id, NOW)).toBe(true);
  });

  it("keeps an ended subscription as the plan when an older term paid once is not what they are paid up to by", async () => {
    const c = await client("Tam Ended", { paidThrough: "2026-12-01" });
    await pay(c.id, "upfront", new Date("2026-08-01T18:00:00Z"), { amountCents: 42000, months: 3, paidThrough: "2026-11-01" });
    await pay(c.id, "monthly", new Date("2026-11-01T18:00:00Z"), { paidThrough: "2026-12-01" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${c.id.slice(0, 8)}`, clientId: c.id, status: "ended", endsOn: "2026-11-10", eventAt: NOW });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", state: { kind: "ended", on: "2026-11-10" } });
  });

  it("goes back to a subscription that still runs over a later linked one-off, once the newest one has ended", async () => {
    const c = await client("Val Three", { paidThrough: "2027-01-13" });
    await pay(c.id, "monthly", new Date("2026-10-13T18:00:00Z"), { amountCents: 20000, stripeSubscriptionId: "sub_runs", paidThrough: "2026-11-13" });
    await pay(c.id, "upfront", new Date("2026-10-20T18:00:00Z"), { months: 2, paidThrough: "2027-01-13", source: "linked" });
    await pay(c.id, "monthly", new Date("2026-11-01T18:00:00Z"), { stripeSubscriptionId: "sub_over", paidThrough: "2027-01-13" });
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: "sub_over", clientId: c.id, status: "ended", endsOn: "2026-11-10", eventAt: NOW });
    expect(await getBillingPanel(db, c.id, NOW)).toMatchObject({ plan: "monthly", state: { kind: "paid", through: "2027-01-13" }, price: { amountCents: 20000 }, renewing: [] });
  });

  it("lets an ended subscription beat a stale lapsed flag", async () => {
    const c = await client("Pia Ended", { billingLapsed: true, paidThrough: "2026-12-14" });
    await pay(c.id, "monthly", new Date("2026-11-01T00:00:00Z"));
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_test_${c.id.slice(0, 8)}`, clientId: c.id, status: "ended", endsOn: "2027-01-04", eventAt: NOW });
    // The earlier of the end date and paid-through.
    expect((await getBillingPanel(db, c.id, NOW))?.state).toEqual({ kind: "ended", on: "2026-12-14" });
  });
});
