import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { SESSION_COOKIE } from "./access";
import { base32Encode, createSessionToken, hashPassword, hotp, totpStep, verifySessionToken } from "./crypto";
import { hashClientKey } from "./rate-limit";
import { bumpSessionEpoch, getSessionEpoch } from "./session-epoch";
import { getWrongCode } from "./wrong-code";

// Most tests run several real scrypt checks (128 MiB each) in a row: on a loaded machine they can pass the 30 s default.
vi.setConfig({ testTimeout: 90_000 });

// signIn reads request headers and sets a cookie; stand both in so the real checks run.
const cookieJar = new Map<string, string>();
let requestHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (n: string) => requestHeaders[n] ?? null }),
  cookies: async () => ({
    get: (n: string) => (cookieJar.has(n) ? { value: cookieJar.get(n) } : undefined),
    set: (n: string, v: string) => void cookieJar.set(n, v),
    delete: (n: string | { name: string }) => void cookieJar.delete(typeof n === "string" ? n : n.name),
  }),
}));
// Failed attempts and the last accepted code live in the database: a fresh one per test.
let db: Db;
let dbDown: Error | null = null;
vi.mock("../../db/client", () => ({
  getDb: async () => {
    if (dbDown) throw dbDown;
    return db;
  },
}));
vi.mock("next/cache", () => ({ io: async () => {}, revalidatePath: () => {} }));
// redirect() ends the request in Next by throwing; the stand-in throws too, naming where it was sent.
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
// Work scheduled with after() runs once the response has gone; here it runs when a test flushes it.
const afterQueue: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void afterQueue.push(fn) }));
async function flushAfter() {
  while (afterQueue.length) await afterQueue.shift()!();
}

const PASSWORD = "correct horse battery";
const TOTP_KEY = Buffer.from("12345678901234567890");
const AUTH_SECRET = "x".repeat(40);

const codeAt = (offsetSteps = 0) => hotp(TOTP_KEY, totpStep(Date.now()) + offsetSteps);
const getDbForTest = async () => db;

async function signInFor() {
  const { signIn } = await import("../auth");
  expect(await signIn(PASSWORD, codeAt())).toBe("ok");
}

async function freshAuth() {
  return import("../auth");
}

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema }) as unknown as Db;
  cookieJar.clear();
  afterQueue.length = 0;
  dbDown = null;
  requestHeaders = { "x-real-ip": "203.0.113.7" };
  vi.stubEnv("COACH_PASSWORD_HASH", await hashPassword(PASSWORD));
  vi.stubEnv("COACH_TOTP_SECRET", base32Encode(TOTP_KEY));
  vi.stubEnv("AUTH_SECRET", AUTH_SECRET);
});

describe("signIn", () => {
  it("starts a session for the right password and code", async () => {
    const { signIn } = await freshAuth();
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
    expect(verifySessionToken(cookieJar.get(SESSION_COOKIE) ?? "", AUTH_SECRET)).not.toBeNull();
  });

  it("rejects a wrong password with a right code, and a right password with a wrong code", async () => {
    const { signIn } = await freshAuth();
    expect(await signIn("wrong password here", codeAt())).toBe("invalid");
    expect(await signIn(PASSWORD, "000000")).toBe("invalid");
    expect(cookieJar.size).toBe(0);
  });

  it("rejects a code that was already used", async () => {
    const { signIn } = await freshAuth();
    const code = codeAt();
    expect(await signIn(PASSWORD, code)).toBe("ok");
    expect(await signIn(PASSWORD, code)).toBe("invalid");
  });

  it("rejects a code already used on another server instance", async () => {
    const code = codeAt();
    expect(await (await freshAuth()).signIn(PASSWORD, code)).toBe("ok");
    vi.resetModules(); // a second instance: nothing kept in module memory
    expect(await (await freshAuth()).signIn(PASSWORD, code)).toBe("invalid");
  });

  it("keeps a client locked on another server instance", async () => {
    for (let i = 0; i < 5; i++) await (await freshAuth()).signIn("wrong password here", "000000");
    vi.resetModules();
    expect(await (await freshAuth()).signIn(PASSWORD, codeAt())).toBe("locked");
  });

  it("locks a client after 5 failures, even for correct credentials", async () => {
    const { signIn } = await freshAuth();
    for (let i = 0; i < 5; i++) expect(await signIn("wrong password here", "000000")).toBe("invalid");
    expect(await signIn(PASSWORD, codeAt())).toBe("locked");
    expect(cookieJar.size).toBe(0);
  });

  it("does not let a burst of concurrent guesses get past the lock", async () => {
    const { signIn } = await freshAuth();
    const results = await Promise.all(Array.from({ length: 20 }, () => signIn("wrong password here", "000000")));
    expect(results.filter((r) => r === "invalid")).toHaveLength(5);
    expect(results.filter((r) => r === "locked")).toHaveLength(15);
  });

  it("does not count a successful sign-in against the client", async () => {
    const { signIn } = await freshAuth();
    for (let i = 0; i < 4; i++) await signIn("wrong password here", "000000");
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
    for (let i = 0; i < 4; i++) expect(await signIn("wrong password here", "000000")).toBe("invalid");
  });

  it("fails when sign-in is misconfigured", async () => {
    vi.stubEnv("AUTH_SECRET", "too short");
    const { signIn } = await freshAuth();
    expect(await signIn(PASSWORD, codeAt())).toBe("invalid");
    expect(cookieJar.size).toBe(0);
  });
});

describe("signIn under pressure", () => {
  /** The throttle's global count at its cap, as after many addresses guessing within the window. */
  const atCap = () => db.execute(sql`insert into auth_throttle (key, failures, window_start) values ('global', 50, now())`);
  const ipFailures = async () =>
    (await db.select().from(schema.authThrottle).where(eq(schema.authThrottle.key, hashClientKey("203.0.113.7", AUTH_SECRET))))[0]?.failures ?? 0;

  it("checks an attempt once its slot comes, and signs in", async () => {
    await atCap();
    const { signIn } = await freshAuth();
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
  });

  it("waits for its slot before checking anything", async () => {
    await atCap();
    const { signIn } = await freshAuth();
    // The last slot claimed is a second from now, so this attempt's comes about two seconds from now.
    await db.execute(sql`insert into auth_throttle (key, failures, window_start) values ('slot', 0, now() + interval '1 second')`);
    const started = Date.now();
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  });

  const fullQueue = () => db.execute(sql`insert into auth_throttle (key, failures, window_start) values ('slot', 0, now() + interval '30 seconds')`);

  it("still locks an address after 5 checked attempts, whatever busy refusals came before", async () => {
    await atCap();
    await fullQueue();
    const { signIn } = await freshAuth();
    for (let i = 0; i < 3; i++) expect(await signIn("wrong password here", "000000")).toBe("busy");
    await db.delete(schema.authThrottle).where(sql`key in ('global', 'slot')`);
    for (let i = 0; i < 5; i++) expect(await signIn("wrong password here", "000000")).toBe("invalid");
    expect(await signIn(PASSWORD, codeAt())).toBe("locked");
  });

  it("takes back only 20 busy refusals per address per window, then counts them, so a poller locks", async () => {
    await atCap();
    await fullQueue();
    const { signIn } = await freshAuth();
    for (let i = 0; i < 20; i++) expect(await signIn("wrong password here", "000000")).toBe("busy");
    expect(await ipFailures()).toBe(0);
    for (let i = 0; i < 5; i++) expect(await signIn("wrong password here", "000000")).toBe("busy");
    expect(await ipFailures()).toBe(5);
    expect(await signIn(PASSWORD, codeAt())).toBe("locked");
    // Another address keeps its own budget.
    requestHeaders = { "x-real-ip": "198.51.100.4" };
    expect(await signIn(PASSWORD, codeAt())).toBe("busy");
  });

  it("refuses at once when the queue is full, checks nothing, and does not hold it against the address", async () => {
    await atCap();
    await db.execute(sql`insert into auth_throttle (key, failures, window_start) values ('slot', 0, now() + interval '30 seconds')`);
    const { signIn } = await freshAuth();
    const started = Date.now();
    expect(await signIn(PASSWORD, "000000")).toBe("busy");
    expect(Date.now() - started).toBeLessThan(5000); // no scrypt, no wait
    await flushAfter();
    expect(await getWrongCode(db)).toBeNull();
    expect(await ipFailures()).toBe(0);
    expect(cookieJar.size).toBe(0);
  });
});

describe("right password, wrong code", () => {
  it("is counted for the alerts after the response, without changing the answer; a wrong password is not", async () => {
    const { signIn } = await freshAuth();
    expect(await signIn("wrong password here", "000000")).toBe("invalid");
    expect(await signIn(PASSWORD, "000000")).toBe("invalid");
    expect(await getWrongCode(db)).toBeNull(); // not yet: it is written after the response
    await flushAfter();
    expect((await getWrongCode(db))?.count).toBe(1);
  });

  it("counts a code that was already used", async () => {
    const { signIn } = await freshAuth();
    const code = codeAt();
    expect(await signIn(PASSWORD, code)).toBe("ok");
    expect(await signIn(PASSWORD, code)).toBe("invalid");
    await flushAfter();
    expect((await getWrongCode(db))?.count).toBe(1);
  });

  it("is forgotten by a successful sign-in below the alert threshold, and kept at it", async () => {
    const { signIn } = await freshAuth();
    await signIn(PASSWORD, "000000");
    await flushAfter();
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
    await flushAfter();
    expect(await getWrongCode(db)).toBeNull();
    for (let i = 0; i < 3; i++) await signIn(PASSWORD, "000000");
    await flushAfter();
    expect(await signIn(PASSWORD, codeAt(1))).toBe("ok");
    await flushAfter();
    expect((await getWrongCode(db))?.count).toBe(3);
  });
});

describe("sign-in writes", () => {
  it("starts no session when the sign-in audit row cannot be written", async () => {
    await db.execute(sql`create function no_sign_in_rows() returns trigger language plpgsql as $$
      begin if new.action = 'auth.sign_in' then raise exception 'refused'; end if; return new; end $$`);
    await db.execute(sql`create trigger no_sign_in_rows before insert on audit_log for each row execute function no_sign_in_rows()`);
    const { signIn } = await freshAuth();
    await expect(signIn(PASSWORD, codeAt())).rejects.toThrow();
    expect(cookieJar.size).toBe(0);
  });

  it("signs in even when forgetting the mistyped codes fails afterwards", async () => {
    const { signIn } = await freshAuth();
    await signIn(PASSWORD, "000000");
    await flushAfter();
    await db.execute(sql`create function no_deletes() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
    await db.execute(sql`create trigger no_deletes before delete on coach_settings for each row execute function no_deletes()`);
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
    expect(cookieJar.has(SESSION_COOKIE)).toBe(true);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await flushAfter();
    expect(logged).toHaveBeenCalledWith("wrong-code clear failed", expect.objectContaining({ error: expect.any(String) }));
    logged.mockRestore();
  });
});

describe("session epoch", () => {
  const signInNow = async () => {
    const { signIn } = await freshAuth();
    expect(await signIn(PASSWORD, codeAt())).toBe("ok");
  };

  it("puts the stored epoch in a new token and records the sign-in", async () => {
    await bumpSessionEpoch(db, new Date());
    await bumpSessionEpoch(db, new Date());
    await signInNow();
    expect(verifySessionToken(cookieJar.get(SESSION_COOKIE) ?? "", AUTH_SECRET)?.ep).toBe(2);
    const rows = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "auth.sign_in"));
    expect(rows.map((r) => [r.entity, r.meta])).toEqual([["session", { epoch: 2 }]]);
  });

  it("keeps a token made before epochs signed in while the stored epoch is the default", async () => {
    // A token from before this change has no `ep`; with nothing stored, both are 0.
    const body = Buffer.from(JSON.stringify({ sub: "coach", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
    const { createHmac } = await import("node:crypto");
    cookieJar.set(SESSION_COOKIE, `${body}.${createHmac("sha256", AUTH_SECRET).update(body).digest("base64url")}`);
    const { coachAccess } = await freshAuth();
    expect(await coachAccess()).toBe("signed-in");
  });

  it("signs out a token from an earlier epoch in every server-side check", async () => {
    await signInNow();
    const { coachAccess, getCoachSession, requireCoach } = await freshAuth();
    expect(await coachAccess()).toBe("signed-in");
    expect(await getCoachSession()).not.toBeNull();
    await requireCoach();
    await bumpSessionEpoch(db, new Date());
    // Pages and the photo route ask coachAccess; server actions call requireCoach.
    expect(await coachAccess()).toBe("needs-sign-in");
    expect(await getCoachSession()).toBeNull();
    await expect(requireCoach()).rejects.toThrow("redirect:/sign-in");
    const { servePhoto } = await import("../photos/serve");
    const res = await servePhoto("a".repeat(64), null, { access: coachAccess, db: getDbForTest, store: () => { throw new Error("not reached"); } });
    expect(res.status).toBe(401);
  });

  it("treats a failed epoch read as signed out", async () => {
    await signInNow();
    const { coachAccess } = await freshAuth();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    dbDown = new Error("down");
    expect(await coachAccess()).toBe("needs-sign-in");
    logged.mockRestore();
  });
});

describe("signOutEverywhereAction", () => {
  it("moves the epoch on with an audit row and signs this browser out too", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    await signInFor();
    const old = cookieJar.get(SESSION_COOKIE) ?? "";
    const { signOutEverywhereAction } = await import("../../app/app/session-actions");
    await expect(signOutEverywhereAction()).rejects.toThrow("redirect:/sign-in");
    expect(cookieJar.has(SESSION_COOKIE)).toBe(false);
    expect(await getSessionEpoch(db)).toBe(1);
    const rows = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "auth.sign_out_everywhere"));
    expect(rows.map((r) => r.meta)).toEqual([{ epoch: 1 }]);
    // A copy of the old cookie (another device) is signed out as well.
    cookieJar.set(SESSION_COOKIE, old);
    const { coachAccess } = await freshAuth();
    expect(await coachAccess()).toBe("needs-sign-in");
    // A new sign-in works under the new epoch.
    cookieJar.clear();
    expect(await (await freshAuth()).signIn(PASSWORD, codeAt(1))).toBe("ok");
    expect(await coachAccess()).toBe("signed-in");
  });

  it("refuses a signed-out request", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    cookieJar.set(SESSION_COOKIE, createSessionToken(AUTH_SECRET, Date.now(), 5));
    const { signOutEverywhereAction } = await import("../../app/app/session-actions");
    await expect(signOutEverywhereAction()).rejects.toThrow("redirect:/sign-in");
    expect(await getSessionEpoch(db)).toBe(0);
  });
});

describe("signOut", () => {
  it("clears the session cookie", async () => {
    const { signIn, signOut } = await freshAuth();
    await signIn(PASSWORD, codeAt());
    await signOut();
    expect(cookieJar.has(SESSION_COOKIE)).toBe(false);
  });
});

describe("signInAction", () => {
  it("answers with a message, not an error page, when the database is down", async () => {
    dbDown = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), { code: "ECONNREFUSED" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { signInAction } = await import("../../app/sign-in/actions");
    const form = new FormData();
    form.set("password", PASSWORD);
    form.set("code", codeAt());
    expect(await signInAction({ status: "idle" }, form)).toEqual({
      status: "error",
      message: "Sign-in is unavailable right now. Try again in a minute.",
    });
    expect(cookieJar.size).toBe(0);
    // Only the error's name and code are logged, never its message.
    expect(logged).toHaveBeenCalledWith("sign-in failed", { error: "Error", code: "ECONNREFUSED" });
    logged.mockRestore();
  });
});
