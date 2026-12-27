import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { StripeCalls } from "../billing/event-types";
import { handleStripeEvent } from "../billing/events";
import { getIntakePanel } from "./panel";
import { INTAKE_LINK_TTL_MS, intakeLink, intakeLinkState, submitIntake } from "./submit";
import { mintIntakeToken, newIntakeToken } from "./token";
import { WAIVER, WAIVER_V1, waiverSha256, waiverTextFor } from "./waiver";

// Fictional payers only: example.com addresses and 555 numbers.
const PAYER = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago" };
// 15 Nov 2026, 3:00 AM UTC: still Saturday 14 Nov in Chicago.
const NOW = new Date("2026-11-15T03:00:00Z");
const ANSWERS = { goal: "Build muscle", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4", call: "no", agree: "on", signedName: "Avery Test", waiverVersion: "1", waiverSha256: WAIVER.sha256 };

let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

const fakeStripe: StripeCalls = {
  async retrieveSubscription() {
    return null;
  },
  async cancelSubscription() {},
  async setTrialEnd() {},
};

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  for (const t of [schema.payments, schema.checkouts, schema.stripeEvents, schema.applications, schema.auditLog]) await db.delete(t);
  await db.delete(schema.clients);
});

/** An upfront checkout as startCheckout leaves it, with its link token; made a little before NOW. */
async function checkout(over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
  const { token, hash } = newIntakeToken();
  const [row] = await db
    .insert(schema.checkouts)
    .values({ ...PAYER, plan: "upfront", months: 3, amountCents: 45000, currency: "USD", stripeSessionId: `cs_test_${++n}`, intakeTokenHash: hash, createdAt: new Date(NOW.getTime() - 60_000), ...over })
    .returning();
  return { row, token };
}

function event(row: typeof schema.checkouts.$inferSelect, type: string, paymentStatus: "paid" | "unpaid"): Stripe.Event {
  const object = {
    id: row.stripeSessionId,
    object: "checkout.session",
    client_reference_id: row.id,
    payment_status: paymentStatus,
    mode: "payment",
    customer: `cus_${row.id.slice(0, 8)}`,
    subscription: null,
    payment_intent: `pi_${row.id.slice(0, 8)}`,
    amount_total: 45000,
    currency: "usd",
  };
  return { id: `evt_${++n}`, object: "event", type, created: NOW.getTime() / 1000, data: { object } } as unknown as Stripe.Event;
}

const paid = (row: typeof schema.checkouts.$inferSelect) => handleStripeEvent(db, event(row, "checkout.session.completed", "paid"), fakeStripe, NOW);
const settling = (row: typeof schema.checkouts.$inferSelect) => handleStripeEvent(db, event(row, "checkout.session.completed", "unpaid"), fakeStripe, NOW);

/** The day a link made at NOW stops working, for PAYER. */
const LAST_DAY = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: PAYER.timezone }).format(new Date(NOW.getTime() + INTAKE_LINK_TTL_MS));

const intakeRows = () => db.select().from(schema.intakes);
const scheduleRows = () => db.select().from(schema.checkinSchedules);
const seedAudits = async () => (await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "schedule.set"))).length;

async function client(status: (typeof schema.clientStatus.enumValues)[number], email = PAYER.email, createdAt = new Date(NOW.getTime() - 86_400_000)) {
  const [c] = await db.insert(schema.clients).values({ displayName: "Avery Test", email, timezone: PAYER.timezone, status, createdAt }).returning();
  return c;
}

describe("intake link state", () => {
  it("is invalid for a malformed or unknown token, confirming while open, and the form once pending or paid", async () => {
    expect(await intakeLinkState(db, undefined)).toBe("invalid");
    expect(await intakeLinkState(db, "not-a-token")).toBe("invalid");
    expect(await intakeLinkState(db, newIntakeToken().token)).toBe("invalid");
    const open = await checkout();
    expect(await intakeLinkState(db, open.token)).toBe("confirming");
    const pending = await checkout({ status: "pending" });
    expect(await intakeLinkState(db, pending.token)).toBe("form");
    const done = await checkout({ email: "blake@example.com" });
    expect(await paid(done.row)).toBe("paid");
    expect(await intakeLinkState(db, done.token)).toBe("form");
  });

  it("re-minting a link replaces the old one", async () => {
    const { row, token } = await checkout({ status: "pending" });
    const fresh = await mintIntakeToken(db, row.id);
    expect(fresh).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await intakeLinkState(db, token)).toBe("invalid");
    expect(await intakeLinkState(db, fresh)).toBe("form");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: false, state: "invalid" });
    expect(await mintIntakeToken(db, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });
});

describe("intake link expiry", () => {
  const LATE = new Date(NOW.getTime() + INTAKE_LINK_TTL_MS + 1);

  it("shows the form for a fresh link, up to 14 days after it was made", async () => {
    expect(INTAKE_LINK_TTL_MS).toBe(14 * 86_400_000);
    const { token } = await checkout({ status: "pending", intakeTokenAt: NOW });
    expect(await intakeLinkState(db, token, NOW)).toBe("form");
    expect(await intakeLinkState(db, token, new Date(NOW.getTime() + INTAKE_LINK_TTL_MS))).toBe("form");
  });

  it("is expired 14 days and 1 ms after, with no intake sent, and the submit is refused under the lock", async () => {
    const pending = await checkout({ status: "pending", intakeTokenAt: NOW });
    expect(await intakeLinkState(db, pending.token, LATE)).toBe("expired");
    expect(await submitIntake(db, pending.token, ANSWERS, LATE)).toEqual({ ok: false, state: "expired" });
    expect(await intakeRows()).toHaveLength(0);
    // Paid and open (waiting for Stripe) links expire the same way; a returning client's no-form page stays.
    const done = await checkout({ email: "blake@example.com", intakeTokenAt: NOW });
    expect(await paid(done.row)).toBe("paid");
    expect(await intakeLinkState(db, done.token, LATE)).toBe("expired");
    const open = await checkout({ email: "casey@example.com", intakeTokenAt: NOW });
    expect(await intakeLinkState(db, open.token, LATE)).toBe("expired");
    expect(await submitIntake(db, open.token, ANSWERS, LATE)).toEqual({ ok: false, state: "expired" });
    await client("active", "drew@example.com");
    const repeat = await checkout({ status: "pending", email: "drew@example.com", intakeTokenAt: NOW });
    expect(await intakeLinkState(db, repeat.token, NOW)).toBe("repeat");
    expect(await intakeLinkState(db, repeat.token, LATE)).toBe("repeat");
    expect(await submitIntake(db, repeat.token, ANSWERS, LATE)).toEqual({ ok: false, state: "repeat" });
  });

  it("still shows a sent intake as received after the link's time is up", async () => {
    const { token } = await checkout({ status: "pending", intakeTokenAt: NOW });
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await intakeLinkState(db, token, LATE)).toBe("submitted");
    expect(await submitIntake(db, token, ANSWERS, LATE)).toEqual({ ok: false, state: "submitted" });
  });

  it("starts the 14 days again when the coach makes a new link", async () => {
    const { row, token } = await checkout({ status: "pending", intakeTokenAt: NOW });
    expect(await intakeLinkState(db, token, LATE)).toBe("expired");
    const fresh = await mintIntakeToken(db, row.id, LATE);
    expect(await intakeLinkState(db, fresh, LATE)).toBe("form");
    expect(await intakeLinkState(db, fresh, new Date(LATE.getTime() + INTAKE_LINK_TTL_MS))).toBe("form");
    expect(await intakeLinkState(db, fresh, new Date(LATE.getTime() + INTAKE_LINK_TTL_MS + 1))).toBe("expired");
    const [stored] = await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, row.id));
    expect(stored.intakeTokenAt).toEqual(LATE);
    expect(await submitIntake(db, fresh, ANSWERS, LATE)).toEqual({ ok: true });
  });

  it("dates a new checkout's link from its insert, by the database clock", async () => {
    const { row, token } = await checkout({ status: "pending" });
    expect(Math.abs(row.intakeTokenAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await intakeLinkState(db, token)).toBe("form");
  });
});

describe("submitIntake", () => {
  it("is refused while the checkout is open, and stores nothing", async () => {
    const { token } = await checkout();
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: false, state: "confirming" });
    expect(await intakeRows()).toHaveLength(0);
  });

  it("returns field errors and stores nothing", async () => {
    const { token } = await checkout({ status: "pending" });
    const r = await submitIntake(db, token, { ...ANSWERS, height: "" }, NOW);
    expect(r).toEqual({ ok: false, errors: { height: expect.any(String) } });
    expect(await intakeRows()).toHaveLength(0);
  });

  it("is taken once only, with the waiver's version and the hash of its exact text", async () => {
    const { row, token } = await checkout({ status: "pending" });
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await submitIntake(db, token, { ...ANSWERS, goal: "Changed" }, NOW)).toEqual({ ok: false, state: "submitted" });
    expect(await intakeLinkState(db, token)).toBe("submitted");
    const rows = await intakeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ checkoutId: row.id, clientId: null, formVersion: 3, checkinWeekday: 4, waiverVersion: 1, signedName: "Avery Test", signedAt: NOW, seenAt: null });
    expect(rows[0].answers).toMatchObject({ goal: "Build muscle", birthDate: "2001-03-14" });
    expect(rows[0].waiverSha256).toBe(waiverSha256(WAIVER_V1));
    expect(WAIVER.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("before the payment settles, the webhook links the client and seeds the schedule once", async () => {
    const { row, token } = await checkout();
    expect(await settling(row)).toBe("pending");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await scheduleRows()).toHaveLength(0);
    expect(await handleStripeEvent(db, event(row, "checkout.session.async_payment_succeeded", "paid"), fakeStripe, NOW)).toBe("paid");
    const [c] = await db.select().from(schema.clients);
    const [intake] = await intakeRows();
    expect(intake.clientId).toBe(c.id);
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c.id, effectiveFrom: "2026-11-14", days: [4], mainWeekday: 4, perDay: 1, deadlineHour: 12 })]);
    expect(await seedAudits()).toBe(1);
  });

  it("after the webhook, the submit links the client and seeds the schedule once", async () => {
    const { row, token } = await checkout();
    expect(await paid(row)).toBe("paid");
    expect(await submitIntake(db, token, { ...ANSWERS, checkinDay: "0" }, NOW)).toEqual({ ok: true });
    const [c] = await db.select().from(schema.clients);
    expect((await intakeRows())[0].clientId).toBe(c.id);
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c.id, effectiveFrom: "2026-11-14", days: [0], mainWeekday: 0 })]);
    // A repeated delivery of the paid event changes nothing.
    expect(await paid(row)).toBe("ignored");
    expect(await scheduleRows()).toHaveLength(1);
    expect(await seedAudits()).toBe(1);
  });

  it("never changes a schedule the client already has", async () => {
    const c = await client("approved");
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 });
    const { row, token } = await checkout();
    expect(await paid(row)).toBe("paid");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 })]);
    expect((await intakeRows())[0]).toMatchObject({ clientId: c.id, checkinWeekday: 4 });
    expect(await seedAudits()).toBe(0);
  });

  it("is refused when signed against a waiver version that is not the current one", async () => {
    const { token } = await checkout({ status: "pending" });
    for (const waiverVersion of ["0", "2", "", undefined]) {
      expect(await submitIntake(db, token, { ...ANSWERS, waiverVersion }, NOW), String(waiverVersion)).toEqual({ ok: false, waiverChanged: true });
    }
    expect(await intakeRows()).toHaveLength(0);
  });

  it("is refused when the waiver text it showed differs from the current one under the same version", async () => {
    const { token } = await checkout({ status: "pending" });
    const edited = waiverSha256(`${WAIVER_V1} `);
    for (const sha of [edited, WAIVER.sha256.toUpperCase(), "", undefined]) {
      expect(await submitIntake(db, token, { ...ANSWERS, waiverSha256: sha }, NOW), String(sha)).toEqual({ ok: false, waiverChanged: true });
    }
    expect(await intakeRows()).toHaveLength(0);
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
  });

  it("when the webhook comes second, links the client but leaves their existing schedule alone", async () => {
    const c = await client("approved");
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 });
    const { row, token } = await checkout();
    expect(await settling(row)).toBe("pending");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await handleStripeEvent(db, event(row, "checkout.session.async_payment_succeeded", "paid"), fakeStripe, NOW)).toBe("paid");
    expect((await intakeRows())[0]).toMatchObject({ clientId: c.id, checkinWeekday: 4 });
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 })]);
    expect(await seedAudits()).toBe(0);
  });

  it("is deleted with the checkout when the bank payment fails", async () => {
    const { row, token } = await checkout();
    expect(await settling(row)).toBe("pending");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
    expect(await handleStripeEvent(db, event(row, "checkout.session.async_payment_failed", "unpaid"), fakeStripe, NOW)).toBe("payment_failed");
    expect(await intakeRows()).toHaveLength(0);
    expect(await intakeLinkState(db, token)).toBe("invalid");
  });
});

describe("a waitlist entry's intake", () => {
  const waitlisted = () => checkout({ status: "waitlist", stripeSessionId: null, intakeNeeded: true, waitlistedAt: NOW, intakeTokenAt: NOW });

  it("shows the form saying it is a waitlist entry, takes it without a client, then shows the waitlist text on every visit", async () => {
    // A current client with the same email: the intake still waits, unlinked, as nothing is paid.
    await client("active");
    const { row, token } = await waitlisted();
    expect(await intakeLink(db, token, NOW)).toEqual({ state: "form", payment: "waitlist", lastDay: LAST_DAY });
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true, waitlisted: true });
    expect(await intakeLink(db, token, NOW)).toEqual({ state: "waitlisted", payment: "waitlist", lastDay: LAST_DAY });
    expect(await intakeLinkState(db, token, new Date(NOW.getTime() + INTAKE_LINK_TTL_MS + 1))).toBe("waitlisted");
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: false, state: "waitlisted" });
    expect((await intakeRows()).map((i) => ({ checkoutId: i.checkoutId, clientId: i.clientId }))).toEqual([{ checkoutId: row.id, clientId: null }]);
    expect(await scheduleRows()).toEqual([]);
  });

  it("is expired once the link's time is up with no intake sent", async () => {
    const { token } = await waitlisted();
    expect(await intakeLinkState(db, token, new Date(NOW.getTime() + INTAKE_LINK_TTL_MS + 1))).toBe("expired");
  });

  it("is never a payment link: an ordinary link says nothing of the waitlist", async () => {
    const { token } = await checkout();
    expect(await intakeLink(db, token, NOW)).toEqual({ state: "confirming", payment: null, lastDay: null });
  });
});

describe("what the form says about the payment", () => {
  it("says a bank payment is on its way, then that it went through, and the day the link stops working", async () => {
    const { row, token } = await checkout({ intakeTokenAt: NOW });
    await settling(row);
    expect(await intakeLink(db, token, NOW)).toEqual({ state: "form", payment: "settling", lastDay: LAST_DAY });
    expect(await handleStripeEvent(db, event(row, "checkout.session.async_payment_succeeded", "paid"), fakeStripe, NOW)).toBe("paid");
    expect(await intakeLink(db, token, NOW)).toEqual({ state: "form", payment: "paid", lastDay: LAST_DAY });
  });

  it("gives that day by the payer's own calendar", async () => {
    // 3 AM UTC on 20 November 14 days later: still the 19th in New York, the 20th in Tokyo.
    const intakeTokenAt = new Date("2026-11-06T03:00:00Z");
    for (const [timezone, day] of [["America/New_York", "November 19"], ["Asia/Tokyo", "November 20"]]) {
      const { token } = await checkout({ status: "waitlist", stripeSessionId: null, waitlistedAt: NOW, intakeTokenAt, timezone, email: `${day.replace(" ", "")}@example.com` });
      expect((await intakeLink(db, token, intakeTokenAt)).lastDay, timezone).toBe(day);
    }
  });

  it("says nothing for a link nobody has", async () => {
    expect(await intakeLink(db, "nope", NOW)).toEqual({ state: "invalid", payment: null, lastDay: null });
  });
});

describe("repeat buyers", () => {
  it("skip the form when already at plan in progress or active", async () => {
    for (const status of ["plan_in_progress", "active"] as const) {
      await db.delete(schema.clients);
      await client(status, "AVERY@example.com");
      const { token } = await checkout({ status: "pending" });
      expect(await intakeLinkState(db, token), status).toBe("repeat");
      expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: false, state: "repeat" });
    }
    expect(await intakeRows()).toHaveLength(0);
  });

  it("skip it with an intake on file, whatever the stage", async () => {
    const first = await checkout();
    expect(await paid(first.row)).toBe("paid");
    expect(await submitIntake(db, first.token, ANSWERS, NOW)).toEqual({ ok: true });
    // The webhook made the client just now; date it before the next checkout.
    await db.update(schema.clients).set({ createdAt: new Date(NOW.getTime() - 86_400_000) });
    const again = await checkout({ email: "Avery@Example.com", status: "pending" });
    expect(await intakeLinkState(db, again.token)).toBe("repeat");
  });

  it("get the form again when lapsed or archived, or when their client was made for this checkout", async () => {
    await client("lapsed");
    await client("archived");
    const { row, token } = await checkout({ status: "pending" });
    expect(await intakeLinkState(db, token)).toBe("form");
    // With no client left, the webhook makes one for this checkout; the coach moving it on before the form is sent
    // changes nothing.
    await db.delete(schema.clients);
    expect(await paid(row)).toBe("paid");
    await db.update(schema.clients).set({ status: "plan_in_progress" });
    expect(await intakeLinkState(db, token)).toBe("form");
  });
});

describe("whether the payer is asked for the intake", () => {
  /** An older paid checkout of the client's with its intake on file. */
  async function oldIntake(clientId: string) {
    const { row } = await checkout({ status: "paid", clientId, createdAt: new Date(NOW.getTime() - 90 * 86_400_000) });
    await db.insert(schema.intakes).values({ checkoutId: row.id, clientId, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: WAIVER.sha256, signedName: "Avery Test", signedAt: NOW });
  }
  const neededOf = async (id: string) => (await db.select({ v: schema.checkouts.intakeNeeded }).from(schema.checkouts).where(eq(schema.checkouts.id, id)))[0].v;

  it("is decided when paid, so a lapsed client coming back keeps the form after the coach moves them to Paid", async () => {
    const c = await client("lapsed");
    await oldIntake(c.id);
    const { row, token } = await checkout();
    expect(await neededOf(row.id)).toBeNull();
    expect(await paid(row)).toBe("paid");
    expect(await neededOf(row.id)).toBe(true);
    await db.update(schema.clients).set({ status: "paid" }).where(eq(schema.clients.id, c.id));
    expect(await intakeLinkState(db, token)).toBe("form");
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(true);
  });

  it("is decided when paid, so a client moved to plan in progress before the form still gets it", async () => {
    const c = await client("approved");
    const { row, token } = await checkout();
    expect(await paid(row)).toBe("paid");
    await db.update(schema.clients).set({ status: "plan_in_progress" }).where(eq(schema.clients.id, c.id));
    expect(await intakeLinkState(db, token)).toBe("form");
    expect(await getIntakePanel(db, c.id, NOW)).toMatchObject({ intake: null, canMakeLink: true });
    expect(await submitIntake(db, token, ANSWERS, NOW)).toEqual({ ok: true });
  });

  it("keeps the decision made when a bank payment started settling once it is paid", async () => {
    const c = await client("lapsed");
    await oldIntake(c.id);
    const { row, token } = await checkout();
    expect(await settling(row)).toBe("pending");
    expect(await neededOf(row.id)).toBe(true);
    await db.update(schema.clients).set({ status: "active" }).where(eq(schema.clients.id, c.id));
    expect(await intakeLinkState(db, token)).toBe("form");
    expect(await handleStripeEvent(db, event(row, "checkout.session.async_payment_succeeded", "paid"), fakeStripe, NOW)).toBe("paid");
    expect(await neededOf(row.id)).toBe(true);
    expect(await intakeLinkState(db, token)).toBe("form");
  });

  it("stays skipped for a repeat buyer whom the coach later moves to lapsed", async () => {
    const c = await client("active");
    const { row, token } = await checkout();
    expect(await paid(row)).toBe("paid");
    expect(await neededOf(row.id)).toBe(false);
    await db.update(schema.clients).set({ status: "lapsed" }).where(eq(schema.clients.id, c.id));
    expect(await intakeLinkState(db, token)).toBe("repeat");
  });
});

describe("waiver versions", () => {
  it("keeps the current waiver's text by its version", () => {
    expect(waiverTextFor(WAIVER.version)).toBe(WAIVER.text);
    expect(waiverTextFor(99)).toBeNull();
  });
});
