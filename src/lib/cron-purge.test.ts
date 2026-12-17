import { drizzle } from "drizzle-orm/pglite";
import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { applyMigrations } from "../db/migrate-sql";
import { testPg } from "../db/test-pg";
import type { Db } from "../db/types";
import { cronPurge, type CronPurgeInput } from "./cron-purge";

// Fictional people only: example.com addresses and 555 numbers. A made-up secret; no request leaves the process.
const NOW = new Date("2026-11-15T09:00:00Z");
const DAY = 86_400_000;
const SECRET = "test-cron-secret-not-real";

let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db as unknown as Db);

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  getDb.mockClear();
  for (const t of [schema.checkouts, schema.applications, schema.questions, schema.auditLog]) await db.delete(t);
});

afterEach(() => vi.restoreAllMocks());

const run = (over: Partial<CronPurgeInput> = {}) =>
  cronPurge({ secret: SECRET, authorization: `Bearer ${SECRET}`, isDemo: false, coachOnly: false, getDb, now: NOW, ...over });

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
    expect(await res.json()).toEqual({ checkouts: 2, applications: 1, questions: 2, waitlist: 2 });
    expect((await db.select().from(schema.applications)).map((a) => a.name)).toEqual(["New"]);
    expect((await db.select().from(schema.questions)).map((q) => q.name)).toEqual(["New question"]);
    expect((await db.select().from(schema.checkouts)).map((c) => c.status).sort()).toEqual(["open", "paid", "waitlist"]);
    expect((await db.select().from(schema.intakes)).map((i) => i.checkoutId)).toHaveLength(1);
    expect(await (await run()).json()).toEqual({ checkouts: 0, applications: 0, questions: 0, waitlist: 0 });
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
});
