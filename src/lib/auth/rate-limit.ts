import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { authThrottle } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * Failed sign-in limiter, kept in Postgres so every server instance shares it. Each client key gets `perKey`
 * attempts per fixed window, which locks that key until the window ends. All keys together also count toward
 * `global`; reaching it does not lock anyone out (that would let a stranger lock the coach out) but reports
 * pressure, so the caller can slow every attempt down.
 *
 * Callers count an attempt BEFORE the slow credential check and release it on success, so a burst of concurrent
 * requests cannot all pass the lock check before any failure is counted. The check and the count are one
 * upsert, which Postgres serializes per row, so this holds across instances too.
 *
 * Keys are stored as an HMAC of the client key (keyed with AUTH_SECRET), so the table holds no IP addresses.
 */
export type Attempt = "ok" | "pressure" | "locked";

export type RateLimiter = {
  /** Counts an attempt for this key, unless the key is locked. "pressure" means it counted and the global cap is reached. */
  attempt(key: string): Promise<Attempt>;
  /** Forgets a key's attempts, and their share of the global count when they fall in its current window. */
  reset(key: string): Promise<void>;
  /**
   * Takes back the attempt this limiter last counted for `key`, for an attempt refused before anything was checked (a
   * full sign-in queue), so retrying while the queue is full does not lock the coach's own address. Each key gets
   * `refundsPerKey` of these per window (kept in a row of its own); past that, a refusal stays counted, so an address
   * polling a full queue locks as usual. Only in the window the attempt was counted in; the global count keeps it.
   * True when the attempt was taken back.
   */
  refund(key: string): Promise<boolean>;
};

const GLOBAL = "global";
const PRUNE_BATCH = 50;

/**
 * The stored form of a client key: an HMAC with the session secret. The label keeps it from ever equalling a session
 * signature made with the same secret.
 */
export function hashClientKey(key: string, secret: string): string {
  return `k:${createHmac("sha256", secret).update(`auth-throttle\0${key}`).digest("hex")}`;
}

/** The row counting a key's refunded refusals: the same HMAC under another prefix. */
const refundKey = (hashed: string) => `r:${hashed.slice(2)}`;

export function createRateLimiter(
  db: Db,
  {
    perKey = 5,
    global = 50,
    refundsPerKey = 20,
    windowMs = 15 * 60 * 1000,
    now = Date.now,
    secret,
  }: { perKey?: number; global?: number; refundsPerKey?: number; windowMs?: number; now?: () => number; secret: string },
): RateLimiter {
  /** The window each key's last counted attempt fell in, for `refund`. */
  const counted = new Map<string, Date>();

  /**
   * One atomic count for a row: a new window when the stored one has ended, otherwise +1 while below `cap`. Returns
   * the count and the row's window, or null when the cap was reached.
   */
  async function bump(key: string, cap: number | null): Promise<{ failures: number; windowStart: Date } | null> {
    const t = now();
    const at = new Date(t).toISOString();
    const ended = sql`${authThrottle.windowStart} <= ${new Date(t - windowMs).toISOString()}::timestamptz`;
    const rows = await db
      .insert(authThrottle)
      .values({ key, failures: 1, windowStart: new Date(t) })
      .onConflictDoUpdate({
        target: authThrottle.key,
        set: {
          failures: sql`case when ${ended} then 1 else ${authThrottle.failures} + 1 end`,
          windowStart: sql`case when ${ended} then ${at}::timestamptz else ${authThrottle.windowStart} end`,
        },
        setWhere: cap === null ? undefined : sql`${ended} or ${authThrottle.failures} < ${cap}`,
      })
      .returning({ failures: authThrottle.failures, windowStart: authThrottle.windowStart });
    return rows[0] ?? null;
  }

  // Ended windows count as nothing, so their rows can go; a bounded batch per attempt keeps the table small. The outer
  // check runs again on the row as it is now, so a row another instance has just restarted in a new window stays.
  async function prune() {
    const cutoff = new Date(now() - windowMs).toISOString();
    await db.execute(sql`
      delete from auth_throttle where window_start <= ${cutoff}::timestamptz and key in (
        select key from auth_throttle where window_start <= ${cutoff}::timestamptz limit ${PRUNE_BATCH}
        for update skip locked)`);
  }

  return {
    async attempt(key) {
      const hashed = hashClientKey(key, secret);
      const mine = await bump(hashed, perKey);
      if (mine === null) return "locked";
      counted.set(hashed, mine.windowStart);
      const all = await bump(GLOBAL, null);
      await prune();
      return (all?.failures ?? 0) >= global ? "pressure" : "ok";
    },
    async reset(key) {
      // The key's failures leave the global count only when its window began inside the global one; otherwise some
      // of them were counted in an earlier global window, and the count stays high (more pressure, never less).
      await db.execute(sql`
        with gone as (delete from auth_throttle where key = ${hashClientKey(key, secret)} returning failures, window_start)
        update auth_throttle g set failures = greatest(g.failures - gone.failures, 0)
        from gone where g.key = ${GLOBAL} and gone.window_start >= g.window_start`);
    },
    async refund(key) {
      const hashed = hashClientKey(key, secret);
      const windowStart = counted.get(hashed);
      if (!windowStart) return false;
      counted.delete(hashed);
      if ((await bump(refundKey(hashed), refundsPerKey)) === null) return false;
      // Not when the key's window has restarted since (by another instance's attempt): that count is a new one.
      const rows = await db
        .update(authThrottle)
        .set({ failures: sql`greatest(${authThrottle.failures} - 1, 0)` })
        .where(and(eq(authThrottle.key, hashed), eq(authThrottle.windowStart, windowStart)))
        .returning({ key: authThrottle.key });
      return rows.length === 1;
    },
  };
}

/**
 * In-memory limiter, for the public checkout action (src/app/checkout/actions.ts), whose database role holds no grant
 * on auth_throttle. Each client key gets `perKey` attempts per sliding window, which locks that key. There is no
 * count across keys: refusing everyone once many keys are busy would let a few addresses block every visitor.
 *
 * Callers check the lock and record the attempt together, with no await between, right before the slow work (the bot
 * check and the Stripe call), so a burst of concurrent requests from one key cannot all pass the check before any
 * attempt is counted.
 *
 * Every call costs about the same however many keys are held: keys are kept in order of their last attempt, so ended
 * ones are dropped from the front, and only the checked key's times are looked at. At most `maxKeys` are held; past
 * that the one with the oldest attempt is forgotten, which only ever frees an address, never locks one.
 *
 * State lives in this server instance's memory only: it resets on restart and is not shared between
 * instances or serverless invocations. It slows one address down; it is not a durable lockout.
 */
export type MemoryRateLimiter = {
  isLocked(key: string): boolean;
  recordFailure(key: string): void;
  /** Forgets a key's attempts. */
  reset(key: string): void;
};

export function createMemoryRateLimiter({
  perKey = 5,
  windowMs = 15 * 60 * 1000,
  maxKeys = 10_000,
  now = Date.now,
}: { perKey?: number; windowMs?: number; maxKeys?: number; now?: () => number } = {}): MemoryRateLimiter {
  // Each key's latest `perKey` attempt times, oldest first; the map is in order of each key's last attempt.
  const byKey = new Map<string, number[]>();

  // Drops keys whose last attempt has left the window, from the front, stopping at the first that has not.
  function prune(cutoff: number) {
    for (const [key, times] of byKey) {
      if (times[times.length - 1] > cutoff) break;
      byKey.delete(key);
    }
  }

  // The key's attempts still inside the window.
  function live(key: string): number[] {
    const cutoff = now() - windowMs;
    prune(cutoff);
    return (byKey.get(key) ?? []).filter((t) => t > cutoff);
  }

  return {
    isLocked(key) {
      return live(key).length >= perKey;
    },
    recordFailure(key) {
      // Only the latest `perKey` matter for the lock, so a locked key's list stops growing.
      const times = [...live(key), now()].slice(-perKey);
      byKey.delete(key);
      byKey.set(key, times);
      if (byKey.size > maxKeys) byKey.delete(byKey.keys().next().value!);
    },
    reset(key) {
      byKey.delete(key);
    },
  };
}

/**
 * The address block a client key stands for, for limits on a public form: an IPv6 address becomes its /64 (one
 * household or server usually holds a whole /64, so counting single addresses would let it rotate freely), an
 * IPv4-mapped one its IPv4 address. Anything else, IPv4 included, and anything that does not parse is kept as it is.
 */
export function addressBlock(key: string): string {
  if (!key.includes(":")) return key;
  const addr = key.replace(/^\[|\]$/g, "").split("%")[0];
  // The URL parser validates the address and writes it one way (lowercase, compressed, a dotted IPv4 part as hex).
  let canonical: string;
  try {
    canonical = new URL(`http://[${addr}]/`).hostname.slice(1, -1);
  } catch {
    return key;
  }
  const [head, tail] = canonical.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right].map((g) => parseInt(g, 16));
  // An IPv4-mapped address (::ffff:a.b.c.d, however it is written) is that IPv4 address.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/**
 * The client key. Prefers x-real-ip, which the hosting platform sets; otherwise the LAST x-forwarded-for hop,
 * the one added by the nearest proxy (earlier hops are supplied by the client and can be spoofed); otherwise
 * "unknown", which makes everyone share one key and so fails safe.
 */
export function clientKey(headers: { get(name: string): string | null }): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const hops = headers.get("x-forwarded-for")?.split(",").map((h) => h.trim()).filter(Boolean);
  return hops?.at(-1) ?? "unknown";
}
