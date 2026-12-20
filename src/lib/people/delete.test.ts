import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/pglite";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { blobPaths, blobPhotoStore } from "../photos/blob-store";
import { memoryBlobClient } from "../photos/blob-test-helpers";
import { openDiskPhotoStore, type DiskPhotoStore } from "../photos/disk-store";
import { appBackupDir, DEFAULT_BACKUP_DIR, deleteApplication, deleteClient, deletionPreview } from "./delete";
import { sweepOrphanFiles } from "./sweep";

// Fictional people only: example.com addresses and 555 numbers.
const NOW = new Date("2026-11-15T15:00:00Z");
// Older than an open checkout's 48 hours, so its Stripe session can no longer be paid.
const EXPIRED = new Date("2026-11-12T15:00:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;
let tmp: string;
let photoDir: string;
let backupDir: string;
let store: DiskPhotoStore;
let n = 0;

const opts = () => ({ photoStore: async () => store, backupDir });

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  tmp = await mkdtemp(path.join(tmpdir(), "person-delete-"));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  photoDir = path.join(tmp, `photos-${++n}`);
  backupDir = path.join(tmp, `backups-${n}`);
  await mkdir(path.join(tmp, "repo"), { recursive: true });
  store = await openDiskPhotoStore(photoDir, { repoDir: path.join(tmp, "repo") });
  for (const t of [schema.checkinMessages, schema.photos, schema.subscriptions, schema.payments, schema.checkouts, schema.applications, schema.checkinImports, schema.auditLog])
    await db.delete(t);
  await db.delete(schema.clients);
});

const sha = (k: number) => k.toString(16).padStart(64, "0");

/**
 * Writes a photo's two files straight into the store's layout (remove only deletes them, so any bytes do), dated two
 * hours ago like a photo imported long before, unless `fresh`.
 */
async function photoFiles(hash: string, fresh = false) {
  const sub = path.join(store.root, hash.slice(0, 2));
  await mkdir(sub, { recursive: true, mode: 0o700 });
  const at = new Date(Date.now() - 2 * 3_600_000);
  for (const [name, body] of [[`${hash}.jpg`, "full"], [`${hash}.view.jpg`, "view"]]) {
    await writeFile(path.join(sub, name), body);
    if (!fresh) await utimes(path.join(sub, name), at, at);
  }
}
const hasFiles = (hash: string) => existsSync(path.join(store.root, hash.slice(0, 2), `${hash}.jpg`)) || existsSync(path.join(store.root, hash.slice(0, 2), `${hash}.view.jpg`));

async function photo(hash: string) {
  await db
    .insert(schema.photos)
    .values({ sha256: hash, ext: "jpg", width: 1, height: 1, fileSha256: hash, fileBytes: 4, viewSha256: hash, viewWidth: 1, viewHeight: 1, method: "lossless" })
    .onConflictDoNothing();
  await photoFiles(hash);
}

async function message(clientId: string, hash: string | null, checkinId: string | null = null) {
  await db.insert(schema.checkinMessages).values({
    clientId,
    fingerprint: `fp-${++n}`,
    checkinId,
    kind: "photo",
    sentAt: NOW,
    wallTime: "10:00",
    text: "",
    textAsOf: NOW,
    photoSha256: hash,
  });
}

/** A client with something in every table that refers to them. */
async function fullClient(name = "Avery Test", email = "avery@example.com") {
  const [c] = await db
    .insert(schema.clients)
    .values({ displayName: name, email, phone: "(555) 555-0100", timezone: "America/Chicago", status: "active", sheetFileId: `sheet-${++n}`, paidThrough: "2026-10-01", whatsappName: name })
    .returning();
  const [ck] = await db.insert(schema.checkins).values({ clientId: c.id, receivedAt: NOW, week: 1 }).returning();
  const [pv] = await db.insert(schema.planVersions).values({ clientId: c.id, version: 1, data: {} }).returning();
  await db.insert(schema.planChanges).values({ clientId: c.id, planVersionId: pv.id, fieldPath: "targets.high.protein" });
  await db.insert(schema.trackerDays).values({ clientId: c.id, date: "2026-11-01", week: 1 });
  await db.insert(schema.clientWeeks).values({ clientId: c.id, week: 1, notes: "Felt good." });
  await db.insert(schema.importedPlanLog).values({ clientId: c.id, fromWeek: 1, position: 1 });
  await db.insert(schema.scheduleExceptions).values({ clientId: c.id, originalDate: "2026-11-02", newDate: "2026-11-03" });
  await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
  await db.insert(schema.sheetBackups).values({ clientId: c.id, kind: "convert", data: { kind: "sheet-conversion-backup" } });
  await db.insert(schema.subscriptions).values({ stripeSubscriptionId: `sub_${n}`, clientId: c.id, status: "ended", endsOn: "2026-10-01", eventAt: NOW });
  await db.insert(schema.payments).values({
    clientId: c.id,
    stripeObjectId: `in_${n}`,
    kind: "monthly",
    amountCents: 15000,
    currency: "USD",
    stripeSubscriptionId: `sub_${n}`,
    paidAt: NOW,
    paidThrough: "2026-10-01",
    source: "checkout",
  });
  const app = { name, email: email.toUpperCase(), timezone: "UTC", goal: "Get stronger.", experience: "None.", trainingDays: 3 };
  await db.insert(schema.applications).values([{ ...app, clientId: c.id, status: "converted" }, { ...app, status: "reviewed" }]);
  const co = { name, email, phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD" };
  const [paidCheckout] = await db.insert(schema.checkouts).values([{ ...co, clientId: c.id, status: "paid" }, { ...co, status: "open", createdAt: EXPIRED }]).returning();
  await db.insert(schema.intakes).values({
    checkoutId: paidCheckout.id,
    clientId: c.id,
    formVersion: 1,
    answers: { goal: "Get stronger." },
    checkinWeekday: 1,
    waiverVersion: 1,
    waiverSha256: sha(0),
    signedName: name,
    signedAt: NOW,
  });
  const run = { zipSha256: `zip-${n}`, startedAt: NOW, finishedAt: NOW };
  await db.insert(schema.checkinImports).values([
    { ...run, source: `drive-imported-${n}`, clientId: c.id, status: "imported", counts: { messagesNew: 3 }, review: [{ kind: "photo_problem" }] },
    { ...run, source: `drive-failed-${n}`, clientId: c.id, status: "failed", error: "bad zip" },
    { ...run, source: `drive-waiting-${n}`, status: "needs_client", review: [{ kind: "client_not_matched", senders: [` ${name.toUpperCase()} `], clientIds: [] }] },
  ]);
  const hash = sha(++n);
  await photo(hash);
  await message(c.id, hash, ck.id);
  await message(c.id, null);
  await mkdir(backupDir, { recursive: true });
  await writeFile(path.join(backupDir, `convert-${c.id}-2026-11-01T00-00-00-000Z.json`), "{}");
  return { client: c, photo: hash };
}

const rowsFor = async (clientId: string) => {
  const tables = [
    schema.checkins,
    schema.planVersions,
    schema.planChanges,
    schema.trackerDays,
    schema.clientWeeks,
    schema.importedPlanLog,
    schema.scheduleExceptions,
    schema.checkinSchedules,
    schema.checkinMessages,
    schema.subscriptions,
    schema.applications,
    schema.checkouts,
    schema.checkinImports,
    schema.payments,
    schema.intakes,
    schema.sheetBackups,
  ] as const;
  const out: number[] = [];
  for (const t of tables) out.push((await db.select({ n: count() }).from(t).where(eq(t.clientId, clientId)))[0].n);
  return out;
};

describe("deleteClient", () => {
  it("empties every table for the person and keeps their payments unlinked", async () => {
    const { client, photo: hash } = await fullClient();
    await db.insert(schema.checkinImports).values({ source: "drive-stranger", zipSha256: "s", status: "needs_client", startedAt: NOW, finishedAt: NOW, review: [{ kind: "client_not_matched", senders: ["Nobody Known"], clientIds: [] }] });
    const preview = await deletionPreview(db, client.id, NOW);
    expect(preview).toEqual({
      ok: true,
      name: "Avery Test",
      counts: { checkins: 1, messages: 2, photos: 1, planVersions: 1, applications: 2, checkouts: 2, intakes: 1, paymentsKept: 1 },
      sheetFileId: client.sheetFileId,
      refusals: [],
    });

    const result = await deleteClient(db, client.id, "  avery   TEST ", opts(), NOW);
    expect(result).toMatchObject({ ok: true, sheetFileId: client.sheetFileId, leftovers: { photoFilesRemoved: 1, backupsRemoved: 1, notRemoved: 0 } });
    expect(await db.select().from(schema.clients)).toEqual([]);
    expect(await rowsFor(client.id)).toEqual(Array(16).fill(0));
    // The successful import run stays, emptied and unlinked, so the inbox still trashes its zip from Done; the failed
    // run and the one waiting for a client that names them go. Someone else's waiting run stays.
    expect(await db.select().from(schema.checkinImports).orderBy(schema.checkinImports.source)).toEqual([
      expect.objectContaining({ source: expect.stringMatching(/^drive-imported-/), zipSha256: expect.stringMatching(/^zip-/), status: "imported", clientId: null, review: [], counts: {}, error: null }),
      expect.objectContaining({ source: "drive-stranger", status: "needs_client" }),
    ]);
    expect(await db.select().from(schema.applications)).toEqual([]);
    expect(await db.select().from(schema.checkouts)).toEqual([]);
    expect(await db.select().from(schema.photos)).toEqual([]);
    const [kept] = await db.select().from(schema.payments);
    expect(kept).toMatchObject({ clientId: null, amountCents: 15000, currency: "USD", kind: "monthly", source: "checkout" });
    expect(hasFiles(hash)).toBe(false);
    expect(await readdir(backupDir)).toEqual([]);

    const audit = await db.select().from(schema.auditLog);
    expect(audit).toEqual([expect.objectContaining({ action: "person.delete", entityId: client.id, meta: expect.objectContaining({ checkins: 1, paymentsKept: 1 }) })]);
    expect(JSON.stringify(audit)).not.toMatch(/Avery|avery@|555-010/i);
  });

  it("keeps a photo another client's message shares, and leaves other people alone", async () => {
    const { client, photo: hash } = await fullClient();
    const other = await fullClient("Blake Test", "blake@example.com");
    await message(other.client.id, hash);
    const before = await rowsFor(other.client.id);

    expect((await deletionPreview(db, client.id, NOW)).ok && (await deletionPreview(db, client.id, NOW))).toMatchObject({ counts: { photos: 0 } });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toMatchObject({ ok: true, leftovers: { photoFilesRemoved: 0 } });
    expect(hasFiles(hash)).toBe(true);
    expect(hasFiles(other.photo)).toBe(true);
    expect((await db.select().from(schema.photos)).map((p) => p.sha256).sort()).toEqual([hash, other.photo].sort());
    expect(await rowsFor(other.client.id)).toEqual(before);
    expect((await db.select().from(schema.applications)).every((a) => a.email === "BLAKE@EXAMPLE.COM")).toBe(true);
    expect(await readdir(backupDir)).toEqual([`convert-${other.client.id}-2026-11-01T00-00-00-000Z.json`]);
  });

  it("refuses while a monthly plan is live, including one with no subscription row", async () => {
    const { client } = await fullClient();
    await db.update(schema.subscriptions).set({ status: "active", endsOn: null });
    const live = "This person has a monthly plan that has not ended. Cancel it in Stripe first, then delete them.";
    expect(await deletionPreview(db, client.id, NOW)).toMatchObject({ refusals: [live] });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: live });

    await db.delete(schema.subscriptions);
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: live });
    expect(await db.select().from(schema.clients)).toHaveLength(1);

    // Cancelling, with its end date passed, counts as ended, as the Billing panel shows it.
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: (await db.select().from(schema.payments))[0].stripeSubscriptionId!, clientId: client.id, status: "cancelling", endsOn: "2026-11-01", eventAt: NOW });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toMatchObject({ ok: true });
  });

  it("refuses while a bank payment is settling, or when the name does not match", async () => {
    const { client } = await fullClient();
    await db.update(schema.checkouts).set({ status: "pending" }).where(eq(schema.checkouts.status, "open"));
    const pending = "A bank payment from this person is still settling. Wait for Stripe to say it was paid or failed.";
    expect(await deletionPreview(db, client.id, NOW)).toMatchObject({ refusals: [pending] });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: pending });
    await db.update(schema.checkouts).set({ status: "open" }).where(eq(schema.checkouts.status, "pending"));
    expect(await deleteClient(db, client.id, "Avery Tess", opts(), NOW)).toEqual({ ok: false, message: "Type the person's name exactly as shown to confirm." });

    // A checkout started under their email in the last 48 hours: its Stripe session may still be paid.
    await db.update(schema.checkouts).set({ createdAt: new Date(NOW.getTime() - 47 * 3_600_000) }).where(eq(schema.checkouts.status, "open"));
    const started = "This person started a checkout in the last 2 days and may still be paying. Try again in an hour. If this still shows then, try again once 2 days have passed.";
    expect(await deletionPreview(db, client.id, NOW)).toMatchObject({ refusals: [started] });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: started });
    expect(await db.select().from(schema.checkouts)).toHaveLength(2);
    expect(await db.select().from(schema.clients)).toHaveLength(1);
    expect(await db.select().from(schema.auditLog)).toEqual([]);
  });

  it("compares the typed name in one Unicode form", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Zoe\u0301 Test", timezone: "UTC", status: "active" }).returning();
    expect(await deleteClient(db, c.id, "zo\u00e9 test", opts(), NOW)).toMatchObject({ ok: true });
  });

  it("leaves a photo file changed in the last hour to the sweep, and counts it", async () => {
    const { client, photo: hash } = await fullClient();
    await photoFiles(hash, true);
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toMatchObject({ ok: true, leftovers: { photoFilesRemoved: 0, notRemoved: 1 } });
    expect(hasFiles(hash)).toBe(true);
  });

  it("deletes a waiting import naming them by display name when they have no WhatsApp name", async () => {
    const { client } = await fullClient();
    await db.update(schema.clients).set({ whatsappName: null });
    await db.insert(schema.checkinImports).values({ source: "drive-by-name", zipSha256: "d", status: "needs_client", startedAt: NOW, finishedAt: NOW, review: [{ kind: "client_not_matched", senders: ["avery test"], clientIds: [] }] });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toMatchObject({ ok: true });
    expect((await db.select().from(schema.checkinImports)).map((r) => r.status)).toEqual(["imported"]);
  });

  it("refuses in the demo before touching anything", async () => {
    const { client } = await fullClient();
    vi.stubEnv("DATABASE_URL", "");
    expect(await deletionPreview(db, client.id, NOW)).toMatchObject({ refusals: ["Nobody can be deleted in the shared demo."] });
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: "Nobody can be deleted in the shared demo." });
    expect(await db.select().from(schema.clients)).toHaveLength(1);
  });

  it("counts files it could not remove, and the sweep removes them later", async () => {
    await fullClient("Blake Test", "blake@example.com"); // the photo folder holds someone else's photo too
    const { client, photo: hash } = await fullClient();
    const broken = { photoStore: async () => Promise.reject(new Error("no photo folder")), backupDir };
    expect(await deleteClient(db, client.id, "Avery Test", broken, NOW)).toMatchObject({ ok: true, leftovers: { photoFilesRemoved: 0, backupsRemoved: 1, notRemoved: 1 } });
    expect(hasFiles(hash)).toBe(true);
    expect(await deleteClient(db, client.id, "Avery Test", opts(), NOW)).toEqual({ ok: false, message: "That client no longer exists." });
    const [audit] = await db.select().from(schema.auditLog);
    expect(Object.keys(audit.meta as object).sort()).toEqual(["applications", "checkins", "checkouts", "intakes", "messages", "paymentsKept", "photos", "planVersions"]);

    const later = new Date(Date.now() + 2 * 3_600_000);
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir, now: later, apply: false })).toEqual({ photoFiles: 2, backups: 0, removed: 0, notRemoved: 0, skippedRecent: 0, refused: null });
    expect(hasFiles(hash)).toBe(true);
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir, now: later, apply: true })).toMatchObject({ photoFiles: 2, removed: 2 });
    expect(hasFiles(hash)).toBe(false);
  });

  it("skips backups entirely without a backups folder (the server), still removing the photos", async () => {
    const { client, photo: hash } = await fullClient();
    const result = await deleteClient(db, client.id, "Avery Test", { photoStore: async () => store, backupDir: null }, NOW);
    expect(result).toMatchObject({ ok: true, leftovers: { photoFilesRemoved: 1, backupsRemoved: 0, notRemoved: 0 } });
    expect(hasFiles(hash)).toBe(false);
    expect(await readdir(backupDir)).toEqual([`convert-${client.id}-2026-11-01T00-00-00-000Z.json`]);
  });
});

describe("appBackupDir", () => {
  it("is the disk folder, except on the coach-only copy, which has none", () => {
    vi.stubEnv("COACH_ONLY", "");
    expect(appBackupDir()).toBe(DEFAULT_BACKUP_DIR);
    vi.stubEnv("COACH_ONLY", "1");
    try {
      expect(appBackupDir()).toBeNull();
    } finally {
      vi.stubEnv("COACH_ONLY", "");
    }
  });
});

describe("sweepOrphanFiles", () => {
  it("removes orphan photo files and deleted clients' backups, keeping referenced photos and recent files", async () => {
    const kept = await fullClient("Blake Test", "blake@example.com");
    const orphan = sha(++n);
    await photoFiles(orphan);
    const fresh = sha(++n);
    await photoFiles(fresh, true);
    const goneBackup = path.join(backupDir, "convert-00000000-0000-4000-8000-0000000000aa-2026-11-01T00-00-00-000Z.json");
    await writeFile(goneBackup, "{}");
    await writeFile(path.join(backupDir, "notes.json"), "{}");
    // Everything an hour and a half old, except one photo written just now (an import may not have committed its row).
    const old = new Date(Date.now() - 90 * 60_000);
    for (const f of [goneBackup, path.join(backupDir, `convert-${kept.client.id}-2026-11-01T00-00-00-000Z.json`)]) await utimes(f, old, old);

    const result = await sweepOrphanFiles(db, { photoStore: store, backupDir, apply: true });
    expect(result).toEqual({ photoFiles: 2, backups: 1, removed: 3, notRemoved: 0, skippedRecent: 2, refused: null });
    expect(hasFiles(orphan)).toBe(false);
    expect(hasFiles(fresh)).toBe(true);
    expect(hasFiles(kept.photo)).toBe(true);
    expect((await readdir(backupDir)).sort()).toEqual([`convert-${kept.client.id}-2026-11-01T00-00-00-000Z.json`, "notes.json"].sort());
  });

  it("skips backups without a backups folder (the server), still sweeping photo files", async () => {
    await fullClient("Blake Test", "blake@example.com");
    const orphan = sha(++n);
    await photoFiles(orphan);
    const goneBackup = path.join(backupDir, "convert-00000000-0000-4000-8000-0000000000aa-2026-11-01T00-00-00-000Z.json");
    await writeFile(goneBackup, "{}");
    const old = new Date(Date.now() - 90 * 60_000);
    await utimes(goneBackup, old, old);
    const later = new Date(Date.now() + 2 * 3_600_000);
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir: null, now: later, apply: true })).toEqual({ photoFiles: 2, backups: 0, removed: 2, notRemoved: 0, skippedRecent: 0, refused: null });
    expect(hasFiles(orphan)).toBe(false);
    expect(existsSync(goneBackup)).toBe(true);
  });

  it("sweeps a Blob store the same way, by upload time, through the store", async () => {
    const { client, objects } = memoryBlobClient(() => new Date(Date.now() - 2 * 3_600_000));
    const blob = blobPhotoStore(client);
    const [kept, orphan, fresh] = [sha(++n), sha(++n), sha(++n)];
    await db
      .insert(schema.photos)
      .values({ sha256: kept, ext: "jpg", width: 1, height: 1, fileSha256: kept, fileBytes: 4, viewSha256: kept, viewWidth: 1, viewHeight: 1, method: "lossless" });
    for (const h of [kept, orphan]) for (const key of Object.values(blobPaths(h, "jpg"))) await client.put(key, Buffer.from("x"), "image/jpeg");
    const now = new Date();
    for (const key of Object.values(blobPaths(fresh, "jpg"))) objects.set(key, { bytes: Buffer.from("x"), uploadedAt: now });

    expect(await sweepOrphanFiles(db, { photoStore: blob, backupDir: null, apply: false })).toEqual({ photoFiles: 2, backups: 0, removed: 0, notRemoved: 0, skippedRecent: 2, refused: null });
    expect(objects.size).toBe(6);
    expect(await sweepOrphanFiles(db, { photoStore: blob, backupDir: null, apply: true })).toEqual({ photoFiles: 2, backups: 0, removed: 2, notRemoved: 0, skippedRecent: 2, refused: null });
    expect([...objects.keys()].sort()).toEqual([...Object.values(blobPaths(kept, "jpg")), ...Object.values(blobPaths(fresh, "jpg"))].sort());
  });

  it("treats a photo as recent when either of its files is, at listing or when removing", async () => {
    await fullClient("Blake Test", "blake@example.com");
    const half = sha(++n);
    await photoFiles(half);
    const now = new Date();
    await utimes(path.join(store.root, half.slice(0, 2), `${half}.view.jpg`), now, now);
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir: null, apply: true })).toEqual({ photoFiles: 0, backups: 0, removed: 0, notRemoved: 0, skippedRecent: 2, refused: null });
    expect(hasFiles(half)).toBe(true);

    // An import keeps the photo between the listing and the removal: the store refuses, and both files count as recent.
    const raced = sha(++n);
    await photoFiles(raced);
    const racing = {
      list: () => store.list(),
      remove: async (ref: { sha256: string; ext: "jpg" | "png" }, o?: { minAgeMs?: number; now?: Date }) => {
        if (ref.sha256 === raced) await utimes(path.join(store.root, raced.slice(0, 2), `${raced}.jpg`), new Date(), new Date());
        return store.remove(ref, o);
      },
    };
    expect(await sweepOrphanFiles(db, { photoStore: racing, backupDir: null, apply: true })).toEqual({ photoFiles: 0, backups: 0, removed: 0, notRemoved: 0, skippedRecent: 4, refused: null });
    expect(hasFiles(raced)).toBe(true);
  });

  it("refuses to remove anything when the database and the photo folder look unrelated", async () => {
    for (let k = 0; k < 3; k++) await photoFiles(sha(++n));
    const empty = await sweepOrphanFiles(db, { photoStore: store, backupDir, apply: true });
    expect(empty).toMatchObject({ photoFiles: 6, removed: 0, refused: expect.stringMatching(/may not belong together/) });

    // With rows, still refused while most files (over 10 of them) have none; fine once they are a small share.
    const hashes = Array.from({ length: 6 }, () => sha(++n));
    for (const h of hashes) await photo(h);
    for (const h of hashes) await utimes(path.join(store.root, h.slice(0, 2), `${h}.jpg`), new Date(0), new Date(0));
    for (const h of hashes) await utimes(path.join(store.root, h.slice(0, 2), `${h}.view.jpg`), new Date(0), new Date(0));
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir, apply: true })).toMatchObject({ photoFiles: 6, removed: 6, refused: null });
    for (let k = 0; k < 7; k++) await photoFiles(sha(++n));
    expect(await sweepOrphanFiles(db, { photoStore: store, backupDir, apply: true })).toMatchObject({ photoFiles: 14, removed: 0, refused: expect.any(String) });
  });
});

describe("deleteApplication", () => {
  const base = { email: "casey@example.com", timezone: "UTC", goal: "Get stronger.", experience: "None.", trainingDays: 3 };
  const co = { name: "Casey Test", phone: "(555) 555-0101", timezone: "UTC", plan: "upfront" as const, months: 3, amountCents: 45000, currency: "USD" };

  it("deletes the application, others unlinked with the email, and that email's open checkouts", async () => {
    const [a] = await db.insert(schema.applications).values({ ...base, name: "Casey Test" }).returning();
    await db.insert(schema.applications).values({ ...base, name: "Casey T", email: "CASEY@example.com", status: "declined" });
    await db.insert(schema.applications).values({ ...base, name: "Dana Test", email: "dana@example.com" });
    await db.insert(schema.checkouts).values([
      { ...co, email: "casey@example.com", createdAt: EXPIRED },
      { ...co, email: "dana@example.com", createdAt: EXPIRED },
      // A waitlist entry under the email is the same person's unpaid details, so it goes too, however recent.
      { ...co, email: "Casey@example.com", status: "waitlist", waitlistedAt: NOW, createdAt: NOW },
    ]);

    expect(await deleteApplication(db, a.id, "casey test", NOW)).toEqual({ ok: true, applications: 2, checkouts: 2 });
    expect((await db.select().from(schema.applications)).map((r) => r.name)).toEqual(["Dana Test"]);
    expect((await db.select().from(schema.checkouts)).map((r) => r.email)).toEqual(["dana@example.com"]);
    const audit = await db.select().from(schema.auditLog);
    expect(audit).toEqual([expect.objectContaining({ action: "application.delete", entityId: a.id, meta: { applications: 2, checkouts: 2 } })]);
  });

  it("refuses a linked application, a settling payment, a wrong name, and the demo", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Casey Test", timezone: "UTC", status: "active" }).returning();
    const [linked] = await db.insert(schema.applications).values({ ...base, name: "Casey Test", clientId: c.id, status: "converted" }).returning();
    expect(await deleteApplication(db, linked.id, "Casey Test")).toMatchObject({ ok: false, message: expect.stringMatching(/Delete the client instead/) });

    const [a] = await db.insert(schema.applications).values({ ...base, name: "Casey Test", email: "casey2@example.com" }).returning();
    await db.insert(schema.checkouts).values({ ...co, email: "casey2@example.com", status: "pending" });
    expect(await deleteApplication(db, a.id, "Casey Test")).toMatchObject({ ok: false, message: expect.stringMatching(/still settling/) });
    await db.update(schema.checkouts).set({ status: "open", createdAt: new Date(NOW.getTime() - 3_600_000) });
    expect(await deleteApplication(db, a.id, "Casey Test", NOW)).toMatchObject({ ok: false, message: expect.stringMatching(/may still be paying/) });
    await db.delete(schema.checkouts);
    expect(await deleteApplication(db, a.id, "Casey")).toEqual({ ok: false, message: "Type the applicant's name exactly as shown to confirm." });
    vi.stubEnv("DATABASE_URL", "");
    expect(await deleteApplication(db, a.id, "Casey Test")).toEqual({ ok: false, message: "Nobody can be deleted in the shared demo." });
    expect(await db.select().from(schema.applications)).toHaveLength(2);
    expect(await db.select().from(schema.auditLog)).toEqual([]);
  });
});
