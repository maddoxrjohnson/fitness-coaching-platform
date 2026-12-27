import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { openDiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import type { GoogleApi } from "../sheets/google-api-type";
import { GoogleNotConnected, GoogleTokenExpired, NOT_CONNECTED_MESSAGE } from "../sheets/google-api";
import { checkNowText, type CoachPassDeps, inboxEnabled, runCoachPass } from "./coach-pass";
import type { DriveClient, DriveFile } from "./drive-client";
import { SERVER_MAX_ZIP_BYTES } from "./drive-inbox";
import { getAlertsState } from "../alerts/state";
import { getInboxStatus } from "./inbox-status";

// Fake Drive and Sheets only: fictional names, made-up ids, bytes that are not a real export.
const INBOX = "inbox-folder-0001";
const DONE = "done-folder-00001";
const LOCK = "checkin_inbox_lock";
const START = new Date("2026-11-23T12:00:00Z");

let counter = 0;

/** A small in-memory Drive: the two private folders and the zips added to the inbox. `onDownload` runs before each download. */
function fakeDrive() {
  const files = new Map<string, { meta: DriveFile; bytes: Uint8Array; parent: string }>();
  const calls: string[] = [];
  let onDownload = () => {};
  const add = (bytes: Uint8Array, size = bytes.byteLength) => {
    const id = `drive-file-${String(++counter).padStart(6, "0")}`;
    const meta: DriveFile = {
      id,
      name: `WhatsApp Chat - Export ${counter}.zip`,
      mimeType: "application/zip",
      size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5: null,
      createdTime: new Date(START.getTime() - (100 - counter) * 60_000),
      appProperties: {},
    };
    files.set(id, { meta, bytes, parent: INBOX });
    return id;
  };
  const client: DriveClient = {
    async folder(id) {
      calls.push("folder");
      return { id, isFolder: true, trashed: false, ownedByMe: true };
    },
    async permissions() {
      calls.push("permissions");
      return [{ type: "user", role: "owner", emailAddress: "coach@example.com" }];
    },
    async file(id) {
      return { ...files.get(id)!.meta };
    },
    async list(folderId) {
      calls.push("list");
      return [...files.values()].filter((f) => f.parent === folderId).map((f) => ({ ...f.meta }));
    },
    async download(id, max) {
      calls.push("download");
      onDownload();
      const f = files.get(id)!;
      if (f.bytes.byteLength > max) throw new Error("too large");
      return f.bytes;
    },
    async move(id, _from, to) {
      files.get(id)!.parent = to;
    },
    async trash(id) {
      files.delete(id);
    },
  };
  return { client, add, calls, setOnDownload: (f: () => void) => (onDownload = f) };
}

/**
 * Sheets that answer every tracker read with an empty tab (not a tracker, so each read counts as refused), and every
 * look at the file itself (a Drive GET) with a private one, not in the trash. `onRead` runs before each tracker read,
 * `onLook` before each look.
 */
function fakeSheets(onRead: () => Promise<void> | void = () => {}, onLook: () => Promise<void> | void = () => {}) {
  let reads = 0;
  let looks = 0;
  const api: GoogleApi = async (_method, url) => {
    if (url.startsWith("https://www.googleapis.com/drive/")) {
      looks++;
      await onLook();
      return { trashed: false, permissions: [{ type: "user", role: "owner", emailAddress: "coach@example.com" }] };
    }
    reads++;
    await onRead();
    return { valueRanges: [{ values: [] }] };
  };
  return { api, reads: () => reads, looks: () => looks };
}

describe("runCoachPass", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema }) as unknown as Db;
  let base = "";
  let store: PhotoStore;
  let drive: ReturnType<typeof fakeDrive>;
  let sheets: ReturnType<typeof fakeSheets>;
  let now = START;

  const deps = (over: Partial<CoachPassDeps> = {}): CoachPassDeps => ({
    db,
    photoStore: store,
    connectDrive: async () => drive.client,
    connectSheets: async () => sheets.api,
    folders: { inbox: INBOX, done: DONE },
    allowedEmails: [],
    deadline: new Date(START.getTime() + 10 * 60_000),
    now: () => now,
    ...over,
  });
  const lockRows = () => db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, LOCK));

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "coach-pass-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    await db.insert(schema.clients).values([
      { displayName: "Jordan Fictional", timezone: "America/New_York", sheetFileId: "sheet-file-0000000001" },
      { displayName: "Riley Example", timezone: "America/New_York", sheetFileId: "sheet-file-0000000002" },
      { displayName: "Sam Nosheet", timezone: "America/New_York" },
    ]);
  });

  beforeEach(async () => {
    drive = fakeDrive();
    sheets = fakeSheets();
    now = START;
    await db.delete(schema.siteSettings);
    await db.delete(schema.coachSettings);
    await db.delete(schema.checkinImports);
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
    await pg.close();
  });

  it("reads the inbox, then every tracker, looks at every sheet once a day, and releases the lease", async () => {
    const r = await runCoachPass(deps());
    expect(r).toEqual({
      ran: true,
      inbox: { state: "ok", imported: 0, waiting: 0, stoppedEarly: false, notConnected: false },
      trackers: { read: 0, notStarted: 0, refused: 2, failed: 0, notTried: 0, signInExpired: false },
      sheets: { looked: 2, refused: 0, failed: 0, notTried: 0, signInExpired: false },
      alerts: null,
    });
    expect(drive.calls).toContain("list");
    expect([sheets.reads(), sheets.looks()]).toEqual([2, 2]);
    now = new Date(START.getTime() + 15 * 60_000);
    expect(await runCoachPass(deps({ deadline: new Date(now.getTime() + 60_000) }))).toMatchObject({ trackers: { refused: 2 }, sheets: { looked: 0, notTried: 0 } });
    expect([sheets.reads(), sheets.looks()]).toEqual([4, 2]);
    expect(await getInboxStatus(db)).toMatchObject({ state: "ok" });
    expect(await lockRows()).toHaveLength(0);
  });

  it("still ends the pass when the clients cannot be listed, and logs the failure by its code", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await runCoachPass(deps({ connectDrive: async () => (await pg.exec("alter table clients rename to clients_away"), drive.client) }));
      expect(r).toMatchObject({ ran: true, inbox: { state: "ok" }, trackers: null, sheets: null });
      expect(logged.mock.calls).toEqual(["tracker reads failed", "sheet looks failed"].map((what) => [what, { error: expect.any(String), code: "42P01" }]));
    } finally {
      logged.mockRestore();
      await pg.exec("alter table clients_away rename to clients");
    }
    expect(await lockRows()).toHaveLength(0);
  });

  it("is busy and does nothing while another holder has the lease", async () => {
    await db.insert(schema.siteSettings).values({ key: LOCK, value: { holder: "someone-else", until: "2099-01-01T00:00:00Z" } });
    let connected = false;
    const r = await runCoachPass(deps({ connectDrive: async () => ((connected = true), drive.client) }));
    expect(r).toEqual({ ran: false });
    expect(connected).toBe(false);
    expect(sheets.reads()).toBe(0);
    expect(await getInboxStatus(db)).toBeNull();
    // The other holder's lease is left as it was.
    expect((await lockRows())[0].value).toEqual({ holder: "someone-else", until: "2099-01-01T00:00:00Z" });
  });

  it("holds one lease over the inbox and the trackers, so a second pass during either is busy", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const reading = new Promise<void>((r) => (entered = r));
    sheets = fakeSheets(async () => {
      entered();
      await gate;
    });
    const first = runCoachPass(deps());
    await reading; // the inbox is done and the first tracker read has started
    expect(await getInboxStatus(db)).toMatchObject({ state: "ok" });
    expect(await runCoachPass(deps())).toEqual({ ran: false });
    release();
    expect(await first).toMatchObject({ ran: true, trackers: { refused: 2 } });
    expect(await lockRows()).toHaveLength(0);

    // And during the inbox.
    let releaseDrive!: () => void;
    const driveGate = new Promise<void>((r) => (releaseDrive = r));
    const second = runCoachPass(deps({ connectDrive: async () => (await driveGate, drive.client) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(await runCoachPass(deps())).toEqual({ ran: false });
    releaseDrive();
    expect(await second).toMatchObject({ ran: true });
    expect(await runCoachPass(deps())).toMatchObject({ ran: true });
  });

  it("stops between zips at the deadline and skips the trackers", async () => {
    drive.add(new TextEncoder().encode("not a zip, export one"));
    drive.add(new TextEncoder().encode("not a zip, export two"));
    const deadline = new Date(START.getTime() + 60_000);
    drive.setOnDownload(() => (now = new Date(deadline.getTime() + 1)));
    const r = await runCoachPass(deps({ deadline }));
    expect(r).toEqual({ ran: true, inbox: { state: "ok", imported: 0, waiting: 2, stoppedEarly: true, notConnected: false }, trackers: null, sheets: null, alerts: null });
    expect(drive.calls.filter((c) => c === "download")).toHaveLength(1);
    expect(sheets.reads()).toBe(0);
    expect(await lockRows()).toHaveLength(0);
  });

  it("stops between clients at the deadline", async () => {
    const deadline = new Date(START.getTime() + 60_000);
    sheets = fakeSheets(() => void (now = new Date(deadline.getTime() + 1)));
    const r = await runCoachPass(deps({ deadline }));
    expect(r).toMatchObject({ ran: true, inbox: { state: "ok", stoppedEarly: false }, trackers: { refused: 1, notTried: 1 }, sheets: null });
    expect([sheets.reads(), sheets.looks()]).toEqual([1, 0]);
  });

  it("records a zip over the server's limit with a fixed reason and never downloads it", async () => {
    const id = drive.add(new TextEncoder().encode("big"), SERVER_MAX_ZIP_BYTES + 1);
    const reason = "This export is over 200 MB, too big for the server to import.";
    expect(await runCoachPass(deps())).toMatchObject({ ran: true, inbox: { state: "ok", waiting: 1 } });
    expect(await getInboxStatus(db)).toMatchObject({ reasons: [reason] });
    expect(drive.calls).not.toContain("download");
    expect((await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.source, id))).map((r) => [r.status, r.error])).toEqual([["failed", reason]]);
    // Within the retry wait the stored reason is shown again as itself (it is on the list of name-free reasons).
    now = new Date(START.getTime() + 60_000);
    await runCoachPass(deps());
    expect(await getInboxStatus(db)).toMatchObject({ reasons: [reason] });
    expect(drive.calls).not.toContain("download");
  });

  it("does not read trackers when the Google sign-in is gone, and says whether it was ever connected", async () => {
    expect(await runCoachPass(deps({ connectDrive: async () => { throw new GoogleNotConnected(); } }))).toEqual({
      ran: true,
      inbox: { state: "signin_expired", imported: 0, waiting: 0, stoppedEarly: false, notConnected: true },
      trackers: null,
      sheets: null,
      alerts: null,
    });
    expect(await runCoachPass(deps({ connectDrive: async () => { throw new GoogleTokenExpired("db"); } }))).toMatchObject({
      inbox: { state: "signin_expired", notConnected: false },
      trackers: null,
    });
    expect(sheets.reads()).toBe(0);
  });

  it("takes a lease that ends just after the longest function, so a killed pass blocks at most one run", async () => {
    let until = "";
    await runCoachPass(deps({
      connectDrive: async () => {
        until = ((await lockRows())[0].value as { until: string }).until;
        return drive.client;
      },
    }));
    expect(until).toBe(new Date(START.getTime() + 14 * 60_000).toISOString());
    // A pass killed at its limit: the next 15-minute run finds the lease expired.
    await db.insert(schema.siteSettings).values({ key: LOCK, value: { holder: "killed-pass", until } });
    now = new Date(START.getTime() + 15 * 60_000);
    expect(await runCoachPass(deps({ deadline: new Date(now.getTime() + 60_000) }))).toMatchObject({ ran: true });
  });

  it("does not read the trackers when another pass took the lease during the inbox", async () => {
    const r = await runCoachPass(deps({
      connectDrive: async () => {
        await db.update(schema.siteSettings).set({ value: { holder: "took-over", until: "2099-01-01T00:00:00Z" } }).where(eq(schema.siteSettings.key, LOCK));
        return drive.client;
      },
    }));
    expect(r).toMatchObject({ ran: true, inbox: { state: "ok" }, trackers: null, sheets: null });
    expect([sheets.reads(), sheets.looks()]).toEqual([0, 0]);
    // The other holder's lease is not released.
    expect((await lockRows())[0].value).toEqual({ holder: "took-over", until: "2099-01-01T00:00:00Z" });
  });

  it("leaves a zip for the next pass when the time to the deadline cannot cover it", async () => {
    const id = drive.add(new TextEncoder().encode("not a zip, but large"), 100 * 1024 * 1024);
    // 100 MB needs 130 s; 2 minutes are left.
    const r = await runCoachPass(deps({ deadline: new Date(START.getTime() + 120_000) }));
    // The trackers still fit before the deadline, so they are read.
    expect(r).toMatchObject({ ran: true, inbox: { state: "ok", waiting: 1, stoppedEarly: true }, trackers: { refused: 2 } });
    expect(drive.calls).not.toContain("download");
    expect(await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.source, id))).toEqual([]);
  });

  it("runs the alerts last, under the renewed lease, and a failing alert run does not fail the pass", async () => {
    const order: string[] = [];
    sheets = fakeSheets(() => void order.push("tracker"), () => void order.push("look"));
    const r = await runCoachPass(deps({
      alerts: async (alertDb, at) => {
        expect(alertDb).toBe(db);
        expect(at).toEqual(START);
        // The pass still holds the lease while the alerts run.
        expect(await lockRows()).toHaveLength(1);
        order.push("alerts");
        return { outcome: "sent", items: 2 };
      },
    }));
    expect(r).toMatchObject({ ran: true, trackers: { refused: 2 }, alerts: { outcome: "sent", items: 2 } });
    expect(order).toEqual(["tracker", "tracker", "look", "look", "alerts"]);

    const errors: unknown[][] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      const failed = await runCoachPass(deps({ alerts: async () => { throw new Error("Failed query: select names params: Jordan Fictional"); } }));
      expect(failed).toMatchObject({ ran: true, inbox: { state: "ok" }, trackers: { refused: 2 }, alerts: null });
    } finally {
      console.error = log;
    }
    // Only the error's name is logged, never its message; the dashboard gets a fixed message.
    // The two trackers refused in this pass have a line each, before it.
    expect(errors.map(([what]) => what)).toEqual(["tracker not read from Google", "tracker not read from Google", "coach alerts failed"]);
    expect(errors.at(-1)).toEqual(["coach alerts failed", { error: "Error" }]);
    expect(await getAlertsState(db)).toMatchObject({ lastError: { at: START.toISOString(), message: "the alerts check failed" } });
    expect(await lockRows()).toHaveLength(0);
  });

  it("does not look at the sheets when the sign-in expired during the trackers, and a look past the deadline leaves the rest", async () => {
    const expired = async (): Promise<GoogleApi> => { throw new GoogleTokenExpired("db"); };
    const r = await runCoachPass(deps({ connectSheets: expired }));
    expect(r).toMatchObject({ ran: true, trackers: { signInExpired: true }, sheets: null });

    const deadline = new Date(START.getTime() + 60_000);
    let alertsRan = false;
    sheets = fakeSheets(() => {}, () => void (now = new Date(deadline.getTime() + 1)));
    const late = await runCoachPass(deps({ deadline, alerts: async () => ((alertsRan = true), { outcome: "nothing", items: 0 }) }));
    expect(late).toMatchObject({ ran: true, trackers: { refused: 2 }, sheets: { looked: 1, notTried: 1 }, alerts: null });
    expect(alertsRan).toBe(false);
  });

  it("does not run the alerts past the deadline or after another pass took the lease", async () => {
    let ran = 0;
    const alerts = async () => (ran++, { outcome: "nothing" as const, items: 0 });
    const deadline = new Date(START.getTime() + 60_000);
    sheets = fakeSheets(() => void (now = new Date(deadline.getTime() + 1)));
    expect(await runCoachPass(deps({ deadline, alerts }))).toMatchObject({ ran: true, alerts: null });
    now = START;
    sheets = fakeSheets(async () => {
      await db.update(schema.siteSettings).set({ value: { holder: "took-over", until: "2099-01-01T00:00:00Z" } }).where(eq(schema.siteSettings.key, LOCK));
    });
    expect(await runCoachPass(deps({ alerts }))).toMatchObject({ ran: true, alerts: null });
    expect(ran).toBe(0);
  });

  it("releases the lease when the pass throws", async () => {
    // The lease is taken; reading the inbox status then fails.
    const failing = new Proxy(db, {
      get(target, key) {
        if (key === "select") return () => { throw new Error("database gone"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(runCoachPass(deps({ db: failing }))).rejects.toThrow("database gone");
    expect(await lockRows()).toHaveLength(0);
  });
});

describe("checkNowText", () => {
  const ok = (over: Partial<{ imported: number; waiting: number; stoppedEarly: boolean }> = {}) =>
    ({ ran: true, inbox: { state: "ok", imported: 2, waiting: 1, stoppedEarly: false, notConnected: false, ...over }, trackers: null, sheets: null, alerts: null }) as const;

  it("gives the counts, and says when the pass stopped early", () => {
    expect(checkNowText(ok())).toEqual({ ok: true, text: "Checked: 2 imported, 1 waiting." });
    expect(checkNowText(ok({ stoppedEarly: true }))).toEqual({ ok: true, text: "Checked: 2 imported, 1 waiting. Stopped early; the next check continues." });
  });

  it("says when a check is already running, or Google needs connecting", () => {
    expect(checkNowText({ ran: false })).toEqual({ ok: false, text: "A check is already running. Try again in a few minutes." });
    const signIn = (notConnected: boolean) => checkNowText({ ran: true, inbox: { state: "signin_expired", imported: 0, waiting: 0, stoppedEarly: false, notConnected }, trackers: null, sheets: null, alerts: null });
    expect(signIn(true)).toEqual({ ok: false, text: NOT_CONNECTED_MESSAGE });
    expect(signIn(false)).toEqual({ ok: false, text: "The Google connection has expired or was removed. Reconnect Google on Settings." });
  });
});

describe("inboxEnabled", () => {
  it("is on only for exactly 1", () => {
    expect(inboxEnabled({ INBOX_ENABLED: "1" })).toBe(true);
    for (const v of [undefined, "", "0", "true", " 1"]) expect(inboxEnabled({ INBOX_ENABLED: v })).toBe(false);
  });
});
