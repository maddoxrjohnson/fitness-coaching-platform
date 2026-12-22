import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import type { InboxState, InboxStatus } from "../checkins/inbox-status";
import type { GoogleApi } from "./google-api-type";
import { GoogleTokenExpired } from "./google-api";
import { readAllTrackers, readTracker, refreshTracker, shouldReadTrackers } from "./tracker-read";

let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;

const NOW = new Date("2026-11-01T12:00:00Z");
const LATER = new Date("2026-11-01T12:05:00Z");
/** 7 Sept 2026, a date serial. */
const START = 46272;

const addClient = async (name: string, sheetFileId: string | null) =>
  (await db.insert(schema.clients).values({ displayName: name, timezone: "America/New_York", sheetFileId }).returning({ id: schema.clients.id }))[0].id;

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  clientId = await addClient("Sheet Client", "client-file-1");
  return () => pg.close();
});

/** The tab as Sheets returns it, one week of dates, with `weights` in the first days' Bodyweight cells. */
function sheet(weights: unknown[]): unknown[][] {
  const rows: unknown[][] = [["Week", "Date", "Bodyweight", "Steps", "", "", "", "Cardio (min)"]];
  for (let d = 0; d < 7; d++) rows.push([d === 0 ? "Week 1" : "", START + d, weights[d] ?? ""]);
  return rows;
}

function fake(values: unknown[][] | Error) {
  const calls: { method: string; url: string }[] = [];
  const api: GoogleApi = async (method, url) => {
    calls.push({ method, url });
    if (values instanceof Error) throw values;
    return { valueRanges: [{ values }] };
  };
  return { api, calls };
}

const stored = () => db.select().from(schema.trackerDays).where(eq(schema.trackerDays.clientId, clientId)).orderBy(asc(schema.trackerDays.date));
const clientRow = async () => (await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0];
const read = (api: GoogleApi, now = NOW, id = clientId, on: Db = db) => readTracker(on, async () => api, id, now);

describe("readTracker", () => {
  it("sends only one GET, with unformatted values and serial dates", async () => {
    const { api, calls } = fake(sheet([180]));
    expect(await read(api)).toMatchObject({ ok: true, days: 7, ignored: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    const url = new URL(calls[0].url);
    expect(url.pathname).toContain("client-file-1/values:batchGet");
    expect(url.searchParams.get("ranges")).toBe("'Daily Tracker'!A5:J421");
    expect(url.searchParams.get("valueRenderOption")).toBe("UNFORMATTED_VALUE");
    expect(url.searchParams.get("dateTimeRenderOption")).toBe("SERIAL_NUMBER");
  });

  it("saves the rows, the read time and the ignored count", async () => {
    await read(fake(sheet([180, "n/a"])).api);
    const rows = await stored();
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({ date: "2026-09-07", week: 1, weightLb: 180 });
    expect(await clientRow()).toMatchObject({ trackerReadAt: NOW, trackerIgnoredCells: 1 });
  });

  it("replaces the rows, so an entry the client deleted disappears", async () => {
    await read(fake(sheet([180, 181])).api);
    await read(fake(sheet([180])).api, LATER);
    const rows = await stored();
    expect(rows.map((r) => r.weightLb).slice(0, 2)).toEqual([180, null]);
    expect((await clientRow()).trackerReadAt).toEqual(LATER);
  });

  it("refuses before signing in when the client or sheet is missing", async () => {
    let signedIn = false;
    const connect = async () => {
      signedIn = true;
      return fake([]).api;
    };
    expect(await readTracker(db, connect, await addClient("No Sheet", null), NOW)).toMatchObject({ ok: false, message: expect.stringContaining("no sheet") });
    expect(await readTracker(db, connect, "not-a-uuid", NOW)).toMatchObject({ ok: false });
    expect(await readTracker(db, connect, "00000000-0000-4000-8000-000000000000", NOW)).toMatchObject({ ok: false });
    expect(signedIn).toBe(false);
  });

  it("keeps the old rows when the sheet has no start date", async () => {
    await read(fake(sheet([180])).api);
    const blank = sheet([]).map((r, i) => (i === 0 ? r : [r[0], ""]));
    expect(await read(fake(blank).api, LATER)).toMatchObject({ ok: false, notStarted: true, message: expect.stringContaining("start date is not set") });
    expect((await stored())[0].weightLb).toBe(180);
    expect((await clientRow()).trackerReadAt).toEqual(NOW);
  });

  it("keeps the old rows when Google fails, and redacts the error", async () => {
    await read(fake(sheet([180])).api);
    const failed = await read(fake(new Error("GET abcdefghijklmnopqrstuvwxyz0123456789 -> 503")).api, LATER);
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("<id>");
    expect(failed.message).not.toContain("abcdefghijkl");
    expect(await stored()).toHaveLength(7);
  });

  it("keeps the old rows when the layout is wrong", async () => {
    await read(fake(sheet([180])).api);
    const moved = sheet([181]);
    moved[0][2] = "Weight";
    expect(await read(fake(moved).api, LATER)).toMatchObject({ ok: false, message: expect.stringContaining("not laid out") });
    expect((await stored())[0].weightLb).toBe(180);
  });

  it("never puts a failed save's error text in the message", async () => {
    const failing = new Proxy(db, {
      get: (target, key, receiver) => (key === "transaction" ? async () => { throw new Error("Failed query params: 180.4"); } : Reflect.get(target, key, receiver)),
    }) as unknown as Db;
    const failed = await read(fake(sheet([180.4])).api, NOW, clientId, failing);
    expect(failed.ok).toBe(false);
    expect(failed.message).not.toContain("180.4");
    expect(await stored()).toHaveLength(0);
  });

  it("drops a read that started before the saved one without failing, and saves one at the same moment", async () => {
    await read(fake(sheet([181])).api, LATER);
    expect(await read(fake(sheet([180])).api, NOW)).toMatchObject({ ok: true, saved: false, message: expect.stringContaining("newer read") });
    expect((await stored())[0].weightLb).toBe(181);
    expect((await clientRow()).trackerReadAt).toEqual(LATER);
    expect(await read(fake(sheet([182])).api, LATER)).toMatchObject({ ok: true, saved: true });
  });

  it("drops a read when the client's sheet changed meanwhile", async () => {
    const api: GoogleApi = async () => {
      await db.update(schema.clients).set({ sheetFileId: "client-file-2" }).where(eq(schema.clients.id, clientId));
      return { valueRanges: [{ values: sheet([180]) }] };
    };
    expect(await read(api)).toMatchObject({ ok: false, message: expect.stringContaining("sheet changed") });
    expect(await stored()).toHaveLength(0);
  });

  it("lets an expired sign-in through as itself", async () => {
    await expect(readTracker(db, async () => { throw new GoogleTokenExpired(); }, clientId, NOW)).rejects.toBeInstanceOf(GoogleTokenExpired);
  });
});

describe("refreshTracker", () => {
  const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "tracker.read"));

  it("audits a saved read with counts only", async () => {
    await refreshTracker(db, async () => fake(sheet([180.4])).api, clientId, NOW);
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity: "client", entityId: clientId, meta: { days: 7, ignored: 0 } });
  });

  it("saves the read together with its audit row, or not at all", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`create function no_audit() returns trigger language plpgsql as $$ begin raise exception 'audit refused'; end $$`);
    await db.execute(sql`create trigger no_audit before insert on audit_log for each row execute function no_audit()`);
    try {
      expect(await refreshTracker(db, async () => fake(sheet([180.4])).api, clientId, NOW)).toMatchObject({ ok: false, message: expect.stringContaining("could not be saved") });
    } finally {
      logged.mockRestore();
    }
    expect(await stored()).toHaveLength(0);
    expect((await clientRow()).trackerReadAt).toBeNull();
  });

  it("does not audit a read that failed", async () => {
    await refreshTracker(db, async () => fake(new Error("503")).api, clientId, NOW);
    expect(await audits()).toHaveLength(0);
  });

  it("does not audit a read that lost to a newer one, and counts it as fine", async () => {
    await read(fake(sheet([181])).api, LATER);
    expect(await refreshTracker(db, async () => fake(sheet([180])).api, clientId, NOW)).toMatchObject({ ok: true, saved: false });
    expect(await audits()).toHaveLength(0);
  });
});

describe("shouldReadTrackers", () => {
  const status = (state: InboxState) => ({ state }) as InboxStatus;

  it("reads after a pass, whether or not the inbox was fine", () => {
    for (const state of ["ok", "error", "not_set_up"] as const) expect(shouldReadTrackers(status(state), false)).toBe(true);
  });

  it("skips when no pass ran, the sign-in has expired, or the runner is stopping", () => {
    expect(shouldReadTrackers(null, false)).toBe(false);
    expect(shouldReadTrackers(status("signin_expired"), false)).toBe(false);
    expect(shouldReadTrackers(status("ok"), true)).toBe(false);
  });
});

describe("readAllTrackers", () => {
  /** Answers by file id; `bad` fails, anything else gets one week. */
  const byFile =
    (bad: string): GoogleApi =>
    async (_method, url) => {
      if (url.includes(bad)) throw new Error("-> 500");
      return { valueRanges: [{ values: sheet([180]) }] };
    };

  it("reads each client with a sheet, signing in once, and carries on past a failure", async () => {
    await addClient("Broken Sheet", "bad-file");
    await addClient("Third", "client-file-3");
    await addClient("No Sheet", null);
    let signIns = 0;
    const pass = await readAllTrackers(db, async () => (signIns++, byFile("bad-file")), () => NOW);
    expect(pass).toEqual({ read: 2, notStarted: 0, refused: 1, failed: 0, notTried: 0, signInExpired: false });
    expect(signIns).toBe(1);
  });

  it("logs why Google refused a read, by its status only", async () => {
    await addClient("Broken Sheet", "bad-file");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const api: GoogleApi = async () => {
      throw new Error("GET https://sheets.googleapis.com/v4/spreadsheets/… -> 403 made.up.owner may not share this");
    };
    try {
      expect(await readAllTrackers(db, async () => api, () => NOW)).toMatchObject({ read: 0, failed: 0 });
      expect(logged.mock.calls.length).toBeGreaterThan(0);
      for (const call of logged.mock.calls) expect(call).toEqual(["tracker not read from Google", { error: "Error", status: "403" }]);
    } finally {
      logged.mockRestore();
    }
  });

  it("counts a tracker with no dates yet as not started, not refused", async () => {
    await addClient("Unstarted Draft", "blank-file");
    await addClient("Broken Sheet", "bad-file");
    const blank = sheet([]).map((r, i) => (i === 0 ? r : [r[0], ""]));
    const api: GoogleApi = async (_method, url) => {
      if (url.includes("bad-file")) return { valueRanges: [{ values: [["Not", "the", "tracker"]] }] };
      return { valueRanges: [{ values: url.includes("blank-file") ? blank : sheet([180]) }] };
    };
    expect(await readAllTrackers(db, async () => api, () => NOW)).toEqual({ read: 1, notStarted: 1, refused: 1, failed: 0, notTried: 0, signInExpired: false });
  });

  it("carries on past a client whose read throws", async () => {
    await addClient("Second", "client-file-2");
    let tries = 0;
    const connect = async () => {
      if (tries++ === 0) throw new Error("no network");
      return byFile("none");
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await readAllTrackers(db, connect, () => NOW)).toEqual({ read: 1, notStarted: 0, refused: 0, failed: 1, notTried: 0, signInExpired: false });
      expect(logged.mock.calls).toEqual([["tracker read failed", { error: "Error" }]]);
    } finally {
      logged.mockRestore();
    }
  });

  it("stops at an expired sign-in", async () => {
    await addClient("Second", "client-file-2");
    await addClient("Third", "client-file-3");
    let tries = 0;
    const pass = await readAllTrackers(db, async () => {
      tries++;
      throw new GoogleTokenExpired();
    }, () => NOW);
    expect(pass).toEqual({ read: 0, notStarted: 0, refused: 0, failed: 1, notTried: 2, signInExpired: true });
    expect(tries).toBe(1);
  });

  it("stops when asked to", async () => {
    await addClient("Second", "client-file-2");
    let stop = false;
    const connect = async () => {
      stop = true;
      return byFile("none");
    };
    expect(await readAllTrackers(db, connect, () => NOW, () => stop)).toMatchObject({ read: 1, notTried: 1 });
  });
});
