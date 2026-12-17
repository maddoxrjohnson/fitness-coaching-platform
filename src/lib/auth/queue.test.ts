import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { createSignInQueue } from "./queue";
import { createRateLimiter, hashClientKey } from "./rate-limit";
import { WRONG_CODE_QUIET_MS, forgetWrongCodeBelowAlert, getWrongCode, recordWrongCode } from "./wrong-code";

const pg = testPg();
const db = drizzle(pg, { schema }) as unknown as Db;

beforeAll(async () => {
  await applyMigrations((s) => pg.exec(s));
});
beforeEach(async () => {
  await db.delete(schema.authThrottle);
  await db.delete(schema.coachSettings);
});
afterAll(async () => {
  await pg.close();
});

describe("sign-in queue", () => {
  it("gives concurrent claims slots a second apart and refuses beyond ten seconds", async () => {
    const queue = createSignInQueue(db);
    const waits = await Promise.all(Array.from({ length: 15 }, () => queue.claim()));
    const granted = waits.filter((w): w is number => w !== null).sort((a, b) => a - b);
    expect(granted).toHaveLength(11);
    expect(waits.filter((w) => w === null)).toHaveLength(4);
    granted.forEach((w, k) => {
      expect(w).toBeGreaterThan(k * 1000 - 500);
      expect(w).toBeLessThanOrEqual(k * 1000);
    });
  });

  it("does not move the queue further out on a refused claim", async () => {
    const queue = createSignInQueue(db, { spacingMs: 1000, maxWaitMs: 2000 });
    for (let i = 0; i < 3; i++) expect(await queue.claim()).not.toBeNull();
    const [before] = await db.select().from(schema.authThrottle);
    for (let i = 0; i < 5; i++) expect(await queue.claim()).toBeNull();
    const [after] = await db.select().from(schema.authThrottle);
    expect(after.windowStart).toEqual(before.windowStart);
  });

  it("lets the first claim after a quiet spell go at once", async () => {
    // Seeded slots, not sleeps, so a slow runner cannot turn a busy queue into a quiet one.
    const queue = createSignInQueue(db, { spacingMs: 1000, maxWaitMs: 10_000 });
    await db.execute(sql`insert into auth_throttle (key, failures, window_start) values ('slot', 0, now() - interval '1 minute')`);
    expect(await queue.claim()).toBe(0);
    await db.execute(sql`update auth_throttle set window_start = now() + interval '5 seconds' where key = 'slot'`);
    expect(await queue.claim()).toBeGreaterThan(4000);
  });

  it("leaves the slot row alone in the throttle's other rows", async () => {
    await createSignInQueue(db).claim();
    const limiter = createRateLimiter(db, { secret: "x".repeat(40) });
    expect(await limiter.attempt("203.0.113.7")).toBe("ok");
    expect(await limiter.refund("203.0.113.7")).toBe(true);
    expect(await limiter.refund("203.0.113.7")).toBe(false); // one attempt counted, one taken back
    const rows = await db.select().from(schema.authThrottle);
    expect(rows.find((r) => r.key === hashClientKey("203.0.113.7", "x".repeat(40)))?.failures).toBe(0);
    expect(rows.find((r) => r.key === "global")?.failures).toBe(1); // the global count keeps it
    expect(rows.some((r) => r.key === "slot")).toBe(true);
  });
});

describe("refund", () => {
  it("takes nothing back once the key's window has restarted since the attempt was counted", async () => {
    const secret = "x".repeat(40);
    const limiter = createRateLimiter(db, { secret });
    expect(await limiter.attempt("203.0.113.7")).toBe("ok");
    // Another instance's attempt after the window ended started a new one.
    await db.execute(sql`update auth_throttle set failures = 1, window_start = now() + interval '1 second' where key = ${hashClientKey("203.0.113.7", secret)}`);
    expect(await limiter.refund("203.0.113.7")).toBe(false);
    const rows = await db.select().from(schema.authThrottle);
    expect(rows.find((r) => r.key === hashClientKey("203.0.113.7", secret))?.failures).toBe(1);
  });

  it("never takes back an attempt this limiter did not count", async () => {
    const limiter = createRateLimiter(db, { secret: "x".repeat(40) });
    expect(await limiter.refund("203.0.113.7")).toBe(false);
  });
});

describe("wrong-code counter", () => {
  const t0 = new Date("2026-11-23T15:00:00Z");

  it("counts an episode, and starts a new one after a quiet day", async () => {
    await recordWrongCode(db, t0);
    await recordWrongCode(db, new Date(t0.getTime() + 60_000));
    expect(await getWrongCode(db)).toEqual({ count: 2, since: t0.toISOString(), lastAt: new Date(t0.getTime() + 60_000).toISOString() });
    const later = new Date(t0.getTime() + 60_000 + WRONG_CODE_QUIET_MS + 1);
    await recordWrongCode(db, later);
    expect(await getWrongCode(db)).toEqual({ count: 1, since: later.toISOString(), lastAt: later.toISOString() });
  });

  it("counts concurrent attempts each once", async () => {
    await Promise.all(Array.from({ length: 10 }, () => recordWrongCode(db, t0)));
    expect((await getWrongCode(db))?.count).toBe(10);
  });

  it("starts again from a malformed stored value", async () => {
    await db.insert(schema.coachSettings).values({ key: "wrong_code", value: "nonsense" });
    await recordWrongCode(db, t0);
    expect((await getWrongCode(db))?.count).toBe(1);
  });

  it("is forgotten by a sign-in only while below the alert threshold", async () => {
    await recordWrongCode(db, t0);
    await forgetWrongCodeBelowAlert(db);
    expect(await getWrongCode(db)).toBeNull();
    for (let i = 0; i < 3; i++) await recordWrongCode(db, t0);
    await forgetWrongCodeBelowAlert(db);
    expect((await getWrongCode(db))?.count).toBe(3);
    // Nothing else in coach_settings is touched.
    await db.execute(sql`insert into coach_settings (key, value) values ('session', '{"epoch": 2}'::jsonb)`);
    await forgetWrongCodeBelowAlert(db);
    expect((await db.select().from(schema.coachSettings)).map((r) => r.key).sort()).toEqual(["session", "wrong_code"]);
  });
});
