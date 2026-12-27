import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../db/types";
import type { CoachPassResult } from "./checkins/coach-pass";
import { cronCoach, type CronCoachInput } from "./cron-coach";

// A made-up secret and a fake pass; no database or request leaves the process.
const SECRET = "test-cron-secret-not-real";
const DEADLINE = new Date("2026-11-23T12:13:20Z");
const fakeDb = {} as Db;

const OK: CoachPassResult = {
  ran: true,
  inbox: { state: "ok", imported: 2, waiting: 1, stoppedEarly: false, notConnected: false },
  trackers: { read: 3, notStarted: 0, refused: 0, failed: 0, notTried: 0, signInExpired: false },
  sheets: { looked: 3, refused: 0, failed: 0, notTried: 0, signInExpired: false },
  alerts: { outcome: "sent", items: 2 },
};

const getDb = vi.fn(async () => fakeDb);
const pass = vi.fn(async (): Promise<CoachPassResult> => OK);

afterEach(() => {
  vi.restoreAllMocks();
  getDb.mockClear();
  pass.mockClear();
});

const run = (over: Partial<CronCoachInput> = {}) =>
  cronCoach({
    secret: SECRET,
    authorization: `Bearer ${SECRET}`,
    isDemo: false,
    siteOnly: false,
    googleDb: true,
    inboxEnabled: true,
    getDb,
    pass,
    deadline: DEADLINE,
    ...over,
  });

describe("cronCoach", () => {
  it("is a 404 without a secret, with one too short, in the demo, on the public-only copy or without Google in the database", async () => {
    for (const over of [
      { secret: undefined },
      { secret: "" },
      { secret: "", authorization: "Bearer " },
      { secret: "short-secret", authorization: "Bearer short-secret" },
      { isDemo: true },
      { siteOnly: true },
      { googleDb: false },
    ]) {
      const res = await run(over);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(pass).not.toHaveBeenCalled();
  });

  it("is a 401 for a missing or wrong header, and runs nothing", async () => {
    for (const authorization of [null, "", SECRET, `bearer ${SECRET}`, `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(0, -1)}`, "Bearer wrong"]) {
      const res = await run({ authorization });
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(pass).not.toHaveBeenCalled();
  });

  it("does nothing while the inbox is off (the dev copy)", async () => {
    const res = await run({ inboxEnabled: false });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ inbox: "off" });
    expect(getDb).not.toHaveBeenCalled();
    expect(pass).not.toHaveBeenCalled();
  });

  it("runs the pass to the deadline and answers its counts", async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(OK);
    expect(pass).toHaveBeenCalledWith(fakeDb, DEADLINE);
  });

  it("says busy when another pass holds the lease", async () => {
    const res = await run({ pass: async () => ({ ran: false }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ busy: true });
  });

  it("logs only the error name and code and answers 500 when the pass throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cause = Object.assign(new Error("permission denied for table clients"), { name: "PostgresError", code: "42501" });
    const err = new DrizzleQueryError("select * from clients where display_name = $1", ["Jordan Fictional"], cause);
    const res = await run({ pass: async () => { throw err; } });
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("Coach pass failed");
    expect(log).toHaveBeenCalledWith("cron coach failed", { error: "PostgresError", code: "42501" });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Jordan|permission denied|Failed query/);
  });
});
