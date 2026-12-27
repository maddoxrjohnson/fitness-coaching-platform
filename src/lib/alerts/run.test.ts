import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { recordSignIn } from "../auth/session-epoch";
import { recordWrongCode } from "../auth/wrong-code";
import { GoogleNotConnected, GoogleTokenExpired } from "../sheets/google-api";
import { lookAtSheets } from "../sheets/sheet-looks";
import { runAlerts } from "./run";
import { ALERTS_CHECK_FAILED, type AlertEmail, googleAlertSender, testAlertEmail } from "./send";
import { alertsFailure, getAlertsState, patchAlertsState, setAlertsEnabled } from "./state";

// Fictional clients and made-up ids only.
const ORIGIN = "https://coach.example.test";
const MON_3PM = new Date("2026-11-23T15:00:00Z"); // Monday; the noon deadline has passed
const STATUS_KEY = "checkin_inbox_status";

describe("runAlerts", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema }) as unknown as Db;
  let sent: AlertEmail[];
  let failWith: Error | null;
  const send = async (email: AlertEmail) => {
    if (failWith) throw failWith;
    sent.push(email);
  };
  // A fake Stripe: the customer of each payment intent it knows, every one asked for, and a failure to answer with.
  let customers: Record<string, string>;
  let asked: string[];
  let stripeDown: Error | null;
  const paymentCustomer = async (intent: string) => {
    asked.push(intent);
    if (stripeDown) throw stripeDown;
    return customers[intent] ?? null;
  };
  const run = (now: Date) => runAlerts({ db, now, send, origin: ORIGIN, paymentCustomer });
  const sentKeys = async () => (await db.select().from(schema.coachAlertsSent)).map((r) => r.key).sort();

  /** An active client on a Monday schedule (UTC, due by noon, unless `o` says other days) whose export reaches `coveredUntil`. */
  async function client(name: string, coveredUntil: Date | null = null, o: { days?: number[]; perDay?: number } = {}): Promise<string> {
    const [c] = await db.insert(schema.clients).values({ displayName: name, timezone: "UTC", status: "active", exportCoveredUntil: coveredUntil }).returning();
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-11-01", days: o.days ?? [1], mainWeekday: 1, perDay: o.perDay ?? 1 });
    return c.id;
  }
  const checkin = (clientId: string, receivedAt: Date) => db.insert(schema.checkins).values({ clientId, receivedAt, week: 1, body: "" });
  async function audit(action: string, at: Date, o: { entity?: string; entityId?: string | null; meta?: Record<string, unknown> } = {}): Promise<string> {
    const [row] = await db
      .insert(schema.auditLog)
      .values({ action, at, entity: o.entity ?? "client", entityId: o.entityId ?? null, meta: o.meta ?? {} })
      .returning();
    return row.id;
  }
  async function intake(clientId: string, at: Date, answers: Record<string, string> = {}): Promise<string> {
    const co = { name: "Payer Example", email: "payer@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 1, currency: "USD" };
    const [checkout] = await db.insert(schema.checkouts).values({ ...co, clientId, status: "paid" }).returning();
    const [row] = await db
      .insert(schema.intakes)
      .values({ checkoutId: checkout.id, clientId, formVersion: 1, answers, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "0".repeat(64), signedName: "Payer Example", signedAt: at, submittedAt: at })
      .returning();
    return row.id;
  }
  const inbox = (value: Record<string, unknown>) =>
    db
      .insert(schema.siteSettings)
      .values({ key: STATUS_KEY, value: { imported: 0, waiting: 0, reasons: [], otherFiles: 0, purged: 0, stoppedEarly: false, retries: {}, lastOkAt: null, message: null, ...value } })
      .onConflictDoUpdate({ target: schema.siteSettings.key, set: { value: { imported: 0, waiting: 0, reasons: [], otherFiles: 0, purged: 0, stoppedEarly: false, retries: {}, lastOkAt: null, message: null, ...value } } });

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
  });

  beforeEach(async () => {
    sent = [];
    failWith = null;
    customers = {};
    asked = [];
    stripeDown = null;
    await db.delete(schema.coachAlertsSent);
    await db.delete(schema.coachSettings);
    await db.delete(schema.siteSettings);
    await db.delete(schema.auditLog);
    await db.delete(schema.checkouts);
    await db.delete(schema.payments);
    await db.delete(schema.clients);
    await db.delete(schema.questions);
  });

  afterAll(async () => {
    await pg.close();
  });

  it("records what is already there on the first run without sending, then sends a later item once", async () => {
    const overdue = await client("Jordan Fictional", new Date("2026-11-23T13:00:00Z"));
    const paid = await audit("checkout.paid", new Date(MON_3PM.getTime() - 10 * 60_000), { entity: "checkout", meta: { clientId: overdue } });
    const first = await intake(overdue, new Date("2026-11-20T09:00:00Z"));

    expect(await run(MON_3PM)).toEqual({ outcome: "baseline", items: 3 });
    expect(sent).toEqual([]);
    expect(await sentKeys()).toEqual([`audit:${paid}`, `checkin:${overdue}:2026-11-23:overdue`, `intake:${first}`].sort());
    expect(await getAlertsState(db)).toMatchObject({ baselinedAt: MON_3PM.toISOString(), auditCursor: MON_3PM.toISOString(), lastSentAt: null });

    // The next pass: nothing new.
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    expect(await run(t1)).toEqual({ outcome: "nothing", items: 0 });

    // A new intake arrives: one email, and not again.
    const riley = await client("Riley Example", null);
    const second = await intake(riley, new Date(t1.getTime() + 60_000));
    const t2 = new Date(t1.getTime() + 15 * 60_000);
    expect(await run(t2)).toEqual({ outcome: "sent", items: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("777 coach: 1 new thing");
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Riley Example: new intake  ${ORIGIN}/app?client=${riley}#intake`);
    expect(await sentKeys()).toContain(`intake:${second}`);
    expect(await getAlertsState(db)).toMatchObject({ lastSentAt: t2.toISOString(), lastSentCount: 1, lastError: null });
    expect(await run(new Date(t2.getTime() + 15 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
    expect(sent).toHaveLength(1);

    // One that asks for a video call says so, and nothing of the times they gave.
    const casey = await client("Casey Example", null);
    const third = await intake(casey, new Date(t2.getTime() + 20 * 60_000), { call: "yes", callTimes: "private times" });
    const t3 = new Date(t2.getTime() + 30 * 60_000);
    expect(await run(t3)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body.split("\n")[0]).toBe(`Mon 23 Nov  Casey Example: new intake, asks for a video call  ${ORIGIN}/app?client=${casey}#intake`);
    expect(sent[1].body).not.toContain("private times");
    expect(await sentKeys()).toContain(`intake:${third}`);
  });

  it("alerts again when an overdue day becomes missed", async () => {
    const id = await client("Jordan Fictional", new Date("2026-11-23T13:00:00Z"));
    expect(await run(new Date("2026-11-20T15:00:00Z"))).toMatchObject({ outcome: "baseline" });
    expect(await run(MON_3PM)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Jordan Fictional: check-in overdue  ${ORIGIN}/app?client=${id}`);
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toMatchObject({ outcome: "nothing" });

    // An export now covers the whole day: missed, a new key for the same day.
    await db.update(schema.clients).set({ exportCoveredUntil: new Date("2026-11-24T00:30:00Z") });
    const tue = new Date("2026-11-24T01:00:00Z");
    expect(await run(tue)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body.split("\n")[0]).toBe(`Mon 23 Nov  Jordan Fictional: missed their check-in  ${ORIGIN}/app?client=${id}`);
    // The 16th was already missed at the baseline (the export covers it), so it was recorded then.
    expect(await sentKeys()).toEqual([`checkin:${id}:2026-11-16:missed`, `checkin:${id}:2026-11-23:missed`, `checkin:${id}:2026-11-23:overdue`]);
    expect(await run(new Date(tue.getTime() + 15 * 60_000))).toMatchObject({ outcome: "nothing" });
  });

  it("looks back an hour before the cursor for late-committed rows, and does not resend one already sent", async () => {
    const id = await client("Riley Example");
    await db.delete(schema.checkinSchedules); // no check-in alerts in this test
    const old = await audit("billing.lapsed", new Date(MON_3PM.getTime() - 5 * 60_000), { entityId: id });
    expect(await run(MON_3PM)).toEqual({ outcome: "baseline", items: 1 });

    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    const fresh = await audit("subscription.status", new Date(MON_3PM.getTime() + 5 * 60_000), { entityId: id, meta: { from: "active", to: "past_due", endsOn: null } });
    expect(await run(t1)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body).toContain(`Riley Example: payment past due  ${ORIGIN}/app?client=${id}#billing`);
    expect((await getAlertsState(db)).auditCursor).toBe(new Date(MON_3PM.getTime() + 5 * 60_000).toISOString());

    // A row whose transaction began before the cursor but committed after the last pass; and one too old to look at.
    const late = await audit("checkout.payment_failed", new Date(MON_3PM.getTime() - 40 * 60_000), { entity: "checkout" });
    await audit("checkout.payment_failed", new Date(MON_3PM.getTime() - 2 * 3_600_000), { entity: "checkout" });
    expect(await run(new Date(t1.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body.split("\n")[0]).toBe(`Mon 23 Nov  A new sign-up's bank payment failed  ${ORIGIN}/app/pipeline`);
    expect(await sentKeys()).toEqual([`audit:${fresh}`, `audit:${late}`, `audit:${old}`].sort());
  });

  it("lists a payment for a checkout already deleted with no name, linking to the Pipeline", async () => {
    const id = await client("Riley Example");
    await db.delete(schema.checkinSchedules); // no check-in alerts in this test
    await run(MON_3PM);
    // The checkout reference is the entity, never a client's id, even one that happens to match.
    const lost = await audit("checkout.lost", new Date(MON_3PM.getTime() + 60_000), {
      entity: "checkout",
      entityId: id,
      meta: { session: "cs_test_lost", mode: "payment", paymentStatus: "paid" },
    });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  A sign-up's checkout was already deleted when Stripe reported it paid: look up session cs_test_lost in Stripe  ${ORIGIN}/app/pipeline`);
    expect(sent[0].body).not.toContain("Riley");
    expect(await sentKeys()).toContain(`audit:${lost}`);
  });

  it("lists a failure on the website with its time and error, and skips a kind it does not know", async () => {
    await run(MON_3PM);
    const at = new Date(MON_3PM.getTime() + 60_000);
    const failed = await audit("site.failed", at, { entity: "site", meta: { what: "checkout", error: "StripeAuthenticationError", code: "api_key_expired" } });
    await audit("site.failed", at, { entity: "site", meta: { what: "webhook", error: "not a name: riley@example.com" } });
    await audit("site.failed", at, { entity: "site", meta: { what: "constructor" } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 2 });
    expect(sent[0].body).toMatch(/^Mon 23 Nov[^\n]*\d\d:\d\d  Website: a visitor could not start paying\. Try the checkout yourself \(StripeAuthenticationError, api_key_expired\)  \S+\/app\/pipeline$/m);
    expect(sent[0].body).toContain("Stripe keeps trying for about 3 days  ");
    expect(sent[0].body).not.toContain("riley");
    expect(await sentKeys()).toContain(`audit:${failed}`);
  });

  it("says when a client's renewal could not be moved", async () => {
    await run(MON_3PM);
    await audit("site.failed", new Date(MON_3PM.getTime() + 60_000), { entity: "site", meta: { what: "renewal_date", error: "StripeConnectionError" } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body).toContain("Website: a client's next payment could not be moved in Stripe to follow their start date. It tries again every day (StripeConnectionError)  ");
  });

  it("lists each daily clean-up that failed", async () => {
    await run(MON_3PM);
    const at = new Date(MON_3PM.getTime() + 60_000);
    for (const what of ["purge_checkouts", "purge_applications", "purge_questions", "purge_waitlist"]) {
      await audit("site.failed", at, { entity: "site", meta: { what, error: "PostgresError", code: "42501" } });
    }
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 4 });
    expect(sent[0].body).toMatch(
      /  Website: the daily clean-up could not delete questions over 12 months old\. It tries again the next day \(PostgresError, 42501\)  \S+\/app\/questions$/m,
    );
  });

  it("names a removed client by a fixed phrase and ignores a subscription becoming active", async () => {
    await run(MON_3PM);
    await audit("billing.lapsed", new Date(MON_3PM.getTime() + 60_000), { entityId: "00000000-0000-4000-8000-0000000000aa" });
    await audit("subscription.status", new Date(MON_3PM.getTime() + 60_000), { entityId: "00000000-0000-4000-8000-0000000000aa", meta: { from: "past_due", to: "active" } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  A client (since removed): renewal payment failed  ${ORIGIN}/app`);
  });

  it("alerts once per inbox problem, clears when the inbox is fine, and alerts again for a later problem", async () => {
    await run(new Date("2026-11-23T10:00:00Z")); // baseline, inbox fine
    const at = (m: number) => new Date(MON_3PM.getTime() + m * 60_000);
    await inbox({ state: "ok", waiting: 1, checkedAt: at(0).toISOString() });
    expect(await run(at(0))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Check-in inbox: 1 export did not import yet  ${ORIGIN}/app/settings`);
    // Still waiting (now 2) on later passes: the same problem, no new alert.
    await inbox({ state: "ok", waiting: 2, checkedAt: at(15).toISOString() });
    expect(await run(at(15))).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({ waiting: at(0).toISOString() });
    // A different problem is a new one.
    await inbox({ state: "signin_expired", checkedAt: at(30).toISOString() });
    expect(await run(at(30))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body).toContain("Check-in inbox: Google needs reconnecting");
    // Fine again: the episode clears, and the next problem of the first kind alerts again.
    await inbox({ state: "ok", waiting: 0, checkedAt: at(45).toISOString() });
    expect(await run(at(45))).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({});
    await inbox({ state: "ok", waiting: 1, checkedAt: at(60).toISOString() });
    expect(await run(at(60))).toEqual({ outcome: "sent", items: 1 });
    expect(await sentKeys()).toEqual([`inbox:signin_expired:${at(30).toISOString()}`, `inbox:waiting:${at(0).toISOString()}`, `inbox:waiting:${at(60).toISOString()}`]);
  });

  it("tells the coach once a term when a sign-up's paid time ends within a week with no start date entered", async () => {
    const co = { name: "Payer Example", email: "payer@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD", status: "paid" as const };
    async function signUp(name: string, over: Partial<typeof schema.checkouts.$inferInsert> = {}, status: "active" | "lapsed" = "active") {
      const paidAt = new Date("2026-11-01T12:00:00Z");
      const [c] = await db.insert(schema.clients).values({ displayName: name, timezone: "UTC", status, paidThrough: "2026-12-01" }).returning();
      const sub = `sub_${c.id}`;
      await db.insert(schema.checkouts).values({ ...co, clientId: c.id, paidAt, stripeSubscriptionId: sub, ...over });
      await db.insert(schema.payments).values({ clientId: c.id, stripeObjectId: `in_${c.id}`, kind: "monthly", months: 1, amountCents: 15000, currency: "USD", stripeSubscriptionId: sub, paidAt, paidThrough: "2026-12-01", source: "checkout" });
      return c.id;
    }
    await run(MON_3PM);
    const riley = await signUp("Riley Example");
    // Neither of these: a date entered, or moved to lapsed.
    await signUp("Dated Example", { startsOn: "2026-11-01" });
    await signUp("Lapsed Example", {}, "lapsed");
    expect(await run(new Date("2026-11-23T15:15:00Z"))).toEqual({ outcome: "nothing", items: 0 });
    expect(await run(new Date("2026-11-24T00:15:00Z"))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Tue 24 Nov  Riley Example: no start date entered, and their paid time ends 1 Dec 2026. Enter it under Billing on their page, so the time counts from the day they start  ${ORIGIN}/app?client=${riley}#billing`);
    expect(await sentKeys()).toEqual([`startdate:${riley}:2026-12-01`]);
    expect(await run(new Date("2026-11-28T09:00:00Z"))).toEqual({ outcome: "nothing", items: 0 });
  });

  it("says a sign-up is paying by bank while the payment settles, and nothing of one already paid or failed", async () => {
    await run(MON_3PM);
    const co = { email: "riley@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD" };
    const [settling] = await db.insert(schema.checkouts).values({ ...co, name: "Riley Example", status: "pending" }).returning();
    const [paid] = await db.insert(schema.checkouts).values({ ...co, name: "Casey Example", status: "paid" }).returning();
    const at = new Date(MON_3PM.getTime() + 60_000);
    for (const entityId of [settling.id, paid.id, "00000000-0000-4000-8000-0000000000aa", null]) await audit("checkout.pending", at, { entity: "checkout", entityId });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toMatch(/^Mon 23 Nov {2}Riley Example: is paying by bank\. It can take days to settle, and a new client holds a spot until then/);
    expect(sent[0].body).not.toMatch(/riley@example|150/);
    expect(await run(new Date(MON_3PM.getTime() + 30 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
  });

  it("says it once for a waitlist entry whose first bank payment failed and whose second is settling", async () => {
    await run(MON_3PM);
    const [entry] = await db
      .insert(schema.checkouts)
      .values({ name: "Riley Example", email: "riley@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly", months: 1, amountCents: 15000, currency: "USD", status: "pending", waitlistedAt: MON_3PM })
      .returning();
    for (const minutes of [1, 5]) await audit("checkout.pending", new Date(MON_3PM.getTime() + minutes * 60_000), { entity: "checkout", entityId: entry.id });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(await run(new Date(MON_3PM.getTime() + 30 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
  });

  describe("a disputed payment or a fraud warning", () => {
    const at = (minutes: number) => new Date(MON_3PM.getTime() + minutes * 60_000);
    const payment = { kind: "upfront" as const, months: 3, amountCents: 40000, currency: "USD", paidAt: new Date("2026-11-01T12:00:00Z"), paidThrough: "2027-02-01" };
    const co = { name: "Payer Example", email: "payer@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD", status: "paid" as const };
    const add = async (displayName: string, stripeCustomerId: string | null = null) =>
      (await db.insert(schema.clients).values({ displayName, timezone: "UTC", status: "active", stripeCustomerId }).returning())[0].id;
    const report = (action: string, minute: number, meta: Record<string, unknown>) => audit(action, at(minute), { entity: "payment", meta });
    const lines = (email: AlertEmail) => email.body.split("\n--")[0].trim().split("\n");

    it("is told once, naming the client only when it is certain", async () => {
      await run(MON_3PM);
      // Paid once: by the payment, whoever Stripe's customer is. A renewal: by the client's customer, before a checkout's.
      const once = await add("Riley Example");
      await db.insert(schema.payments).values({ ...payment, clientId: once, stripeObjectId: "pi_once" });
      const renews = await add("Casey Example", "cus_casey");
      const again = await add("Jordan Fictional", "cus_jordan_first");
      await db.insert(schema.checkouts).values([
        { ...co, clientId: again, stripeCustomerId: "cus_jordan_second" },
        { ...co, clientId: again, stripeCustomerId: "cus_casey" },
      ]);
      // A deleted person's payment is kept with no client.
      await db.insert(schema.payments).values({ ...payment, clientId: null, stripeObjectId: "pi_deleted" });
      customers = { pi_once: "cus_casey", pi_renewal: "cus_casey", pi_second: "cus_jordan_second", pi_deleted: "cus_gone" };

      await report("payment.disputed", 1, { report: "du_1", charge: "ch_1", paymentIntent: "pi_once" });
      await report("payment.disputed", 2, { report: "du_2", charge: "ch_2", paymentIntent: "pi_renewal" });
      await report("payment.fraud_warning", 3, { report: "issfr_1", charge: "ch_3", paymentIntent: "pi_second" });
      await report("payment.fraud_warning", 4, { report: "issfr_2", charge: "ch_4", paymentIntent: "pi_deleted" });
      // A bank debit's charge with no payment intent, and ids not in Stripe's shape.
      await report("payment.disputed", 5, { report: "du_3", charge: "py_5", paymentIntent: null });
      await report("payment.disputed", 6, { report: "du_4", charge: "not an id", paymentIntent: 7 });

      expect(await run(at(15))).toEqual({ outcome: "sent", items: 6 });
      expect(lines(sent[0])).toEqual([
        `Mon 23 Nov  Riley Example: a payment of theirs was disputed. Stop work until you have looked at it in Stripe (payment pi_once)  ${ORIGIN}/app?client=${once}#billing`,
        `Mon 23 Nov  Casey Example: a payment of theirs was disputed. Stop work until you have looked at it in Stripe (payment pi_renewal)  ${ORIGIN}/app?client=${renews}#billing`,
        `Mon 23 Nov  Jordan Fictional: a payment of theirs got a fraud warning from the card's bank. Stop work until you have looked at it in Stripe (payment pi_second)  ${ORIGIN}/app?client=${again}#billing`,
        `Mon 23 Nov  A payment got a fraud warning from the card's bank. Stop work until you have looked at it in Stripe (payment pi_deleted)  ${ORIGIN}/app/pipeline`,
        `Mon 23 Nov  A payment was disputed. Stop work until you have looked at it in Stripe (payment py_5)  ${ORIGIN}/app/pipeline`,
        `Mon 23 Nov  A payment was disputed. Stop work until you have looked at it in Stripe  ${ORIGIN}/app/pipeline`,
      ]);
      // Stripe is asked only where the payment itself names no client, and never again about one already told.
      expect(asked).toEqual(["pi_renewal", "pi_second", "pi_deleted"]);
      expect(await run(at(30))).toEqual({ outcome: "nothing", items: 0 });
      expect(asked).toHaveLength(3);
    });

    it("is told without a name when Stripe does not answer, which is asked once", async () => {
      await run(MON_3PM);
      await add("Casey Example", "cus_casey");
      const once = await add("Riley Example");
      await db.insert(schema.payments).values({ ...payment, clientId: once, stripeObjectId: "pi_once" });
      stripeDown = Object.assign(new Error("Casey Example's payment"), { type: "StripePermissionError" });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        await report("payment.disputed", 1, { report: "du_1", charge: "ch_1", paymentIntent: "pi_renewal" });
        await report("payment.disputed", 2, { report: "du_2", charge: "ch_2", paymentIntent: "pi_another" });
        await report("payment.disputed", 3, { report: "du_3", charge: "ch_3", paymentIntent: "pi_once" });
        expect(await run(at(15))).toEqual({ outcome: "sent", items: 3 });
        expect(warn.mock.calls).toEqual([["stripe payment not read, so a report on it may name no client", { error: "StripePermissionError" }]]);
      } finally {
        warn.mockRestore();
      }
      expect(asked).toEqual(["pi_renewal"]);
      expect(lines(sent[0]).map((l) => l.slice("Mon 23 Nov  ".length).split(".")[0])).toEqual(["A payment was disputed", "A payment was disputed", "Riley Example: a payment of theirs was disputed"]);
    });
  });

  it("emails once that alerts were turned off, and hides nothing until that is sent", async () => {
    await run(MON_3PM);
    await setAlertsEnabled(db, false, new Date(MON_3PM.getTime() + 60_000));
    // Saving with alerts already off does not ask for another.
    await setAlertsEnabled(db, false, new Date(MON_3PM.getTime() + 120_000));
    const deleted = await audit("person.delete", new Date(MON_3PM.getTime() + 180_000));
    const pass = (n: number) => new Date(MON_3PM.getTime() + n * 15 * 60_000);
    failWith = new Error("Gmail refused the alert (500 INTERNAL).");
    expect(await run(pass(1))).toEqual({ outcome: "failed", items: 1 });
    expect(await sentKeys()).toEqual([]);
    failWith = null;
    expect(await run(pass(2))).toEqual({ outcome: "off", items: 1 });
    expect(sent.map((e) => e.body.split("\n")[0])).toEqual([
      `Mon 23 Nov, 15:01  Alerts were turned off, so nothing more is emailed until you turn them on again. If it was not you, use Sign out everywhere on Settings and change the password  ${ORIGIN}/app/settings#alerts`,
    ]);
    expect(await sentKeys()).toEqual([`audit:${deleted}`]);
    expect(await getAlertsState(db)).toMatchObject({ enabled: false, offToTell: null, lastError: null });
    expect(await run(pass(3))).toEqual({ outcome: "off", items: 0 });
    expect(sent).toHaveLength(1);
  });

  it("sends what came in when alerts are turned off and on again between two passes", async () => {
    await run(MON_3PM);
    await setAlertsEnabled(db, false, new Date(MON_3PM.getTime() + 60_000));
    await audit("person.delete", new Date(MON_3PM.getTime() + 120_000));
    await setAlertsEnabled(db, true, new Date(MON_3PM.getTime() + 180_000));
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body).toContain("A client was deleted");
  });

  it("says when Stripe renews the plan of a client at Lapsed or Archived, and nothing of any other renewal", async () => {
    const id = await client("Jordan Fictional", null);
    await run(MON_3PM);
    const at = new Date(MON_3PM.getTime() + 60_000);
    const amounts = { amountCents: 15000, currency: "USD", paidThrough: "2026-12-23", lapsedCleared: false };
    await audit("invoice.paid", at, { entityId: id, meta: { ...amounts, stage: "archived" } });
    await audit("invoice.paid", at, { entityId: id, meta: amounts });
    await audit("invoice.paid", at, { entity: "payment", entityId: "00000000-0000-4000-8000-0000000000aa", meta: { amountCents: 15000, currency: "USD", unlinked: true } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(
      `Mon 23 Nov  Jordan Fictional: Stripe renewed their plan and charged them, but they are at Archived. Cancel the plan in Stripe, and refund it there if you need to  ${ORIGIN}/app?client=${id}#billing`,
    );
  });

  it("says with its time that a client was deleted, naming no one", async () => {
    await run(MON_3PM);
    await audit("person.delete", new Date(MON_3PM.getTime() + 60_000), { entityId: "00000000-0000-4000-8000-0000000000aa", meta: { photos: 3 } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(
      `Mon 23 Nov, 15:01  A client was deleted from the coach dashboard. If it was not you, use Sign out everywhere on Settings and change the password  ${ORIGIN}/app/settings#sessions`,
    );
  });

  it("says when a client paid again while another plan still renews", async () => {
    const id = await client("Jordan Fictional");
    await db.delete(schema.checkinSchedules);
    await run(MON_3PM);
    await audit("checkout.paid", new Date(MON_3PM.getTime() + 60_000), { entity: "checkout", meta: { clientId: id, alsoRenewing: true } });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body).toContain("Jordan Fictional: paid again while another plan is still renewing.");
    expect(sent[0].body).toContain(`/app?client=${id}#billing`);
    await audit("checkout.paid", new Date(MON_3PM.getTime() + 20 * 60_000), { entity: "checkout", meta: { clientId: id, alsoRenewing: "archived" } });
    expect(await run(new Date(MON_3PM.getTime() + 30 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body).toContain("Jordan Fictional: new paid client, but an archived client with the same email has a plan still renewing.");
  });

  it("tells the coach once, a week before a term paid once ends, and again for the next term", async () => {
    let pay = 0;
    /** An active client's payment, covering up to `paidThrough`. */
    async function paying(name: string, paidThrough: string, o: Partial<typeof schema.payments.$inferInsert> = {}, status: "active" | "lapsed" = "active", timezone = "UTC") {
      const [c] = await db.insert(schema.clients).values({ displayName: name, timezone, status, paidThrough }).returning();
      await db.insert(schema.payments).values({ clientId: c.id, stripeObjectId: `pi_alert_${++pay}`, kind: "upfront", months: 3, amountCents: 42000, currency: "USD", paidAt: new Date("2026-09-01T12:00:00Z"), paidThrough, source: "checkout", ...o });
      return c.id;
    }
    await run(MON_3PM);
    const riley = await paying("Riley Example", "2026-12-01"); // 8 days away
    // None of these: far off, already over, renewing, moved to lapsed, or a plan still renewing behind the one paid once.
    await paying("Far Example", "2027-02-01");
    await paying("Over Example", "2026-11-22");
    await paying("Renewing Example", "2026-11-28", { kind: "monthly", stripeSubscriptionId: "sub_alert_1" });
    await paying("Lapsed Example", "2026-11-28", {}, "lapsed");
    const both = await paying("Both Example", "2026-11-28");
    await db.insert(schema.payments).values({ clientId: both, stripeObjectId: "in_alert", kind: "monthly", months: 1, amountCents: 15000, currency: "USD", stripeSubscriptionId: "sub_alert_2", paidAt: new Date("2026-08-01T12:00:00Z"), paidThrough: "2026-09-01", source: "checkout" });
    const at = (iso: string) => run(new Date(iso));
    expect(await at("2026-11-23T15:15:00Z")).toEqual({ outcome: "nothing", items: 0 });

    expect(await at("2026-11-24T00:15:00Z")).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Tue 24 Nov  Riley Example: coaching is paid through 1 Dec 2026 and does not renew. Message them about what's next. A term paid once is added to the time left; a plan that renews starts the day they pay, so they should start one on 1 Dec 2026, not before  ${ORIGIN}/app?client=${riley}#billing`);
    expect(await sentKeys()).toEqual([`ending:${riley}:2026-12-01`]);
    // Every later pass until it ends, and after, says nothing more.
    for (const t of ["2026-11-24T00:30:00Z", "2026-11-28T09:00:00Z", "2026-12-01T23:00:00Z", "2026-12-02T09:00:00Z"]) expect(await at(t), t).toEqual({ outcome: "nothing", items: 0 });

    // They pay for another term: alerted again when that one is about to end.
    await db.insert(schema.payments).values({ clientId: riley, stripeObjectId: "pi_alert_next", kind: "upfront", months: 1, amountCents: 15000, currency: "USD", paidAt: new Date("2026-12-02T12:00:00Z"), paidThrough: "2027-01-02", source: "checkout" });
    await db.update(schema.clients).set({ paidThrough: "2027-01-02" }).where(eq(schema.clients.id, riley));
    expect(await at("2026-12-20T09:00:00Z")).toEqual({ outcome: "nothing", items: 0 });
    expect(await at("2026-12-26T09:00:00Z")).toEqual({ outcome: "sent", items: 1 });
    expect(await sentKeys()).toEqual([`ending:${riley}:2026-12-01`, `ending:${riley}:2027-01-02`]);
  });

  it("counts the week before a term ends in the client's own time zone", async () => {
    await run(MON_3PM);
    const [c] = await db.insert(schema.clients).values({ displayName: "Riley Example", timezone: "Pacific/Auckland", status: "active", paidThrough: "2026-12-01" }).returning();
    await db.insert(schema.payments).values({ clientId: c.id, stripeObjectId: "pi_alert_nz", kind: "upfront", months: 1, amountCents: 15000, currency: "USD", paidAt: new Date("2026-11-01T12:00:00Z"), paidThrough: "2026-12-01", source: "linked" });
    // Midnight on 24 Nov in Auckland is 11:00 UTC on the 23rd.
    expect(await run(new Date("2026-11-23T15:15:00Z"))).toEqual({ outcome: "sent", items: 1 });
  });

  it("records nothing on a failed send and sends the same items next pass", async () => {
    const id = await client("Jordan Fictional");
    await db.delete(schema.checkinSchedules);
    await run(MON_3PM);
    const row = await audit("checkout.paid", new Date(MON_3PM.getTime() + 60_000), { entity: "checkout", meta: { clientId: id } });
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    failWith = new Error("Gmail refused the alert (500 INTERNAL).");
    expect(await run(t1)).toEqual({ outcome: "failed", items: 1 });
    expect(await sentKeys()).toEqual([]);
    const failedState = await getAlertsState(db);
    expect(failedState).toMatchObject({ auditCursor: MON_3PM.toISOString(), lastSentAt: null, lastError: { at: t1.toISOString(), message: "Gmail refused the alert (500 INTERNAL)" } });
    expect(alertsFailure(failedState)).toBe("Gmail refused the alert (500 INTERNAL)");

    // Google not connected: a fixed message.
    failWith = new GoogleNotConnected();
    const t2 = new Date(t1.getTime() + 15 * 60_000);
    expect(await run(t2)).toEqual({ outcome: "failed", items: 1 });
    expect((await getAlertsState(db)).lastError).toEqual({ at: t2.toISOString(), message: "Google needs reconnecting" });

    failWith = null;
    const t3 = new Date(t2.getTime() + 15 * 60_000);
    expect(await run(t3)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body).toContain(`Jordan Fictional: new paid client  ${ORIGIN}/app?client=${id}#billing`);
    expect(await sentKeys()).toEqual([`audit:${row}`]);
    const ok = await getAlertsState(db);
    expect(ok).toMatchObject({ lastSentAt: t3.toISOString(), lastError: null });
    expect(alertsFailure(ok)).toBeNull();
  });

  it("records without sending while off, so turning alerts back on sends only what is newer", async () => {
    const id = await client("Jordan Fictional");
    await db.delete(schema.checkinSchedules);
    await run(MON_3PM);
    await setAlertsEnabled(db, false, MON_3PM);
    const whileOff = await audit("checkout.paid", new Date(MON_3PM.getTime() + 60_000), { entity: "checkout", meta: { clientId: id } });
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    expect(await run(t1)).toEqual({ outcome: "off", items: 1 });
    expect(sent.map((e) => e.body.split("\n")[0])).toEqual([expect.stringContaining("Alerts were turned off")]);
    expect(await sentKeys()).toEqual([`audit:${whileOff}`]);

    await setAlertsEnabled(db, true, t1);
    expect(await run(new Date(t1.getTime() + 15 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
    expect(sent).toHaveLength(1);
    const auditRows = await db.select().from(schema.auditLog);
    expect(auditRows.filter((r) => r.action === "settings.alerts").map((r) => r.meta)).toEqual([{ enabled: false }, { enabled: true }]);
  });

  it("keeps the enabled switch when a pass saves its state, and reads a damaged state as defaults", async () => {
    await db.insert(schema.coachSettings).values({ key: "alerts", value: "not an object" });
    expect(await getAlertsState(db)).toEqual({ enabled: true, offToTell: null, baselinedAt: null, auditCursor: null, inboxEpisodes: {}, lastSentAt: null, lastSentCount: 0, lastError: null });
    await setAlertsEnabled(db, false, MON_3PM);
    await run(MON_3PM);
    expect(await getAlertsState(db)).toMatchObject({ enabled: false, baselinedAt: MON_3PM.toISOString() });
  });

  it("the real sender refuses before any Google call when Google is not connected or cannot send email", async () => {
    const sender = googleAlertSender(db);
    await expect(sender(testAlertEmail())).rejects.toBeInstanceOf(GoogleNotConnected);
    const conn = { v: 1, email: "coach.inbox@example.com", permissionId: "perm-0001", scopes: ["https://www.googleapis.com/auth/drive"], connectedAt: MON_3PM.toISOString(), token: {} };
    await db.insert(schema.coachSettings).values({ key: "google_oauth", value: conn });
    await expect(sender(testAlertEmail())).rejects.toThrow("cannot send email");
    await expect(sender(testAlertEmail())).rejects.toBeInstanceOf(GoogleTokenExpired);
  });

  it("dates events in the phone's time zone and prunes sent keys after 180 days", async () => {
    await db.insert(schema.siteSettings).values({ key: "checkin_import", value: { phoneTimeZone: "Pacific/Auckland", dateOrder: "DMY", coachNames: ["Coach"] } });
    await run(MON_3PM);
    const longAgo = new Date(MON_3PM.getTime() - 181 * 86_400_000);
    await db.insert(schema.coachAlertsSent).values([
      { key: "audit:old", sentAt: longAgo },
      { key: "checkin:old", sentAt: longAgo },
      { key: "ending:old", sentAt: longAgo },
      { key: "intake:old", sentAt: longAgo },
      { key: "inbox:waiting:old", sentAt: longAgo },
    ]);
    // 23 Nov 11:00 PM UTC is already Tuesday in Auckland.
    await audit("checkout.payment_failed", new Date("2026-11-23T23:00:00Z"), { entity: "checkout" });
    expect(await run(new Date("2026-11-23T23:10:00Z"))).toMatchObject({ outcome: "sent" });
    expect(sent[0].body.split("\n")[0]).toMatch(/^Tue 24 Nov {2}A new sign-up/);
    // Check-in, payment and ended inbox keys go; intake keys stay, so a long-unread intake never alerts twice.
    const keys = await sentKeys();
    expect(keys).not.toContain("audit:old");
    expect(keys).not.toContain("checkin:old");
    expect(keys).not.toContain("ending:old");
    expect(keys).not.toContain("inbox:waiting:old");
    expect(keys).toContain("intake:old");
  });
  it("names every open day on a multi-day schedule, not only the one the dashboard shows", async () => {
    // Thursday the 19th is already missed at the baseline, so recorded then.
    const id = await client("Jordan Fictional", new Date("2026-11-23T00:30:00Z"), { days: [1, 4] });
    expect(await run(new Date("2026-11-23T09:00:00Z"))).toMatchObject({ outcome: "baseline", items: 1 });
    await db.update(schema.clients).set({ exportCoveredUntil: new Date("2026-11-24T00:30:00Z") });
    expect(await run(new Date("2026-11-24T10:00:00Z"))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Jordan Fictional: missed their check-in  ${ORIGIN}/app?client=${id}`);
    // Thursday is overdue while the dashboard still shows Monday's miss: Thursday alerts too.
    await db.update(schema.clients).set({ exportCoveredUntil: new Date("2026-11-26T13:00:00Z") });
    expect(await run(new Date("2026-11-26T15:00:00Z"))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body.split("\n")[0]).toBe(`Thu 26 Nov  Jordan Fictional: check-in overdue  ${ORIGIN}/app?client=${id}`);
  });

  it("names an incomplete day behind a missed one", async () => {
    const id = await client("Riley Example", null, { days: [1, 4], perDay: 2 });
    await run(new Date("2026-11-23T09:00:00Z"));
    await checkin(id, new Date("2026-11-26T10:00:00Z"));
    await db.update(schema.clients).set({ exportCoveredUntil: new Date("2026-11-27T08:00:00Z") });
    expect(await run(new Date("2026-11-27T09:00:00Z"))).toEqual({ outcome: "sent", items: 2 });
    expect(sent[0].body.split("\n").slice(0, 2)).toEqual([
      `Mon 23 Nov  Riley Example: missed their check-in  ${ORIGIN}/app?client=${id}`,
      `Thu 26 Nov  Riley Example: check-in incomplete  ${ORIGIN}/app?client=${id}`,
    ]);
    expect(await sentKeys()).toEqual([`checkin:${id}:2026-11-23:missed`, `checkin:${id}:2026-11-26:incomplete`]);
  });

  it("puts every missed day one export shows into one email", async () => {
    const id = await client("Sam Daily", null, { days: [0, 1, 2, 3, 4, 5, 6] });
    await run(new Date("2026-11-22T09:00:00Z"));
    for (const d of ["2026-11-22", "2026-11-24", "2026-11-26", "2026-11-28"]) await checkin(id, new Date(`${d}T09:00:00Z`));
    await db.update(schema.clients).set({ exportCoveredUntil: new Date("2026-11-29T08:00:00Z") });
    expect(await run(new Date("2026-11-29T10:00:00Z"))).toEqual({ outcome: "sent", items: 3 });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("777 coach: 3 new things");
    expect(sent[0].body.split("\n").slice(0, 3).map((l) => l.slice(0, 10))).toEqual(["Mon 23 Nov", "Wed 25 Nov", "Fri 27 Nov"]);
  });

  it("keeps a waiting episode through another problem, and does not start one on a pass that stopped early", async () => {
    await run(new Date("2026-11-23T10:00:00Z"));
    const at = (m: number) => new Date(MON_3PM.getTime() + m * 60_000);
    const pass = async (m: number, value: Record<string, unknown>) => {
      await inbox({ state: "ok", checkedAt: at(m).toISOString(), ...value });
      return run(at(m));
    };
    expect(await pass(0, { waiting: 1 })).toEqual({ outcome: "sent", items: 1 });
    expect(await pass(15, { state: "error", waiting: 1 })).toEqual({ outcome: "sent", items: 1 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({ waiting: at(0).toISOString(), error: at(15).toISOString() });
    // Fine again with the same export still waiting: the error clears, the waiting problem is the same one.
    expect(await pass(30, { waiting: 1 })).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({ waiting: at(0).toISOString() });
    // An early stop keeps a waiting problem already going...
    expect(await pass(45, { waiting: 1, stoppedEarly: true })).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({ waiting: at(0).toISOString() });
    // ...but starts none: exports it left for time were not tried.
    expect(await pass(60, { waiting: 0 })).toEqual({ outcome: "nothing", items: 0 });
    expect(await pass(75, { waiting: 2, stoppedEarly: true })).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).inboxEpisodes).toEqual({});
    expect(await pass(90, { waiting: 1 })).toEqual({ outcome: "sent", items: 1 });
    expect(sent).toHaveLength(3);
  });

  it("leaves the keys unrecorded when the send worked but saving them failed, so the next pass sends again", async () => {
    const id = await client("Jordan Fictional");
    await db.delete(schema.checkinSchedules);
    await run(MON_3PM);
    await audit("checkout.paid", new Date(MON_3PM.getTime() + 60_000), { entity: "checkout", meta: { clientId: id } });
    const failing = new Proxy(db, {
      get(target, key) {
        if (key === "transaction") return () => Promise.reject(new Error("database gone"));
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    await expect(runAlerts({ db: failing, now: t1, send, origin: ORIGIN, paymentCustomer })).rejects.toThrow("database gone");
    expect(sent).toHaveLength(1);
    expect(await sentKeys()).toEqual([]);
    expect(await run(new Date(t1.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent).toHaveLength(2);
  });

  it("shows no failure while alerts are off, and turning them on drops the old one", async () => {
    await run(MON_3PM);
    await audit("checkout.payment_failed", new Date(MON_3PM.getTime() + 60_000), { entity: "checkout" });
    failWith = new Error("Gmail refused the alert (500 INTERNAL).");
    await run(new Date(MON_3PM.getTime() + 15 * 60_000));
    expect(alertsFailure(await getAlertsState(db))).toBe("Gmail refused the alert (500 INTERNAL)");
    // A pass with nothing new keeps it.
    failWith = null;
    await db.delete(schema.auditLog);
    expect(await run(new Date(MON_3PM.getTime() + 30 * 60_000))).toMatchObject({ outcome: "nothing" });
    expect(alertsFailure(await getAlertsState(db))).not.toBeNull();
    // Saving with alerts already on keeps it too.
    await setAlertsEnabled(db, true, MON_3PM);
    expect(alertsFailure(await getAlertsState(db))).not.toBeNull();
    await setAlertsEnabled(db, false, MON_3PM);
    expect(alertsFailure(await getAlertsState(db))).toBeNull();
    await setAlertsEnabled(db, true, MON_3PM);
    expect(await getAlertsState(db)).toMatchObject({ enabled: true, lastError: null });
  });

  it("drops a failure of the check itself on the next run that completes", async () => {
    await run(MON_3PM);
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    await patchAlertsState(db, { lastError: { at: MON_3PM.toISOString(), message: ALERTS_CHECK_FAILED } }, MON_3PM);
    expect(alertsFailure(await getAlertsState(db))).toBe(ALERTS_CHECK_FAILED);
    expect(await run(t1)).toEqual({ outcome: "nothing", items: 0 });
    expect((await getAlertsState(db)).lastError).toBeNull();
  });

  describe("the clients' Google sheets", () => {
    const DAY = 86_400_000;
    const owner = { type: "user", role: "owner", emailAddress: "coach@example.com" };
    const fine = { trashed: false, permissions: [owner, { type: "user", role: "writer", emailAddress: "client@example.com" }] };
    /** A pass on day `day`: the look at the sheets (Drive answers `file`, or refuses with a 404), then the alerts. */
    const pass = async (day: number, file: unknown) => {
      const at = new Date(MON_3PM.getTime() + day * DAY);
      const api = async () => {
        if (file === 404) throw new Error("GET https://example.test/files/<id> -> 404 not found");
        return file;
      };
      await lookAtSheets(db, async () => api, { allowedEmails: [], clock: () => at });
      return run(at);
    };
    async function withSheet(name: string) {
      const id = await client(name);
      await db.delete(schema.checkinSchedules); // no check-in alerts in these tests
      await db.update(schema.clients).set({ sheetFileId: "sheet-file-0000000001" }).where(eq(schema.clients.id, id));
      return id;
    }

    it("tells each problem once while it lasts, and again when it comes back", async () => {
      const id = await withSheet("Jordan Fictional");
      const link = `${ORIGIN}/app?client=${id}`;
      const line = (i: number) => sent[i].body.split("\n")[0];
      expect(await pass(0, fine)).toMatchObject({ outcome: "baseline" });
      expect(await pass(1, { ...fine, trashed: true })).toEqual({ outcome: "sent", items: 1 });
      expect(line(0)).toBe(`Tue 24 Nov  Jordan Fictional: their Google sheet is in the Drive trash. Restore it before 22 Dec 2026, or Google deletes it for good  ${link}`);
      expect(await pass(2, { ...fine, trashed: true })).toEqual({ outcome: "nothing", items: 0 });
      expect(await pass(3, fine)).toEqual({ outcome: "nothing", items: 0 });
      expect(await pass(4, { ...fine, trashed: true })).toEqual({ outcome: "sent", items: 1 });

      // Refused: nothing on the first day, then once.
      expect(await pass(5, 404)).toEqual({ outcome: "nothing", items: 0 });
      expect(await pass(6, 404)).toEqual({ outcome: "sent", items: 1 });
      expect(line(2)).toBe(`Sat 28 Nov  Jordan Fictional: their Google sheet could not be opened for over a day. Check that it is still in the coaching Drive  ${link}`);
      expect(await pass(7, 404)).toEqual({ outcome: "nothing", items: 0 });
    });

    it("says how a sheet is shared, never with whom, and gives no date it cannot know", async () => {
      await withSheet("Jordan Fictional");
      await patchAlertsState(db, { baselinedAt: MON_3PM.toISOString() }, MON_3PM);
      const permissions = [...fine.permissions, { type: "user", role: "reader", emailAddress: "friend@example.com" }, { type: "anyone", role: "reader" }, { type: "domain", role: "reader", domain: "example.org" }, { type: "group", role: "reader", emailAddress: "club@example.com" }];
      expect(await pass(0, { trashed: true, permissions })).toEqual({ outcome: "sent", items: 5 });
      const whats = sent[0].body.split("\n").slice(0, 5).map((l) => l.split("  ")[1]);
      expect(whats).toEqual([
        "Jordan Fictional: their Google sheet is in the Drive trash. Restore it now: Google deletes it for good 30 days after it was put there",
        "Jordan Fictional: their Google sheet is open to anyone who has the link. Change that under Share in the sheet",
        "Jordan Fictional: their Google sheet is shared with a whole organization. Change that under Share in the sheet",
        "Jordan Fictional: their Google sheet is shared with a Google group, so everyone in it can open it. Check it under Share in the sheet",
        "Jordan Fictional: their Google sheet is shared with more than one person besides you. Check who under Share in the sheet",
      ]);
      expect(sent[0].body).not.toMatch(/friend@|client@|club@|example\.org|sheet-file/);
    });

    it("keeps a problem's key past 180 days while it lasts, and prunes it once it is over", async () => {
      const id = await withSheet("Jordan Fictional");
      await patchAlertsState(db, { baselinedAt: MON_3PM.toISOString() }, MON_3PM);
      const open = { trashed: false, permissions: [owner, { type: "anyone", role: "reader" }] };
      expect(await pass(0, open)).toEqual({ outcome: "sent", items: 1 });
      const key = `sheet:${id}:anyone:${MON_3PM.toISOString()}`;
      expect(await pass(200, open)).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual([key]);
      expect(await pass(201, open)).toEqual({ outcome: "nothing", items: 0 });
      expect(await pass(202, fine)).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual([]);
    });
  });

  it("keeps the key of an inbox problem still going past 180 days, and prunes ended ones", async () => {
    const since = new Date(MON_3PM.getTime() - 200 * 86_400_000).toISOString();
    await run(MON_3PM);
    await patchAlertsState(db, { inboxEpisodes: { waiting: since } }, MON_3PM);
    await db.insert(schema.coachAlertsSent).values([
      { key: `inbox:waiting:${since}`, sentAt: new Date(since) },
      { key: "inbox:error:ended", sentAt: new Date(since) },
    ]);
    await inbox({ state: "ok", waiting: 1, checkedAt: MON_3PM.toISOString() });
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
    expect(await sentKeys()).toEqual([`inbox:waiting:${since}`]);
  });
  it("names each new sign-in with its time, once", async () => {
    await run(MON_3PM);
    await recordSignIn(db, new Date("2026-11-23T15:04:00Z"));
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    expect(await run(t1)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(
      `Mon 23 Nov, 15:04  New sign-in to the coach dashboard. If it was not you, use Sign out everywhere on Settings and change the password  ${ORIGIN}/app/settings#sessions`,
    );
    expect(await run(new Date(t1.getTime() + 15 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
  });

  it("alerts once when right-password, wrong-code attempts reach three, saying how many and since when", async () => {
    await run(MON_3PM);
    const first = new Date("2026-11-23T15:01:00Z");
    await recordWrongCode(db, first);
    await recordWrongCode(db, new Date("2026-11-23T15:02:00Z"));
    const t1 = new Date(MON_3PM.getTime() + 15 * 60_000);
    expect(await run(t1)).toEqual({ outcome: "nothing", items: 0 });
    await recordWrongCode(db, new Date("2026-11-23T15:20:00Z"));
    await recordWrongCode(db, new Date("2026-11-23T15:21:00Z"));
    const t2 = new Date(t1.getTime() + 15 * 60_000);
    expect(await run(t2)).toEqual({ outcome: "sent", items: 1 });
    expect(sent[0].body.split("\n")[0]).toBe(
      `Mon 23 Nov, 15:01  Sign-in: 4 attempts since then had the right password but a wrong code. Someone knows the password: change it  ${ORIGIN}/app/settings#sessions`,
    );
    expect(await sentKeys()).toContain(`signin:wrong-code:${first.toISOString()}`);
    // More in the same episode do not alert again.
    await recordWrongCode(db, new Date("2026-11-23T15:40:00Z"));
    expect(await run(new Date(t2.getTime() + 15 * 60_000))).toEqual({ outcome: "nothing", items: 0 });
    // After a quiet day a new episode starts, and alerts again at three.
    const later = new Date("2026-11-25T09:00:00Z");
    for (let i = 0; i < 3; i++) await recordWrongCode(db, new Date(later.getTime() + i * 60_000));
    expect(await run(new Date(later.getTime() + 15 * 60_000))).toEqual({ outcome: "sent", items: 1 });
    expect(sent[1].body.split("\n")[0]).toMatch(/^Wed 25 Nov, 09:00 {2}Sign-in: 3 attempts since then/);
  });

  it("keeps a sign-in alert for the next pass when the send fails", async () => {
    await run(MON_3PM);
    for (let i = 0; i < 3; i++) await recordWrongCode(db, new Date(MON_3PM.getTime() + i * 60_000));
    failWith = new Error("Gmail refused the alert (500).");
    expect(await run(new Date(MON_3PM.getTime() + 15 * 60_000))).toEqual({ outcome: "failed", items: 1 });
    expect(await sentKeys()).toEqual([]);
    failWith = null;
    expect(await run(new Date(MON_3PM.getTime() + 30 * 60_000))).toEqual({ outcome: "sent", items: 1 });
  });

  describe("clients due for deletion", () => {
    const ended = async (name: string, coachingEndedOn: string) =>
      (await db.insert(schema.clients).values({ displayName: name, timezone: "UTC", status: "archived", coachingEndedOn }).returning())[0].id;
    const pass = (n: number) => new Date(MON_3PM.getTime() + n * 15 * 60_000);

    it("names each client once, with what is due and a link to Delete this person", async () => {
      await run(MON_3PM);
      const id = await ended("Jordan Fictional", "2025-11-01");
      const idle = (
        await db.insert(schema.clients).values({ displayName: "Riley Example", timezone: "UTC", status: "active", createdAt: new Date("2025-06-01T12:00:00Z") }).returning()
      )[0].id;
      expect(await run(pass(1))).toEqual({ outcome: "sent", items: 2 });
      expect(sent[0].body.split("\n").slice(0, 2)).toEqual([
        `Mon 23 Nov  Riley Example: due for deletion, no activity since 1 Jun 2025 (check coaching has ended)  ${ORIGIN}/app/clients/${idle}/checkins/settings#delete`,
        `Mon 23 Nov  Jordan Fictional: due for deletion, coaching ended 1 Nov 2025  ${ORIGIN}/app/clients/${id}/checkins/settings#delete`,
      ]);
      expect(await sentKeys()).toEqual([`retention:${id}:ended:2025-11-01`, `retention:${idle}:inactive:2025-06-01`].sort());
      expect(await run(pass(2))).toEqual({ outcome: "nothing", items: 0 });
      expect(sent).toHaveLength(1);
    });

    it("records without sending on the first run and while off", async () => {
      const first = await ended("Jordan Fictional", "2025-11-01");
      expect(await run(MON_3PM)).toEqual({ outcome: "baseline", items: 1 });
      await setAlertsEnabled(db, false, MON_3PM);
      const second = await ended("Riley Example", "2025-10-01");
      expect(await run(pass(1))).toEqual({ outcome: "off", items: 1 });
      await setAlertsEnabled(db, true, pass(1));
      expect(await run(pass(2))).toEqual({ outcome: "nothing", items: 0 });
      expect(sent.map((e) => e.subject)).toEqual(["777 coach: 1 new thing"]); // that alerts were turned off
      expect(await sentKeys()).toEqual([`retention:${first}:ended:2025-11-01`, `retention:${second}:ended:2025-10-01`].sort());
    });

    it("keeps a still-due client's key past 180 days, alerts again for a later end, and drops keys once the client is deleted", async () => {
      await run(MON_3PM);
      const id = await ended("Jordan Fictional", "2025-01-05");
      await db.insert(schema.coachAlertsSent).values({ key: `retention:${id}:ended:2025-01-05`, sentAt: new Date(MON_3PM.getTime() - 300 * 86_400_000) });
      expect(await run(pass(1))).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual([`retention:${id}:ended:2025-01-05`]);

      // Back for a while and ended again: a new date, so a new alert.
      await db.update(schema.clients).set({ coachingEndedOn: "2025-09-01" });
      expect(await run(pass(2))).toEqual({ outcome: "sent", items: 1 });
      expect(sent[0].body.split("\n")[0]).toContain("coaching ended 1 Sept 2025");

      // Deleting one client drops only their keys: another client still due keeps theirs.
      const other = await ended("Riley Example", "2025-02-01");
      await db.insert(schema.coachAlertsSent).values({ key: `retention:${other}:ended:2025-02-01`, sentAt: MON_3PM });
      await db.delete(schema.clients).where(eq(schema.clients.id, id));
      await db.insert(schema.coachAlertsSent).values({ key: "intake:kept", sentAt: MON_3PM });
      expect(await run(pass(3))).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual(["intake:kept", `retention:${other}:ended:2025-02-01`]);
    });
  });

  describe("questions from the site", () => {
    const pass = (n: number) => new Date(MON_3PM.getTime() + n * 15 * 60_000);
    const ask = async (name: string, at: Date, answeredAt: Date | null = null) =>
      (await db.insert(schema.questions).values({ name, email: "asker@example.com", body: "A private question text", createdAt: at, answeredAt }).returning())[0].id;

    it("names the asker once, never the question or the email, and skips one already answered", async () => {
      await run(MON_3PM);
      const id = await ask("Riley Example", new Date(MON_3PM.getTime() + 60_000));
      await ask("Jordan Fictional", new Date(MON_3PM.getTime() + 60_000), new Date(MON_3PM.getTime() + 120_000));
      expect(await run(pass(1))).toEqual({ outcome: "sent", items: 1 });
      expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Riley Example: asked a question  ${ORIGIN}/app/questions`);
      expect(sent[0].body).not.toMatch(/private question|asker@example\.com/);
      expect(await sentKeys()).toEqual([`question:${id}`]);
      expect(await run(pass(2))).toEqual({ outcome: "nothing", items: 0 });
      expect(sent).toHaveLength(1);
    });

    it("says when an asker asked for a free call, never when they are free, under the same key", async () => {
      await run(MON_3PM);
      const [{ id }] = await db
        .insert(schema.questions)
        .values({ name: "Riley Example", email: "asker@example.com", body: "A private question text", callTimes: "Private weekday evenings", createdAt: new Date(MON_3PM.getTime() + 60_000) })
        .returning();
      expect(await run(pass(1))).toEqual({ outcome: "sent", items: 1 });
      expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Riley Example: asked for a free call  ${ORIGIN}/app/questions`);
      expect(sent[0].body).not.toMatch(/Private weekday|private question|asker@example\.com/);
      expect(await sentKeys()).toEqual([`question:${id}`]);
    });

    it("looks at the newest 50 unanswered questions in a pass, listed oldest first", async () => {
      await run(MON_3PM);
      await db.insert(schema.questions).values(
        Array.from({ length: 60 }, (_, i) => ({ name: `Asker ${i}`, email: "asker@example.com", body: "Q", createdAt: new Date(MON_3PM.getTime() + (i + 1) * 1000) })),
      );
      expect(await run(pass(1))).toEqual({ outcome: "sent", items: 50 });
      const lines = sent[0].body.split("\n").slice(0, 50);
      expect(lines[0]).toContain("Asker 10: asked a question");
      expect(lines[49]).toContain("Asker 59: asked a question");
      // Answering the newest lets older ones into the next pass.
      await db.update(schema.questions).set({ answeredAt: pass(1) }).where(eq(schema.questions.name, "Asker 59"));
      expect(await run(pass(2))).toEqual({ outcome: "sent", items: 1 });
      expect(sent[1].body.split("\n")[0]).toContain("Asker 9: asked a question");
    });

    it("keeps a question's key past 180 days while it exists, and drops it once the question is deleted", async () => {
      await run(MON_3PM);
      const id = await ask("Riley Example", new Date(MON_3PM.getTime() - 200 * 86_400_000));
      await db.insert(schema.coachAlertsSent).values({ key: `question:${id}`, sentAt: new Date(MON_3PM.getTime() - 200 * 86_400_000) });
      expect(await run(pass(1))).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual([`question:${id}`]);
      await db.delete(schema.questions).where(eq(schema.questions.id, id));
      expect(await run(pass(2))).toEqual({ outcome: "nothing", items: 0 });
      expect(await sentKeys()).toEqual([]);
    });
  });

  describe("waitlist entries", () => {
    const pass = (n: number) => new Date(MON_3PM.getTime() + n * 15 * 60_000);
    const join = async (name: string, withIntake: boolean) => {
      const at = new Date(MON_3PM.getTime() + 60_000);
      const [row] = await db
        .insert(schema.checkouts)
        .values({ name, email: "waiter@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly", months: 1, amountCents: 15000, currency: "USD", status: "waitlist", intakeNeeded: true, waitlistedAt: at })
        .returning();
      if (withIntake) {
        await db.insert(schema.intakes).values({ checkoutId: row.id, formVersion: 1, answers: { health: "A private answer" }, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: name, signedAt: at, submittedAt: at });
      }
      return row.id;
    };

    it("names the waitlister once their intake is in, never the answers or the email, and never as a new intake", async () => {
      await run(MON_3PM);
      const id = await join("Jordan Example", true);
      await join("Unstarted Example", false);
      expect(await run(pass(1))).toEqual({ outcome: "sent", items: 1 });
      expect(sent[0].body.split("\n")[0]).toBe(`Mon 23 Nov  Jordan Example: joined the waitlist  ${ORIGIN}/app/questions#waitlist`);
      expect(sent[0].body).not.toMatch(/private answer|waiter@example\.com|new intake/);
      expect(await sentKeys()).toEqual([`waitlist:${id}`]);
      expect(await run(pass(2))).toEqual({ outcome: "nothing", items: 0 });
      // Its key goes once the entry is deleted.
      await db.delete(schema.checkouts).where(eq(schema.checkouts.id, id));
      await run(pass(3));
      expect(await sentKeys()).toEqual([]);
    });
  });
});
