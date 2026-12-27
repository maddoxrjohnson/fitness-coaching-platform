import { drizzle } from "drizzle-orm/pglite";
import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { applyMigrations } from "../db/migrate-sql";
import { testPg } from "../db/test-pg";
import type { Db } from "../db/types";
import type { StripeCalls } from "./billing/event-types";
import { cronPurge, type CronPurgeInput } from "./cron-purge";

// Fictional people only: example.com addresses and 555 numbers. A made-up secret; no request leaves the process.
const NOW = new Date("2026-11-15T09:00:00Z");
const DAY = 86_400_000;
const SECRET = "test-cron-secret-not-real";

let pg: ReturnType<typeof testPg>;
let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db as unknown as Db);

const stripe: StripeCalls = { retrieveSubscription: vi.fn(async () => null), cancelSubscription: vi.fn(), setTrialEnd: vi.fn() };

beforeAll(async () => {
  pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  getDb.mockClear();
  for (const t of [schema.checkouts, schema.applications, schema.questions, schema.stripeEvents, schema.auditLog]) await db.delete(t);
});

afterEach(() => vi.restoreAllMocks());

const run = (over: Partial<CronPurgeInput> = {}) =>
  cronPurge({ secret: SECRET, authorization: `Bearer ${SECRET}`, isDemo: false, coachOnly: false, getDb, stripe, now: NOW, ...over });

async function seed() {
  const person = { email: "casey@example.com", phone: "(555) 555-0100", timezone: "UTC" };
  await db.insert(schema.applications).values([
    { ...person, name: "Old", goal: "Stronger", experience: "Some", trainingDays: 3, createdAt: new Date(NOW.getTime() - 400 * DAY) },
    { ...person, name: "New", goal: "Stronger", experience: "Some", trainingDays: 3, createdAt: new Date(NOW.getTime() - 10 * DAY) },
  ]);
  const checkout = { ...person, name: "Casey", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD" };
  await db.insert(schema.checkouts).values([
    { ...checkout, createdAt: new Date(NOW.getTime() - 3 * DAY) },
    { ...checkout, createdAt: new Date(NOW.getTime() - 40 * DAY), status: "pending", stripeSessionId: "cs_p" },
    { ...checkout, createdAt: new Date(NOW.getTime() - DAY) },
    { ...checkout, createdAt: new Date(NOW.getTime() - 90 * DAY), status: "paid", stripeSessionId: "cs_paid" },
  ]);
  // Waitlist entries: one whose intake never came, one over 12 months on the waitlist, one recent with its intake.
  const at = (days: number) => new Date(NOW.getTime() - days * DAY);
  const waiting = await db
    .insert(schema.checkouts)
    .values([
      { ...checkout, name: "Unstarted", status: "waitlist", waitlistedAt: at(3), createdAt: at(3) },
      { ...checkout, name: "Old waitlist", status: "waitlist", waitlistedAt: at(400), createdAt: at(400) },
      { ...checkout, name: "New waitlist", status: "waitlist", waitlistedAt: at(10), createdAt: at(10) },
    ])
    .returning({ id: schema.checkouts.id });
  const intake = { formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: "Casey", signedAt: NOW };
  await db.insert(schema.intakes).values([{ ...intake, checkoutId: waiting[1].id }, { ...intake, checkoutId: waiting[2].id }]);
  const asker = { email: "casey@example.com", body: "A question?" };
  await db.insert(schema.questions).values([
    { ...asker, name: "Old question", createdAt: new Date(NOW.getTime() - 400 * DAY), answeredAt: new Date(NOW.getTime() - 399 * DAY) },
    { ...asker, name: "Old unanswered", createdAt: new Date(NOW.getTime() - 370 * DAY) },
    { ...asker, name: "New question", createdAt: new Date(NOW.getTime() - 300 * DAY) },
  ]);
}

describe("cronPurge", () => {
  it("is a 404 without a secret, with one too short, in the demo or on the coach-only copy, and touches nothing", async () => {
    await seed();
    for (const over of [{ secret: undefined }, { secret: "" }, { secret: "", authorization: "Bearer " }, { secret: "short-secret", authorization: "Bearer short-secret" }, { isDemo: true }, { coachOnly: true }]) {
      const res = await run(over);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(await db.select().from(schema.checkouts)).toHaveLength(7);
  });

  it("is a 401 for a missing or wrong header, and touches nothing", async () => {
    await seed();
    for (const authorization of [null, "", SECRET, `bearer ${SECRET}`, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`, "Bearer wrong"]) {
      expect((await run({ authorization })).status).toBe(401);
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(await db.select().from(schema.applications)).toHaveLength(2);
  });

  it("runs the four purges with the right header and answers counts only", async () => {
    await seed();
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ checkouts: 2, applications: 1, questions: 2, waitlist: 2, renewals: 0 });
    expect((await db.select().from(schema.applications)).map((a) => a.name)).toEqual(["New"]);
    expect((await db.select().from(schema.questions)).map((q) => q.name)).toEqual(["New question"]);
    expect((await db.select().from(schema.checkouts)).map((c) => c.status).sort()).toEqual(["open", "paid", "waitlist"]);
    expect((await db.select().from(schema.intakes)).map((i) => i.checkoutId)).toHaveLength(1);
    expect(await (await run()).json()).toEqual({ checkouts: 0, applications: 0, questions: 0, waitlist: 0, renewals: 0 });
  });

  it("logs only the error name and answers 500 when the database fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await run({ getDb: async () => { throw new TypeError("connect failed for casey@example.com"); } });
    expect(res.status).toBe(500);
    expect(log).toHaveBeenCalledWith("cron purge failed", { error: "TypeError" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("casey");
  });

  it("logs a string error code too, so a missing grant or a refused connection can be told apart", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The shape a real failure takes: drizzle wraps the driver's error, with the query and its parameters.
    const cause = Object.assign(new Error("permission denied for table applications"), { name: "PostgresError", code: "42501" });
    const err = new DrizzleQueryError("delete from checkouts where email = $1", ["casey@example.com"], cause);
    const res = await run({ getDb: async () => { throw err; } });
    expect(res.status).toBe(500);
    expect(log).toHaveBeenCalledWith("cron purge failed", { error: "PostgresError", code: "42501" });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/casey|permission denied|Failed query/);
  });

  /** Runs `body` with a database function or table renamed away, as a missing grant or migration would leave it. */
  async function without(what: string, name: string, body: () => Promise<void>) {
    await pg.exec(`alter ${what} rename to gone_${name}`);
    try {
      await body();
    } finally {
      await pg.exec(`alter ${what.replace(name, `gone_${name}`)} rename to ${name}`);
    }
  }
  const alerts = async () => (await db.select().from(schema.auditLog)).filter((r) => r.action === "site.failed").map((r) => r.meta);

  it("runs the other purges when one fails, answers null for it with a 500, and records it for the alerts once", async () => {
    await seed();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await without("function site_purge_checkouts(timestamptz, timestamptz)", "site_purge_checkouts", async () => {
      const res = await run();
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ checkouts: null, applications: 1, questions: 2, waitlist: 2, renewals: 0 });
      expect(log.mock.calls).toEqual([["cron purge failed", { purge: "checkouts", error: "PostgresError", code: "42883" }]]);
      expect(await alerts()).toEqual([{ what: "purge_checkouts", error: "PostgresError", code: "42883" }]);
      // A second run in the same six hours (check-site.sh, say) adds no second alert.
      expect((await run()).status).toBe(500);
      expect(await alerts()).toHaveLength(1);
    });
    expect((await db.select().from(schema.applications)).map((a) => a.name)).toEqual(["New"]);
    expect((await db.select().from(schema.questions)).map((q) => q.name)).toEqual(["New question"]);
  });

  it("records each of several that failed", async () => {
    await seed();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await without("function site_purge_questions(timestamptz)", "site_purge_questions", () =>
      without("function site_purge_waitlist(timestamptz, timestamptz)", "site_purge_waitlist", async () => {
        expect(await (await run()).json()).toEqual({ checkouts: 2, applications: 1, questions: null, waitlist: null, renewals: 0 });
      }),
    );
    expect((await alerts()).map((m) => (m as { what: string }).what)).toEqual(["purge_questions", "purge_waitlist"]);
  });

  it("tries each renewal still waiting, records a failure under its own kind, and tries again the next day", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [c] = await db.insert(schema.clients).values({ displayName: "Casey", email: "casey@example.com", timezone: "UTC", status: "paid", paidThrough: "2026-12-10" }).returning();
    try {
      for (const n of [1, 2]) {
        const paidAt = new Date(NOW.getTime() - (5 - n) * DAY);
        await db.insert(schema.checkouts).values({ name: "Casey", email: "casey@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "monthly", months: 1, amountCents: 15000, currency: "USD", status: "paid", clientId: c.id, paidAt, stripeSessionId: `cs_r${n}`, stripeSubscriptionId: `sub_r${n}`, startsOn: "2026-11-20" });
        await db.insert(schema.payments).values({ clientId: c.id, stripeObjectId: `in_r${n}`, kind: "monthly", amountCents: 15000, currency: "USD", stripeSubscriptionId: `sub_r${n}`, paidAt, recordedAt: paidAt, paidThrough: "2026-12-10", months: 1, source: "checkout" });
      }
      const down = vi.fn(async (id: string) => {
        if (id === "sub_r1") throw Object.assign(new Error("down for casey@example.com"), { type: "StripeConnectionError" });
        return null;
      });
      const res = await run({ stripe: { ...stripe, retrieveSubscription: down } });
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ checkouts: 0, renewals: null });
      expect(down.mock.calls).toEqual([["sub_r1"], ["sub_r2"]]);
      expect(await alerts()).toEqual([{ what: "renewal_date", error: "StripeConnectionError" }]);
      // The one that failed is the only one left.
      expect(await (await run({ now: new Date(NOW.getTime() + DAY) })).json()).toMatchObject({ renewals: 1 });
    } finally {
      await db.delete(schema.payments);
      await db.delete(schema.checkouts);
      await db.delete(schema.clients);
    }
  });

  it("still answers, and says so in the log, when the failure cannot be recorded", async () => {
    await seed();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await without("function site_purge_questions(timestamptz)", "site_purge_questions", () =>
      without("table stripe_events", "stripe_events", async () => {
        const res = await run();
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ checkouts: 2, applications: 1, questions: null, waitlist: 2, renewals: 0 });
      }),
    );
    expect(log.mock.calls.map((c) => c[0])).toEqual(["cron purge failed", "cron purge failure not recorded"]);
    expect(await alerts()).toEqual([]);
  });

  it("tries every purge and answers 500 when the database is down, with nothing of the query in the log or the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cause = Object.assign(new Error("connect ECONNREFUSED casey@example.com"), { code: "ECONNREFUSED" });
    const fail = () => { throw new DrizzleQueryError("delete from checkouts where email = $1", ["casey@example.com"], cause); };
    const down = { transaction: async () => fail(), select: fail };
    const res = await run({ getDb: async () => down as unknown as Db });
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ checkouts: null, applications: null, questions: null, waitlist: null, renewals: null });
    const lines = ["checkouts", "applications", "questions", "waitlist", "renewals"].flatMap((purge) =>
      ["cron purge failed", "cron purge failure not recorded"].map((line) => [line, { purge, error: "Error", code: "ECONNREFUSED" }]),
    );
    expect(log.mock.calls).toEqual(lines);
    expect(body + JSON.stringify(log.mock.calls)).not.toMatch(/casey|Failed query|delete from/);
  });
});
