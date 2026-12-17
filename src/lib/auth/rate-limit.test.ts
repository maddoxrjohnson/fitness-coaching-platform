import { createHmac } from "node:crypto";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { addressBlock, clientKey, createMemoryRateLimiter, createRateLimiter, hashClientKey } from "./rate-limit";
import { claimTotpStep, lastTotpStep } from "./totp-replay";

const MIN = 60 * 1000;
const SECRET = "test-secret-not-real-".repeat(2);

let db: Db;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema }) as unknown as Db;
});

beforeEach(async () => {
  await db.delete(schema.authThrottle);
  await db.delete(schema.authTotp);
});

function clock(start = Date.parse("2026-11-20T12:00:00Z")) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

async function fail(limiter: ReturnType<typeof createRateLimiter>, key: string, times: number) {
  const out = [];
  for (let i = 0; i < times; i++) out.push(await limiter.attempt(key));
  return out;
}

describe("rate limiter", () => {
  it("locks a key after 5 failures and unlocks when the window passes", async () => {
    const c = clock();
    const limiter = createRateLimiter(db, { now: c.now, secret: SECRET });
    expect(await fail(limiter, "a", 5)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(await limiter.attempt("a")).toBe("locked");
    expect(await limiter.attempt("b")).toBe("ok");
    c.advance(15 * MIN - 1);
    expect(await limiter.attempt("a")).toBe("locked");
    c.advance(1);
    expect(await limiter.attempt("a")).toBe("ok");
  });

  it("counts in fixed windows: a new window starts fresh", async () => {
    const c = clock();
    const limiter = createRateLimiter(db, { now: c.now, secret: SECRET });
    await fail(limiter, "a", 4);
    c.advance(10 * MIN);
    expect(await limiter.attempt("a")).toBe("ok");
    expect(await limiter.attempt("a")).toBe("locked");
    c.advance(5 * MIN); // the window that began with the first failure has ended
    expect(await fail(limiter, "a", 5)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(await limiter.attempt("a")).toBe("locked");
  });

  it("clears a key on reset", async () => {
    const limiter = createRateLimiter(db, { now: clock().now, secret: SECRET });
    await fail(limiter, "a", 5);
    await limiter.reset("a");
    expect(await limiter.attempt("a")).toBe("ok");
  });

  it("reports pressure at the global cap without locking anyone out", async () => {
    const c = clock();
    const limiter = createRateLimiter(db, { now: c.now, secret: SECRET });
    for (let i = 0; i < 49; i++) expect(await limiter.attempt(`client-${i}`)).toBe("ok");
    expect(await limiter.attempt("client-49")).toBe("pressure");
    expect(await limiter.attempt("someone-new")).toBe("pressure");
    c.advance(15 * MIN);
    expect(await limiter.attempt("someone-new")).toBe("ok");
  });

  it("does not count a locked attempt toward the global cap", async () => {
    const limiter = createRateLimiter(db, { now: clock().now, global: 6, secret: SECRET });
    await fail(limiter, "a", 5);
    expect(await fail(limiter, "a", 3)).toEqual(["locked", "locked", "locked"]);
    expect(await limiter.attempt("b")).toBe("pressure"); // 6th counted failure, not 9th
  });

  it("gives a reset key's attempts back to the global count", async () => {
    const limiter = createRateLimiter(db, { now: clock().now, global: 3, secret: SECRET });
    await fail(limiter, "a", 2);
    expect(await limiter.attempt("b")).toBe("pressure");
    await limiter.reset("a");
    expect(await limiter.attempt("c")).toBe("ok");
  });

  it("shares failures between limiters on one database, as separate server instances would", async () => {
    const c = clock();
    const one = createRateLimiter(db, { now: c.now, secret: SECRET });
    const two = createRateLimiter(db, { now: c.now, secret: SECRET });
    await fail(one, "a", 3);
    await fail(two, "a", 2);
    expect(await one.attempt("a")).toBe("locked");
    expect(await two.attempt("a")).toBe("locked");
    await two.reset("a");
    expect(await one.attempt("a")).toBe("ok");
  });

  it("lets no more than 5 of a concurrent burst from one key through", async () => {
    const c = clock();
    const limiters = [createRateLimiter(db, { now: c.now, secret: SECRET }), createRateLimiter(db, { now: c.now, secret: SECRET })];
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => limiters[i % 2].attempt("a")));
    expect(results.filter((r) => r === "ok")).toHaveLength(5);
    expect(results.filter((r) => r === "locked")).toHaveLength(5);
  });

  it("stores an HMAC of the client key, never the address", async () => {
    const limiter = createRateLimiter(db, { now: clock().now, secret: SECRET });
    await limiter.attempt("203.0.113.7");
    const keys = (await db.select({ key: schema.authThrottle.key }).from(schema.authThrottle)).map((r) => r.key).sort();
    expect(keys).toEqual(["global", hashClientKey("203.0.113.7", SECRET)].sort());
    expect(keys.join()).not.toContain("203.0.113.7");
    expect(hashClientKey("203.0.113.7", SECRET)).not.toBe(hashClientKey("203.0.113.7", `${SECRET}-other`));
    // Labelled, so it never equals a plain HMAC of the same text with the session secret.
    expect(hashClientKey("203.0.113.7", SECRET)).not.toBe(`k:${createHmac("sha256", SECRET).update("203.0.113.7").digest("hex")}`);
    expect(hashClientKey("203.0.113.7", SECRET)).toMatch(/^k:[0-9a-f]{64}$/);
  });

  it("prunes rows whose window has ended", async () => {
    const c = clock();
    const limiter = createRateLimiter(db, { now: c.now, secret: SECRET });
    for (let i = 0; i < 5; i++) await limiter.attempt(`old-${i}`);
    c.advance(15 * MIN);
    await limiter.attempt("new");
    const keys = (await db.select({ key: schema.authThrottle.key }).from(schema.authThrottle)).map((r) => r.key);
    expect(keys.sort()).toEqual(["global", hashClientKey("new", SECRET)].sort());
  });

  it("keys on x-real-ip, then the last forwarded hop, never the client-supplied first", () => {
    const h = (o: Record<string, string>) => ({ get: (n: string) => o[n] ?? null });
    expect(clientKey(h({ "x-real-ip": " 198.51.100.2 ", "x-forwarded-for": "1.1.1.1" }))).toBe("198.51.100.2");
    expect(clientKey(h({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientKey(h({ "x-forwarded-for": "" }))).toBe("unknown");
    expect(clientKey(h({}))).toBe("unknown");
  });
});

describe("in-memory rate limiter (checkout)", () => {
  it("locks a key after 5 failures and unlocks when the window passes", () => {
    const c = clock();
    const limiter = createMemoryRateLimiter({ now: c.now });
    for (let i = 0; i < 4; i++) limiter.recordFailure("a");
    expect(limiter.isLocked("a")).toBe(false);
    limiter.recordFailure("a");
    expect(limiter.isLocked("a")).toBe(true);
    expect(limiter.isLocked("b")).toBe(false);
    c.advance(15 * MIN - 1);
    expect(limiter.isLocked("a")).toBe(true);
    c.advance(1);
    expect(limiter.isLocked("a")).toBe(false);
  });

  it("counts failures in a sliding window", () => {
    const c = clock();
    const limiter = createMemoryRateLimiter({ now: c.now });
    for (let i = 0; i < 4; i++) limiter.recordFailure("a");
    c.advance(10 * MIN);
    limiter.recordFailure("a");
    expect(limiter.isLocked("a")).toBe(true);
    c.advance(5 * MIN);
    expect(limiter.isLocked("a")).toBe(false); // the first four have aged out
  });

  it("clears a key on reset", () => {
    const limiter = createMemoryRateLimiter({ now: clock().now });
    for (let i = 0; i < 5; i++) limiter.recordFailure("a");
    limiter.reset("a");
    expect(limiter.isLocked("a")).toBe(false);
  });

  it("holds at most maxKeys, forgetting the key whose last attempt is oldest", () => {
    const c = clock();
    const limiter = createMemoryRateLimiter({ now: c.now, perKey: 1, maxKeys: 3 });
    for (const k of ["a", "b", "c"]) {
      limiter.recordFailure(k);
      c.advance(1);
    }
    limiter.recordFailure("a"); // a's last attempt is now the newest
    c.advance(1);
    limiter.recordFailure("d");
    expect(["a", "b", "c", "d"].map((k) => limiter.isLocked(k))).toEqual([true, false, true, true]);
  });

  it("keeps a key's lock while older keys age out around it", () => {
    const c = clock();
    const limiter = createMemoryRateLimiter({ now: c.now, perKey: 2 });
    limiter.recordFailure("old");
    c.advance(10 * MIN);
    limiter.recordFailure("a");
    limiter.recordFailure("a");
    c.advance(5 * MIN); // "old" has aged out, "a" has not
    expect(limiter.isLocked("old")).toBe(false);
    expect(limiter.isLocked("a")).toBe(true);
    c.advance(10 * MIN);
    expect(limiter.isLocked("a")).toBe(false);
  });
});

describe("addressBlock", () => {
  it("keeps IPv4 addresses and other keys as they are", () => {
    expect(addressBlock("203.0.113.7")).toBe("203.0.113.7");
    expect(addressBlock("unknown")).toBe("unknown");
  });

  it("takes an IPv6 address to its /64, however it is written", () => {
    for (const a of ["2001:db8:1:2::a", "2001:0db8:0001:0002:ffff:0:0:b", "[2001:db8:1:2::1]", "2001:DB8:1:2::1%eth0"]) {
      expect(addressBlock(a), a).toBe("2001:db8:1:2::/64");
    }
    expect(addressBlock("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(addressBlock("::1")).toBe("0:0:0:0::/64");
    expect(addressBlock("2001:db8:1:3::a")).not.toBe(addressBlock("2001:db8:1:2::a"));
  });

  it("takes an IPv4-mapped address to its IPv4 address", () => {
    for (const a of ["::ffff:203.0.113.7", "::FFFF:cb00:7107", "0:0:0:0:0:ffff:203.0.113.7"]) expect(addressBlock(a), a).toBe("203.0.113.7");
  });

  it("keeps a key that does not parse as it is", () => {
    for (const k of ["1::2::3", "1:::2", "2001:db8:1:2:3:4:5", "2001:db8:zz:2::1", "1:2:3:4:5:6:7:8:9"]) expect(addressBlock(k), k).toBe(k);
  });
});

describe("TOTP replay guard", () => {
  it("accepts a step once, on any instance", async () => {
    expect(await lastTotpStep(db)).toBe(-1);
    expect(await claimTotpStep(db, 1000)).toBe(true);
    expect(await lastTotpStep(db)).toBe(1000);
    expect(await claimTotpStep(db, 1000)).toBe(false);
  });

  it("refuses a stale or lower step and keeps the later one", async () => {
    expect(await claimTotpStep(db, 1000)).toBe(true);
    expect(await claimTotpStep(db, 999)).toBe(false);
    expect(await lastTotpStep(db)).toBe(1000);
    expect(await claimTotpStep(db, 1001)).toBe(true);
  });

  it("lets only one of two concurrent claims of a step win", async () => {
    const results = await Promise.all([claimTotpStep(db, 2000), claimTotpStep(db, 2000)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
