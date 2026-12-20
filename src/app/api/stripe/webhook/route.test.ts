import { drizzle } from "drizzle-orm/pglite";
import Stripe from "stripe";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../../../db/schema";
import { applyMigrations } from "../../../../db/migrate-sql";
import { testPg } from "../../../../db/test-pg";

// A made-up signing secret for these tests; no request leaves the process.
const SECRET = "whsec_test_only_not_a_real_secret";

let db: ReturnType<typeof drizzle<typeof schema>>;
let failing = false;
vi.mock("@/db/client", () => ({
  getDb: async () => {
    if (failing) throw new Error("database down");
    return db;
  },
}));

// Work left for after the response (reportSiteFailure), run by `reported`.
const afterQueue: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void afterQueue.push(fn) }));
/** Runs what was left for after the response, then the site failures on record. */
async function reported() {
  for (const fn of afterQueue.splice(0)) await fn();
  return (await db.select().from(schema.auditLog)).filter((a) => a.action === "site.failed").map((a) => a.meta);
}

const { POST } = await import("./route");

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  failing = false;
  afterQueue.length = 0;
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  await db.delete(schema.stripeEvents);
  await db.delete(schema.auditLog);
});

const payload = (id: string) => JSON.stringify({ id, object: "event", type: "charge.succeeded", data: { object: { id: "ch_test" } } });

function post(body: string, signature?: string): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== undefined) headers.set("stripe-signature", signature);
  return new Request("http://localhost/api/stripe/webhook", { method: "POST", body, headers });
}

describe("POST /api/stripe/webhook", () => {
  it("accepts a correctly signed event and records it", async () => {
    const body = payload("evt_route_ok");
    const res = await POST(post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET })));
    expect(res.status).toBe(200);
    expect(await db.select().from(schema.stripeEvents)).toEqual([expect.objectContaining({ id: "evt_route_ok" })]);
  });

  it("answers 503 without a signing secret, before reading the body", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const body = payload("evt_route_unset");
    // Signed with some secret, as a real event would be: still refused, as nothing here could check it.
    const req = post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }));
    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(req.bodyUsed).toBe(false);
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
    expect(await reported()).toEqual([{ what: "webhook", error: "NotConfiguredError" }]);
  });

  it("answers 503 in demo mode, even with a secret and a valid signature, before reading the body", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const body = payload("evt_route_demo");
    const req = post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }));
    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(req.bodyUsed).toBe(false);
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
  });

  it("answers 400 to a missing or wrong signature and records nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const body = payload("evt_route_bad");
    expect((await POST(post(body))).status).toBe(400);
    expect((await POST(post(body, "t=1,v1=deadbeef"))).status).toBe(400);
    const wrongSecret = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_some_other_secret" });
    expect((await POST(post(body, wrongSecret))).status).toBe(400);
    // Signed for a different body.
    const other = Stripe.webhooks.generateTestHeaderString({ payload: payload("evt_other"), secret: SECRET });
    expect((await POST(post(body, other))).status).toBe(400);
    expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
    expect(warn.mock.calls).toEqual(Array(3).fill(["stripe webhook refused: bad signature"]));
    warn.mockRestore();
    expect(await reported()).toEqual([]);
  });

  it("answers 500 and logs a failure when handling fails, however new the event, so Stripe retries", async () => {
    failing = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      // Made just now: only an event waiting for its checkout may be left out of the failure log while it is new.
      const body = JSON.stringify({ ...JSON.parse(payload("evt_route_fail")), created: Math.floor(Date.now() / 1000) });
      const res = await POST(post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET })));
      expect(res.status).toBe(500);
      // Never the message ("database down").
      expect(errors.mock.calls).toEqual([["stripe webhook failed", { id: "evt_route_fail", type: "charge.succeeded", error: "Error" }]]);
      expect(infos).not.toHaveBeenCalled();
      // The database is what failed, so the failure cannot be recorded: logged, never thrown.
      expect(await reported()).toEqual([]);
      expect(errors.mock.calls[1]).toEqual(["site failure not recorded", { what: "webhook", error: "Error" }]);
    } finally {
      errors.mockRestore();
      infos.mockRestore();
    }
  });

  it("answers 409 without a failure log while an event waits for its checkout, and 500 with one after an hour", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const infos = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const [row] = await db
        .insert(schema.checkouts)
        .values({ name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", plan: "monthly", months: 1, amountCents: 15000, currency: "USD", stripeSessionId: "cs_test_route_wait" })
        .returning();
      const send = (id: string, ageMs: number) => {
        const body = JSON.stringify({
          id,
          object: "event",
          type: "customer.subscription.updated",
          created: Math.floor((Date.now() - ageMs) / 1000),
          data: { object: { id: "sub_routewait", object: "subscription", customer: "cus_routewait", status: "active", cancel_at_period_end: false, metadata: { checkoutId: row.id }, items: { data: [] } } },
        });
        return POST(post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET })));
      };
      expect((await send("evt_route_wait", 55 * 60_000)).status).toBe(409);
      expect(await reported()).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
      expect(infos.mock.calls).toEqual([["stripe webhook waiting for its checkout, Stripe will retry", { id: "evt_route_wait", type: "customer.subscription.updated" }]]);

      expect((await send("evt_route_stuck", 65 * 60_000)).status).toBe(500);
      expect(errors.mock.calls).toEqual([["stripe webhook failed", { id: "evt_route_stuck", type: "customer.subscription.updated", error: "CheckoutNotRecordedError" }]]);
      expect(infos).toHaveBeenCalledTimes(1);
      expect(await reported()).toEqual([{ what: "webhook", error: "CheckoutNotRecordedError" }]);
      await db.delete(schema.stripeEvents);
      // Neither is recorded, so the next delivery is handled afresh.
      expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
    } finally {
      errors.mockRestore();
      infos.mockRestore();
      await db.delete(schema.checkouts);
    }
  });

  it("answers 200 to a paid session whose checkout is gone, every time, recording it once; 200 to one not made by our site", async () => {
    vi.stubEnv("SITE_URL", "https://site.example");
    const paid = (id: string, ref: string | null, successUrl = "https://site.example/intake?t=tok") =>
      JSON.stringify({
        id,
        object: "event",
        type: "checkout.session.completed",
        created: 1_795_000_000,
        data: { object: { id: `cs_test_${id}`, object: "checkout.session", client_reference_id: ref, payment_status: "paid", mode: "payment", success_url: successUrl } },
      });
    const sign = (body: string) => Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });
    // The purged checkout's reference, delivered twice (Stripe retries the same event id).
    const ref = "11111111-2222-4333-8444-555555555555";
    const lost = paid("evt_route_lost", ref);
    expect((await POST(post(lost, sign(lost)))).status).toBe(200);
    expect((await POST(post(lost, sign(lost)))).status).toBe(200);
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toEqual(["checkout.lost"]);
    // Not ours: a reference in another format, another site's return link, a return link that is not the intake.
    for (const body of [paid("evt_route_foreign", "order-17"), paid("evt_route_dev", ref, "https://dev.site.example/intake?t=tok"), paid("evt_route_thanks", ref, "https://site.example/thanks")]) {
      expect((await POST(post(body, sign(body)))).status).toBe(200);
    }
    expect(await db.select().from(schema.auditLog)).toHaveLength(1);
    vi.stubEnv("SITE_URL", "");
  });

  it("answers 404 on the coach-only copy, before reading the body", async () => {
    vi.stubEnv("COACH_ONLY", "1");
    try {
      const body = payload("evt_route_coach_only");
      const req = post(body, Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }));
      const res = await POST(req);
      expect(res.status).toBe(404);
      expect(req.bodyUsed).toBe(false);
      expect(await db.select().from(schema.stripeEvents)).toHaveLength(0);
    } finally {
      vi.stubEnv("COACH_ONLY", "");
    }
  });
});
