import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { deleteClient } from "../people/delete";
import { openDiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import { GoogleNotConnected, GoogleTokenExpired } from "../sheets/google-api";
import type { DriveClient, DriveFile, DrivePermission } from "./drive-client";
import { DONE_STAMP, loadInboxFolders, pollInbox, zipTimeNeededMs, type PollDeps } from "./drive-inbox";
import { setImportSettings } from "./import-settings";
import { CUT_OFF, MAX_CUT_OFFS, retryWaitMs } from "./inbox-attempts";
import { LEASE_MS, takeLease } from "./inbox-lease";
import { getInboxStatus } from "./inbox-status";
import { makeZip } from "./zip-test-helpers";
import { testPg } from "../../db/test-pg";

// Fake exports only: fictional names, flat-colour images made with sharp.
const COACH = "Coach Demo";
const CLIENT = "Jordan Fictional";
const INBOX = "inbox-folder-0001";
const DONE = "done-folder-00001";
const SA = "app@example-project.iam.gserviceaccount.com";

let fileCounter = 0;

type FakeFile = DriveFile & { bytes: Uint8Array; parent: string; trashed: boolean };

/** An in-memory Drive with the two folders. `fail` makes the named call throw. */
function fakeDrive() {
  const files = new Map<string, FakeFile>();
  const perms: Record<string, DrivePermission[]> = {
    [INBOX]: [{ type: "user", role: "owner", emailAddress: "coach@example.com" }],
    [DONE]: [{ type: "user", role: "owner", emailAddress: "coach@example.com" }],
  };
  const folders: Record<string, { trashed: boolean; ownedByMe: boolean }> = {
    [INBOX]: { trashed: false, ownedByMe: true },
    [DONE]: { trashed: false, ownedByMe: true },
  };
  const fail = new Set<string>();
  const calls: string[] = [];
  const add = (name: string, bytes: Uint8Array, opts: { createdTime?: Date; mimeType?: string; parent?: string; sha256?: string | null; appProperties?: Record<string, string> } = {}) => {
    const id = `drive-file-${String(++fileCounter).padStart(6, "0")}`;
    files.set(id, {
      id,
      name,
      mimeType: opts.mimeType ?? "application/zip",
      size: bytes.byteLength,
      sha256: opts.sha256 === undefined ? createHash("sha256").update(bytes).digest("hex") : opts.sha256,
      md5: createHash("md5").update(bytes).digest("hex"),
      createdTime: opts.createdTime ?? new Date("2026-11-03T13:00:00Z"),
      appProperties: opts.appProperties ?? {},
      bytes,
      parent: opts.parent ?? INBOX,
      trashed: false,
    });
    return id;
  };
  const check = (op: string) => {
    calls.push(op);
    if (fail.has(op)) throw new Error(`fake ${op} failed for drive-file-1234567890123456789012345`);
  };
  const meta = (f: FakeFile): DriveFile => ({
    id: f.id, name: f.name, mimeType: f.mimeType, size: f.size, sha256: f.sha256, md5: f.md5, createdTime: f.createdTime, appProperties: { ...f.appProperties },
  });
  const client: DriveClient = {
    async folder(id) {
      check("folder");
      const f = folders[id];
      return { id, isFolder: Boolean(f), trashed: f?.trashed ?? false, ownedByMe: f?.ownedByMe ?? false };
    },
    async permissions(id) {
      check("permissions");
      return perms[id] ?? [];
    },
    async file(id) {
      check("file");
      return meta(files.get(id)!);
    },
    async list(folderId) {
      check("list");
      return [...files.values()].filter((f) => f.parent === folderId && !f.trashed).map(meta);
    },
    async download(id, max) {
      check("download");
      const f = files.get(id)!;
      if (f.bytes.byteLength > max) throw new Error("too large");
      return f.bytes;
    },
    async move(id, from, to, props) {
      check("move");
      const f = files.get(id)!;
      if (f.parent !== from) throw new Error("not in that folder");
      f.parent = to;
      f.appProperties = { ...f.appProperties, ...props };
    },
    async trash(id) {
      check("trash");
      files.get(id)!.trashed = true;
    },
  };
  return { files, perms, folders, fail, calls, add, client, inFolder: (id: string) => [...files.values()].filter((f) => f.parent === id && !f.trashed).map((f) => f.id) };
}

describe("pollInbox", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let base = "";
  let store: PhotoStore;
  let photo: Buffer;
  let clientId = "";
  let drive: ReturnType<typeof fakeDrive>;
  let now = new Date("2026-11-03T14:00:00Z");

  /** A one-check-in export (Monday 2 Nov) from the fake client; `extra` changes the bytes so each zip is distinct. */
  const exportZip = (extra = "") =>
    makeZip([
      { name: "_chat.txt", data: `[11/2/26, 8:00:00 AM] ${CLIENT}: ‎<attached: 00000001-PHOTO-2026-11-02-08-00-00.jpg>\n[11/2/26, 9:00:00 AM] ${COACH}: Thanks${extra}\n` },
      { name: "00000001-PHOTO-2026-11-02-08-00-00.jpg", data: photo, method: 0 },
    ]);
  const strangerZip = () => makeZip([{ name: "_chat.txt", data: `[11/2/26, 8:00:00 AM] Nobody Known: hello\n` }]);

  const deps = (over: Partial<PollDeps> = {}): PollDeps => ({
    db,
    photoStore: store,
    connect: async () => drive.client,
    folders: { inbox: INBOX, done: DONE },
    allowedEmails: [SA],
    now: () => now,
    ...over,
  });
  const importsFor = (source: string) => db.select().from(schema.checkinImports).where(eq(schema.checkinImports.source, source));

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "checkin-inbox-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10, g: 120, b: 200 } } }).jpeg().toBuffer();
    const [c] = await db.insert(schema.clients).values({ displayName: CLIENT, whatsappName: CLIENT, timezone: "America/New_York" }).returning();
    clientId = c.id;
    await db.insert(schema.checkinSchedules).values({ clientId, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    const s = await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    if (!s.ok) throw new Error("settings");
  });

  beforeEach(async () => {
    drive = fakeDrive();
    now = new Date("2026-11-03T14:00:00Z");
    await db.delete(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_status"));
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("saves not_set_up without the folders, and signs in to nothing", async () => {
    let connected = false;
    const s = await pollInbox(deps({ folders: null, connect: async () => ((connected = true), drive.client) }));
    expect(s).toMatchObject({ state: "not_set_up", imported: 0 });
    expect(connected).toBe(false);
    expect(await getInboxStatus(db)).toMatchObject({ state: "not_set_up" });
  });

  it("imports a zip, moves it to Done with a stamp, and records the import against the Drive id", async () => {
    const id = drive.add("WhatsApp Chat - Jordan Fictional.zip", exportZip());
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "ok", imported: 1, waiting: 0, message: null, lastOkAt: now.toISOString() });
    expect(drive.inFolder(INBOX)).toEqual([]);
    expect(drive.inFolder(DONE)).toEqual([id]);
    expect(drive.files.get(id)!.appProperties[DONE_STAMP]).toBe(now.toISOString());
    const rows = await importsFor(id);
    expect(rows.map((r) => r.status)).toEqual(["imported"]);
    expect(rows[0].clientId).toBe(clientId);
    // Drive's creation time is passed as the export time.
    expect(rows[0].coveredUntil?.toISOString()).toBe("2026-11-03T13:00:00.000Z");
  });

  it("leaves a zip that did not import in the inbox and waits longer before each retry", async () => {
    const id = drive.add("WhatsApp Chat - Someone.zip", strangerZip());
    expect(await pollInbox(deps())).toMatchObject({ state: "ok", imported: 0, waiting: 1, reasons: [expect.stringMatching(/No client's WhatsApp name matches/)] });
    expect(drive.inFolder(INBOX)).toEqual([id]);
    expect((await importsFor(id)).map((r) => r.status)).toEqual(["needs_client"]);

    // 14 minutes later: still waiting, no new attempt (the first wait is 15 minutes), and the reason is kept.
    now = new Date(now.getTime() + 14 * 60_000);
    expect((await pollInbox(deps()))!.reasons).toHaveLength(1);
    expect(await importsFor(id)).toHaveLength(1);
    now = new Date(now.getTime() + 2 * 60_000);
    await pollInbox(deps());
    expect(await importsFor(id)).toHaveLength(2);
    // The second wait is 30 minutes.
    now = new Date(now.getTime() + 20 * 60_000);
    await pollInbox(deps());
    expect(await importsFor(id)).toHaveLength(2);
    // retryNow skips the wait.
    await pollInbox(deps({ retryNow: true }));
    expect(await importsFor(id)).toHaveLength(3);
    expect(drive.calls.filter((c) => c === "download")).toHaveLength(3);
    expect(drive.inFolder(INBOX)).toEqual([id]);
  });

  it("doubles the retry wait up to 6 hours", () => {
    expect([0, 1, 2, 3, 6, 50].map(retryWaitMs)).toEqual([0, 15 * 60_000, 30 * 60_000, 60 * 60_000, 6 * 3_600_000, 6 * 3_600_000]);
  });

  it("starts the retries over when the file's content changes", async () => {
    const id = drive.add("WhatsApp Chat - Someone else.zip", strangerZip());
    await pollInbox(deps());
    const f = drive.files.get(id)!;
    f.bytes = exportZip(" (re-exported)");
    f.sha256 = createHash("sha256").update(f.bytes).digest("hex");
    now = new Date(now.getTime() + 60_000);
    expect(await pollInbox(deps())).toMatchObject({ imported: 1, waiting: 0 });
    expect(drive.inFolder(DONE)).toContain(id);
  });

  it("imports oldest first and counts non-zip files without touching them", async () => {
    const later = drive.add("b.zip", exportZip(" later"), { createdTime: new Date("2026-11-03T13:30:00Z") });
    const earlier = drive.add("a.zip", exportZip(" earlier"), { createdTime: new Date("2026-11-03T12:30:00Z") });
    const note = drive.add("note.pdf", new Uint8Array([1, 2, 3]), { mimeType: "application/pdf" });
    drive.add("A doc", new Uint8Array(), { mimeType: "application/vnd.google-apps.document", sha256: null });
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "ok", imported: 2, otherFiles: 2 });
    const order = (await db.select().from(schema.checkinImports).orderBy(schema.checkinImports.finishedAt)).filter((r) => r.source === later || r.source === earlier).map((r) => r.source);
    expect(order).toEqual([earlier, later]);
    expect(drive.inFolder(INBOX)).toHaveLength(2);
    expect(drive.inFolder(INBOX)).toContain(note);
  });

  it("refuses a shared folder and imports nothing", async () => {
    drive.add("x.zip", exportZip(" shared"));
    drive.perms[INBOX].push({ type: "anyone", role: "reader" });
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "error" });
    expect(s!.message).toMatch(/Check-in inbox folder is shared/);
    expect(drive.calls).not.toContain("download");
  });

  it("allows the app's service account on the folders", async () => {
    drive.perms[DONE].push({ type: "user", role: "writer", emailAddress: SA.toUpperCase() });
    expect(await pollInbox(deps())).toMatchObject({ state: "ok" });
  });

  it("refuses a folder in the trash or owned by someone else", async () => {
    drive.folders[DONE].trashed = true;
    expect((await pollInbox(deps()))!.message).toMatch(/Done folder is missing, in the trash/);
    drive.folders[DONE].trashed = false;
    drive.folders[INBOX].ownedByMe = false;
    expect((await pollInbox(deps()))!.message).toMatch(/Check-in inbox folder is missing/);
  });

  it("saves signin_expired when the token is refused, keeping the last good time", async () => {
    await pollInbox(deps());
    const good = (await getInboxStatus(db))!.lastOkAt;
    now = new Date(now.getTime() + 5 * 60_000);
    const s = await pollInbox(deps({ connect: async () => { throw new GoogleTokenExpired(); } }));
    expect(s).toMatchObject({ state: "signin_expired", lastOkAt: good, checkedAt: now.toISOString() });
    expect(s!.message).toMatch(/consent\.py/);
  });

  it("saves the error's own message for signin_expired, so the server's says to reconnect on Settings", async () => {
    const s = await pollInbox(deps({ connect: async () => { throw new GoogleNotConnected(); } }));
    expect(s).toMatchObject({ state: "signin_expired", message: "Google is not connected yet. Connect Google on Settings." });
    const t = await pollInbox(deps({ connect: async () => { throw new GoogleTokenExpired("db"); } }));
    expect(t!.message).toMatch(/Reconnect Google on Settings/);
    expect(t!.message).not.toMatch(/consent/);
  });

  it("redacts ids from a Drive error and carries on with the next zip", async () => {
    drive.add("first.zip", exportZip(" one"), { createdTime: new Date("2026-11-03T10:00:00Z") });
    const second = drive.add("second.zip", exportZip(" two"), { createdTime: new Date("2026-11-03T11:00:00Z") });
    let downloads = 0;
    const real = drive.client.download;
    drive.client.download = async (id, max) => {
      if (downloads++ === 0) throw new Error("network down for drive-file-1234567890123456789012345");
      return real(id, max);
    };
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "error", imported: 1, waiting: 1 });
    expect(s!.message).toBe("network down for <id>");
    expect(drive.inFolder(DONE)).toContain(second);
  });

  it("never puts a failed query's text, which holds its values, in the saved status", async () => {
    const failedQuery = () => Object.assign(new Error(`Failed query: select "name" from "checkin_imports"\nparams: ${CLIENT}`), { cause: { code: "57P01" } });
    const s = await pollInbox(deps({ connect: async () => { throw failedQuery(); } }));
    expect(s!.message).toMatch(/^Could not sign in to Google: a database query failed \(57P01\)/);

    const id = drive.add("a.zip", exportZip(" failed query"));
    drive.client.download = async () => { throw failedQuery(); };
    const t = await pollInbox(deps());
    expect(t).toMatchObject({ state: "error", waiting: 1, message: expect.stringMatching(/^a database query failed \(57P01\)/) });
    expect(t!.retries[id].problem).toBe(t!.message);
    expect(JSON.stringify(await getInboxStatus(db))).not.toContain(CLIENT);
  });

  it("does not import a download that does not match Drive's checksum", async () => {
    const id = drive.add("c.zip", exportZip(" checksum"));
    drive.files.get(id)!.sha256 = "0".repeat(64);
    const s = await pollInbox(deps());
    expect(s!.message).toMatch(/did not match Drive's checksum/);
    expect(await importsFor(id)).toHaveLength(0);
    expect(drive.inFolder(INBOX)).toContain(id);
  });

  it("re-imports harmlessly when the move to Done failed", async () => {
    const id = drive.add("m.zip", exportZip(" move"));
    drive.fail.add("move");
    expect(await pollInbox(deps())).toMatchObject({ state: "error", imported: 0, waiting: 1 });
    drive.fail.delete("move");
    // A thrown error waits too, so a failing move does not re-import every pass.
    now = new Date(now.getTime() + 10 * 60_000);
    expect(await pollInbox(deps())).toMatchObject({ state: "error", imported: 0 });
    expect(drive.calls.filter((c) => c === "download")).toHaveLength(1);
    now = new Date(now.getTime() + 6 * 60_000);
    expect(await pollInbox(deps())).toMatchObject({ state: "ok", imported: 1, retries: {} });
    const rows = (await importsFor(id)).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    expect(rows.map((r) => r.status)).toEqual(["imported", "imported"]);
    expect(rows[1].counts).toMatchObject({ messagesNew: 0 });
    expect(drive.inFolder(DONE)).toContain(id);
  });

  it("trashes only stamped Done zips older than 7 days whose import is on record", async () => {
    const id = drive.add("old.zip", exportZip(" old"));
    await pollInbox(deps());
    // Put there by hand (no stamp), and stamped but never imported.
    const byHand = drive.add("hand.zip", exportZip(" hand"), { parent: DONE });
    const unknown = drive.add("unknown.zip", exportZip(" unknown"), { parent: DONE, appProperties: { [DONE_STAMP]: "2026-10-01T00:00:00Z" } });

    now = new Date(now.getTime() + 7 * 86_400_000 - 60_000);
    expect(await pollInbox(deps())).toMatchObject({ purged: 0 });
    now = new Date(now.getTime() + 2 * 60_000);
    expect(await pollInbox(deps())).toMatchObject({ state: "ok", purged: 1 });
    expect(drive.files.get(id)!.trashed).toBe(true);
    expect(drive.inFolder(DONE).sort()).toEqual([byHand, unknown].sort());
  });

  it("does not trash a Done zip whose content no longer matches the import", async () => {
    const id = drive.add("swap.zip", exportZip(" swap"));
    await pollInbox(deps());
    drive.files.get(id)!.sha256 = "f".repeat(64);
    now = new Date(now.getTime() + 8 * 86_400_000);
    expect(await pollInbox(deps())).toMatchObject({ purged: 0 });
    expect(drive.files.get(id)!.trashed).toBe(false);
  });

  it("records a zip over 1 GB as failed without downloading it", async () => {
    const id = drive.add("huge.zip", exportZip(" huge"));
    drive.files.get(id)!.size = 1024 * 1024 * 1024 + 1;
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "ok", waiting: 1, reasons: ["The export is larger than 1 GB, the most the importer reads."] });
    expect(drive.calls).not.toContain("download");
    expect((await importsFor(id)).map((r) => r.status)).toEqual(["failed"]);
  });

  it("checks the download against the MD5 when Drive gives no SHA-256", async () => {
    const good = drive.add("nosha.zip", exportZip(" nosha"), { sha256: null });
    expect(await pollInbox(deps())).toMatchObject({ state: "ok", imported: 1 });
    expect(drive.inFolder(DONE)).toContain(good);
    const bad = drive.add("badmd5.zip", exportZip(" badmd5"), { sha256: null });
    drive.files.get(bad)!.md5 = "0".repeat(32);
    expect((await pollInbox(deps()))!.message).toMatch(/did not match Drive's checksum/);
    expect(drive.inFolder(INBOX)).toContain(bad);
  });

  it("does not move an export that changed in Drive during the import", async () => {
    const id = drive.add("changing.zip", exportZip(" changing"));
    const real = drive.client.download;
    drive.client.download = async (fid, max) => {
      const bytes = await real(fid, max);
      drive.files.get(fid)!.sha256 = "e".repeat(64);
      return bytes;
    };
    expect((await pollInbox(deps()))!.message).toMatch(/changed in Drive while it was imported/);
    expect(drive.inFolder(INBOX)).toContain(id);
  });

  it("gives up the pass when another pass takes over the lease", async () => {
    drive.add("l1.zip", exportZip(" l1"), { createdTime: new Date("2026-11-03T10:00:00Z") });
    drive.add("l2.zip", exportZip(" l2"), { createdTime: new Date("2026-11-03T11:00:00Z") });
    const real = drive.client.move;
    drive.client.move = async (...a) => {
      await real(...a);
      // Someone else holds the lease now.
      await db
        .update(schema.siteSettings)
        .set({ value: { holder: "other", until: "2099-01-01T00:00:00Z" } })
        .where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
    };
    const s = await pollInbox(deps());
    expect(s).toMatchObject({ state: "error", imported: 1, waiting: 1 });
    expect(s!.message).toMatch(/Another pass took over/);
    expect(drive.calls.filter((c) => c === "list")).toHaveLength(1);
    // The other pass's lease is left alone.
    const [lock] = await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
    expect(lock.value).toMatchObject({ holder: "other" });
    await db.delete(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
  });

  it("shows only fixed reasons, never a zip's entry names", async () => {
    const dup = makeZip([
      { name: "WhatsApp Chat - Jordan Fictional.txt", data: "x" },
      { name: "WhatsApp Chat - Jordan Fictional.txt", data: "y" },
    ]);
    drive.add("dup.zip", dup);
    drive.add("notzip.zip", new Uint8Array([1, 2, 3, 4]));
    const s = await pollInbox(deps());
    expect(s!.reasons.sort()).toEqual(["Not a zip file", "The export could not be read; it may be damaged or not a WhatsApp chat export."]);
    expect(JSON.stringify(s)).not.toContain("Jordan");
  });

  it("does not take a checksum Drive adds after the listing for a change", async () => {
    const id = drive.add("late-sha.zip", exportZip(" late"), { sha256: null });
    const real = drive.client.file;
    drive.client.file = async (fid) => ({ ...(await real(fid)), sha256: "a".repeat(64) });
    expect(await pollInbox(deps())).toMatchObject({ state: "ok", imported: 1 });
    expect(drive.inFolder(DONE)).toContain(id);
  });

  it("lets the same holder take back a lease it left behind", async () => {
    await db.insert(schema.siteSettings).values({ key: "checkin_inbox_lock", value: { holder: "runner-1", until: "2099-01-01T00:00:00Z" } });
    expect(await pollInbox(deps())).toBeNull();
    expect(await pollInbox(deps({ holder: "runner-1" }))).toMatchObject({ state: "ok" });
    expect(await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"))).toHaveLength(0);
  });

  it("runs one pass at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    drive.add("slow.zip", exportZip(" slow"));
    const first = pollInbox(deps({ connect: async () => (await gate, drive.client) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(await pollInbox(deps())).toBeNull();
    release();
    expect(await first).toMatchObject({ imported: 1 });
    // The lease is released afterwards.
    expect(await pollInbox(deps())).not.toBeNull();
  });

  it("stops between zips when asked", async () => {
    drive.add("s1.zip", exportZip(" s1"), { createdTime: new Date("2026-11-03T10:00:00Z") });
    drive.add("s2.zip", exportZip(" s2"), { createdTime: new Date("2026-11-03T11:00:00Z") });
    let checks = 0;
    const s = await pollInbox(deps({ shouldStop: () => checks++ >= 1 }));
    expect(s).toMatchObject({ imported: 1, waiting: 1, stoppedEarly: true, reasons: ["The last pass stopped before trying every export."] });
    // The Done folder is never listed, so nothing is purged.
    expect(drive.calls.filter((c) => c === "list")).toHaveLength(1);
  });

  it("refuses a held lease without its holder, before signing in", async () => {
    let connected = false;
    await expect(pollInbox(deps({ leaseHeld: true, connect: async () => ((connected = true), drive.client) }))).rejects.toThrow(/leaseHeld needs the holder/);
    expect(connected).toBe(false);
  });

  it("works under a lease the caller holds, renews it for the given length, and leaves it to the caller", async () => {
    drive.add("held.zip", exportZip(" held"));
    expect(await takeLease(db, "caller-1", now, 60_000)).toBe(true);
    expect(await pollInbox(deps({ holder: "caller-1", leaseHeld: true, leaseMs: 14 * 60_000 }))).toMatchObject({ state: "ok", imported: 1 });
    const [lock] = await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
    expect(lock.value).toEqual({ holder: "caller-1", until: new Date(now.getTime() + 14 * 60_000).toISOString() });
    await db.delete(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
  });

  it("takes the local runner's 30-minute lease by default", async () => {
    let until = "";
    await pollInbox(deps({
      connect: async () => {
        const [lock] = await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "checkin_inbox_lock"));
        until = (lock.value as { until: string }).until;
        return drive.client;
      },
    }));
    expect(until).toBe(new Date(now.getTime() + LEASE_MS).toISOString());
    expect(LEASE_MS).toBe(30 * 60_000);
  });

  it("does not start a zip the time left cannot cover, recording no failure and no back-off", async () => {
    const id = drive.add("late.zip", exportZip(" late"));
    const size = drive.files.get(id)!.size!;
    const s = await pollInbox(deps({ timeLeftMs: () => zipTimeNeededMs(size) }));
    expect(s).toMatchObject({ state: "ok", imported: 0, waiting: 1, stoppedEarly: true, retries: {}, reasons: ["The last pass stopped before trying every export."] });
    expect(drive.calls).not.toContain("download");
    expect(await importsFor(id)).toEqual([]);
    // With the time, the next pass imports it at once.
    expect(await pollInbox(deps({ timeLeftMs: () => zipTimeNeededMs(size) + 1 }))).toMatchObject({ imported: 1, waiting: 0 });
  });

  it("counts a download our own deadline aborted as stopping early, not as the zip's failure", async () => {
    const id = drive.add("slow.zip", exportZip(" slow"));
    let past = false;
    const timedOut = (shouldStop: () => boolean) =>
      pollInbox(deps({
        shouldStop,
        connect: async () => ({
          ...drive.client,
          download: async () => {
            past = true;
            throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
          },
        }),
      }));
    const s = await timedOut(() => past);
    expect(s).toMatchObject({ state: "ok", imported: 0, waiting: 1, stoppedEarly: true, retries: {} });
    expect(await importsFor(id)).toEqual([]);
    // A timeout before the deadline (a stuck call) is the zip's problem as before: a retry entry with its back-off.
    const t = await timedOut(() => false);
    expect(t?.retries[id]).toMatchObject({ count: 1 });
  });

  it("records an import as cut off while it runs, and removes the record once it ends", async () => {
    const id = drive.add("a.zip", exportZip(" watched"));
    let during: string[] = [];
    // The photo is already stored by earlier tests, so the import checks it rather than writing it.
    const watching: PhotoStore = { ...store, verify: async (ref) => ((during = (await importsFor(id)).map((r) => r.error ?? "")), store.verify(ref)) };
    expect(await pollInbox(deps({ photoStore: watching }))).toMatchObject({ imported: 1 });
    expect(during).toEqual([CUT_OFF]);
    expect((await importsFor(id)).map((r) => r.status)).toEqual(["imported"]);
  });

  /** The test database, with `insert`, `select` or `delete` swapped by `over` (each given the real database's call). */
  const dbWith = (over: Partial<Record<"insert" | "select" | "delete", (real: typeof db) => unknown>>) =>
    new Proxy(db, {
      get(target, key, receiver) {
        const swap = over[key as keyof typeof over];
        if (swap) return swap(target);
        const v = Reflect.get(target, key, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof db;

  it("removes the cut-off record when the import throws", async () => {
    const id = drive.add("a.zip", exportZip(" throws"));
    let armed = false;
    // The first read after the record is written (the import's own first query) fails.
    const flaky = dbWith({
      insert: (real) => (table: typeof schema.checkinImports) => ((armed ||= table === schema.checkinImports), real.insert(table)),
      select: (real) => (...args: Parameters<typeof real.select>) => {
        if (armed) {
          armed = false;
          throw new Error("fake database failure");
        }
        return real.select(...args);
      },
    });
    const s = await pollInbox(deps({ db: flaky }));
    expect(s).toMatchObject({ state: "error", imported: 0, message: "fake database failure" });
    expect(await importsFor(id)).toEqual([]);
  });

  it("keeps the import's own result when the cut-off record cannot be removed, leaving the record as one cut-off", async () => {
    const id = drive.add("a.zip", exportZip(" stuck record"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const noDelete = dbWith({
      delete: (real) => (table: typeof schema.checkinImports) =>
        table === schema.checkinImports ? { where: () => Promise.reject(new Error("fake delete failure")) } : real.delete(table),
    });
    try {
      expect(await pollInbox(deps({ db: noDelete }))).toMatchObject({ state: "ok", imported: 1 });
      expect(logged).toHaveBeenCalledWith(expect.any(String), "Error");
    } finally {
      logged.mockRestore();
    }
    expect(drive.inFolder(DONE)).toContain(id);
    expect((await importsFor(id)).map((r) => r.error ?? r.status).sort()).toEqual([CUT_OFF, "imported"].sort());
  });

  it("records the cut-off under the downloaded bytes' sha256 when Drive gives none yet", async () => {
    const bytes = exportZip(" no hash yet");
    const id = drive.add("a.zip", bytes, { sha256: null });
    let during: string[] = [];
    const watching: PhotoStore = { ...store, verify: async (ref) => ((during = (await importsFor(id)).map((r) => r.zipSha256)), store.verify(ref)) };
    await pollInbox(deps({ photoStore: watching }));
    expect(during).toEqual([createHash("sha256").update(bytes).digest("hex")]);
  });

  /** What a pass killed mid-import leaves behind: its cut-off record, `minutesAgo` before now. */
  const killedAttempt = (id: string, minutesAgo: number) =>
    db.insert(schema.checkinImports).values({
      source: id,
      zipSha256: drive.files.get(id)!.sha256!,
      status: "failed",
      startedAt: new Date(now.getTime() - minutesAgo * 60_000),
      finishedAt: new Date(now.getTime() - minutesAgo * 60_000),
      error: CUT_OFF,
    });

  it("tries a zip whose last import was cut off after the others, with the usual wait", async () => {
    const stuck = drive.add("a.zip", exportZip(" stuck"), { createdTime: new Date("2026-11-03T12:30:00Z") });
    const next = drive.add("b.zip", exportZip(" next"), { createdTime: new Date("2026-11-03T13:30:00Z") });
    await killedAttempt(stuck, 20);
    expect(await pollInbox(deps())).toMatchObject({ imported: 2, waiting: 0 });
    const order = (await db.select().from(schema.checkinImports).orderBy(schema.checkinImports.finishedAt))
      .filter((r) => r.status === "imported" && (r.source === stuck || r.source === next))
      .map((r) => r.source);
    expect(order).toEqual([next, stuck]);

    // Within the 15-minute wait after one cut-off, it is not tried, and the coach is told why.
    const waiting = drive.add("c.zip", exportZip(" waiting"));
    await killedAttempt(waiting, 5);
    expect(await pollInbox(deps())).toMatchObject({ imported: 0, waiting: 1, reasons: [CUT_OFF] });
  });

  it(`gives up on a zip cut off ${MAX_CUT_OFFS} times, even with retryNow, and imports the next one`, async () => {
    const poison = drive.add("a.zip", exportZip(" poison"), { createdTime: new Date("2026-11-03T12:30:00Z") });
    const next = drive.add("b.zip", exportZip(" after poison"), { createdTime: new Date("2026-11-03T13:30:00Z") });
    for (let i = 0; i < MAX_CUT_OFFS; i++) await killedAttempt(poison, 600 - i * 100);
    const s = await pollInbox(deps({ retryNow: true }));
    expect(s).toMatchObject({ state: "ok", imported: 1, waiting: 1, reasons: [expect.stringMatching(/^This export stopped the import 3 times before it finished/)] });
    expect(drive.inFolder(INBOX)).toEqual([poison]);
    expect(drive.inFolder(DONE)).toEqual([next]);
    // Not downloaded, and nothing more recorded for it, so it stays given up.
    expect(drive.calls.filter((c) => c === "download")).toHaveLength(1);
    expect(await importsFor(poison)).toHaveLength(MAX_CUT_OFFS);

    // New content under the same id starts over.
    const f = drive.files.get(poison)!;
    f.bytes = exportZip(" poison re-exported");
    f.sha256 = createHash("sha256").update(f.bytes).digest("hex");
    expect(await pollInbox(deps())).toMatchObject({ imported: 1, waiting: 0 });
  });

  it("allows 30 s plus a second a megabyte for a zip", () => {
    expect(zipTimeNeededMs(0)).toBe(30_000);
    expect(zipTimeNeededMs(32 * 1024 * 1024)).toBe(62_000);
    expect(zipTimeNeededMs(200 * 1024 * 1024)).toBe(230_000);
  });

  // Last in this block: it deletes the shared fake client.
  it("still trashes a deleted person's Done zip after 7 days", async () => {
    const id = drive.add("bye.zip", exportZip(" bye"));
    await pollInbox(deps());
    expect(drive.inFolder(DONE)).toContain(id);
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
    try {
      const files = { photoStore: async () => store };
      expect(await deleteClient(db, clientId, CLIENT, files, now)).toMatchObject({ ok: true });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await importsFor(id)).toEqual([expect.objectContaining({ status: "imported", clientId: null, review: [] })]);
    now = new Date(now.getTime() + 8 * 86_400_000);
    expect(await pollInbox(deps())).toMatchObject({ state: "ok" });
    expect(drive.files.get(id)!.trashed).toBe(true);
  });
});

describe("loadInboxFolders", () => {
  it("needs both ids", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "inbox-config-"));
    const { writeFile } = await import("node:fs/promises");
    expect(await loadInboxFolders({ dir })).toBeNull();
    await writeFile(path.join(dir, "checkin-inbox-folder-id"), "inbox-folder-0001\n");
    expect(await loadInboxFolders({ dir })).toBeNull();
    await writeFile(path.join(dir, "checkin-done-folder-id"), "  \n");
    expect(await loadInboxFolders({ dir })).toBeNull();
    await writeFile(path.join(dir, "checkin-done-folder-id"), "inbox-folder-0001");
    expect(await loadInboxFolders({ dir })).toBeNull();
    await writeFile(path.join(dir, "checkin-done-folder-id"), "done-folder-00001");
    expect(await loadInboxFolders({ dir })).toEqual({ inbox: INBOX, done: DONE });
    await rm(dir, { recursive: true, force: true });
  });
});
