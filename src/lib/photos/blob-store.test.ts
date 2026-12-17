import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { blobPaths, blobPhotoStore, PREFIX } from "./blob-store";
import { memoryBlobClient } from "./blob-test-helpers";
import { openPhotoStore, photoStoreKind } from "./open-store";
import { PhotoError, VIEW_SIZE, type PhotoStore } from "./store";

// Generated flat-pattern fake images only, with a planted fake EXIF field. No real photos.
async function fakeJpeg(width: number, height: number, seed = 1) {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = ((i % (width * 3)) * seed + Math.floor(i / (width * 3)) * 5) & 0xff;
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .withExif({ IFD0: { Copyright: "GPS-SECRET" } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

const HOUR = 3_600_000;

describe("Blob photo store", () => {
  let t = new Date("2026-11-20T12:00:00Z");
  const { client, objects, hooks } = memoryBlobClient(() => t);
  const store = blobPhotoStore(client);
  afterEach(() => {
    delete hooks.beforeHead;
    delete hooks.afterHead;
    delete hooks.beforeDel;
  });

  it("stores the full photo without metadata and a viewer copy under the disk store's keys, privately readable", async () => {
    const src = await fakeJpeg(2400, 1800);
    const p = await store.put(src);
    expect(p).toMatchObject({ ext: "jpg", method: "lossless", width: 2400, height: 1800, viewWidth: VIEW_SIZE, viewHeight: 1200, alreadyStored: false });
    const keys = blobPaths(p.sha256, "jpg");
    expect(keys).toEqual({ full: `photos/${p.sha256.slice(0, 2)}/${p.sha256}.jpg`, view: `photos/${p.sha256.slice(0, 2)}/${p.sha256}.view.jpg` });
    const full = objects.get(keys.full)!.bytes;
    expect(full.includes(Buffer.from("GPS-SECRET"))).toBe(false);
    expect((await store.read(p, "full")).equals(full)).toBe(true);
    expect((await store.read(p, "view")).equals(objects.get(keys.view)!.bytes)).toBe(true);
    expect(await store.verify(p)).toEqual({ ok: true });
  });

  it("keeps a photo stored byte for byte but refreshes its upload time, and removes only objects older than asked", async () => {
    const src = await fakeJpeg(320, 240, 2);
    const p = await store.put(src);
    const keys = blobPaths(p.sha256, "jpg");
    t = new Date(t.getTime() + 3 * HOUR);
    const again = await store.put(src);
    expect(again).toEqual({ ...p, alreadyStored: true });
    for (const k of [keys.full, keys.view]) expect(objects.get(k)!.uploadedAt).toEqual(t);

    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 30 * 60_000) })).toBe(false);
    expect(await store.verify(p)).toEqual({ ok: true });
    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(true);
    expect(objects.has(keys.full) || objects.has(keys.view)).toBe(false);
    expect(await store.verify(p)).toEqual({ ok: false, problem: "full photo is missing" });
    expect(await store.remove(p)).toBe(true); // already gone counts as removed
  });

  it("stops at an object uploaded again after the first look, though an ETag from content cannot tell", async () => {
    const p = await store.put(await fakeJpeg(200, 150, 6));
    const keys = blobPaths(p.sha256, "jpg");
    const later = new Date(t.getTime() + 5 * HOUR);
    const racing = blobPhotoStore({
      ...client,
      head: async (pathname) => {
        const h = await client.head(pathname);
        // An import keeps the photo right after the store looked at it: same bytes, fresh upload.
        if (pathname === keys.view) objects.set(pathname, { bytes: objects.get(pathname)!.bytes, uploadedAt: later });
        return h;
      },
    });
    expect(await racing.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(false);
    expect(objects.has(keys.view)).toBe(true);
    // The full photo was deleted before the viewer copy's re-check: harmless, as the import's `put` writes both.
    expect(objects.has(keys.full)).toBe(false);
  });

  it("leaves both objects when the same bytes are uploaded again after it looked (an ETag from content cannot tell)", async () => {
    const src = await fakeJpeg(210, 160, 7);
    const p = await store.put(src);
    const keys = blobPaths(p.sha256, "jpg");
    t = new Date(t.getTime() + 5 * HOUR);
    const etagBefore = (await client.head(keys.view))!.etag;
    hooks.afterHead = async (pathname) => {
      if (pathname !== keys.view) return;
      hooks.afterHead = undefined;
      // An import keeps the photo right after the store's first look at the viewer copy.
      await store.put(src);
    };
    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(false);
    expect((await client.head(keys.view))!.etag).toBe(etagBefore); // the same ETag: only the upload time moved
    expect(objects.has(keys.full) && objects.has(keys.view)).toBe(true);
    expect(await store.verify(p)).toEqual({ ok: true });
  });

  it("looks again before each delete, not once: an upload after the first delete still stops the second", async () => {
    const src = await fakeJpeg(220, 170, 9);
    const p = await store.put(src);
    const keys = blobPaths(p.sha256, "jpg");
    t = new Date(t.getTime() + 5 * HOUR);
    let viewLooks = 0;
    hooks.beforeHead = async (pathname) => {
      // The viewer copy's second look comes after the full photo was deleted: an import keeps the photo just then.
      if (pathname === keys.view && ++viewLooks === 2) {
        expect(objects.has(keys.full)).toBe(false);
        await store.put(src);
      }
    };
    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(false);
    expect(viewLooks).toBe(2);
    expect(objects.has(keys.full) && objects.has(keys.view)).toBe(true); // the import's put wrote the full photo back
    expect(await store.verify(p)).toEqual({ ok: true });
  });

  it("skips an object that is gone at the second look, and removes the rest", async () => {
    const p = await store.put(await fakeJpeg(230, 180, 10));
    const keys = blobPaths(p.sha256, "jpg");
    t = new Date(t.getTime() + 5 * HOUR);
    let viewLooks = 0;
    hooks.beforeHead = (pathname) => {
      if (pathname === keys.view && ++viewLooks === 2) objects.delete(pathname); // someone else removed it
    };
    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(true);
    expect(objects.has(keys.full) || objects.has(keys.view)).toBe(false);
  });

  it("counts an object deleted by someone else just before the store's own delete as removed", async () => {
    const p = await store.put(await fakeJpeg(190, 140, 8));
    const keys = blobPaths(p.sha256, "jpg");
    t = new Date(t.getTime() + 5 * HOUR);
    hooks.beforeDel = async (pathname) => {
      hooks.beforeDel = undefined;
      objects.delete(pathname);
    };
    expect(await store.remove(p, { minAgeMs: HOUR, now: new Date(t.getTime() + 2 * HOUR) })).toBe(true);
    expect(objects.has(keys.full) || objects.has(keys.view)).toBe(false);
  });

  it("streams a photo for the route, and a missing one throws as a missing file", async () => {
    const p = await store.put(await fakeJpeg(200, 150, 7));
    const streamed = Buffer.from(await new Response(await store.readStream(p, "view")).arrayBuffer());
    expect(streamed.equals(await store.read(p, "view"))).toBe(true);
    objects.delete(blobPaths(p.sha256, "jpg").full);
    await expect(store.readStream(p, "full")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rewrites a missing or damaged object, and a missing one reads as a missing file", async () => {
    const src = await fakeJpeg(800, 600, 3);
    const p = await store.put(src);
    const keys = blobPaths(p.sha256, "jpg");

    objects.delete(keys.view);
    expect(await store.verify(p)).toEqual({ ok: false, problem: "viewer copy is missing" });
    await expect(store.read(p, "view")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await store.put(src)).alreadyStored).toBe(false);
    expect(await store.verify(p)).toEqual({ ok: true });

    objects.set(keys.full, { bytes: Buffer.from("garbage"), uploadedAt: t });
    expect(await store.verify(p)).toEqual({ ok: false, problem: "full photo does not match its recorded hash" });
    expect(await store.put(src)).toEqual({ ...p, alreadyStored: false });
    expect(await store.verify(p)).toEqual({ ok: true });
  });

  it("stores PNG as PNG, and refuses bad photos and bad ids like the disk store", async () => {
    const png = await sharp(await fakeJpeg(300, 200, 4)).png().toBuffer();
    const p = await store.put(png);
    expect(p).toMatchObject({ ext: "png", method: "reencoded" });
    expect(objects.has(blobPaths(p.sha256, "png").full)).toBe(true);

    await expect(store.put(new Uint8Array())).rejects.toBeInstanceOf(PhotoError);
    await expect(store.put(Buffer.from("hello, not a photo"))).rejects.toThrow(/not a readable image/);
    const bad = { sha256: "../../etc/passwd", ext: "jpg" as const, fileSha256: "", viewSha256: "" };
    expect(await store.verify(bad)).toEqual({ ok: false, problem: "bad photo id" });
    await expect(store.read(bad, "full")).rejects.toThrow(/bad photo id/);
    await expect(store.remove(bad)).rejects.toThrow(/bad photo id/);
  });

  it("lists its photo files with their upload times, ignoring anything else in the store", async () => {
    const fresh = memoryBlobClient(() => t);
    const s = blobPhotoStore(fresh.client);
    const p = await s.put(await fakeJpeg(64, 48, 5));
    await fresh.client.put("other/thing.jpg", Buffer.from("x"), "image/jpeg");
    await fresh.client.put(`${PREFIX}zz/${p.sha256}.jpg`, Buffer.from("x"), "image/jpeg");
    await fresh.client.put(`${PREFIX}/${p.sha256}.jpg`, Buffer.from("x"), "image/jpeg"); // empty folder name
    await fresh.client.put(`${PREFIX}${p.sha256.slice(0, 1)}/${p.sha256}.jpg`, Buffer.from("x"), "image/jpeg"); // too short
    await fresh.client.put(`${PREFIX}${p.sha256.slice(0, 2)}/x/${p.sha256}.jpg`, Buffer.from("x"), "image/jpeg");
    await fresh.client.put(`${PREFIX}${p.sha256.slice(0, 2)}/${p.sha256}.gif`, Buffer.from("x"), "image/gif");
    const listed = [];
    for await (const f of s.list()) listed.push(f);
    expect(listed).toEqual([
      { sha256: p.sha256, kind: "full", ext: "jpg", changedAt: t },
      { sha256: p.sha256, kind: "view", ext: "jpg", changedAt: t },
    ]);
  });
});

describe("photoStoreKind", () => {
  it("is the disk locally, and Blob on the coach-only copy or with PHOTO_STORE=blob", () => {
    expect(photoStoreKind({})).toBe("disk");
    expect(photoStoreKind({ PHOTO_STORE: "disk" })).toBe("disk");
    expect(photoStoreKind({ BLOB_READ_WRITE_TOKEN: "fake" })).toBe("disk");
    expect(photoStoreKind({ PHOTO_STORE: "blob", BLOB_READ_WRITE_TOKEN: "fake" })).toBe("blob");
    expect(photoStoreKind({ COACH_ONLY: "1", BLOB_STORE_ID: "store_fake" })).toBe("blob");
    // The server never uses a disk folder, whatever PHOTO_STORE says.
    expect(photoStoreKind({ COACH_ONLY: "1", PHOTO_STORE: "disk", BLOB_STORE_ID: "store_fake" })).toBe("blob");
  });

  it("refuses Blob without credentials, and an unknown PHOTO_STORE", () => {
    expect(() => photoStoreKind({ COACH_ONLY: "1" })).toThrow(/no Blob credentials/);
    expect(() => photoStoreKind({ PHOTO_STORE: "blob" })).toThrow(/no Blob credentials/);
    expect(() => photoStoreKind({ PHOTO_STORE: "s3" })).toThrow(/PHOTO_STORE must be/);
  });
});

describe("openPhotoStore", () => {
  let base = "";
  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), "photo-factory-test-"));
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const clear = () => {
    for (const k of ["COACH_ONLY", "PHOTO_STORE", "BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID"]) vi.stubEnv(k, "");
  };

  it("opens the disk store at PHOTO_DIR by default", async () => {
    clear();
    vi.stubEnv("PHOTO_DIR", path.join(base, "photos"));
    const store = (await openPhotoStore()) as PhotoStore & { root?: string };
    expect(store.root).toBe(path.join(base, "photos"));
  });

  it("opens the Blob store on the coach-only copy, and refuses there without credentials", async () => {
    clear();
    vi.stubEnv("COACH_ONLY", "1");
    await expect(openPhotoStore()).rejects.toThrow(/no Blob credentials/);
    vi.stubEnv("BLOB_STORE_ID", "store_fake");
    const store = (await openPhotoStore()) as PhotoStore & { root?: string };
    expect(store.root).toBeUndefined();
    expect(typeof store.list).toBe("function");
  });
});
